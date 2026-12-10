#!/usr/bin/env node
// vibe: push a prototype folder to Vibe Review. No dependencies; needs Node 20+.
//   vibe login <server-url> --token <token>
//   vibe push <folder|file.html> --project <slug> --what "..." [--why "..."] [--source Kiro] [--draft] [--figma URL] [--ticket URL]
import { readFile, writeFile, readdir, stat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const CONF = path.join(homedir(), ".config", "vibe-review", "config.json");
const SKIP = new Set(["node_modules", ".git", ".next", ".turbo", ".cache", ".vscode", ".idea"]);
const KEEP_DOT = /^\.kiro(\/steering(\/.*)?)?$/; // steering files are recorded with the version

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const k = a.slice(2); const n = argv[i + 1]; if (n === undefined || n.startsWith("--")) out[k] = true; else { out[k] = n; i++; } }
    else out._.push(a);
  }
  return out;
}
const die = (m) => { console.error("vibe: " + m); process.exit(1); };

async function walk(root, rel = "") {
  const files = [];
  for (const ent of await readdir(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${ent.name}` : ent.name;
    if (SKIP.has(ent.name)) continue;
    if (ent.name.startsWith(".") && !KEEP_DOT.test(r)) continue;
    if (ent.isDirectory()) files.push(...(await walk(root, r)));
    else if (ent.isFile()) files.push(r);
  }
  return files;
}

async function main() {
  const a = args(process.argv.slice(2));
  const cmd = a._[0];
  if (cmd === "login") {
    const server = a._[1], token = a.token;
    if (!server || typeof token !== "string") die("usage: vibe login <server-url> --token <token>");
    const r = await fetch(new URL("/api/me", server), { headers: { authorization: "Bearer " + token } });
    if (!r.ok) die(`that token didn't work (${r.status}).`);
    const me = await r.json();
    await mkdir(path.dirname(CONF), { recursive: true });
    await writeFile(CONF, JSON.stringify({ server, token }, null, 2), { mode: 0o600 });
    console.log(`Signed in to ${server} as ${me.name} (${me.role}).`);
    return;
  }
  if (cmd === "push") {
    const target = a._[1] ?? ".";
    if (typeof a.project !== "string") die("add --project <project slug>. You'll find it in the project's address: /p/<slug>");
    if (typeof a.what !== "string") die('add --what "what changed" so reviewers know what to look at.');
    let conf;
    try { conf = JSON.parse(await readFile(CONF, "utf8")); } catch { die("run vibe login first."); }
    const st = await stat(target).catch(() => die(`can't find ${target}`));
    const root = st.isDirectory() ? target : path.dirname(target);
    const list = st.isDirectory() ? await walk(root) : [path.basename(target)];
    if (!list.some((f) => /\.html?$/i.test(f))) die("no HTML file found. For Kiro or other build tools, push the built output folder (often dist or build).");
    const fd = new FormData();
    let bytes = 0;
    for (const f of list) { const buf = await readFile(path.join(root, f)); bytes += buf.length; fd.append("files", new Blob([buf]), f); }
    fd.append("what", a.what);
    if (typeof a.why === "string") fd.append("why", a.why);
    fd.append("status", a.draft ? "draft" : "review");
    fd.append("source", typeof a.source === "string" ? a.source : "Other");
    if (typeof a.figma === "string") fd.append("figma_url", a.figma);
    if (typeof a.ticket === "string") fd.append("ticket_url", a.ticket);
    console.log(`Uploading ${list.length} files (${(bytes / 1e6).toFixed(1)} MB)…`);
    const r = await fetch(new URL(`/api/projects/${encodeURIComponent(a.project)}/versions`, conf.server), { method: "POST", headers: { authorization: "Bearer " + conf.token }, body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) die(j.error || `upload failed (${r.status}).`);
    console.log(`Version ${j.number} saved${j.status === "draft" ? " as a draft" : ""}: ${j.url}`);
    if (j.steering?.length) console.log(`Recorded steering files: ${j.steering.join(", ")}`);
    if (j.skipped?.length) console.log(`Skipped ${j.skipped.length} files (build folders, hidden files).`);
    return;
  }
  console.log(`vibe: push prototypes to Vibe Review

  vibe login <server-url> --token <token>
  vibe push <folder|file.html> --project <slug> --what "what changed" [--why "why"]
            [--source Claude|Kiro|"Figma Make"|Other] [--draft] [--figma URL] [--ticket URL]`);
}
main().catch((e) => die(e.message));
