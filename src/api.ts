import express, { type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Storage } from "./storage.js";
import type { Notifier } from "./notify.js";
import { buildBundle, BundleError } from "./bundle.js";
import { requireRole, newApiToken } from "./auth.js";
import { previewBase } from "./preview.js";

type H = (req: Request, res: Response) => Promise<unknown>;
const wrap = (h: H) => (req: Request, res: Response, next: NextFunction) => h(req, res).catch(next);
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "project";
const httpsUrl = z.string().trim().max(500).refine((u) => u === "" || /^https:\/\//.test(u), "Links must start with https://").optional();
const canSeeDrafts = (req: Request) => req.user!.role !== "reviewer";

export function apiRoutes(c: Config, db: Db, storage: Storage, notifier: Notifier) {
  const r = express.Router();
  r.use(express.json({ limit: "200kb" }));
  r.use((req, res, next) => (req.user ? next() : res.status(401).json({ error: "Sign in first.", login: "/auth/login" })));

  const audit = (req: Request, action: string, target?: string) =>
    db.query("INSERT INTO audit_log(user_id, action, target) VALUES ($1,$2,$3)", [req.user!.id, action, target ?? null]).catch(() => {});

  async function project(ref: string) {
    const q = await db.query(`SELECT * FROM projects WHERE ${isUuid(ref) ? "id" : "slug"}=$1`, [ref]);
    return q.rows[0] ?? null;
  }
  async function version(req: Request, id: string) {
    if (!isUuid(id)) return null;
    const q = await db.query(
      `SELECT v.*, p.name AS project_name, p.slug AS project_slug, p.linear_team_id, p.monday_board_id, u.name AS author_name
       FROM versions v JOIN projects p ON p.id=v.project_id LEFT JOIN users u ON u.id=v.author WHERE v.id=$1`, [id]);
    const v = q.rows[0];
    if (!v || (v.status === "draft" && !canSeeDrafts(req))) return null;
    return v;
  }

  r.get("/me", (req, res) => res.json(req.user));

  const withThumb = (rows: any[]) => rows.map((p) => ({ ...p, thumb_url: p.latest_id ? previewBase(c, p.latest_id) + p.latest_entry.split("/").map(encodeURIComponent).join("/") : null }));

  async function spaceBySlug(ref: string) {
    const q = await db.query(`SELECT * FROM spaces WHERE ${isUuid(ref) ? "id" : "slug"}=$1`, [ref]);
    return q.rows[0] ?? null;
  }
  const COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a colour.");

  r.get("/spaces", wrap(async (req, res) => {
    const q = await db.query(
      `SELECT s.id, s.slug, s.name, s.description, s.color,
         count(p.id) FILTER (WHERE $1 OR EXISTS (SELECT 1 FROM versions v WHERE v.project_id=p.id AND v.status<>'draft'))::int AS project_count,
         max(p.updated_at) AS updated_at
       FROM spaces s LEFT JOIN projects p ON p.space_id=s.id GROUP BY s.id ORDER BY s.name`, [canSeeDrafts(req)]);
    res.json(q.rows);
  }));

  r.post("/spaces", requireRole("designer"), wrap(async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(60), description: z.string().trim().max(200).default(""), color: COLOR.default("#2f6fde") }).parse(req.body);
    let slug = slugify(b.name);
    if (slug === "unsorted" || (await db.query("SELECT 1 FROM spaces WHERE slug=$1", [slug])).rowCount) slug += "-" + Math.random().toString(36).slice(2, 6);
    const q = await db.query("INSERT INTO spaces(slug, name, description, color, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *", [slug, b.name, b.description, b.color, req.user!.id]);
    audit(req, "space.create", q.rows[0].id);
    res.status(201).json(q.rows[0]);
  }));

  r.patch("/spaces/:id", requireRole("designer"), wrap(async (req, res) => {
    const sp = await spaceBySlug(req.params.id);
    if (!sp) return res.status(404).json({ error: "Space not found." });
    const b = z.object({ name: z.string().trim().min(1).max(60).optional(), description: z.string().trim().max(200).optional(), color: COLOR.optional() }).parse(req.body);
    const q = await db.query("UPDATE spaces SET name=COALESCE($2,name), description=COALESCE($3,description), color=COALESCE($4,color) WHERE id=$1 RETURNING *",
      [sp.id, b.name ?? null, b.description ?? null, b.color ?? null]);
    res.json(q.rows[0]);
  }));

  r.delete("/spaces/:id", requireRole("designer"), wrap(async (req, res) => {
    const sp = await spaceBySlug(req.params.id);
    if (!sp) return res.status(404).json({ error: "Space not found." });
    if ((await db.query("SELECT 1 FROM projects WHERE space_id=$1 LIMIT 1", [sp.id])).rowCount) return res.status(409).json({ error: "Move or delete this space's projects first." });
    await db.query("DELETE FROM spaces WHERE id=$1", [sp.id]);
    audit(req, "space.delete", sp.id);
    res.json({ ok: true });
  }));

  r.get("/projects", wrap(async (req, res) => {
    const drafts = canSeeDrafts(req);
    const q = await db.query(
      `SELECT p.id, p.slug, p.name, p.description, p.updated_at, p.space_id,
         lv.number AS latest_number, lv.status AS latest_status, lv.id AS latest_id, lv.entry AS latest_entry,
         (SELECT count(*)::int FROM comments c WHERE c.version_id=lv.id AND c.parent_id IS NULL AND c.resolved_at IS NULL AND c.kind<>'approve') AS open_count,
         (SELECT count(*)::int FROM versions v WHERE v.project_id=p.id AND ($1 OR v.status<>'draft')) AS version_count
       FROM projects p
       LEFT JOIN LATERAL (SELECT id, number, status, entry FROM versions v WHERE v.project_id=p.id AND ($1 OR v.status<>'draft') ORDER BY number DESC LIMIT 1) lv ON true
       ORDER BY p.updated_at DESC`, [drafts]);
    res.json(withThumb(drafts ? q.rows : q.rows.filter((p) => p.version_count > 0)));
  }));

  const projectBody = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().trim().max(300).default(""),
    linear_team_id: z.string().trim().max(100).optional(),
    monday_board_id: z.string().trim().regex(/^\d*$/, "Monday board ids are numbers").max(30).optional(),
    space_id: z.string().uuid().nullable().optional(),
  });

  r.post("/projects", requireRole("designer"), wrap(async (req, res) => {
    const b = projectBody.parse(req.body);
    let slug = slugify(b.name);
    if ((await db.query("SELECT 1 FROM projects WHERE slug=$1", [slug])).rowCount) slug += "-" + Math.random().toString(36).slice(2, 6);
    if (b.space_id && !(await spaceBySlug(b.space_id))) return res.status(400).json({ error: "That space doesn't exist." });
    const q = await db.query(
      "INSERT INTO projects(slug, name, description, linear_team_id, monday_board_id, space_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [slug, b.name, b.description, b.linear_team_id || null, b.monday_board_id || null, b.space_id ?? null, req.user!.id]);
    audit(req, "project.create", q.rows[0].id);
    res.status(201).json(q.rows[0]);
  }));

  r.patch("/projects/:id", requireRole("designer"), wrap(async (req, res) => {
    const p = await project(req.params.id);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const b = projectBody.partial().parse(req.body);
    if (b.space_id && !(await spaceBySlug(b.space_id))) return res.status(400).json({ error: "That space doesn't exist." });
    const q = await db.query(
      `UPDATE projects SET name=COALESCE($2,name), description=COALESCE($3,description),
         linear_team_id=COALESCE($4,linear_team_id), monday_board_id=COALESCE($5,monday_board_id),
         space_id=CASE WHEN $6 THEN $7::uuid ELSE space_id END, updated_at=now() WHERE id=$1 RETURNING *`,
      [p.id, b.name ?? null, b.description ?? null, b.linear_team_id ?? null, b.monday_board_id ?? null, b.space_id !== undefined, b.space_id ?? null]);
    res.json(q.rows[0]);
  }));

  r.get("/projects/:ref", wrap(async (req, res) => {
    const p = await project(req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const vs = await db.query(
      `SELECT v.id, v.number, v.status, v.what, v.source, v.created_at, u.name AS author_name,
         (SELECT count(*)::int FROM comments c WHERE c.version_id=v.id AND c.parent_id IS NULL) AS comment_count,
         (SELECT count(*)::int FROM comments c WHERE c.version_id=v.id AND c.parent_id IS NULL AND c.resolved_at IS NULL AND c.kind<>'approve') AS open_count
       FROM versions v LEFT JOIN users u ON u.id=v.author
       WHERE v.project_id=$1 AND ($2 OR v.status<>'draft') ORDER BY v.number`, [p.id, canSeeDrafts(req)]);
    if (!canSeeDrafts(req) && !vs.rowCount) return res.status(404).json({ error: "Project not found." });
    res.json({ ...p, versions: vs.rows });
  }));

  const upload = multer({
    storage: multer.memoryStorage(),
    preservePath: true,
    limits: { fileSize: c.MAX_UPLOAD_MB * 1024 * 1024, files: c.MAX_UPLOAD_FILES, fields: 20, fieldSize: 20_000 },
  });
  const versionBody = z.object({
    what: z.string().trim().min(1, "Add a note on what changed.").max(4000),
    why: z.string().trim().max(4000).default(""),
    status: z.enum(["draft", "review"]).default("review"),
    source: z.enum(["Claude", "Kiro", "Figma Make", "Other"]).default("Other"),
    figma_url: httpsUrl,
    ticket_url: httpsUrl,
  });

  r.post("/projects/:ref/versions", requireRole("designer"), upload.array("files"), wrap(async (req, res) => {
    const p = await project(req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const b = versionBody.parse(req.body);
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    const total = files.reduce((n, f) => n + f.size, 0);
    if (total > c.MAX_UPLOAD_MB * 1024 * 1024) return res.status(413).json({ error: `Uploads are limited to ${c.MAX_UPLOAD_MB} MB.` });
    const bundle = buildBundle(files.map((f) => ({ path: f.originalname, data: f.buffer })));

    const client = await db.connect();
    let v: any;
    try {
      await client.query("BEGIN");
      await client.query("SELECT 1 FROM projects WHERE id=$1 FOR UPDATE", [p.id]); // serialise version numbers
      const n = (await client.query("SELECT COALESCE(max(number),0)+1 AS n FROM versions WHERE project_id=$1", [p.id])).rows[0].n;
      v = (await client.query(
        `INSERT INTO versions(project_id, number, what, why, status, source, figma_url, ticket_url, entry, screens, total_bytes, author)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [p.id, n, b.what, b.why, b.status, b.source, b.figma_url || null, b.ticket_url || null, bundle.entry, bundle.screens, bundle.totalBytes, req.user!.id])).rows[0];
      for (const f of bundle.files) {
        await storage.put(`${v.id}/${f.path}`, f.data, f.contentType);
        await client.query("INSERT INTO version_files(version_id, path, size, content_type) VALUES ($1,$2,$3,$4)", [v.id, f.path, f.data.length, f.contentType]);
      }
      for (const s of bundle.steering) await client.query("INSERT INTO steering_files(version_id, path, content) VALUES ($1,$2,$3)", [v.id, s.path, s.content]);
      await client.query("UPDATE projects SET updated_at=now() WHERE id=$1", [p.id]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      if (v) await storage.deletePrefix(`${v.id}/`).catch(() => {});
      throw e;
    } finally { client.release(); }

    audit(req, "version.create", v.id);
    const link = `${c.APP_URL}/v/${v.id}`;
    if (v.status === "review") notifier.send({ kind: "version", project: p, versionNumber: v.number, author: req.user!.name, text: v.what, link }).catch(() => {});
    res.status(201).json({ ...v, url: link, steering: bundle.steering.map((s) => s.path), skipped: bundle.skipped });
  }));

  r.get("/versions/:id", wrap(async (req, res) => {
    const v = await version(req, req.params.id);
    if (!v) return res.status(404).json({ error: "Version not found." });
    const steering = await db.query("SELECT path, content FROM steering_files WHERE version_id=$1 ORDER BY path", [v.id]);
    res.json({ ...v, preview_base: previewBase(c, v.id), steering: steering.rows });
  }));

  r.patch("/versions/:id", requireRole("designer"), wrap(async (req, res) => {
    const b = z.object({ status: z.enum(["draft", "review", "changes", "approved"]) }).parse(req.body);
    const q = await db.query("UPDATE versions SET status=$2 WHERE id=$1 RETURNING id, status", [isUuid(req.params.id) ? req.params.id : null, b.status]);
    if (!q.rowCount) return res.status(404).json({ error: "Version not found." });
    audit(req, "version.status." + b.status, req.params.id);
    res.json(q.rows[0]);
  }));

  r.get("/versions/:id/comments", wrap(async (req, res) => {
    const v = await version(req, req.params.id);
    if (!v) return res.status(404).json({ error: "Version not found." });
    const q = await db.query(
      `SELECT c.id, c.parent_id, c.kind, c.body, c.screen, c.x, c.y, c.pin_number, c.resolved_at, c.external_url, c.created_at,
         c.author, u.name AS author_name, ru.name AS resolved_by_name
       FROM comments c LEFT JOIN users u ON u.id=c.author LEFT JOIN users ru ON ru.id=c.resolved_by
       WHERE c.version_id=$1 ORDER BY c.created_at`, [v.id]);
    res.json(q.rows);
  }));

  const commentBody = z.object({
    body: z.string().trim().max(4000).default(""),
    kind: z.enum(["comment", "changes", "approve"]).default("comment"),
    parent_id: z.string().uuid().optional(),
    screen: z.string().max(500).optional(),
    x: z.number().min(0).max(100).optional(),
    y: z.number().min(0).max(1_000_000).optional(),
  }).refine((b) => b.kind === "approve" || b.body.length > 0, "Write a comment first.")
    .refine((b) => (b.x == null) === (b.y == null) && (b.x == null || !!b.screen), "A pin needs a screen, x and y.");

  r.post("/versions/:id/comments", wrap(async (req, res) => {
    const v = await version(req, req.params.id);
    if (!v) return res.status(404).json({ error: "Version not found." });
    const b = commentBody.parse(req.body);
    if (b.parent_id) {
      const p = await db.query("SELECT 1 FROM comments WHERE id=$1 AND version_id=$2 AND parent_id IS NULL", [b.parent_id, v.id]);
      if (!p.rowCount) return res.status(400).json({ error: "You can only reply to a top-level comment on this version." });
    }
    if (b.screen && !v.screens.includes(b.screen)) return res.status(400).json({ error: "That screen isn't part of this version." });
    const pinned = !b.parent_id && b.x != null;
    const q = await db.query(
      `INSERT INTO comments(version_id, parent_id, author, kind, body, screen, x, y, pin_number)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $9 THEN (SELECT COALESCE(max(pin_number),0)+1 FROM comments WHERE version_id=$1) END) RETURNING *`,
      [v.id, b.parent_id ?? null, req.user!.id, b.parent_id ? "comment" : b.kind, b.body, pinned ? b.screen : null, pinned ? b.x : null, pinned ? b.y : null, pinned]);
    const cm = q.rows[0];
    if (!b.parent_id) {
      const link = `${c.APP_URL}/v/${v.id}/c/${cm.id}`;
      notifier.send({ kind: cm.kind, project: { name: v.project_name, linear_team_id: v.linear_team_id, monday_board_id: v.monday_board_id },
        versionNumber: v.number, author: req.user!.name, text: cm.body, screen: cm.screen, link })
        .then(({ externalUrl }) => { if (externalUrl) return db.query("UPDATE comments SET external_url=$2 WHERE id=$1", [cm.id, externalUrl]); })
        .catch(() => {});
    }
    res.status(201).json({ ...cm, author_name: req.user!.name });
  }));

  async function ownComment(req: Request) {
    if (!isUuid(req.params.id)) return null;
    const q = await db.query("SELECT c.*, v.status FROM comments c JOIN versions v ON v.id=c.version_id WHERE c.id=$1", [req.params.id]);
    const cm = q.rows[0];
    if (!cm || (cm.status === "draft" && !canSeeDrafts(req))) return null;
    return cm;
  }

  r.patch("/comments/:id", wrap(async (req, res) => {
    const cm = await ownComment(req);
    if (!cm) return res.status(404).json({ error: "Comment not found." });
    const b = z.object({ resolved: z.boolean() }).parse(req.body);
    const q = await db.query("UPDATE comments SET resolved_at=CASE WHEN $2 THEN now() END, resolved_by=CASE WHEN $2 THEN $3::uuid END WHERE id=$1 RETURNING id, resolved_at",
      [cm.id, b.resolved, req.user!.id]);
    res.json(q.rows[0]);
  }));

  r.delete("/comments/:id", wrap(async (req, res) => {
    const cm = await ownComment(req);
    if (!cm) return res.status(404).json({ error: "Comment not found." });
    if (cm.author !== req.user!.id && req.user!.role === "reviewer") return res.status(403).json({ error: "You can only delete your own comments." });
    await db.query("DELETE FROM comments WHERE id=$1", [cm.id]);
    res.json({ ok: true });
  }));

  r.get("/tokens", requireRole("designer"), wrap(async (req, res) => {
    res.json((await db.query("SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id=$1 ORDER BY created_at DESC", [req.user!.id])).rows);
  }));
  r.post("/tokens", requireRole("designer"), wrap(async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(60).default("CLI") }).parse(req.body ?? {});
    const { token, hash } = newApiToken();
    const q = await db.query("INSERT INTO api_tokens(user_id, name, token_hash) VALUES ($1,$2,$3) RETURNING id, name, created_at", [req.user!.id, b.name, hash]);
    audit(req, "token.create", q.rows[0].id);
    res.status(201).json({ ...q.rows[0], token });
  }));
  r.delete("/tokens/:id", requireRole("designer"), wrap(async (req, res) => {
    await db.query("DELETE FROM api_tokens WHERE id=$1 AND user_id=$2", [isUuid(req.params.id) ? req.params.id : null, req.user!.id]);
    res.json({ ok: true });
  }));

  r.use((err: any, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request." });
    if (err instanceof BundleError) return res.status(400).json({ error: err.message });
    if (err instanceof multer.MulterError) return res.status(413).json({ error: err.code === "LIMIT_FILE_SIZE" ? `A file is over ${c.MAX_UPLOAD_MB} MB.` : err.message });
    console.error(err);
    res.status(500).json({ error: "Something went wrong." });
  });
  return r;
}
