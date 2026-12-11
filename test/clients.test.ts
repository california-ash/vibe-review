import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { loadConfig } from "../src/config.js";
import { createDb, migrate, type Db } from "../src/db.js";
import { PostgresStorage } from "../src/storage.js";
import { createApp } from "../src/app.js";
import { createMailer, type Mail } from "../src/mail.js";

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5433/vibe_test";
const H = { "x-requested-with": "vibe-review" };
let db: Db, app: any;
const mail: Mail[] = [];
const linkIn = (m: Mail) => new URL(m.button!.url);

async function devSignIn(name: string, role: string, email = "") {
  const agent = request.agent(app);
  await agent.post("/auth/dev").type("form").send({ name, role, email, next: "/" }).expect(302);
  return agent;
}
/** Signs in the way a client would: ask for a link, open it, press Continue. */
async function emailSignIn(email: string, name?: string) {
  const agent = request.agent(app);
  const before = mail.length;
  await agent.post("/auth/email").type("form").send({ email, next: "/s/acme" }).expect(200);
  await new Promise((r) => setTimeout(r, 50)); // the email is sent after the page is answered
  const m = mail.slice(before).find((x) => x.to === email);
  if (!m) return { agent, mailed: false as const };
  const url = linkIn(m);
  const t = url.searchParams.get("t")!;
  const page = await agent.get(url.pathname + url.search).expect(200);
  const res = await agent.post("/auth/email/verify").type("form").send({ t, ...(name ? { name } : {}) });
  return { agent, mailed: true as const, t, page: page.text, res };
}

beforeAll(async () => {
  const setup = createDb(DB_URL);
  await setup.query("DROP SCHEMA IF EXISTS clients_test CASCADE; CREATE SCHEMA clients_test;");
  await setup.end();
  db = createDb(DB_URL + (DB_URL.includes("?") ? "&" : "?") + "options=-c%20search_path%3Dclients_test");
  await migrate(db);
  const c = loadConfig({ DEV_AUTH: "true", WORKSPACE_MODE: "freelancer", EMAIL_SIGNIN: "true", APP_URL: "http://app.test", PREVIEW_URL: "http://preview.test" } as any);
  app = createApp(c, db, new PostgresStorage(db), { send: async () => ({}) }, { enabled: true, send: async (m) => { mail.push(m); } });
});
afterAll(async () => { await db.end(); });

describe("freelancer mode: client spaces", () => {
  let ash: any, acme: any, globex: any, acmeProj: any, globexProj: any, globexVersion: any, client: any;

  it("lets the studio set up a space per client", async () => {
    ash = await devSignIn("Ash", "admin", "ash@studio.com");
    acme = (await ash.post("/api/spaces").set(H).send({ name: "Acme" }).expect(201)).body;
    globex = (await ash.post("/api/spaces").set(H).send({ name: "Globex" }).expect(201)).body;
    acmeProj = (await ash.post("/api/projects").set(H).send({ name: "Acme onboarding", space_id: acme.id }).expect(201)).body;
    globexProj = (await ash.post("/api/projects").set(H).send({ name: "Globex pricing", space_id: globex.id }).expect(201)).body;
    for (const p of [acmeProj, globexProj]) {
      const v = await ash.post(`/api/projects/${p.slug}/versions`).set(H).field("what", "First pass")
        .attach("files", Buffer.from("<html><body>Hi</body></html>"), { filepath: "index.html" }).expect(201);
      if (p === globexProj) globexVersion = v.body;
    }
    const me = await ash.get("/api/me").expect(200);
    expect(me.body.mode).toBe("freelancer");
  });

  it("invites a client to their space by email", async () => {
    const r = await ash.post(`/api/spaces/${acme.id}/members`).set(H).send({ email: "Lead@Acme.com" }).expect(201);
    expect(r.body).toMatchObject({ email: "lead@acme.com", pending: true, emailed: true });
    const m = mail.at(-1)!;
    expect(m.to).toBe("lead@acme.com");
    expect(m.subject).toContain("Acme");
    expect(m.button!.url).toBe("http://app.test/s/acme");
    await ash.post(`/api/spaces/${acme.id}/members`).set(H).send({ email: "lead@acme.com" }).expect(409);
  });

  it("shows a sign-in page with an email option", async () => {
    const r = await request(app).get("/auth/login?next=/s/acme").expect(200);
    expect(r.text).toContain("Email me a sign-in link");
    expect(r.text).toContain('value="/s/acme"');
  });

  it("signs the client in with a one-time email link", async () => {
    const s = await emailSignIn("lead@acme.com", "Lee Acme");
    expect(s.mailed).toBe(true);
    if (!s.mailed) return;
    expect(s.page).toContain("Your name");
    expect(s.res!.status).toBe(302);
    expect(s.res!.headers.location).toBe("/s/acme");
    client = s.agent;
    const me = (await client.get("/api/me").expect(200)).body;
    expect(me).toMatchObject({ name: "Lee Acme", email: "lead@acme.com", role: "reviewer" });
    // The link works once.
    await request(app).post("/auth/email/verify").type("form").send({ t: s.t }).expect(410);
    await request(app).get("/auth/email/verify?t=" + s.t).expect(410);
  });

  it("shows a client only their own space", async () => {
    const spaces = (await client.get("/api/spaces").expect(200)).body;
    expect(spaces.map((s: any) => s.name)).toEqual(["Acme"]);
    const projects = (await client.get("/api/projects").expect(200)).body;
    expect(projects.map((p: any) => p.name)).toEqual(["Acme onboarding"]);
    await client.get(`/api/projects/${acmeProj.slug}`).expect(200);
    await client.get(`/api/projects/${globexProj.slug}`).expect(404);
    await client.get(`/api/versions/${globexVersion.id}`).expect(404);
    await client.get(`/api/versions/${globexVersion.id}/comments`).expect(404);
    await client.post(`/api/versions/${globexVersion.id}/comments`).set(H).send({ body: "peek" }).expect(404);
    await client.get(`/api/spaces/${globex.id}/members`).expect(404);
  });

  it("lets the studio see everything and comment anywhere", async () => {
    const projects = (await ash.get("/api/projects").expect(200)).body;
    expect(projects.map((p: any) => p.name).sort()).toEqual(["Acme onboarding", "Globex pricing"]);
    const c = await ash.post(`/api/versions/${globexVersion.id}/comments`).set(H).send({ body: "note" }).expect(201);
    // A client can't touch a comment in a space they aren't in.
    await client.patch(`/api/comments/${c.body.id}`).set(H).send({ resolved: true }).expect(404);
    const dana = await devSignIn("Dana", "designer");
    expect((await dana.get("/api/spaces").expect(200)).body).toHaveLength(2);
  });

  it("doesn't let clients invite people or see unshared projects", async () => {
    await client.post(`/api/spaces/${acme.id}/members`).set(H).send({ email: "friend@acme.com" }).expect(403);
    const loose = (await ash.post("/api/projects").set(H).send({ name: "Studio idea" }).expect(201)).body;
    await ash.post(`/api/projects/${loose.slug}/versions`).set(H).field("what", "x")
      .attach("files", Buffer.from("<html></html>"), { filepath: "index.html" }).expect(201);
    await client.get(`/api/projects/${loose.slug}`).expect(404);
  });

  it("sends no link to people who weren't invited, with the same answer", async () => {
    const r = await request(app).post("/auth/email").type("form").send({ email: "stranger@gmail.com" }).expect(200);
    expect(r.text).toContain("Check your email");
    await new Promise((res) => setTimeout(res, 50));
    expect(mail.some((m) => m.to === "stranger@gmail.com")).toBe(false);
  });

  it("stops access when the client is removed", async () => {
    const m = (await ash.get(`/api/spaces/${acme.id}/members`).expect(200)).body.members[0];
    expect(m).toMatchObject({ name: "Lee Acme", pending: false });
    await ash.delete(`/api/spaces/${acme.id}/members/${m.id}`).set(H).expect(200);
    expect((await client.get("/api/projects").expect(200)).body).toEqual([]);
    expect((await client.get("/api/spaces").expect(200)).body).toEqual([]);
    const again = await emailSignIn("lead@acme.com");
    expect(again.mailed).toBe(false);
  });
});

describe("email sign-in settings", () => {
  const base = { APP_URL: "https://review.example.com", PREVIEW_URL: "https://preview.example.com", ADMIN_EMAILS: "ash@example.com" };
  it("needs an email service outside development", () => {
    expect(() => loadConfig({ ...base, AUTH_PROVIDER: "email" } as any)).toThrow(/RESEND_API_KEY/);
    const c = loadConfig({ ...base, AUTH_PROVIDER: "email", RESEND_API_KEY: "re_x", EMAIL_FROM: "Ash <hi@studio.com>" } as any);
    expect(c.emailSignin).toBe(true);
    expect(c.WORKSPACE_MODE).toBe("company");
  });
  it("keeps running with Google when the email service isn't set up yet", () => {
    const c = loadConfig({ ...base, AUTH_PROVIDER: "google", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "s", EMAIL_SIGNIN: "true" } as any);
    expect(c.emailSignin).toBe(false);
  });
  it("sends through Resend", async () => {
    const calls: any[] = [];
    const c = loadConfig({ ...base, AUTH_PROVIDER: "email", RESEND_API_KEY: "re_x", EMAIL_FROM: "Ash <hi@studio.com>" } as any);
    const m = createMailer(c, (async (url: string, init: any) => { calls.push({ url, init }); return new Response("{}", { status: 200 }); }) as any);
    await m.send({ to: "a@b.com", subject: "Hi", text: "Hello <there>", button: { label: "Open", url: "https://review.example.com/s/x" } });
    expect(calls[0].url).toBe("https://api.resend.com/emails");
    expect(calls[0].init.headers.authorization).toBe("Bearer re_x");
    const body = JSON.parse(calls[0].init.body);
    expect(body).toMatchObject({ from: "Ash <hi@studio.com>", to: ["a@b.com"], subject: "Hi" });
    expect(body.html).toContain("Hello &#60;there&#62;");
    expect(body.text).toContain("https://review.example.com/s/x");
  });
});
