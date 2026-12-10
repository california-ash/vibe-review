import { z } from "zod";

const bool = z.enum(["true", "false"]).default("false").transform((v) => v === "true");
const list = z.string().default("").transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean));

const schema = z.object({
  PORT: z.coerce.number().default(8080),
  PREVIEW_PORT: z.coerce.number().default(8081),
  APP_URL: z.string().url().default("http://localhost:8080"),
  PREVIEW_URL: z.string().url().default("http://127.0.0.1:8081"),
  DATABASE_URL: z.string().default("postgres://postgres@localhost:5432/vibe_review"),
  SESSION_SECRET: z.string().min(32).default("dev-only-session-secret-change-me-please-0123456789"),
  PREVIEW_SIGNING_SECRET: z.string().min(32).default("dev-only-preview-secret-change-me-please-0123456789"),
  PREVIEW_TTL_HOURS: z.coerce.number().default(12),

  STORAGE_DRIVER: z.enum(["local", "azure"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./data/files"),
  AZURE_STORAGE_CONNECTION_STRING: z.string().optional(),
  AZURE_STORAGE_CONTAINER: z.string().default("prototypes"),

  DEV_AUTH: bool,
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  DESIGNER_GROUP_IDS: list,
  ADMIN_GROUP_IDS: list,
  DESIGNER_EMAILS: list,

  MAX_UPLOAD_MB: z.coerce.number().default(200),
  MAX_UPLOAD_FILES: z.coerce.number().default(3000),

  TEAMS_WEBHOOK_URL: z.string().url().optional(),
  LINEAR_API_KEY: z.string().optional(),
  MONDAY_API_TOKEN: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const c = schema.parse(env);
  if (!c.DEV_AUTH && !(c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID && c.ENTRA_CLIENT_SECRET)) {
    throw new Error("Set ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET, or DEV_AUTH=true for local development.");
  }
  if (new URL(c.APP_URL).origin === new URL(c.PREVIEW_URL).origin) {
    throw new Error("PREVIEW_URL must be a different origin from APP_URL so uploaded prototypes can't reach the app.");
  }
  if (c.STORAGE_DRIVER === "azure" && !c.AZURE_STORAGE_CONNECTION_STRING) {
    throw new Error("AZURE_STORAGE_CONNECTION_STRING is required when STORAGE_DRIVER=azure.");
  }
  return c;
}
