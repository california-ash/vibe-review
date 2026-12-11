import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";
import { createDb, migrate, type Db } from "../src/db.js";
import { LocalStorage, PostgresStorage } from "../src/storage.js";
import { createApp } from "../src/app.js";
import { previewApp } from "../src/preview.js";
import { createNotifier, type FeedbackEvent } from "../src/notify.js";

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5433/vibe_test";
let db: Db, app: any, preview: any;
const sent: FeedbackEvent[] = [];
const H = { "x-requested-with": "vibe-review" };

async function signIn(name: string, role: string, email = "") {
  const agent = request.agent(app);
  await agent.post("/auth/dev").type("form").send({ name, role, email, next: "/" }).expect(302);
  return agent;
}

beforeAll(async () => {
  db = createDb(DB_URL);
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await migrate(db);
  const c = loadConfig({ DEV_AUTH: "true", DATABASE_URL: DB_URL, APP_URL: "http://app.test", PREVIEW_URL: "http://preview.test" } as any);
  // Run the whole flow against database file storage (Render) or local disk.
  const storage = process.env.TEST_STORAGE === "local" ? new LocalStorage(await mkdtemp(path.join(tmpdir(), "vr-"))) : new PostgresStorage(db);
  app = createApp(c, db, storage, { send: async (e) => { sent.push(e); return e.kind === "changes" ? { externalUrl: "https://linear.app/x/issue/ABC-1" } : {}; } });
  preview = previewApp(c, db, storage);
});
afterAll(async () => { await db.end(); });

describe("designer flow", () => {
  let designer: any, reviewer: any, projectSlug = "", v1: any;

  it("blocks the API until signed in", async () => {
    await request(app).get("/api/projects").expect(401);
  });

  it("creates a project and uploads a multi-screen folder", async () => {
    designer = await signIn("Dana", "designer");
    const p = await designer.post("/api/projects").set(H).send({ name: "Checkout redesign", description: "One page" }).expect(201);
    projectSlug = p.body.slug;
    expect(projectSlug).toBe("checkout-redesign");
    const res = await designer.post(`/api/projects/${projectSlug}/versions`).set(H)
      .field("what", "Merged steps").field("why", "Fewer clicks").field("source", "Kiro")
      .attach("files", Buffer.from('<html><head><link rel="stylesheet" href="css/app.css"></head><body><a href="done.html">Pay</a></body></html>'), { filepath: "proto/index.html" })
      .attach("files", Buffer.from("<html><body>Done</body></html>"), { filepath: "proto/done.html" })
      .attach("files", Buffer.from("body{color:red}"), { filepath: "proto/css/app.css" })
      .attach("files", Buffer.from("# Use DS tokens"), { filepath: "proto/.kiro/steering/ds.md" })
      .attach("files", Buffer.from("junk"), { filepath: "proto/node_modules/x/index.js" })
      .expect(201);
    v1 = res.body;
    expect(v1.number).toBe(1);
    expect(v1.entry).toBe("index.html");
    expect(v1.screens).toEqual(["done.html", "index.html"]);
    expect(v1.steering).toEqual([".kiro/steering/ds.md"]);
    expect(v1.skipped).toContain("node_modules/x/index.js");
    expect(sent.at(-1)?.kind).toBe("version");
  });

  it("serves the preview from the sandbox origin with the review runtime", async () => {
    const v = (await designer.get(`/api/versions/${v1.id}`).expect(200)).body;
    expect(v.steering[0].content).toBe("# Use DS tokens");
    const base = new URL(v.preview_base).pathname;
    const html = await request(preview).get(base).expect(200);
    expect(html.headers["content-security-policy"]).toMatch(/^sandbox allow-scripts/);
    expect(html.headers["content-security-policy"]).toContain("frame-ancestors http://app.test");
    expect(html.text).toContain('<script src="/__vr/runtime.js" data-screen="index.html"></script></body>');
    const css = await request(preview).get(base + "css/app.css").expect(200);
    expect(css.headers["content-type"]).toMatch(/text\/css/);
    await request(preview).get(base + "node_modules/x/index.js").expect(404);
    await request(preview).get(base.replace(/\/[\w-]+\/$/, "/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/")).expect(403);
    await request(preview).get(base + "..%2F..%2Fetc%2Fpasswd").expect(400);
    const rt = await request(preview).get("/__vr/runtime.js").expect(200);
    expect(rt.text).toContain('"http://app.test"');
  });

  it("rejects cookie writes without the app header (CSRF guard)", async () => {
    await designer.post("/api/projects").send({ name: "Nope" }).expect(403);
  });

  it("keeps reviewers out of designer actions and drafts", async () => {
    reviewer = await signIn("Lee", "reviewer");
    await reviewer.post("/api/projects").set(H).send({ name: "x" }).expect(403);
    const draft = await designer.post(`/api/projects/${projectSlug}/versions`).set(H)
      .field("what", "WIP").field("status", "draft").attach("files", Buffer.from("<p>wip</p>"), { filepath: "index.html" }).expect(201);
    expect(draft.body.number).toBe(2);
    await reviewer.get(`/api/versions/${draft.body.id}`).expect(404);
    const proj = (await reviewer.get(`/api/projects/${projectSlug}`).expect(200)).body;
    expect(proj.versions.map((x: any) => x.number)).toEqual([1]);
  });

  it("lets reviewers pin, reply, resolve and request changes", async () => {
    const pin1 = (await reviewer.post(`/api/versions/${v1.id}/comments`).set(H).send({ body: "Move this up", screen: "index.html", x: 33.3, y: 410 }).expect(201)).body;
    const pin2 = (await reviewer.post(`/api/versions/${v1.id}/comments`).set(H).send({ body: "Add address", kind: "changes", screen: "done.html", x: 50, y: 200 }).expect(201)).body;
    expect([pin1.pin_number, pin2.pin_number]).toEqual([1, 2]);
    await reviewer.post(`/api/versions/${v1.id}/comments`).set(H).send({ body: "x", screen: "nope.html", x: 1, y: 1 }).expect(400);
    await reviewer.post(`/api/versions/${v1.id}/comments`).set(H).send({ body: "x", x: 1, y: 1 }).expect(400);
    const reply = (await designer.post(`/api/versions/${v1.id}/comments`).set(H).send({ body: "Will do", parent_id: pin1.id }).expect(201)).body;
    expect(reply.pin_number).toBeNull();
    await designer.post(`/api/versions/${v1.id}/comments`).set(H).send({ body: "nested", parent_id: reply.id }).expect(400);
    await reviewer.patch(`/api/comments/${pin1.id}`).set(H).send({ resolved: true }).expect(200);
    await reviewer.post(`/api/versions/${v1.id}/comments`).set(H).send({ kind: "approve" }).expect(201);
    await new Promise((r) => setTimeout(r, 50));
    const list = (await reviewer.get(`/api/versions/${v1.id}/comments`).expect(200)).body;
    expect(list.find((c: any) => c.id === pin1.id).resolved_at).toBeTruthy();
    expect(list.find((c: any) => c.id === pin2.id).external_url).toBe("https://linear.app/x/issue/ABC-1");
    await reviewer.delete(`/api/comments/${reply.id}`).set(H).expect(403);
    await designer.delete(`/api/comments/${reply.id}`).set(H).expect(200);
  });

  it("lets designers push from the CLI with a token, without a session", async () => {
    const t = (await designer.post("/api/tokens").set(H).send({ name: "laptop" }).expect(201)).body;
    expect(t.token).toMatch(/^vr_/);
    const res = await request(app).post(`/api/projects/${projectSlug}/versions`).set("authorization", "Bearer " + t.token)
      .field("what", "From CLI").attach("files", Buffer.from("<html></html>"), { filepath: "dist/index.html" }).expect(201);
    expect(res.body.number).toBe(3);
    await request(app).get("/api/me").set("authorization", "Bearer vr_wrong").expect(401);
  });

  it("organises projects into spaces", async () => {
    const sp = (await designer.post("/api/spaces").set(H).send({ name: "Commerce team", description: "Checkout", color: "#2f7a4a" }).expect(201)).body;
    await designer.post("/api/spaces").set(H).send({ name: "Bad", color: "red" }).expect(400);
    await reviewer.post("/api/spaces").set(H).send({ name: "Nope" }).expect(403);
    await designer.patch(`/api/projects/${projectSlug}`).set(H).send({ space_id: sp.id }).expect(200);
    const spaces = (await reviewer.get("/api/spaces").expect(200)).body;
    expect(spaces.find((x: any) => x.id === sp.id).project_count).toBe(1);
    const projects = (await reviewer.get("/api/projects").expect(200)).body;
    const p = projects.find((x: any) => x.slug === projectSlug);
    expect(p.space_id).toBe(sp.id);
    expect(p.thumb_url).toMatch(/^http:\/\/preview\.test\/v\/.+\/index\.html$/);
    await designer.delete(`/api/spaces/${sp.id}`).set(H).expect(409);
    await designer.patch(`/api/projects/${projectSlug}`).set(H).send({ space_id: null }).expect(200);
    await designer.delete(`/api/spaces/${sp.slug}`).set(H).expect(200);
  });

  it("explains a missing HTML file", async () => {
    const r = await designer.post(`/api/projects/${projectSlug}/versions`).set(H).field("what", "x").attach("files", Buffer.from("a{}"), { filepath: "a.css" }).expect(400);
    expect(r.body.error).toMatch(/No HTML file/);
  });
});

describe("collaborators", () => {
  const up = (agent: any, slug: string, what: string, status = "review") => agent.post(`/api/projects/${slug}/versions`).set(H)
    .field("what", what).field("status", status).attach("files", Buffer.from("<p>hi</p>"), { filepath: "index.html" });

  it("lets the owner invite designers, including ones who haven't signed in yet", async () => {
    const owner = await signIn("Olive", "designer", "olive@acme.test");
    const sam = await signIn("Sam", "designer", "sam@acme.test");
    const slug = (await owner.post("/api/projects").set(H).send({ name: "Onboarding" }).expect(201)).body.slug;
    await up(owner, slug, "v1").expect(201);

    // Another designer can look and comment, but not push, until invited.
    await up(sam, slug, "nope").expect(403);
    expect((await sam.get(`/api/projects/${slug}`).expect(200)).body.can_edit).toBe(false);
    await sam.post(`/api/projects/${slug}/members`).set(H).send({ email: "x@acme.test" }).expect(403);

    const inv = (await owner.post(`/api/projects/${slug}/members`).set(H).send({ email: "SAM@acme.test" }).expect(201)).body;
    expect(inv).toMatchObject({ name: "Sam", pending: false, link: `http://app.test/p/${slug}` });
    expect(sent.at(-1)).toMatchObject({ kind: "invite", author: "Olive" });
    await owner.post(`/api/projects/${slug}/members`).set(H).send({ email: "sam@acme.test" }).expect(409);
    await owner.post(`/api/projects/${slug}/members`).set(H).send({ email: "olive@acme.test" }).expect(409);
    await owner.post(`/api/projects/${slug}/members`).set(H).send({ email: "not an email" }).expect(400);
    expect((await up(sam, slug, "Sam's pass").expect(201)).body.number).toBe(2);
    expect((await sam.get("/api/projects").expect(200)).body.find((p: any) => p.slug === slug).can_edit).toBe(true);

    // Invite by email before first sign-in: claimed when they sign in.
    await owner.post(`/api/projects/${slug}/members`).set(H).send({ email: "ria@acme.test" }).expect(201);
    let m = (await owner.get(`/api/projects/${slug}/members`).expect(200)).body;
    expect(m.owner.name).toBe("Olive");
    expect(m.members.map((x: any) => [x.name, x.pending])).toEqual([["Sam", false], ["ria@acme.test", true]]);
    const ria = await signIn("Ria", "reviewer", "ria@acme.test");
    // A reviewer who is invited can push, and sees the project's drafts.
    const d = (await up(ria, slug, "Ria's draft", "draft").expect(201)).body;
    await ria.get(`/api/versions/${d.id}`).expect(200);
    m = (await owner.get(`/api/projects/${slug}/members`).expect(200)).body;
    expect(m.members.find((x: any) => x.name === "Ria").pending).toBe(false);

    // Members can leave; only editors can remove others.
    const lee = await signIn("Lee", "reviewer");
    const samRow = m.members.find((x: any) => x.name === "Sam");
    await lee.delete(`/api/projects/${slug}/members/${samRow.id}`).set(H).expect(403);
    await sam.delete(`/api/projects/${slug}/members/${samRow.id}`).set(H).expect(200);
    await up(sam, slug, "gone").expect(403);
  });
});

describe("integrations", () => {
  it("creates a Linear issue for change requests and posts to Teams", async () => {
    const calls: { url: string; body: any }[] = [];
    const fake = (async (url: any, init: any) => { calls.push({ url: String(url), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ data: { issueCreate: { issue: { url: "https://linear.app/t/issue/X-9" } } } })); }) as typeof fetch;
    const c = loadConfig({ DEV_AUTH: "true", LINEAR_API_KEY: "k", TEAMS_WEBHOOK_URL: "https://example.webhook.office.com/x" } as any);
    const n = createNotifier(c, fake);
    const r = await n.send({ kind: "changes", project: { name: "Checkout", linear_team_id: "team-1" }, versionNumber: 2, author: "Lee", text: "Add address", screen: "done.html", link: "https://app/v/1" });
    expect(r.externalUrl).toBe("https://linear.app/t/issue/X-9");
    expect(calls.map((x) => new URL(x.url).host).sort()).toEqual(["api.linear.app", "example.webhook.office.com"]);
    expect(calls.find((x) => x.url.includes("linear"))!.body.variables.input.teamId).toBe("team-1");
  });
});
