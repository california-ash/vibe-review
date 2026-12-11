import { createHash, randomBytes } from "node:crypto";
import type { Request, Response, NextFunction, Router } from "express";
import express from "express";
import { Issuer, generators, type Client } from "openid-client";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Mailer } from "./mail.js";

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

/** Google and email sign-in have no company directory, so only listed people (or people invited to a project or space) get in. */
export async function emailAllowed(c: Config, db: Db, email: string): Promise<boolean> {
  const e = email.toLowerCase();
  if (inList(c.ALLOWED_EMAILS, e) || inList(c.DESIGNER_EMAILS, e) || inList(c.ADMIN_EMAILS, e)) return true;
  if (c.ALLOWED_EMAIL_DOMAINS.some((d) => e.endsWith("@" + d.toLowerCase().replace(/^@/, "")))) return true;
  const r = await db.query(
    `SELECT 1 FROM project_members m LEFT JOIN users u ON u.id=m.user_id WHERE m.email=$1 OR lower(u.email)=$1
     UNION ALL
     SELECT 1 FROM space_members m LEFT JOIN users u ON u.id=m.user_id WHERE m.email=$1 OR lower(u.email)=$1 LIMIT 1`, [e]);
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
  if (email) await claimInvites(db, u.id, email);
  return u;
}

/** Turns project and space invites sent to this address (before the person first signed in) into memberships. */
async function claimInvites(db: Db, uid: string, email: string) {
  const e = email.toLowerCase();
  for (const [table, key] of [["project_members", "project_id"], ["space_members", "space_id"]]) {
    await db.query(
      `UPDATE ${table} m SET user_id=$1, email=NULL WHERE m.email=$2
         AND NOT EXISTS (SELECT 1 FROM ${table} x WHERE x.${key}=m.${key} AND x.user_id=$1)`, [uid, e]);
    await db.query(`DELETE FROM ${table} WHERE email=$1`, [e]);
  }
}

/** "sam.lee@client.com" -> "Sam Lee": a starting name for people who sign in by email. */
export const nameFromEmail = (email: string) =>
  email.split("@")[0].split(/[._-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") || email;

/**
 * Email sign-in: reuse the account that already has this (verified) email, whichever way it signed in before,
 * so a client who used Google last week and an email link today is still one person.
 */
async function signInByEmail(c: Config, db: Db, email: string, name: string | null): Promise<User> {
  const e = email.toLowerCase();
  const found = (await db.query("SELECT id, subject, name FROM users WHERE lower(email)=$1 ORDER BY last_seen_at DESC LIMIT 1", [e])).rows[0];
  if (!found) return upsertUser(db, "email:" + e, name || nameFromEmail(e), e, roleFor(c, [], e));
  // Roles for Google and email accounts come from the email lists; company directory accounts keep their group role.
  const listRole = /^(google|email|dev):/.test(found.subject);
  const r = await db.query(
    `UPDATE users SET last_seen_at=now(), role=CASE WHEN $2 THEN $3 ELSE role END, name=COALESCE($4, name) WHERE id=$1 RETURNING id, name, email, role`,
    [found.id, listRole, roleFor(c, [], e), name]);
  await claimInvites(db, found.id, e);
  return r.rows[0];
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
const GOOGLE_G = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;
const LINK_MINUTES = 15;

/** A small calm page for the sign-in screens (no scripts; the app's CSP allows inline styles). */
function page(c: Config, title: string, body: string) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name=viewport content="width=device-width"><title>${esc(title)} · ${esc(c.APP_NAME)}</title>
<link rel="icon" href="/icon.svg">
<style>
:root{color-scheme:light dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f7f6f3;font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;color:#37352f}
.box{width:min(400px,calc(100vw - 32px));background:#fff;border:1px solid #e9e9e7;border-radius:14px;padding:32px 28px;box-shadow:0 1px 3px rgba(15,15,15,.04)}
.brand{display:flex;gap:10px;align-items:center;font-weight:600;margin-bottom:22px}.brand img{width:26px;height:26px}
h1{font-size:22px;margin:0 0 6px}p{margin:0 0 16px;color:#5f5e5b}
label{display:block;font-size:13px;font-weight:600;margin:0 0 6px;color:#37352f}
input{box-sizing:border-box;width:100%;font:inherit;padding:10px 12px;border:1px solid #dcdbd7;border-radius:8px;background:#fff;color:inherit;margin-bottom:12px}
input:focus{outline:2px solid #2f6fde33;border-color:#2f6fde}
.btn{box-sizing:border-box;display:flex;justify-content:center;align-items:center;gap:10px;width:100%;font:inherit;font-weight:600;padding:11px 14px;border-radius:8px;border:1px solid #dcdbd7;background:#fff;color:#37352f;text-decoration:none;cursor:pointer}
.btn.pri{background:#2f6fde;border-color:#2f6fde;color:#fff}.btn:hover{filter:brightness(.97)}
.or{display:flex;align-items:center;gap:12px;color:#9b9a97;font-size:13px;margin:20px 0}.or:before,.or:after{content:"";flex:1;border-top:1px solid #e9e9e7}
.small{font-size:13px;color:#9b9a97;margin:18px 0 0}a{color:#2f6fde}
@media (prefers-color-scheme:dark){body{background:#191919;color:#e6e6e4}.box{background:#202020;border-color:#2f2f2f}p{color:#a5a5a2}label{color:#e6e6e4}
input{background:#191919;border-color:#3a3a3a}.btn{background:#262626;border-color:#3a3a3a;color:#e6e6e4}.btn.pri{background:#2f6fde;color:#fff}.or:before,.or:after{border-color:#2f2f2f}}
</style><body><main class="box"><div class="brand"><img src="/icon.svg" alt="">${esc(c.APP_NAME)}</div>${body}</main>`;
}

export function newApiToken() { const t = "vr_" + randomBytes(24).toString("base64url"); return { token: t, hash: hashToken(t) }; }

/**
 * /auth routes: Microsoft Entra ID or Google sign-in (OIDC, PKCE), one-time email links (EMAIL_SIGNIN),
 * or a dev sign-in when DEV_AUTH=true.
 */
export function authRoutes(c: Config, db: Db, mailer: Mailer): Router {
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

  const hasOidc = c.AUTH_PROVIDER !== "email";

  // The sign-in screen. With email links on, it offers both; otherwise it goes straight to Google or Microsoft.
  r.get("/login", (req, res) => {
    const nx = safeNext(req.query.next);
    if (!c.emailSignin) return res.redirect((c.DEV_AUTH ? "/auth/dev?next=" : "/auth/sso?next=") + encodeURIComponent(nx));
    const nxq = encodeURIComponent(nx);
    const sso = c.DEV_AUTH ? `<a class="btn" href="/auth/dev?next=${nxq}">Dev sign-in</a>`
      : !hasOidc ? "" : google ? `<a class="btn" href="/auth/sso?next=${nxq}">${GOOGLE_G}Continue with Google</a>`
      : `<a class="btn" href="/auth/sso?next=${nxq}">Continue with Microsoft</a>`;
    res.type("html").send(page(c, "Sign in", `<h1>Sign in</h1><p>To see the prototypes shared with you.</p>
${sso}${sso ? `<div class="or">or</div>` : ""}
<form method="post" action="/auth/email"><input type="hidden" name="next" value="${esc(nx)}">
<label for="em">Email</label><input id="em" name="email" type="email" required maxlength="200" autocomplete="email" placeholder="you@company.com">
<button class="btn pri">Email me a sign-in link</button></form>
<p class="small">No password needed. We'll email you a link that signs you in.</p>`));
  });

  r.get("/sso", async (req, res, next) => {
    try {
      if (c.DEV_AUTH) return res.redirect("/auth/dev?next=" + encodeURIComponent(safeNext(req.query.next)));
      if (!hasOidc) return res.redirect("/auth/login");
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
        // Someone who first signed in by email link and now uses Google keeps the same account.
        await db.query(`UPDATE users SET subject=$1 WHERE subject=$2 AND NOT EXISTS (SELECT 1 FROM users WHERE subject=$1)`, [subject, "email:" + email]);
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

  if (c.emailSignin) {
    const form = express.urlencoded({ extended: false, limit: "4kb" });
    const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const checkInbox = (email: string) => page(c, "Check your email", `<h1>Check your email</h1>
<p>If <b>${esc(email)}</b> has been invited, a sign-in link is on its way. It works once and expires in ${LINK_MINUTES} minutes.</p>
<p>Nothing arrived after a few minutes? Check your spam folder, or ask the person who invited you which email they used.</p>
<a class="btn" href="/auth/login">Back to sign in</a>`);

    r.post("/email", form, async (req, res, next) => {
      try {
        const email = String(req.body.email ?? "").trim().toLowerCase().slice(0, 200);
        if (!EMAIL_RE.test(email)) return res.redirect("/auth/login");
        // Same answer whether or not the email is invited, so the form can't be used to find out who is.
        res.type("html").send(checkInbox(email));
        const recent = await db.query("SELECT count(*)::int AS n FROM login_links WHERE email=$1 AND created_at > now() - interval '15 minutes'", [email]);
        if (recent.rows[0].n >= 5 || !(await emailAllowed(c, db, email))) return;
        const token = randomBytes(32).toString("base64url");
        await db.query("INSERT INTO login_links(token_hash, email, next, expires_at) VALUES ($1,$2,$3, now() + $4 * interval '1 minute')",
          [hashToken(token), email, safeNext(req.body.next), LINK_MINUTES]);
        await mailer.send({
          to: email, subject: `Your sign-in link for ${c.APP_NAME}`,
          text: `Use the button below to sign in to ${c.APP_NAME}. It works once and expires in ${LINK_MINUTES} minutes.\n\nIf you didn't ask for this, you can ignore this email.`,
          button: { label: "Sign in", url: new URL("/auth/email/verify?t=" + token, c.APP_URL).toString() },
        });
      } catch (e) { if (res.headersSent) console.error(e); else next(e); }
    });

    const liveLink = async (token: string) => token
      ? (await db.query("SELECT email, next FROM login_links WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now()", [hashToken(token)])).rows[0] ?? null
      : null;
    const expired = () => page(c, "Link expired", `<h1>This link has expired</h1><p>Sign-in links work once and only for ${LINK_MINUTES} minutes. Ask for a new one.</p><a class="btn pri" href="/auth/login">Get a new link</a>`);

    // Email apps and virus scanners often open links on their own, so the link shows a button and only the click signs in.
    r.get("/email/verify", async (req, res, next) => {
      try {
        const token = String(req.query.t ?? "");
        const l = await liveLink(token);
        if (!l) return res.status(410).type("html").send(expired());
        const known = (await db.query("SELECT 1 FROM users WHERE lower(email)=$1", [l.email])).rowCount;
        res.type("html").send(page(c, "Sign in", `<h1>Sign in</h1><p>Signing in as <b>${esc(l.email)}</b>.</p>
<form method="post" action="/auth/email/verify"><input type="hidden" name="t" value="${esc(token)}">
${known ? "" : `<label for="nm">Your name</label><input id="nm" name="name" maxlength="80" autocomplete="name" value="${esc(nameFromEmail(l.email))}">`}
<button class="btn pri">Continue</button></form>`));
      } catch (e) { next(e); }
    });

    r.post("/email/verify", form, async (req, res, next) => {
      try {
        const token = String(req.body.t ?? "");
        const q = token ? await db.query(
          "UPDATE login_links SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING email, next", [hashToken(token)]) : null;
        const l = q?.rows[0];
        if (!l) return res.status(410).type("html").send(expired());
        if (!(await emailAllowed(c, db, l.email))) { req.session = null; return res.status(403).type("html").send(notAllowedPage(l.email)); }
        const name = String(req.body.name ?? "").trim().slice(0, 80) || null;
        const u = await signInByEmail(c, db, l.email, name);
        req.session = { uid: u.id };
        res.redirect(safeNext(l.next));
      } catch (e) { next(e); }
    });
  }

  r.post("/logout", (req, res) => { req.session = null; res.json({ ok: true }); });
  return r;
}
