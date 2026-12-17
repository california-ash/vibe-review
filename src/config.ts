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
  // "company": everyone who can sign in sees every shared project (one company, one directory).
  // "freelancer": spaces are client spaces; reviewers only see the spaces they're invited to.
  WORKSPACE_MODE: z.enum(["company", "freelancer"]).default("company"),
  // Sign-in: "entra" (Microsoft Entra ID, company directory), "google" (Google accounts limited by ALLOWED_* below)
  // or "email" (email sign-in links only).
  AUTH_PROVIDER: z.enum(["entra", "google", "email"]).default("entra"),
  // Also let invited people sign in with a one-time link sent to their email (no Google or Microsoft account needed).
  EMAIL_SIGNIN: bool,
  // Sending email: an API key from resend.com, and the address emails come from (on a domain verified in Resend).
  RESEND_API_KEY: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  APP_NAME: z.string().default("Vibe Review"),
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

export type Config = z.infer<typeof schema> & { emailSignin: boolean };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Hosts like Render pass empty strings for unset variables; treat them as unset.
  const parsed = schema.parse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  const canSend = !!(parsed.RESEND_API_KEY && parsed.EMAIL_FROM) || parsed.DEV_AUTH;
  const c: Config = { ...parsed, emailSignin: (parsed.EMAIL_SIGNIN || parsed.AUTH_PROVIDER === "email") && canSend };
  if (parsed.EMAIL_SIGNIN && !canSend) {
    // Don't take the app down over this: Google sign-in keeps working, and email links switch on once both are set.
    console.warn("EMAIL_SIGNIN is on but RESEND_API_KEY or EMAIL_FROM is missing, so email sign-in links are off for now.");
  }
  if (!c.DEV_AUTH && c.AUTH_PROVIDER === "entra" && !(c.ENTRA_TENANT_ID && c.ENTRA_CLIENT_ID && c.ENTRA_CLIENT_SECRET)) {
    throw new Error("Set ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET, or DEV_AUTH=true for local development.");
  }
  if (!c.DEV_AUTH && c.AUTH_PROVIDER === "google" && !(c.GOOGLE_CLIENT_ID && c.GOOGLE_CLIENT_SECRET)) {
    throw new Error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET for Google sign-in.");
  }
  if (c.AUTH_PROVIDER === "email" && !canSend) {
    throw new Error("AUTH_PROVIDER=email sends sign-in links by email: set RESEND_API_KEY and EMAIL_FROM (see docs/render-setup.md).");
  }
  if (!c.DEV_AUTH && c.AUTH_PROVIDER !== "entra") {
    if (!c.ADMIN_EMAILS.length && !c.DESIGNER_EMAILS.length) {
      throw new Error("With Google or email sign-in, set ADMIN_EMAILS or DESIGNER_EMAILS so at least one person can sign in and create projects.");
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
