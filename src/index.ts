import { loadConfig } from "./config.js";
import { createDb, migrate } from "./db.js";
import { createStorage } from "./storage.js";
import { createNotifier } from "./notify.js";
import { createApp } from "./app.js";
import { previewApp } from "./preview.js";

const c = loadConfig();
const db = createDb(c.DATABASE_URL);
const applied = await migrate(db);
if (applied.length) console.log("migrations applied:", applied.join(", "));
const storage = createStorage(c, db);

// SERVE=app|preview|both lets a host run the two origins as separate containers (as the Azure template does).
const serve = process.env.SERVE ?? "both";
if (serve !== "preview") createApp(c, db, storage, createNotifier(c)).listen(c.PORT, () => console.log(`Vibe Review app on :${c.PORT} (${c.APP_URL})`));
if (serve !== "app") previewApp(c, db, storage).listen(serve === "preview" ? c.PORT : c.PREVIEW_PORT, () => console.log(`Preview sandbox on :${serve === "preview" ? c.PORT : c.PREVIEW_PORT} (${c.PREVIEW_URL})`));
if (c.DEV_AUTH) console.warn("DEV_AUTH is on: anyone can sign in as anyone. Never use this in production.");
