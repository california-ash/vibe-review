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

  STORAGE_DRIVER: z.enum(["local", "azure", "postgres"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./data/files"),
  AZURE_STORAGE_CONNECTION_STRING: z.string().optional(),
  AZURE_STORAGE_CONTAINER: z.string().default("prototypes"),

  DEV_AUTH: bool,
  // Sign-in: "entra" (Microsoft Entra ID, company directory) or "google" (Google accounts limited by ALLOWED_* below).
  AUTH_PROVIDER: z.enum(["entra", "google"]).default("entra"),
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  DESIGNER_GROUP_IDS: list,
  ADMIN_GROUP_IDS: list,
  DESIGNER_EMAILS: list,
  ADMIN_EMAILS: list,
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Who may sign in with Google. Designers, admins and people invited to a project are always allowed.
  ALLOWED_EMAILS: list,
  ALLOWED_EMAIL_DOMAINS: list,

  MAX_UPLOAD_MB: z.coerce.number().default(200),
  MAX_UPLOAD_FILES: z.coerce.number().default(3000),

  TEAMS_WEBHOOK_URL: z.string().url().optional(),
  LINEAR_API_KEY: z.string().optional(),
  MONDAY_API_TOKEN: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Hosts like Render pass empty strings for unset variables; treat them as unset.
  const c = schema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!c.DEV_AUTH && c.AUTH_PROVIDER === "entra" && !(c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID && c.ENTRA_CLIENT_SECRET)) {
    throw new Error("Set ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET, or DEV_AUTH=true for local development.");
  }
  if (!c.DEV_AUTH && c.AUTH_PROVIDER === "google") {
    if (!(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET)) throw new Error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for Google sign-in.");
    if (!c.ADMIN_EMAILS.length && !c.DESIGNER_EMAILS.length) {
      throw new Error("With Google sign-in, set ADMIN_EMAILS or DESIGNER_EMAILS so at least one person can sign in and create projects.");
    }
  }
  if (new URL(c.APP_URL).origin === new URL(c.PREVIEW_URL).origin) {
    throw new Error("PREVIEW_URL must be a different origin from APP_URL so uploaded prototypes can't reach the app.");
  }
  if (c.STORAGE_DRIVER === "azure" && !c.AZURE_STORAGE_CONNECTION_STRING) {
    throw new Error("AZURE_STORAGE_CONNECTION_STRING is required when STORAGE_DRIVER=azure.");
  }
  return c;
}
