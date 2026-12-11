import { createHmac, timingSafeEqual } from "node:crypto";
import express, { type Express } from "express";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Storage } from "./storage.js";
import { cleanPath } from "./bundle.js";
import { reviewRuntime } from "./runtime.js";

/**
 * Prototypes are served from a separate origin (PREVIEW_URL) under a signed, expiring path:
 *   /v/<versionId>/<expires>/<signature>/<file path>
 * Relative links inside a prototype keep that prefix, so multi-page wireframes just work.
 * Every response carries a CSP sandbox, so even opened directly the page has an opaque origin
 * and can't read cookies or call the app.
 */
const sign = (secret: string, versionId: string, exp: number) =>
  createHmac("sha256", secret).update(`${versionId}.${exp}`).digest("base64url").slice(0, 32);

export function previewBase(c: Config, versionId: string, now = Date.now()) {
  // Round expiry to the hour so URLs stay stable (and cacheable) for a while.
  const exp = Math.ceil((now + c.PREVIEW_TTL_HOURS * 3600_000) / 3600_000) * 3600;
  return `${c.PREVIEW_URL.replace(/\/$/, "")}/v/${versionId}/${exp}/${sign(c.PREVIEW_SIGNING_SECRET, versionId, exp)}/`;
}

export function verify(c: Config, versionId: string, exp: string, sig: string, now = Date.now()) {
  const e = Number(exp);
  if (!Number.isInteger(e) || e * 1000 < now) return false;
  const want = Buffer.from(sign(c.PREVIEW_SIGNING_SECRET, versionId, e));
  const got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

export function previewApp(c: Config, db: Db, storage: Storage): Express {
  const app = express();
  app.disable("x-powered-by");
  const appOrigin = new URL(c.APP_URL).origin;
  const runtime = reviewRuntime(appOrigin);

  app.get("/healthz", (_req, res) => res.json({ ok: true }));

  app.get("/__vr/runtime.js", (_req, res) => {
    res.type("application/javascript").set("Cache-Control", "public, max-age=300").send(runtime);
  });

  app.get(/^\/v\/([0-9a-f-]{36})\/(\d+)\/([\w-]+)\/(.*)$/, async (req, res, next) => {
    try {
      const [versionId, exp, sig, rawPath] = [req.params[0], req.params[1], req.params[2], req.params[3]];
      if (!verify(c, versionId, exp, sig)) return res.status(403).type("text").send("This preview link has expired. Reopen it from Vibe Review.");
      const v = await db.query("SELECT entry FROM versions WHERE id=$1", [versionId]);
      if (!v.rows[0]) return res.status(404).type("text").send("Not found");
      const p = rawPath === "" ? v.rows[0].entry : cleanPath(decodeURIComponent(rawPath));
      if (!p) return res.status(400).type("text").send("Bad path");
      const f = await db.query("SELECT content_type FROM version_files WHERE version_id=$1 AND path=$2", [versionId, p]);
      if (!f.rows[0]) return res.status(404).type("text").send("This file isn't in the upload: " + p);
      let body = await storage.get(`${versionId}/${p}`);
      if (!body) return res.status(404).type("text").send("Missing file");
      const ct: string = f.rows[0].content_type;
      res.set({
        "Content-Security-Policy": `sandbox allow-scripts allow-forms allow-modals allow-popups; frame-ancestors ${appOrigin}`,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "private, max-age=3600",
      });
      if (ct === "text/html") {
        // Add the review runtime (pins, screen tracking) to every page.
        const tag = `<script src="/__vr/runtime.js" data-screen="${p.replace(/[^\w./-]/g, "")}"></script>`;
        let html = body.toString("utf8");
        html = /<\/body>/i.test(html) ? html.replace(/<\/body>(?![\s\S]*<\/body>)/i, tag + "</body>") : html + tag;
        body = Buffer.from(html);
        res.set("Content-Type", "text/html; charset=utf-8");
      } else res.type(ct);
      res.send(body);
    } catch (e) { next(e); }
  });

  app.use((_req, res) => res.status(404).type("text").send("Not found"));
  return app;
}
