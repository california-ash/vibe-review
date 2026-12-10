import mime from "mime-types";

export interface InFile { path: string; data: Buffer }
export interface Bundle {
  files: { path: string; data: Buffer; contentType: string }[];
  steering: { path: string; content: string }[];
  entry: string;
  screens: string[];
  totalBytes: number;
  skipped: string[];
}

const SKIP_DIRS = new Set(["node_modules", ".git", ".next", ".turbo", ".cache", ".vscode", ".idea"]);
const STEERING = /(^|\/)(\.kiro\/steering|\.cursor\/rules|steering)\/[^/]+\.(md|mdc|txt)$/i;
const MAX_STEERING_BYTES = 200_000;

/** Cleans a relative path from an upload. Returns null for anything unsafe. */
export function cleanPath(raw: string): string | null {
  const p = raw.replace(/\\/g, "/").replace(/^\.\/+/, "").replace(/^\/+/, "");
  if (!p || p.length > 500) return null;
  const parts = p.split("/");
  if (parts.some((s) => s === "" || s === "." || s === ".." || /[\x00-\x1f]/.test(s))) return null;
  return parts.join("/");
}

/**
 * Turns uploaded files (a single HTML file, several files, or a whole folder) into a version:
 * strips a shared top folder, drops build junk, pulls design-system steering files aside,
 * and finds the entry page and every screen.
 */
export function buildBundle(input: InFile[]): Bundle {
  const skipped: string[] = [];
  let files = input.flatMap((f) => {
    const p = cleanPath(f.path);
    if (!p) { skipped.push(f.path); return []; }
    return [{ path: p, data: f.data }];
  });

  // A folder upload arrives as "my-proto/index.html"; serve it from the root.
  const firsts = new Set(files.map((f) => (f.path.includes("/") ? f.path.split("/")[0] : "")));
  if (firsts.size === 1 && !firsts.has("")) {
    const top = [...firsts][0] + "/";
    files = files.map((f) => ({ ...f, path: f.path.slice(top.length) }));
  }
  // Prefer a built output folder if the upload is a whole project.
  for (const out of ["dist/", "build/", "out/"]) {
    if (!files.some((f) => f.path === "index.html") && files.some((f) => f.path === out + "index.html")) {
      const steeringKeep = files.filter((f) => STEERING.test(f.path));
      files = [...files.filter((f) => f.path.startsWith(out)).map((f) => ({ ...f, path: f.path.slice(out.length) })), ...steeringKeep];
      break;
    }
  }

  const steering: Bundle["steering"] = [];
  const kept: Bundle["files"] = [];
  let steeringBytes = 0;
  for (const f of files) {
    if (STEERING.test(f.path)) {
      if (steeringBytes + f.data.length <= MAX_STEERING_BYTES) {
        steering.push({ path: f.path, content: f.data.toString("utf8") });
        steeringBytes += f.data.length;
      } else skipped.push(f.path);
      continue;
    }
    const segs = f.path.split("/");
    if (segs.some((s) => SKIP_DIRS.has(s)) || segs.some((s) => s.startsWith("."))) { skipped.push(f.path); continue; }
    kept.push({ path: f.path, data: f.data, contentType: (mime.lookup(f.path) || "application/octet-stream") as string });
  }

  const screens = kept.map((f) => f.path).filter((p) => /\.html?$/i.test(p)).sort();
  if (!screens.length) {
    throw new BundleError("No HTML file found. Upload the HTML page, or the built output folder (often dist or build) for Kiro and other build tools.");
  }
  const entry = screens.find((p) => /^index\.html?$/i.test(p)) ?? [...screens].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0];
  return { files: kept, steering, entry, screens, totalBytes: kept.reduce((n, f) => n + f.data.length, 0), skipped };
}

export class BundleError extends Error {}
