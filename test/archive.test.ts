import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { loadConfig } from "../src/config.js";
import { createDb, migrate, type Db } from "../src/db.js";
import { PostgresStorage } from "../src/storage.js";
import { createApp } from "../src/app.js";

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5433/vibe_test";
const H = { "x-requested-with": "vibe-review" };
let db: Db, app: any, admin: any, dana: any, sam: any, client: any;

async function signIn(name: string, role: string, email = "") {
  const agent = request.agent(app);
  await agent.post("/auth/dev").type("form").send({ name, role, email, next: "/" }).expect(302);
  return agent;
}
const space = async (who: any, name: string) => (await who.post("/api/spaces").set(H).send({ name }).expect(201)).body;
async function project(who: any, name: string, space_id: string | null = null) {
  const p = (await who.post("/api/projects").set(H).send({ name, space_id }).expect(201)).body;
  const v = (await upload(who, p.slug).expect(201)).body;
  return { ...p, v };
}
const upload = (who: any, slug: string) => who.post(`/api/projects/${slug}/versions`).set(H).field("what", "x").attach("files", Buffer.from("<p>hi</p>"), { filepath: "index.html" });
const names = async (who: any, path: string) => (await who.get("/api" + path).expect(200)).body.map((x: any) => x.name);
const files = async (versionId: string) => (await db.query("SELECT 1 FROM stored_files WHERE key LIKE $1", [versionId + "/%"])).rowCount;

beforeAll(async () => {
  const setup = createDb(DB_URL);
  await setup.query("DROP SCHEMA IF EXISTS archive_test CASCADE; CREATE SCHEMA archive_test;");
  await setup.end();
  db = createDb(DB_URL + (DB_URL.includes("?") ? "&" : "?") + "options=-c%20search_path%3Darchive_test");
  await migrate(db);
  const c = loadConfig({ DEV_AUTH: "true", WORKSPACE_MODE: "freelancer", APP_URL: "http://app.test", PREVIEW_URL: "http://preview.test" } as any);
  app = createApp(c, db, new PostgresStorage(db), { send: async () => ({}) }, { enabled: false, send: async () => {} });
  admin = await signIn("Ash", "admin", "ash@studio.test");
  dana = await signIn("Dana", "designer", "dana@studio.test");
  sam = await signIn("Sam", "designer", "sam@studio.test");
  client = await signIn("Lee", "reviewer", "lee@acme.test");
});
afterAll(async () => { await db.end(); });

describe("archiving", () => {
  it("hides a project from lists, keeps it readable by link, and restores it", async () => {
    const sp = await space(dana, "Acme");
    await dana.post(`/api/spaces/${sp.id}/members`).set(H).send({ email: "lee@acme.test" }).expect(201);
    const p = await project(dana, "Acme checkout", sp.id);
    const cm = (await client.post(`/api/versions/${p.v.id}/comments`).set(H).send({ body: "Nice" }).expect(201)).body;

    await sam.post(`/api/projects/${p.slug}/archive`).set(H).expect(403);
    await client.post(`/api/projects/${p.slug}/archive`).set(H).expect(403);
    await dana.post(`/api/projects/${p.slug}/archive`).set(H).expect(200);

    expect(await names(dana, "/projects")).not.toContain("Acme checkout");
    expect(await names(dana, "/projects?include=archived")).toContain("Acme checkout");
    expect(await names(client, "/projects?include=archived")).toEqual([]);
    expect((await client.get("/api/spaces").expect(200)).body[0]).toMatchObject({ name: "Acme", project_count: 0, total_projects: null, can_delete: false });

    // Shared links still open, read-only.
    expect((await client.get(`/api/projects/${p.slug}`).expect(200)).body).toMatchObject({ archived: true, can_edit: false, can_delete: false });
    await client.get(`/api/versions/${p.v.id}`).expect(200);
    await client.post(`/api/versions/${p.v.id}/comments`).set(H).send({ body: "late" }).expect(409);
    await dana.patch(`/api/comments/${cm.id}`).set(H).send({ resolved: true }).expect(409);
    await dana.delete(`/api/comments/${cm.id}`).set(H).expect(409);
    await dana.patch(`/api/versions/${p.v.id}`).set(H).send({ status: "approved" }).expect(409);
    await dana.post(`/api/projects/${p.slug}/members`).set(H).send({ email: "x@y.test" }).expect(409);
    expect((await upload(dana, p.slug).expect(409)).body.error).toMatch(/archived/);

    const back = (await dana.post(`/api/projects/${p.slug}/restore`).set(H).expect(200)).body;
    expect(back).toMatchObject({ space_id: sp.id, moved_to_unsorted: false });
    expect(await names(client, "/projects")).toEqual(["Acme checkout"]);
    await upload(dana, p.slug).expect(201);
  });

  it("archives a space with its projects and restores it as it was", async () => {
    const sp = await space(dana, "Globex");
    const a = await project(dana, "Globex live", sp.id), b = await project(dana, "Globex old", sp.id);
    await dana.post(`/api/projects/${b.slug}/archive`).set(H).expect(200);
    await client.post(`/api/spaces/${sp.id}/archive`).set(H).expect(403);
    await dana.post(`/api/spaces/${sp.slug}/archive`).set(H).expect(200);

    expect(await names(dana, "/spaces")).not.toContain("Globex");
    expect(await names(dana, "/spaces?include=archived")).toContain("Globex");
    expect(await names(client, "/spaces?include=archived")).not.toContain("Globex");
    expect(await names(dana, "/projects")).not.toContain("Globex live");
    await upload(dana, a.slug).expect(409);
    await dana.post("/api/projects").set(H).send({ name: "Late", space_id: sp.id }).expect(409);
    await dana.post(`/api/spaces/${sp.id}/members`).set(H).send({ email: "x@y.test" }).expect(409);

    await dana.post(`/api/spaces/${sp.id}/restore`).set(H).expect(200);
    const now = await names(dana, "/projects");
    expect(now).toContain("Globex live");
    expect(now).not.toContain("Globex old"); // archived on its own, so it stays archived
  });

  it("brings a project back to Unsorted when its space is still archived", async () => {
    const sp = await space(dana, "Initech");
    const p = await project(dana, "Initech one", sp.id);
    await dana.post(`/api/projects/${p.slug}/archive`).set(H).expect(200);
    await dana.post(`/api/spaces/${sp.id}/archive`).set(H).expect(200);
    expect((await dana.post(`/api/projects/${p.slug}/restore`).set(H).expect(200)).body).toMatchObject({ space_id: null, moved_to_unsorted: true });
    expect(await names(dana, "/projects")).toContain("Initech one");
  });
});

describe("deleting", () => {
  it("removes a project with its versions, feedback and files", async () => {
    const p = await project(dana, "Throwaway"), other = await project(dana, "Keeper");
    await dana.post(`/api/versions/${p.v.id}/comments`).set(H).send({ body: "hm" }).expect(201);
    // Collaborators can archive but not delete.
    await dana.post(`/api/projects/${p.slug}/members`).set(H).send({ email: "sam@studio.test" }).expect(201);
    await sam.delete(`/api/projects/${p.slug}`).set(H).expect(403);
    expect(await files(p.v.id)).toBe(1);
    await dana.delete(`/api/projects/${p.slug}`).set(H).expect(200);
    await dana.get(`/api/projects/${p.slug}`).expect(404);
    await dana.get(`/api/versions/${p.v.id}`).expect(404);
    expect(await files(p.v.id)).toBe(0);
    expect((await db.query("SELECT 1 FROM comments WHERE version_id=$1", [p.v.id])).rowCount).toBe(0);
    expect(await files(other.v.id)).toBe(1);
  });

  it("asks what to do with a space's projects, and can keep them", async () => {
    const sp = await space(dana, "Umbrella"), p = await project(dana, "Umbrella one", sp.id);
    await dana.delete(`/api/spaces/${sp.id}`).set(H).expect(409);
    await dana.delete(`/api/spaces/${sp.id}?projects=oops`).set(H).expect(400);
    await sam.delete(`/api/spaces/${sp.id}?projects=keep`).set(H).expect(403);
    await dana.delete(`/api/spaces/${sp.id}?projects=keep`).set(H).expect(200);
    expect((await dana.get(`/api/projects/${p.slug}`).expect(200)).body).toMatchObject({ space_id: null, archived: false });
  });

  it("keeps projects archived when their archived space is deleted", async () => {
    const sp = await space(dana, "Hooli"), p = await project(dana, "Hooli one", sp.id);
    await dana.post(`/api/spaces/${sp.id}/archive`).set(H).expect(200);
    await dana.delete(`/api/spaces/${sp.id}?projects=keep`).set(H).expect(200);
    expect((await dana.get(`/api/projects/${p.slug}`).expect(200)).body).toMatchObject({ space_id: null, archived: true });
  });

  it("deletes a space with its projects only if they're all yours to delete", async () => {
    const sp = await space(dana, "Stark"), mine = await project(dana, "Stark one", sp.id), theirs = await project(sam, "Stark two", sp.id);
    await dana.delete(`/api/spaces/${sp.id}?projects=delete`).set(H).expect(403);
    expect(await files(mine.v.id)).toBe(1); // nothing was deleted
    await dana.get(`/api/projects/${mine.slug}`).expect(200);
    expect((await admin.delete(`/api/spaces/${sp.id}?projects=delete`).set(H).expect(200)).body.deleted_projects).toBe(2);
    await dana.get(`/api/projects/${mine.slug}`).expect(404);
    await sam.get(`/api/projects/${theirs.slug}`).expect(404);
    expect(await files(mine.v.id)).toBe(0);
  });
});
