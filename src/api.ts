import express, { type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Storage } from "./storage.js";
import type { Notifier } from "./notify.js";
import type { Mailer } from "./mail.js";
import { buildBundle, BundleError } from "./bundle.js";
import { requireRole, newApiToken } from "./auth.js";
import { previewBase } from "./preview.js";

type H = (req: Request, res: Response) => Promise<unknown>;
const wrap = (h: H) => (req: Request, res: Response, next: NextFunction) => h(req, res).catch(next);
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "project";
const httpsUrl = z.string().trim().max(500).refine((u) => u === "" || /^https:\/\//.test(u), "Links must start with https://").optional();
const INVITE_EMAIL = z.string().trim().toLowerCase().max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email address.");
const canSeeDrafts = (req: Request) => req.user!.role !== "reviewer";

export function apiRoutes(c: Config, db: Db, storage: Storage, notifier: Notifier, mailer: Mailer) {
  const r = express.Router();
  const freelancer = c.WORKSPACE_MODE === "freelancer";
  /**
   * Who sees what. Company mode: everyone who can sign in sees every shared project.
   * Freelancer mode: designers and admins (your studio) see everything; reviewers (clients) only see projects
   * in spaces they were invited to, plus projects they own or collaborate on.
   */
  const seesAll = (req: Request) => !freelancer || req.user!.role !== "reviewer";
  // SQL test for "user $uid can see project p" when they don't see everything. Needs p.* in scope.
  const CLIENT_SEES = (uid: string) => `(p.created_by=${uid}
    OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=${uid})
    OR EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id=p.space_id AND sm.user_id=${uid}))`;
  async function canView(req: Request, p: { id: string }) {
    if (seesAll(req)) return true;
    return !!(await db.query(`SELECT 1 FROM projects p WHERE p.id=$1 AND ${CLIENT_SEES("$2")}`, [p.id, req.user!.id])).rowCount;
  }
  r.use(express.json({ limit: "200kb" }));
  r.use((req, res, next) => (req.user ? next() : res.status(401).json({ error: "Sign in first.", login: "/auth/login" })));

  const audit = (req: Request, action: string, target?: string) =>
    db.query("INSERT INTO audit_log(user_id, action, target) VALUES ($1,$2,$3)", [req.user!.id, action, target ?? null]).catch(() => {});

  /** The project, or null if it doesn't exist or this person can't see it (both answer "not found"). */
  async function project(req: Request, ref: string) {
    const q = await db.query(`SELECT * FROM projects WHERE ${isUuid(ref) ? "id" : "slug"}=$1`, [ref]);
    const p = q.rows[0];
    return p && (await canView(req, p)) ? p : null;
  }
  /** Archived projects stay readable by link, but nothing in them changes until they're restored. */
  async function isArchived(p: { id: string }) {
    return !!(await db.query(
      "SELECT 1 FROM projects p LEFT JOIN spaces s ON s.id=p.space_id WHERE p.id=$1 AND (p.archived_at IS NOT NULL OR s.archived_at IS NOT NULL)", [p.id])).rowCount;
  }
  const ARCHIVED = { error: "This project is archived. Restore it first." };
  const SPACE_ARCHIVED = { error: "This space is archived. Restore it first." };
  async function version(req: Request, id: string) {
    if (!isUuid(id)) return null;
    const q = await db.query(
      `SELECT v.*, p.name AS project_name, p.slug AS project_slug, p.linear_team_id, p.monday_board_id, p.created_by AS project_owner, u.name AS author_name
       FROM versions v JOIN projects p ON p.id=v.project_id LEFT JOIN users u ON u.id=v.author WHERE v.id=$1`, [id]);
    const v = q.rows[0];
    if (!v || !(await canView(req, { id: v.project_id }))) return null;
    if (v.status === "draft" && !canSeeDrafts(req) && !(await canEdit(req, { id: v.project_id, created_by: v.project_owner }))) return null;
    return v;
  }

  /** Owners, invited collaborators and admins can upload versions and change a project. */
  async function canEdit(req: Request, p: { id: string; created_by: string | null }) {
    const u = req.user!;
    if (u.role === "admin" || p.created_by === u.id) return true;
    return !!(await db.query("SELECT 1 FROM project_members WHERE project_id=$1 AND user_id=$2", [p.id, u.id])).rowCount;
  }
  /** Deleting is permanent, so only the owner or an admin can do it. */
  const canDelete = (req: Request, p: { created_by: string | null }) => req.user!.role === "admin" || p.created_by === req.user!.id;
  /** Deletes projects with their versions and feedback, then their stored files. */
  async function deleteProjects(client: PoolClient, ids: string[]) {
    // Lock the projects first, so an upload in progress finishes and its files are cleaned up too.
    await client.query("SELECT 1 FROM projects WHERE id=ANY($1) FOR UPDATE", [ids]);
    const versionIds = (await client.query("SELECT id FROM versions WHERE project_id=ANY($1)", [ids])).rows.map((v) => v.id as string);
    await client.query("DELETE FROM projects WHERE id=ANY($1)", [ids]);
    return versionIds;
  }
  async function deleteFiles(versionIds: string[]) {
    for (const id of versionIds) await storage.deletePrefix(`${id}/`).catch((e) => console.error(`couldn't delete files of version ${id}:`, e));
  }
  async function transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const out = await fn(client);
      await client.query("COMMIT");
      return out;
    } catch (e) { await client.query("ROLLBACK"); throw e; } finally { client.release(); }
  }
  const NO_EDIT = { error: "Only this project's owner and collaborators can do this. Ask them to invite you." };

  r.get("/me", (req, res) => res.json({ ...req.user, mode: c.WORKSPACE_MODE }));

  const withThumb = (rows: any[]) => rows.map((p) => ({ ...p, thumb_url: p.latest_id ? previewBase(c, p.latest_id) + p.latest_entry.split("/").map(encodeURIComponent).join("/") : null }));

  async function spaceBySlug(ref: string) {
    const q = await db.query(`SELECT * FROM spaces WHERE ${isUuid(ref) ? "id" : "slug"}=$1`, [ref]);
    return q.rows[0] ?? null;
  }
  /** A space this person can see: their studio sees all; a client sees spaces they're in or that hold a project shared with them. */
  async function visibleSpace(req: Request, ref: string) {
    const sp = await spaceBySlug(ref);
    if (!sp || seesAll(req)) return sp;
    const uid = req.user!.id;
    const ok = await db.query(
      `SELECT 1 FROM space_members WHERE space_id=$1 AND user_id=$2
       UNION ALL SELECT 1 FROM projects p WHERE p.space_id=$1 AND ${CLIENT_SEES("$2")} LIMIT 1`, [sp.id, uid]);
    return ok.rowCount ? sp : null;
  }
  const COLOR = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a colour.");

  // Lists leave archived items out unless asked with ?include=archived.
  r.get("/spaces", wrap(async (req, res) => {
    const archived = req.query.include === "archived" && req.user!.role !== "reviewer";
    const q = await db.query(
      `SELECT s.id, s.slug, s.name, s.description, s.color, s.archived_at,
         count(p.id) FILTER (WHERE $1 OR EXISTS (SELECT 1 FROM versions v WHERE v.project_id=p.id AND v.status<>'draft'))::int AS project_count,
         max(p.updated_at) AS updated_at,
         (SELECT count(*)::int FROM space_members sm WHERE sm.space_id=s.id) AS member_count,
         CASE WHEN $1 THEN (SELECT count(*)::int FROM projects a WHERE a.space_id=s.id) END AS total_projects,
         $1 AND ($5 OR s.created_by=$3 OR NOT EXISTS (SELECT 1 FROM projects a WHERE a.space_id=s.id)) AS can_delete
       FROM spaces s LEFT JOIN projects p ON p.space_id=s.id AND p.archived_at IS NULL AND ($2 OR ${CLIENT_SEES("$3")})
       WHERE ($4 OR s.archived_at IS NULL)
         AND ($2 OR EXISTS (SELECT 1 FROM space_members sm WHERE sm.space_id=s.id AND sm.user_id=$3) OR p.id IS NOT NULL)
       GROUP BY s.id ORDER BY s.name`, [canSeeDrafts(req), seesAll(req), req.user!.id, archived, req.user!.role === "admin"]);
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
    // ?projects=keep moves the space's projects to Unsorted; ?projects=delete deletes them too.
    const mode = z.enum(["keep", "delete"]).optional().parse(req.query.projects);
    const out = await transaction(async (client) => {
      await client.query("SELECT 1 FROM spaces WHERE id=$1 FOR UPDATE", [sp.id]); // no project can join the space meanwhile
      const ps = (await client.query("SELECT id, created_by FROM projects WHERE space_id=$1", [sp.id])).rows;
      if (ps.length && !mode) return { status: 409, error: "This space has projects. Choose whether to keep or delete them." };
      if (ps.length && !canDelete(req, sp)) return { status: 403, error: "Only the person who created this space or an admin can delete it while it has projects." };
      if (mode === "delete" && !ps.every((p) => canDelete(req, p))) return { status: 403, error: "Some projects here belong to other people. Keep the projects, or ask an admin." };
      const versionIds = mode === "delete" ? await deleteProjects(client, ps.map((p) => p.id)) : [];
      // Projects kept from an archived space stay archived instead of reappearing.
      if (sp.archived_at) await client.query("UPDATE projects SET archived_at=COALESCE(archived_at,$2), archived_by=COALESCE(archived_by,$3) WHERE space_id=$1", [sp.id, sp.archived_at, sp.archived_by]);
      await client.query("DELETE FROM spaces WHERE id=$1", [sp.id]);
      return { versionIds, deleted: mode === "delete" ? ps.length : 0 };
    });
    if ("error" in out) return res.status(out.status!).json({ error: out.error });
    await deleteFiles(out.versionIds!);
    audit(req, "space.delete", `${sp.id} ${sp.name}`);
    res.json({ ok: true, deleted_projects: out.deleted });
  }));

  for (const action of ["archive", "restore"] as const) {
    r.post(`/spaces/:id/${action}`, requireRole("designer"), wrap(async (req, res) => {
      const sp = await spaceBySlug(req.params.id);
      if (!sp) return res.status(404).json({ error: "Space not found." });
      const on = action === "archive";
      const q = await db.query("UPDATE spaces SET archived_at=CASE WHEN $2 THEN COALESCE(archived_at, now()) END, archived_by=CASE WHEN $2 THEN COALESCE(archived_by, $3::uuid) END WHERE id=$1 RETURNING id, slug, archived_at", [sp.id, on, req.user!.id]);
      audit(req, `space.${action}`, sp.id);
      res.json(q.rows[0]);
    }));
  }

  // ---------- space people (clients) ----------
  // Designers and admins invite people to a space by email. In freelancer mode that's how a client gets access:
  // they see every project in the space and can comment, and nothing else.
  const listSpaceMembers = async (spaceId: string) => (await db.query(
    `SELECT m.id, m.user_id, COALESCE(u.name, m.email) AS name, COALESCE(u.email, m.email) AS email, m.user_id IS NULL AS pending,
       u.role, ib.name AS invited_by_name, m.created_at
     FROM space_members m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN users ib ON ib.id=m.invited_by
     WHERE m.space_id=$1 ORDER BY m.created_at`, [spaceId])).rows;

  r.get("/spaces/:id/members", wrap(async (req, res) => {
    const sp = await visibleSpace(req, req.params.id);
    if (!sp) return res.status(404).json({ error: "Space not found." });
    res.json({ members: await listSpaceMembers(sp.id), can_edit: req.user!.role !== "reviewer", email_enabled: mailer.enabled });
  }));

  r.post("/spaces/:id/members", requireRole("designer"), wrap(async (req, res) => {
    const sp = await spaceBySlug(req.params.id);
    if (!sp) return res.status(404).json({ error: "Space not found." });
    if (sp.archived_at) return res.status(409).json(SPACE_ARCHIVED);
    const email = INVITE_EMAIL.parse(req.body?.email);
    const u = (await db.query("SELECT id, name FROM users WHERE lower(email)=$1 ORDER BY last_seen_at DESC NULLS LAST LIMIT 1", [email])).rows[0];
    const q = u
      ? await db.query("INSERT INTO space_members(space_id, user_id, invited_by) VALUES ($1,$2,$3) ON CONFLICT (space_id, user_id) WHERE user_id IS NOT NULL DO NOTHING RETURNING id", [sp.id, u.id, req.user!.id])
      : await db.query("INSERT INTO space_members(space_id, email, invited_by) VALUES ($1,$2,$3) ON CONFLICT (space_id, email) WHERE email IS NOT NULL DO NOTHING RETURNING id", [sp.id, email, req.user!.id]);
    if (!q.rowCount) return res.status(409).json({ error: "They're already in this space." });
    audit(req, "space.invite", sp.id);
    const link = `${c.APP_URL}/s/${sp.slug}`;
    let emailed = false;
    if (mailer.enabled && req.body?.send_email !== false) {
      try {
        await mailer.send({
          to: email, subject: `${req.user!.name} shared ${sp.name} with you`,
          text: `${req.user!.name} invited you to review prototypes in ${sp.name} on ${c.APP_NAME}.\n\nYou can click through each design, pin comments on the spot you mean, and approve or ask for changes. Sign in with this email address; no password is needed.`,
          button: { label: `Open ${sp.name}`, url: link },
        });
        emailed = true;
      } catch (e) { console.error(e); }
    }
    res.status(201).json({ id: q.rows[0].id, name: u ? u.name : email, email, pending: !u, link, emailed });
  }));

  r.delete("/spaces/:id/members/:mid", wrap(async (req, res) => {
    const sp = await visibleSpace(req, req.params.id);
    if (!sp) return res.status(404).json({ error: "Space not found." });
    const m = (await db.query("SELECT id, user_id FROM space_members WHERE id=$1 AND space_id=$2", [isUuid(req.params.mid) ? req.params.mid : null, sp.id])).rows[0];
    if (!m) return res.status(404).json({ error: "Person not found." });
    if (m.user_id !== req.user!.id && req.user!.role === "reviewer") return res.status(403).json({ error: "Only designers can remove people." });
    await db.query("DELETE FROM space_members WHERE id=$1", [m.id]);
    audit(req, "space.uninvite", sp.id);
    res.json({ ok: true });
  }));

  r.get("/projects", wrap(async (req, res) => {
    const drafts = canSeeDrafts(req), archived = req.query.include === "archived";
    const q = await db.query(
      `SELECT p.id, p.slug, p.name, p.description, p.updated_at, p.space_id, e.can_edit, ($3 OR p.created_by IS NOT DISTINCT FROM $2) AS can_delete,
         p.archived_at, (p.archived_at IS NOT NULL OR s.archived_at IS NOT NULL) AS archived,
         lv.number AS latest_number, lv.status AS latest_status, lv.id AS latest_id, lv.entry AS latest_entry,
         (SELECT count(*)::int FROM comments c WHERE c.version_id=lv.id AND c.parent_id IS NULL AND c.resolved_at IS NULL AND c.kind<>'approve') AS open_count,
         (SELECT count(*)::int FROM versions v WHERE v.project_id=p.id AND ($1 OR e.can_edit OR v.status<>'draft')) AS version_count
       FROM projects p
       LEFT JOIN spaces s ON s.id=p.space_id
       CROSS JOIN LATERAL (SELECT ($3 OR p.created_by=$2 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=$2)) AS can_edit) e
       LEFT JOIN LATERAL (SELECT id, number, status, entry FROM versions v WHERE v.project_id=p.id AND ($1 OR e.can_edit OR v.status<>'draft') ORDER BY number DESC LIMIT 1) lv ON true
       WHERE ($4 OR ${CLIENT_SEES("$2")})
         AND ((p.archived_at IS NULL AND s.archived_at IS NULL) OR ($5 AND ($1 OR e.can_edit)))
       ORDER BY p.updated_at DESC`, [drafts, req.user!.id, req.user!.role === "admin", seesAll(req), archived]);
    res.json(withThumb(drafts ? q.rows : q.rows.filter((p) => p.version_count > 0 || p.can_edit)));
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
    const target = b.space_id ? await visibleSpace(req, b.space_id) : null;
    if (b.space_id && !target) return res.status(400).json({ error: "That space doesn't exist." });
    if (target?.archived_at) return res.status(409).json(SPACE_ARCHIVED);
    const q = await db.query(
      "INSERT INTO projects(slug, name, description, linear_team_id, monday_board_id, space_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [slug, b.name, b.description, b.linear_team_id || null, b.monday_board_id || null, b.space_id ?? null, req.user!.id]);
    audit(req, "project.create", q.rows[0].id);
    res.status(201).json(q.rows[0]);
  }));

  r.patch("/projects/:id", wrap(async (req, res) => {
    const p = await project(req, req.params.id);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (!(await canEdit(req, p))) return res.status(403).json(NO_EDIT);
    const b = projectBody.partial().parse(req.body);
    const target = b.space_id && b.space_id !== p.space_id ? await visibleSpace(req, b.space_id) : null;
    if (b.space_id && b.space_id !== p.space_id && !target) return res.status(400).json({ error: "That space doesn't exist." });
    if (target?.archived_at) return res.status(409).json(SPACE_ARCHIVED);
    const q = await db.query(
      `UPDATE projects SET name=COALESCE($2,name), description=COALESCE($3,description),
         linear_team_id=COALESCE($4,linear_team_id), monday_board_id=COALESCE($5,monday_board_id),
         space_id=CASE WHEN $6 THEN $7::uuid ELSE space_id END, updated_at=now() WHERE id=$1 RETURNING *`,
      [p.id, b.name ?? null, b.description ?? null, b.linear_team_id ?? null, b.monday_board_id ?? null, b.space_id !== undefined, b.space_id ?? null]);
    res.json(q.rows[0]);
  }));

  r.get("/projects/:ref", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const editable = await canEdit(req, p), drafts = canSeeDrafts(req) || editable;
    const vs = await db.query(
      `SELECT v.id, v.number, v.status, v.what, v.source, v.created_at, u.name AS author_name,
         (SELECT count(*)::int FROM comments c WHERE c.version_id=v.id AND c.parent_id IS NULL) AS comment_count,
         (SELECT count(*)::int FROM comments c WHERE c.version_id=v.id AND c.parent_id IS NULL AND c.resolved_at IS NULL AND c.kind<>'approve') AS open_count
       FROM versions v LEFT JOIN users u ON u.id=v.author
       WHERE v.project_id=$1 AND ($2 OR v.status<>'draft') ORDER BY v.number`, [p.id, drafts]);
    if (!drafts && !vs.rowCount) return res.status(404).json({ error: "Project not found." });
    res.json({ ...p, can_edit: editable, can_delete: canDelete(req, p), archived: await isArchived(p), versions: vs.rows });
  }));

  r.post("/projects/:ref/archive", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (!(await canEdit(req, p))) return res.status(403).json(NO_EDIT);
    const q = await db.query("UPDATE projects SET archived_at=COALESCE(archived_at, now()), archived_by=COALESCE(archived_by, $2) WHERE id=$1 RETURNING id, slug, space_id, archived_at", [p.id, req.user!.id]);
    audit(req, "project.archive", p.id);
    res.json(q.rows[0]);
  }));

  r.post("/projects/:ref/restore", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (!(await canEdit(req, p))) return res.status(403).json(NO_EDIT);
    // If its space is still archived, the project comes back in Unsorted; otherwise it would stay hidden.
    const q = await db.query(
      `UPDATE projects SET archived_at=NULL, archived_by=NULL,
         space_id=(SELECT s.id FROM spaces s WHERE s.id=projects.space_id AND s.archived_at IS NULL)
       WHERE id=$1 RETURNING id, slug, space_id, archived_at`, [p.id]);
    audit(req, "project.restore", p.id);
    res.json({ ...q.rows[0], moved_to_unsorted: !!p.space_id && !q.rows[0].space_id });
  }));

  r.delete("/projects/:ref", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (!canDelete(req, p)) return res.status(403).json({ error: "Only this project's owner or an admin can delete it. You can archive it instead." });
    await deleteFiles(await transaction((client) => deleteProjects(client, [p.id])));
    audit(req, "project.delete", `${p.id} ${p.name}`);
    res.json({ ok: true });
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

  r.post("/projects/:ref/versions", upload.array("files"), wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (!(await canEdit(req, p))) return res.status(403).json(NO_EDIT);
    if (await isArchived(p)) return res.status(409).json(ARCHIVED);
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

  r.patch("/versions/:id", wrap(async (req, res) => {
    const b = z.object({ status: z.enum(["draft", "review", "changes", "approved"]) }).parse(req.body);
    const v = await version(req, req.params.id);
    if (!v) return res.status(404).json({ error: "Version not found." });
    if (!(await canEdit(req, { id: v.project_id, created_by: v.project_owner }))) return res.status(403).json(NO_EDIT);
    if (await isArchived({ id: v.project_id })) return res.status(409).json(ARCHIVED);
    const q = await db.query("UPDATE versions SET status=$2 WHERE id=$1 RETURNING id, status", [v.id, b.status]);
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
    if (await isArchived({ id: v.project_id })) return res.status(409).json(ARCHIVED);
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
    const q = await db.query("SELECT c.*, v.status, v.project_id FROM comments c JOIN versions v ON v.id=c.version_id WHERE c.id=$1", [req.params.id]);
    const cm = q.rows[0];
    if (!cm || (cm.status === "draft" && !canSeeDrafts(req)) || !(await canView(req, { id: cm.project_id }))) return null;
    return cm;
  }

  r.patch("/comments/:id", wrap(async (req, res) => {
    const cm = await ownComment(req);
    if (!cm) return res.status(404).json({ error: "Comment not found." });
    if (await isArchived({ id: cm.project_id })) return res.status(409).json(ARCHIVED);
    const b = z.object({ resolved: z.boolean() }).parse(req.body);
    const q = await db.query("UPDATE comments SET resolved_at=CASE WHEN $2 THEN now() END, resolved_by=CASE WHEN $2 THEN $3::uuid END WHERE id=$1 RETURNING id, resolved_at",
      [cm.id, b.resolved, req.user!.id]);
    res.json(q.rows[0]);
  }));

  r.delete("/comments/:id", wrap(async (req, res) => {
    const cm = await ownComment(req);
    if (!cm) return res.status(404).json({ error: "Comment not found." });
    if (await isArchived({ id: cm.project_id })) return res.status(409).json(ARCHIVED);
    if (cm.author !== req.user!.id && req.user!.role === "reviewer") return res.status(403).json({ error: "You can only delete your own comments." });
    await db.query("DELETE FROM comments WHERE id=$1", [cm.id]);
    res.json({ ok: true });
  }));

  // ---------- collaborators ----------

  r.get("/projects/:ref/members", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const owner = p.created_by ? (await db.query("SELECT id, name, email FROM users WHERE id=$1", [p.created_by])).rows[0] ?? null : null;
    const m = await db.query(
      `SELECT m.id, m.user_id, COALESCE(u.name, m.email) AS name, COALESCE(u.email, m.email) AS email, m.user_id IS NULL AS pending,
         ib.name AS invited_by_name, m.created_at
       FROM project_members m LEFT JOIN users u ON u.id=m.user_id LEFT JOIN users ib ON ib.id=m.invited_by
       WHERE m.project_id=$1 ORDER BY m.created_at`, [p.id]);
    res.json({ owner, members: m.rows, can_edit: await canEdit(req, p) });
  }));

  r.post("/projects/:ref/members", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    if (!(await canEdit(req, p))) return res.status(403).json(NO_EDIT);
    if (await isArchived(p)) return res.status(409).json(ARCHIVED);
    const email = INVITE_EMAIL.parse(req.body?.email);
    const u = (await db.query("SELECT id, name FROM users WHERE lower(email)=$1 ORDER BY last_seen_at DESC NULLS LAST LIMIT 1", [email])).rows[0];
    if (u && u.id === p.created_by) return res.status(409).json({ error: `${u.name} owns this project already.` });
    const q = u
      ? await db.query("INSERT INTO project_members(project_id, user_id, invited_by) VALUES ($1,$2,$3) ON CONFLICT (project_id, user_id) WHERE user_id IS NOT NULL DO NOTHING RETURNING id", [p.id, u.id, req.user!.id])
      : await db.query("INSERT INTO project_members(project_id, email, invited_by) VALUES ($1,$2,$3) ON CONFLICT (project_id, email) WHERE email IS NOT NULL DO NOTHING RETURNING id", [p.id, email, req.user!.id]);
    if (!q.rowCount) return res.status(409).json({ error: "They're already a collaborator." });
    audit(req, "project.invite", p.id);
    const link = `${c.APP_URL}/p/${p.slug}`;
    notifier.send({ kind: "invite", project: p, versionNumber: 0, author: req.user!.name, text: `${u ? u.name : email} can now upload versions to ${p.name}.`, link }).catch(() => {});
    let emailed = false;
    if (mailer.enabled) {
      try {
        await mailer.send({
          to: email, subject: `${req.user!.name} added you to ${p.name}`,
          text: `${req.user!.name} added you as a collaborator on ${p.name} in ${c.APP_NAME}. You can upload new versions, change their status and reply to feedback.`,
          button: { label: `Open ${p.name}`, url: link },
        });
        emailed = true;
      } catch (e) { console.error(e); }
    }
    res.status(201).json({ id: q.rows[0].id, name: u ? u.name : email, email, pending: !u, link, emailed });
  }));

  r.delete("/projects/:ref/members/:id", wrap(async (req, res) => {
    const p = await project(req, req.params.ref);
    if (!p) return res.status(404).json({ error: "Project not found." });
    const m = (await db.query("SELECT id, user_id FROM project_members WHERE id=$1 AND project_id=$2", [isUuid(req.params.id) ? req.params.id : null, p.id])).rows[0];
    if (!m) return res.status(404).json({ error: "Collaborator not found." });
    if (m.user_id !== req.user!.id && !(await canEdit(req, p))) return res.status(403).json(NO_EDIT);
    await db.query("DELETE FROM project_members WHERE id=$1", [m.id]);
    audit(req, "project.uninvite", p.id);
    res.json({ ok: true });
  }));

  r.get("/tokens", wrap(async (req, res) => {
    res.json((await db.query("SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id=$1 ORDER BY created_at DESC", [req.user!.id])).rows);
  }));
  r.post("/tokens", wrap(async (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(60).default("CLI") }).parse(req.body ?? {});
    const { token, hash } = newApiToken();
    const q = await db.query("INSERT INTO api_tokens(user_id, name, token_hash) VALUES ($1,$2,$3) RETURNING id, name, created_at", [req.user!.id, b.name, hash]);
    audit(req, "token.create", q.rows[0].id);
    res.status(201).json({ ...q.rows[0], token });
  }));
  r.delete("/tokens/:id", wrap(async (req, res) => {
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
