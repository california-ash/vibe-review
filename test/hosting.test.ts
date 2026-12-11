import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { loadConfig } from "../src/config.js";
import { createDb, migrate, type Db } from "../src/db.js";
import { PostgresStorage } from "../src/storage.js";
import { emailAllowed, roleFor } from "../src/auth.js";

const DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://postgres@localhost:5433/vibe_test";
const google = {
  AUTH_PROVIDER: "google", GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret",
  APP_URL: "https://review.example.com", PREVIEW_URL: "https://preview.example.com",
  ADMIN_EMAILS: "ash@example.com", DESIGNER_EMAILS: "dana@studio.com",
  ALLOWED_EMAILS: "lead@client-a.com", ALLOWED_EMAIL_DOMAINS: "client-b.com",
  STORAGE_DRIVER: "postgres",
} as any;

describe("Google sign-in config", () => {
  it("needs Google credentials", () => {
    expect(() => loadConfig({ ...google, GOOGLE_CLIENT_SECRET: "" })).toThrow(/GOOGLE_CLIENT_ID/);
  });
  it("needs at least one admin or designer", () => {
    expect(() => loadConfig({ ...google, ADMIN_EMAILS: "", DESIGNER_EMAILS: "" })).toThrow(/ADMIN_EMAILS/);
  });
  it("does not need Entra settings", () => {
    expect(loadConfig(google).AUTH_PROVIDER).toBe("google");
  });
  it("gives roles by email", () => {
    const c = loadConfig(google);
    expect(roleFor(c, [], "Ash@Example.com")).toBe("admin");
    expect(roleFor(c, [], "dana@studio.com")).toBe("designer");
    expect(roleFor(c, [], "lead@client-a.com")).toBe("reviewer");
  });
});

describe("with a database", () => {
  let db: Db;
  beforeAll(async () => {
    // Own schema, so this file can run alongside api.test.ts on the same database.
    const setup = createDb(DB_URL);
    await setup.query("DROP SCHEMA IF EXISTS hosting_test CASCADE; CREATE SCHEMA hosting_test;");
    await setup.end();
    db = createDb(DB_URL + (DB_URL.includes("?") ? "&" : "?") + "options=-c%20search_path%3Dhosting_test");
    await migrate(db);
  });
  afterAll(async () => { await db.end(); });

  it("only lets listed or invited people sign in with Google", async () => {
    const c = loadConfig(google);
    expect(await emailAllowed(c, db, "ash@example.com")).toBe(true);
    expect(await emailAllowed(c, db, "lead@client-a.com")).toBe(true);
    expect(await emailAllowed(c, db, "anyone@client-b.com")).toBe(true);
    expect(await emailAllowed(c, db, "someone@evil-client-b.com")).toBe(false);
    expect(await emailAllowed(c, db, "stranger@gmail.com")).toBe(false);
    const p = await db.query("INSERT INTO projects(slug, name) VALUES ('p1','P1') RETURNING id");
    await db.query("INSERT INTO project_members(project_id, email) VALUES ($1, 'invited@gmail.com')", [p.rows[0].id]);
    expect(await emailAllowed(c, db, "Invited@gmail.com")).toBe(true);
  });

  it("stores files in Postgres and deletes by prefix only", async () => {
    const s = new PostgresStorage(db);
    await s.put("v1/index.html", Buffer.from("<h1>one</h1>"), "text/html");
    await s.put("v1/a%_b.css", Buffer.from("a{}"), "text/css");
    await s.put("v10/index.html", Buffer.from("ten"), "text/html");
    expect((await s.get("v1/index.html"))?.toString()).toBe("<h1>one</h1>");
    expect(await s.get("v1/missing.html")).toBeNull();
    await s.deletePrefix("v1/");
    expect(await s.get("v1/index.html")).toBeNull();
    expect(await s.get("v1/a%_b.css")).toBeNull();
    expect((await s.get("v10/index.html"))?.toString()).toBe("ten");
  });
});
