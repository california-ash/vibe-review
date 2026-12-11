import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, NextFunction, Router } from "express";
import express from "express";
import { Issuer, generators, type Client } from "openid-client";
import type { Config } from "./config.js";
import type { Db } from "./db.js";

export type Role = "reviewer" | "designer" | "admin";
export interface User { id: string; name: string; email: string | null; role: Role }
declare global { namespace Express { interface Request { user?: User } } }

const RANK: Record<Role, number> = { reviewer: 0, designer: 1, admin: 2 };
export const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

const inList = (list: string[], email: string | null) => !!email && list.some((e) => e.toLowerCase() === email.toLowerCase());

export function roleFor(c: Config, groups: string[], email: string | null): Role {
  if (groups.some((g) => c.ADMIN_GROUP_IDS.includes(g)) || inList(c.ADMIN_EMAILS, email)) return "admin";
  if (groups.some((g) => c.DESIGNER_GROUP_IDS.includes(g)) || inList(c.DESIGNER_EMAILS, email)) return "designer";
  return "reviewer";
}

/** Google sign-in has no company directory, so only listed people (or people invited to a project) get in. */
export async function emailAllowed(c: Config, db: Db, email: string): Promise<boolean> {
  const e = email.toLowerCase();
  if (inList(c.ALLOWED_EMAILS, e) || inList(c.DESIGNER_EMAILS, e) || inList(c.ADMIN_EMAILS, e)) return true;
  if (c.ALLOWED_EMAIL_DOMAINS.some((d) => e.endsWith("@" + d.toLowerCase().replace(/^@/, "")))) return true;
  const r = await db.query(
    `SELECT 1 FROM project_members m LEFT JOIN users u ON u.id=m.user_id WHERE m.email=$1 OR lower(u.email)=$1 LIMIT 1`, [e]);
  return !!r.rowCount;
}

async function upsertUser(db: Db, subject: string, name: string, email: string | null, role: Role): Promise<User> {
  const r = await db.query(
    `INSERT INTO users(subject, name, email, role) VALUES ($1,$2,$3,$4)
     ON CONFLICT (subject) DO UPDATE SET name=EXCLUDED.name, email=EXCLUDED.email, role=EXCLUDED.role, last_seen_at=now()
     RETURNING id, name, email, role`,
    [subject, name, email, role],
  );
  const u: User = r.rows[0];
  if (email) {
    // Claim project invites that were sent to this address before the person first signed in.
    const e = email.toLowerCase();
    await db.query(
      `UPDATE project_members m SET user_id=$1, email=NULL WHERE m.email=$2
         AND NOT EXISTS (SELECT 1 FROM project_members x WHERE x.project_id=m.project_id AND x.user_id=$1)`, [u.id, e]);
    await db.query("DELETE FROM project_members WHERE email=$1", [e]);
  }
  return u;
}

/** Loads the user from the session cookie or a CLI bearer token. */
export function authenticate(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const h = req.get("authorization");
      if (h?.startsWith("Bearer vr_")) {
        const r = await db.query(
          `UPDATE api_tokens t SET last_used_at=now() FROM users u
           WHERE t.token_hash=$1 AND u.id=t.user_id RETURNING u.id, u.name, u.email, u.role`,
          [hashToken(h.slice(7))],
        );
        if (r.rows[0]) req.user = r.rows[0];
      } else if (req.session?.uid) {
        const r = await db.query("SELECT id, name, email, role FROM users WHERE id=$1", [req.session.uid]);
        if (r.rows[0]) req.user = r.rows[0];
      }
      next();
    } catch (e) { next(e); }
  };
}

export function requireRole(min: Role) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) return res.status(401).json({ error: "Sign in first." });
    if (RANK[req.user.role] < RANK[min]) return res.status(403).json({ error: min === "designer" ? "Only designers can do this." : "Only admins can do this." });
    next();
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
function notAllowedPage(email: string | null) {
  return `<!doctype html><meta name=viewport content="width=device-width"><title>No access yet</title>
<body style="font:16px system-ui;max-width:460px;margin:80px auto;padding:0 16px;color:#37352f"><h1 style="font-size:22px">You don't have access yet</h1>
<p>${email ? `<b>${esc(email)}</b> isn't on the list for this review space.` : "Your Google account has no verified email."}
Ask the person who shared the link to invite you, then try again.</p><p><a href="/auth/login" style="color:#2f6fde">Try another account</a></p>`;
}

export function newApiToken() { const t = "vr_" + randomBytes(24).toString("base64url"); return { token: t, hash: hashToken(t) }; }

/** /auth routes: Microsoft Entra ID or Google sign-in (OIDC, PKCE), or a dev sign-in when DEV_AUTH=true. */
export function authRoutes(c: Config, db: Db): Router {
  const r = express.Router();
  let client: Promise<Client> | null = null;
  const redirect = new URL("/auth/callback", c.APP_URL).toString();
  const google = c.AUTH_PROVIDER === "google";
  const issuerUrl = google ? "https://accounts.google.com" : `https://login.microsoftonline.com/${c.ENTRA_TENANT_ID}/v2.0`;
  const clientId = google ? c.GOOGLE_CLIENT_ID! : c.ENTRA_CLIENT_ID!;
  const clientSecret = google ? c.GOOGLE_CLIENT_SECRET! : c.ENTRA_CLIENT_SECRET!;
  const getClient = () => (client ??= Issuer.discover(issuerUrl).then(
    (iss) => new iss.Client({ client_id: clientId, client_secret: clientSecret, redirect_uris: [redirect], response_types: ["code"] }),
  ).catch((e) => { client = null; throw e; }));
  const safeNext = (n: unknown) => (typeof n === "string" && n.startsWith("/") && !n.startsWith("//") ? n : "/");

  r.get("/login", async (req, res, next) => {
    try {
      if (c.DEV_AUTH) return res.redirect("/auth/dev?next=" + encodeURIComponent(safeNext(req.query.next)));
      const verifier = generators.codeVerifier(), state = generators.state(), nonce = generators.nonce();
      req.session = { ...req.session, oidc: { verifier, state, nonce, next: safeNext(req.query.next) } };
      res.redirect((await getClient()).authorizationUrl({
        scope: "openid profile email", code_challenge: generators.codeChallenge(verifier), code_challenge_method: "S256", state, nonce,
        ...(google ? { prompt: "select_account" } : {}),
      }));
    } catch (e) { next(e); }
  });

  r.get("/callback", async (req, res, next) => {
    try {
      const o = req.session?.oidc;
      if (!o) return res.redirect("/auth/login");
      const cl = await getClient();
      const tokens = await cl.callback(redirect, cl.callbackParams(req), { code_verifier: o.verifier, state: o.state, nonce: o.nonce });
      const claims = tokens.claims();
      let subject: string, email: string | null, groups: string[] = [];
      if (google) {
        email = typeof claims.email === "string" && claims.email_verified === true ? claims.email.toLowerCase() : null;
        if (!email || !(await emailAllowed(c, db, email))) {
          req.session = null;
          return res.status(403).type("html").send(notAllowedPage(email));
        }
        subject = "google:" + claims.sub;
      } else {
        if (claims.tid !== c.ENTRA_TENANT_ID) return res.status(403).send("This account is not in your company's directory.");
        groups = Array.isArray(claims.groups) ? (claims.groups as string[]) : [];
        email = (claims.email ?? claims.preferred_username ?? null) as string | null;
        subject = String(claims.oid ?? claims.sub);
      }
      const u = await upsertUser(db, subject, String(claims.name ?? email ?? "Someone"), email, roleFor(c, groups, email));
      req.session = { uid: u.id };
      res.redirect(o.next);
    } catch (e) { next(e); }
  });

  if (c.DEV_AUTH) {
    r.get("/dev", (req, res) => {
      const next = safeNext(req.query.next);
      res.type("html").send(`<!doctype html><meta name=viewport content="width=device-width"><title>Dev sign-in</title>
<body style="font:16px system-ui;max-width:420px;margin:60px auto;padding:0 16px"><h1>Dev sign-in</h1><p>DEV_AUTH is on. Never enable it in production.</p>
<form method=post action="/auth/dev"><input type=hidden name=next value="${next.replace(/"/g, "&quot;")}">
<p><label>Name<br><input name=name value="Dana Designer" style="font:inherit;padding:8px;width:100%"></label></p>
<p><label>Email (optional)<br><input name=email type=email placeholder="dana@example.com" style="font:inherit;padding:8px;width:100%"></label></p>
<p><label>Role<br><select name=role style="font:inherit;padding:8px"><option>designer</option><option>reviewer</option><option>admin</option></select></label></p>
<button style="font:inherit;padding:10px 16px">Sign in</button></form>`);
    });
    r.post("/dev", express.urlencoded({ extended: false }), async (req, res, next) => {
      try {
        const role = (["reviewer", "designer", "admin"].includes(req.body.role) ? req.body.role : "reviewer") as Role;
        const name = String(req.body.name || "Dev user").slice(0, 80);
        const email = /^[^\s@]+@[^\s@]+$/.test(String(req.body.email || "")) ? String(req.body.email).slice(0, 200) : null;
        const u = await upsertUser(db, "dev:" + name.toLowerCase(), name, email, role);
        req.session = { uid: u.id };
        res.redirect(safeNext(req.body.next));
      } catch (e) { next(e); }
    });
  }

  r.post("/logout", (req, res) => { req.session = null; res.json({ ok: true }); });
  return r;
}
