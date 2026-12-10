import { createDb, migrate } from "./db.js";

const db = createDb(process.env.DATABASE_URL ?? "postgres://postgres@localhost:5432/vibe_review");
const applied = await migrate(db);
console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Database is up to date.");
await db.end();
