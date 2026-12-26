import express, { type Express } from "express";
import cookieSession from "cookie-session";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Storage } from "./storage.js";
import type { Notifier } from "./notify.js";
import { createMailer, type Mailer } from "./mail.js";
import { authenticate, authRoutes } from "./auth.js";
import { apiRoutes } from "./api.js";

const webDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../web");

export function createApp(c: Config, db: Db, storage: Storage, notifier: Notifier, mailer: Mailer = createMailer(c)): Express {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const secure = c.APP_URL.startsWith("https://");
  const previewOrigin = new URL(c.PREVIEW_URL).origin;

  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": `default-src 'self'; frame-src ${previewOrigin}; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://login.microsoftonline.com`,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
    });
    next();
  });
  app.use(cookieSession({ name: "vr_session", keys: [c.SESSION_SECRET], httpOnly: true, sameSite: "lax", secure, maxAge: 12 * 3600_000 }));
  app.use(authenticate(db));

  // Cookie-authenticated writes must come from our own front end (CSRF guard). CLI tokens are exempt.
  app.use("/api", (req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method) || req.get("authorization")?.startsWith("Bearer ")) return next();
    if (req.get("x-requested-with") !== "vibe-review") return res.status(403).json({ error: "Missing request header." });
    next();
  });

  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  app.use("/auth", authRoutes(c, db, mailer));
  app.use("/api", apiRoutes(c, db, storage, notifier, mailer));
  app.use(express.static(webDir, { index: false, maxAge: "5m" }));
  app.get("/cli/vibe.mjs", (_req, res) => res.type("text/javascript").sendFile(path.join(webDir, "../cli/vibe.mjs")));
  app.get(["/", "/s/*", "/p/*", "/v/*", "/archive", "/settings"], (_req, res) => res.sendFile(path.join(webDir, "index.html")));
  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  return app;
}
