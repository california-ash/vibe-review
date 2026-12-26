// Vibe Review front end. Plain ES module, no build step.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const STATUS = { draft: "Draft", review: "In review", changes: "Changes requested", approved: "Approved" };
const fmt = (t) => (t ? new Date(t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const screenName = (p) => String(p || "").replace(/\.html?$/i, "");
const toast = (m) => { const t = $("toast"); t.textContent = m; t.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove("show"), 2400); };
const status = (m) => { const s = $("status"); s.hidden = !m; s.textContent = m || ""; };

async function api(path, opts = {}) {
  const headers = { "x-requested-with": "vibe-review", ...(opts.json !== undefined ? { "content-type": "application/json" } : {}) };
  const r = await fetch("/api" + path, { method: opts.method || "GET", headers, body: opts.json !== undefined ? JSON.stringify(opts.json) : opts.body, credentials: "same-origin" });
  if (r.status === 401) { location.href = "/auth/login?next=" + encodeURIComponent(location.pathname); throw new Error("signin"); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Something went wrong.");
  return j;
}

let archProjects = [], archSpaces = []; // archived ones, kept out of every normal list
let me = null, projects = [], spaces = [], project = null, version = null, comments = [];
let view = "home", curSpace = null, q = "", editingSpace = null;
const COLORS = ["#2f6fde", "#2f7a4a", "#e8703a", "#1f8a8a", "#c98a12", "#c2456b", "#787774"];
const initial = (n) => esc((String(n || "?").trim()[0] || "?").toUpperCase());
const safeColor = (c) => (/^#[0-9a-fA-F]{6}$/.test(c || "") ? c : "#787774");
const cur = { size: "desk", page: null, grid: false, cmp: "", cmpVersion: null };
let cmode = false, pending = null, replyTo = null, showRes = false, focusId = null;
let frames = []; // [{el, v, i, page}]
const isDesigner = () => me && me.role !== "reviewer";
const freelancer = () => me?.mode === "freelancer"; // spaces are client spaces; clients only see theirs
let spacePeople = null; // { sid, members, can_edit, email_enabled } for the open space
const canEdit = () => !!project?.can_edit;
let members = null; // { owner, members, can_edit } for the open project
const AV = ["#2f6fde", "#2f7a4a", "#e8703a", "#1f8a8a", "#c98a12", "#c2456b"];
const avColor = (s) => AV[[...String(s || "")].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7) % AV.length];
const avatar = (name, key) => `<span class="av" style="background:${avColor(key || name)}" title="${esc(name)}">${initial(name)}</span>`;
let previewOrigin = "";

// ---------- routing ----------
function route() {
  const p = location.pathname.split("/").filter(Boolean);
  if (p[0] === "settings") return { settings: true };
  if (p[0] === "v" && p[1]) return { v: p[1], c: p[2] === "c" ? p[3] : null };
  if (p[0] === "p" && p[1]) return { p: p[1] };
  if (p[0] === "s" && p[1]) return { s: p[1] };
  if (p[0] === "archive") return { archive: true };
  return { home: true };
}
function go(path) { if (location.pathname !== path) history.pushState(null, "", path); load(); }
window.addEventListener("popstate", load);

async function load() {
  const r = route();
  $("appMain").hidden = !!r.settings; $("settings").hidden = !r.settings;
  if (r.settings) return loadSettings();
  try {
    const [ps, ss] = await Promise.all([api("/projects?include=archived"), api("/spaces?include=archived")]);
    projects = ps.filter((p) => !p.archived); archProjects = ps.filter((p) => p.archived);
    spaces = ss.filter((s) => !s.archived_at); archSpaces = ss.filter((s) => s.archived_at);
    view = r.home ? "home" : r.archive ? "archive" : r.s ? "space" : "project";
    if (view !== "project") {
      curSpace = r.s || null; spacePeople = null; project = null; version = null; comments = []; frames = [];
      if (cmode) setCmode(false);
      status(""); render(true); return;
    }
    if (r.v) {
      version = await api("/versions/" + r.v);
      if (!project || project.id !== version.project_id) project = await api("/projects/" + version.project_id);
      if (r.c) focusId = r.c;
    } else {
      const ref = r.p || projects[0]?.slug;
      project = ref ? await api("/projects/" + ref) : null;
      const latest = project?.versions?.[project.versions.length - 1];
      version = latest ? await api("/versions/" + latest.id) : null;
    }
    if (project && members?.pid !== project.id) members = null;
    if (project && !members) api(`/projects/${project.id}/members`).then((m) => { members = { ...m, pid: project.id }; renderPeople(); }).catch(() => {});
    if (version) { previewOrigin = new URL(version.preview_base).origin; comments = await api(`/versions/${version.id}/comments`); }
    else comments = [];
    status("");
  } catch (e) { if (e.message !== "signin") status(e.message); }
  cur.cmp = ""; cur.cmpVersion = null; pending = null; replyTo = null;
  render(true);
}

// ---------- render ----------
// ---------- spaces & home ----------
const inSpace = (sid) => archSpaces.some((s) => s.id === sid) ? archProjects.filter((p) => p.space_id === sid) : projects.filter((p) => (sid === "unsorted" ? !spaces.some((s) => s.id === p.space_id) : p.space_id === sid));
function spaceList() {
  const list = spaces.map((s) => ({ ...s, color: safeColor(s.color) }));
  if (inSpace("unsorted").length) list.push(freelancer()
    ? { id: "unsorted", slug: "unsorted", name: "Not shared yet", description: "Only your studio can see these", color: "#9b9a97" }
    : { id: "unsorted", slug: "unsorted", name: "Unsorted", description: "Projects not in a space yet", color: "#9b9a97" });
  return list;
}
function renderRail() {
  const openS = view === "space" ? curSpace : project ? (spaces.find((s) => s.id === project.space_id)?.slug ?? "unsorted") : null;
  $("homeNav").classList.toggle("on", view === "home");
  $("projList").innerHTML = spaceList().map((s) => {
    const ps = inSpace(s.id);
    return `<a class="navb${view === "space" && curSpace === s.slug ? " on" : ""}" href="/s/${esc(s.slug)}" data-nav><span class="dot" style="background:${s.color}">${initial(s.name)}</span>${esc(s.name)}<span class="n">${ps.length}</span></a>` +
      (s.slug === openS ? `<div class="sub">${ps.map((p) => `<a class="proj${project && p.id === project.id ? " on" : ""}" href="/p/${esc(p.slug)}" data-nav style="color:inherit;text-decoration:none"><b>${esc(p.name)}</b></a>`).join("")}</div>` : "");
  }).join("") || `<p class="meta" style="margin:4px 10px">${isDesigner() ? (freelancer() ? "Create a space for each client." : "Create a space for a team or product area.") : "Nothing shared yet."}</p>`;
  $("newSpace").hidden = $("newProj").hidden = !isDesigner();
  const n = archiveItems().length;
  $("archNav").hidden = !(isDesigner() || n);
  $("archNav").classList.toggle("on", view === "archive");
  $("archN").textContent = n || "";
  $("newSpace").textContent = freelancer() ? "+ New client" : "+ New space";
  $("railH").textContent = freelancer() ? (isDesigner() ? "Clients" : "Shared with you") : "Spaces";
}
/** What the Archive page lists: archived spaces, and projects archived on their own. */
const archiveItems = () => [...archSpaces, ...archProjects.filter((p) => p.archived_at)];
const menu = (label, items) => `<details class="menu"><summary class="btn" aria-label="${esc(label)}" title="${esc(label)}">•••</summary><div class="pop">${items.filter(Boolean).join("")}</div></details>`;
const projMenu = (p) => menu("Project options", [
  !p.archived ? `<button type="button" data-act="archive" data-kind="projects" data-id="${esc(p.id)}">Archive project</button>` : p.archived_at ? `<button type="button" data-act="restore" data-kind="projects" data-id="${esc(p.id)}">Restore project</button>` : "",
  p.can_delete && `<button type="button" class="danger" data-delask="projects" data-id="${esc(p.id)}">Delete project…</button>`]);
const spaceMenu = (s) => { const w = freelancer() ? "client" : "space"; return menu(`${freelancer() ? "Client" : "Space"} options`, [
  !s.archived_at && `<button type="button" data-editspace="${esc(s.id)}">Edit ${w}</button>`,
  `<button type="button" data-act="${s.archived_at ? "restore" : "archive"}" data-kind="spaces" data-id="${esc(s.id)}">${s.archived_at ? "Restore" : "Archive"} ${w}</button>`,
  s.can_delete && `<button type="button" class="danger" data-delask="spaces" data-id="${esc(s.id)}">Delete ${w}…</button>`]); };
function renderArchive(h) {
  const ps = archProjects.filter((p) => p.archived_at);
  const where = (p) => [...spaces, ...archSpaces].find((s) => s.id === p.space_id)?.name || (freelancer() ? "Not shared" : "Unsorted");
  const row = (kind, x, dot, href, sub) => `<div class="mrow">${dot}<div class="who2"><b><a href="${href}" data-nav>${esc(x.name)}</a></b><span>${esc(sub)}</span></div><button class="btn" data-act="restore" data-kind="${kind}" data-id="${esc(x.id)}">Restore</button>${x.can_delete ? `<button class="btn danger" data-delask="${kind}" data-id="${esc(x.id)}">Delete</button>` : ""}</div>`;
  const sec = (title, rows) => (rows.length ? `<div class="sec"><h2>${title}</h2><div class="mlist">${rows.join("")}</div></div>` : "");
  h.innerHTML = `<div class="hh"><div><h1>Archive</h1><p>Hidden from everyone's lists, with all versions and feedback kept. Restore anything at any time.</p></div></div>` +
    (sec(freelancer() ? "Clients" : "Spaces", archSpaces.map((s) => row("spaces", s, `<span class="dot" style="background:${safeColor(s.color)};width:30px;height:30px">${initial(s.name)}</span>`, "/s/" + esc(s.slug), `${s.total_projects} project${s.total_projects === 1 ? "" : "s"} · archived ${fmt(s.archived_at)}`))) +
      sec("Projects", ps.map((p) => row("projects", p, "", "/p/" + esc(p.slug), `${where(p)} · ${p.version_count} version${p.version_count === 1 ? "" : "s"} · archived ${fmt(p.archived_at)}`)))
      || `<p class="meta">Nothing is archived. To archive a project or ${freelancer() ? "client" : "space"}, open it and choose Archive from the ••• menu.</p>`);
}
function projCard(p) {
  return `<a class="card" href="/p/${esc(p.slug)}" data-nav style="text-decoration:none"><div class="shot" ${p.thumb_url ? `data-thumb="${esc(p.thumb_url)}"` : ""}>${p.thumb_url ? "" : `<div class="none">No versions yet</div>`}</div>` +
    `<div class="pb"><b>${esc(p.name)}</b><div class="row2">${p.latest_number ? `<span class="pill ${esc(p.latest_status)}">${esc(STATUS[p.latest_status])}</span> v${p.latest_number}${p.open_count ? ` · ${p.open_count} open` : ""}` : "Empty"}<span style="margin-left:auto">${esc(fmt(p.updated_at))}</span></div></div></a>`;
}
function fillThumbs(root) {
  root.querySelectorAll("[data-thumb]").forEach((el) => {
    if (!/^https?:\/\//.test(el.dataset.thumb)) return;
    const fr = document.createElement("iframe"); fr.setAttribute("sandbox", "allow-scripts"); fr.tabIndex = -1; fr.title = ""; fr.loading = "lazy"; fr.src = el.dataset.thumb; el.appendChild(fr);
    const fit = () => { fr.style.transform = `scale(${el.clientWidth / 1280})`; }; fit(); new ResizeObserver(fit).observe(el);
  });
}
function renderHome() {
  const h = $("homeView");
  const match = (p) => !q || (p.name + " " + (p.description || "")).toLowerCase().includes(q);
  if (view === "archive") return renderArchive(h);
  if (view === "home") {
    const recent = projects.filter(match).slice(0, 8);
    h.innerHTML = `<div class="hh"><div><h1>Home</h1><p>${freelancer() ? (isDesigner() ? "Your clients' prototypes, one space per client." : "Prototypes shared with you.") : "Your team's prototypes, organised by space."}</p></div><div class="acts"><input type="text" class="search" id="homeQ" placeholder="Search projects" aria-label="Search projects"></div></div>
      <div class="sec"><h2>${freelancer() && isDesigner() ? "Clients" : "Spaces"}</h2><div class="grid">${spaceList().map((s) => { const n = inSpace(s.id).length;
        return `<a class="card" href="/s/${esc(s.slug)}" data-nav style="text-decoration:none"><div class="band2" style="background:color-mix(in srgb,${s.color} 16%,var(--panel))"><span class="dot" style="background:${s.color}">${initial(s.name)}</span></div><div class="body"><b>${esc(s.name)}</b><span class="meta">${esc(s.description)}</span><span class="meta">${n} project${n === 1 ? "" : "s"}${freelancer() && isDesigner() && s.id !== "unsorted" ? ` · ${s.member_count ? `${s.member_count} ${s.member_count === 1 ? "person" : "people"}` : "not shared yet"}` : ""}${s.updated_at ? ` · updated ${esc(fmt(s.updated_at))}` : ""}</span></div></a>`; }).join("")}${isDesigner() ? `<button class="card add" data-newspace>${freelancer() ? "+ New client" : "+ New space"}</button>` : ""}</div></div>
      <div class="sec"><h2>${q ? "Matching projects" : "Recently updated"}</h2><div class="grid">${recent.map(projCard).join("") || `<p class="meta">${q ? "No projects match." : isDesigner() ? "No projects yet. Create a space, then a project." : "Nothing has been shared with you yet."}</p>`}</div></div>${archiveItems().length ? `<a class="btn monly" href="/archive" data-nav>Archive (${archiveItems().length})</a>` : ""}`;
  } else {
    const s = spaceList().find((x) => x.slug === curSpace) || archSpaces.find((x) => x.slug === curSpace);
    if (!s) { h.innerHTML = `<div class="crumb"><a href="/" data-nav>Home</a></div><h1>Space not found</h1><p class="meta">It may have been archived or deleted.</p>`; return; }
    const ps = inSpace(s.id).filter(match);
    h.innerHTML = `<div class="crumb"><a href="/" data-nav style="color:inherit">Home</a>/<span>${esc(s.name)}</span></div>${s.archived_at ? `<div class="banner arch"><span>This ${freelancer() ? "client" : "space"} is archived. ${freelancer() ? "Your client can't see it in their list." : "It's hidden from everyone's lists."}</span><button class="btn" data-act="restore" data-kind="spaces" data-id="${esc(s.id)}">Restore</button></div>` : ""}
      <div class="hh"><span class="dot" style="background:${safeColor(s.color)};width:44px;height:44px;border-radius:10px;font-size:20px">${initial(s.name)}</span><div><h1>${esc(s.name)}</h1><p>${esc(s.description)}</p></div>
      <div class="acts"><input type="text" class="search" id="homeQ" placeholder="Search this space" aria-label="Search this space">${s.id !== "unsorted" ? `<button class="people" id="spPeople" aria-label="People in this space"></button>${isDesigner() && !s.archived_at ? `<button class="btn" data-sharespace="${esc(s.id)}">Share</button>` : ""}` : ""}${isDesigner() && s.id !== "unsorted" ? spaceMenu(s) : ""}${isDesigner() && !s.archived_at ? `<button class="btn acc" data-newproj="${esc(s.id)}">+ New project</button>` : ""}</div></div>
      <div class="grid">${ps.map(projCard).join("") || `<p class="meta">No projects in this space yet.</p>`}</div>`;
  }
  if (view === "space") { renderSpacePeople(); if (spacePeople?.sid !== curSpaceObj()?.id) loadSpacePeople(); }
  const qi = $("homeQ"); qi.value = q;
  qi.oninput = (e) => { q = e.target.value.trim().toLowerCase(); const pos = e.target.selectionStart; renderHome(); const n = $("homeQ"); n.focus(); n.setSelectionRange(pos, pos); };
  fillThumbs(h);
}
function openSpace(sp) {
  editingSpace = sp || null; $("fSpace").reset();
  $("dsTitle").textContent = sp ? (freelancer() ? "Edit client" : "Edit space") : freelancer() ? "New client" : "New space";
  $("dsIntro").textContent = freelancer() ? "Each client gets a private space. Only people you invite to it can see its projects." : "A space groups projects for a team, product area or client."; $("snName").value = sp?.name || ""; $("snDesc").value = sp?.description || "";
  const col = sp?.color || COLORS[spaces.length % COLORS.length];
  $("snColors").innerHTML = COLORS.map((c, i) => `<label><input type="radio" name="snColor" value="${c}"${c === col ? " checked" : ""} aria-label="Colour ${i + 1}"><span style="background:${c}"></span></label>`).join("");
  $("dSpace").showModal();
}
$("newSpace").onclick = () => openSpace(null);
$("dSpace").addEventListener("close", async () => {
  const rv = $("dSpace").returnValue;
  try {
    if (rv !== "ok") return;
    const body = { name: $("snName").value, description: $("snDesc").value, color: document.querySelector("input[name=snColor]:checked")?.value };
    if (editingSpace) { await api("/spaces/" + editingSpace.id, { method: "PATCH", json: body }); toast("Space saved"); load(); }
    else { const sp = await api("/spaces", { method: "POST", json: body }); toast("Space created"); go("/s/" + sp.slug); }
  } catch (err) { toast(err.message); }
});
// ---------- archive, restore, delete ----------
const findItem = (kind, id) => kind === "spaces" ? [...spaces, ...archSpaces].find((s) => s.id === id) : [...projects, ...archProjects].find((p) => p.id === id);
async function setArchived(kind, id, action) {
  const x = findItem(kind, id);
  try {
    const r = await api(`/${kind}/${id}/${action}`, { method: "POST" });
    if (action === "archive") { toast(`${x.name} archived`); go("/archive"); return; }
    toast(r.moved_to_unsorted ? `${x.name} restored to ${freelancer() ? "Not shared yet" : "Unsorted"}, because its space is archived` : `${x.name} restored`);
    if (project?.id === id) project = null;
    load();
  } catch (err) { toast(err.message); }
}
let deleting = null; // { kind, item }
async function askDelete(kind, id) {
  const item = findItem(kind, id); if (!item) return;
  deleting = { kind, item };
  const n = kind === "spaces" ? item.total_projects : item.version_count;
  const own = kind === "projects" && n ? `${n === 1 ? "its version" : `its ${n} versions`} and their feedback` : "";
  $("ddTitle").textContent = `Delete ${item.name}?`;
  $("ddText").textContent = kind === "spaces"
    ? n ? `This ${freelancer() ? "client space" : "space"} has ${n} project${n === 1 ? "" : "s"}${freelancer() ? ", and people you invited will lose access" : ""}. What should happen to ${n === 1 ? "it" : "them"}?` : "It has no projects. This can't be undone."
    : `This permanently deletes the project${own ? `, ${own}` : ""}. Shared links stop working. This can't be undone.`;
  $("ddProjects").hidden = !(kind === "spaces" && n);
  $("ddKeepText").textContent = item.archived_at ? "Keep the projects in the archive" : `Keep the projects and move them to ${freelancer() ? "Not shared yet" : "Unsorted"}`;
  document.querySelector("input[name=ddMode][value=keep]").checked = true;
  $("ddArchive").hidden = !!(item.archived || item.archived_at);
  $("dDelete").returnValue = ""; $("dDelete").showModal(); $("ddCancel").focus();
}
$("dDelete").addEventListener("close", async () => {
  const rv = $("dDelete").returnValue, d = deleting; deleting = null;
  if (!d) return;
  if (rv === "archive") return setArchived(d.kind, d.item.id, "archive");
  if (rv !== "delete") return;
  const mode = d.kind === "spaces" && d.item.total_projects ? "?projects=" + document.querySelector("input[name=ddMode]:checked").value : "";
  try {
    await api(`/${d.kind}/${d.item.id}${mode}`, { method: "DELETE" });
    toast(`${d.item.name} deleted`);
    const sp = d.kind === "projects" && spaces.find((s) => s.id === d.item.space_id);
    if (project?.id === d.item.id) { project = null; version = null; }
    go(view === "archive" || d.item.archived || d.item.archived_at ? "/archive" : sp ? "/s/" + sp.slug : "/");
  } catch (err) { toast(err.message); }
});
document.addEventListener("click", (e) => {
  for (const m of document.querySelectorAll("details.menu[open]")) if (!m.contains(e.target) || e.target.closest(".pop button")) m.open = false;
  const a = e.target.closest("[data-act]"); if (a) { setArchived(a.dataset.kind, a.dataset.id, a.dataset.act); return; }
  const d = e.target.closest("[data-delask]"); if (d) askDelete(d.dataset.delask, d.dataset.id);
});
document.addEventListener("keydown", (e) => {
  const m = e.key === "Escape" && document.querySelector("details.menu[open]");
  if (m) { m.open = false; m.querySelector("summary").focus(); }
});

function openProj(spaceId) {
  $("fProj").reset();
  document.querySelector("label[for=pnSpace]").textContent = freelancer() ? "Client" : "Space";
  $("pnSpace").innerHTML = `<option value="">${freelancer() ? "Not shared yet" : "Unsorted"}</option>` + spaces.map((s) => `<option value="${esc(s.id)}"${s.id === spaceId ? " selected" : ""}>${esc(s.name)}</option>`).join("");
  $("dProj").showModal();
}

function render(rebuildStage) {
  renderRail();
  const isProj = view === "project";
  $("homeView").hidden = isProj; $("projMain").hidden = $("side").hidden = !isProj;
  if (!isProj) { renderHome(); return; }
  const sp = project && [...spaces, ...archSpaces].find((s) => s.id === project.space_id);
  const archived = !!project?.archived;
  const noSpace = freelancer() ? "Not shared yet" : "Unsorted";
  $("pCrumb").innerHTML = `<a href="/" data-nav style="color:inherit">Home</a>/${!sp && project?.space_id ? `<span>Archived</span>` : `<a href="/s/${esc(sp ? sp.slug : "unsorted")}" data-nav style="color:inherit">${esc(sp ? sp.name : noSpace)}</a>`}` +
    (project && canEdit() && !archived ? `<span style="margin-left:8px"></span><label class="meta" for="moveSel">Move to</label><select class="f" id="moveSel" style="width:auto;min-height:32px;padding:4px 8px;font-size:13px"><option value="">${noSpace}</option>${spaces.map((s) => `<option value="${esc(s.id)}"${sp && sp.id === s.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select>` : "");
  $("projSel").innerHTML = (archived ? [project, ...projects] : projects).map((p) => `<option value="${esc(p.slug)}"${project && p.id === project.id ? " selected" : ""}>${esc(p.name)}</option>`).join("");
  $("newProj").hidden = !isDesigner();
  $("pName").textContent = project ? project.name : isDesigner() ? "Create your first project" : "Nothing shared with you yet";
  $("pDesc").textContent = project ? project.description : isDesigner() ? "Then upload a prototype, or push one from your computer with the vibe command." : "";
  $("newVer").hidden = !(project && canEdit()) || archived;
  $("projMenu").innerHTML = project && canEdit() ? projMenu(project) : "";
  const viaSpace = archived && !project.archived_at; // hidden because its space is archived
  $("archBar").hidden = !archived;
  $("archBar").innerHTML = archived ? `<span>${viaSpace ? `This project's ${freelancer() ? "client" : "space"} is archived` : "This project is archived"}, so it's read-only.</span>` +
    (viaSpace ? (isDesigner() && sp ? `<button class="btn" data-act="restore" data-kind="spaces" data-id="${esc(sp.id)}">Restore ${esc(sp.name)}</button>` : "") : canEdit() ? `<button class="btn" data-act="restore" data-kind="projects" data-id="${esc(project.id)}">Restore project</button>` : "") : "";
  $("cmBtn").hidden = archived; if (archived && cmode) setCmode(false);
  renderPeople();
  const vs = project?.versions || [];
  $("strip").innerHTML = vs.slice().reverse().map((x) => `<a class="ver${version && x.id === version.id ? " on" : ""}" href="/v/${esc(x.id)}" data-nav style="color:inherit;text-decoration:none"><b>v${x.number}</b> <span class="pill ${esc(x.status)}">${esc(STATUS[x.status])}</span><small>${esc(fmt(x.created_at))} · ${x.open_count ? `<b>${x.open_count} open</b>` : `${x.comment_count} feedback`}</small></a>`).join("");
  $("cmpSel").innerHTML = `<option value="">No comparison</option>` + vs.filter((x) => !version || x.id !== version.id).map((x) => `<option value="${esc(x.id)}"${x.id === cur.cmp ? " selected" : ""}>v${x.number}</option>`).join("");
  const screens = version?.screens || [];
  $("pageSel").hidden = $("pageLbl").hidden = screens.length < 2;
  if (!screens.includes(cur.page)) cur.page = version?.entry || null;
  $("pageSel").innerHTML = screens.map((s) => `<option value="${esc(s)}"${s === cur.page ? " selected" : ""}>${esc(screenName(s))}</option>`).join("");
  $("openNew").href = version ? version.preview_base + encodePath(cur.page || "") : "#";
  $("gridBtn").classList.toggle("on", cur.grid); $("gridBtn").setAttribute("aria-pressed", cur.grid);
  if (rebuildStage) renderStage();
  renderSide();
}
const encodePath = (p) => p.split("/").map(encodeURIComponent).join("/");

function renderStage() {
  const st = $("stage");
  frames = [];
  if (!version) {
    st.innerHTML = `<div class="empty"><div><h2>${canEdit() ? "Upload version 1" : "Nothing to preview"}</h2><p>${canEdit() ? "Upload the HTML and CSS, or the exported folder, or push it with the vibe command." : ""}</p></div></div>`;
    return;
  }
  if (cur.grid) {
    const { tops } = threads();
    st.innerHTML = `<div class="thumbs">` + version.screens.map((s) => { const n = tops.filter((c) => c.pin_number && c.screen === s && !c.resolved_at).length;
      return `<button class="thumb" data-scr="${esc(s)}"><div class="win"><iframe tabindex="-1" sandbox="" loading="lazy" title=""></iframe></div><b>${esc(screenName(s))}</b><span class="meta">${n ? `${n} open pin${n > 1 ? "s" : ""}` : "No open pins"}</span></button>`; }).join("") + `</div>`;
    st.querySelectorAll(".thumb").forEach((t) => { const fr = t.querySelector("iframe"); fr.src = version.preview_base + encodePath(t.dataset.scr);
      const fit = () => { fr.style.transform = `scale(${t.querySelector(".win").clientWidth / 1280})`; }; fit(); new ResizeObserver(fit).observe(t); });
    return;
  }
  const list = [version, ...(cur.cmpVersion ? [cur.cmpVersion] : [])];
  st.innerHTML = list.map((x, i) => `<div class="dev ${cur.size}"><div class="cap">v${x.number}${list.length > 1 ? (i ? " (comparing)" : " (selected)") : ""}</div><div class="frame"><iframe title="Prototype v${x.number}" sandbox="allow-scripts allow-forms allow-modals allow-popups"></iframe></div></div>`).join("");
  const els = st.querySelectorAll("iframe");
  frames = list.map((x, i) => ({ el: els[i], v: x, i, page: null }));
  frames.forEach((f) => { f.el.src = f.v.preview_base + encodePath(f.i === 0 ? cur.page || f.v.entry : f.v.entry); });
}

function threads() {
  const tops = comments.filter((c) => !c.parent_id);
  return { tops, replies: (id) => comments.filter((c) => c.parent_id === id) };
}

function renderSide() {
  const v = version;
  $("vTitle").textContent = v ? `Version ${v.number}` : "Version notes";
  $("vPill").innerHTML = v ? `<span class="pill ${esc(v.status)}">${esc(STATUS[v.status])}</span>` : "";
  const link = (u, t) => (/^https:\/\//.test(u || "") ? ` · <a href="${esc(u)}" target="_blank" rel="noopener">${t}</a>` : "");
  $("vMeta").innerHTML = v ? esc(`Uploaded by ${v.author_name || "Someone"}, ${fmt(v.created_at)}`) + ` · made with <b>${esc(v.source)}</b>` + (v.screens.length > 1 ? ` · ${v.screens.length} screens` : "") + link(v.figma_url, "Figma file") + link(v.ticket_url, "Ticket") : "";
  $("vNotes").innerHTML = v ? `<dt>What changed</dt><dd>${esc(v.what)}</dd>${v.why ? `<dt>Why</dt><dd>${esc(v.why)}</dd>` : ""}` : "";
  const st = v?.steering || [];
  $("vSteerBox").innerHTML = st.length ? `<dt class="meta" style="font-weight:600;margin-top:10px">Built with ${st.length} steering file${st.length > 1 ? "s" : ""}</dt>` + st.map((f) => `<details><summary>${esc(f.path)}</summary><pre>${esc(f.content)}</pre></details>`).join("") : v ? `<p class="meta" style="margin:10px 0 0">No steering files recorded for this version.</p>` : "";
  const ro = !!project?.archived;
  $("vStatusWrap").hidden = !(v && canEdit()) || ro;
  if (v) $("vStatus").value = v.status;
  $("shareUrl").value = v ? `${location.origin}/v/${v.id}` : "";
  $("copyBtn").disabled = !v;

  const { tops, replies } = threads();
  const ap = tops.filter((c) => c.kind === "approve").length, ch = tops.filter((c) => c.kind === "changes" && !c.resolved_at).length;
  $("tally").innerHTML = (ap ? `<span class="pill approved">${ap} approved</span>` : "") + (ch ? `<span class="pill changes">${ch} change request${ch > 1 ? "s" : ""}</span>` : "");
  const open = tops.filter((c) => !c.resolved_at && c.kind !== "approve"), resd = tops.filter((c) => c.resolved_at);
  $("openCount").textContent = v ? `${open.length} open` : "";
  $("resTog").hidden = !resd.length; $("resTog").textContent = showRes ? `Hide ${resd.length} resolved` : `Show ${resd.length} resolved`;
  const label = { approve: "approved", changes: "requested changes", comment: "commented" };
  const del = (c) => (!ro && (c.author === me?.id || isDesigner()) ? `<button class="lnk" type="button" data-del="${esc(c.id)}">Delete</button>` : "");
  $("fb").innerHTML = tops.filter((c) => showRes || !c.resolved_at).map((c) => {
    const n = c.pin_number;
    return `<div class="c ${esc(c.kind)}${c.resolved_at ? " res" : ""}${n ? " pinned" : ""}${c.id === focusId ? " focus" : ""}" data-cid="${esc(c.id)}"${n ? ` data-pin="${esc(c.id)}"` : ""}>` +
      `<div class="h"><span>${n ? `<span class="badge">${n}</span>` : ""}<b>${esc(c.author_name || "Someone")}</b> ${label[c.kind]}${n ? ` on ${esc(screenName(c.screen))}` : ""}</span><span>${esc(fmt(c.created_at))}</span></div>` +
      (c.body ? `<p>${esc(c.body)}</p>` : "") +
      (/^https:\/\//.test(c.external_url || "") ? `<p class="ext"><a href="${esc(c.external_url)}" target="_blank" rel="noopener">Ticket created</a></p>` : "") +
      replies(c.id).map((r) => `<div class="reply"><div class="h"><span><b>${esc(r.author_name || "Someone")}</b></span><span>${esc(fmt(r.created_at))} ${del(r)}</span></div><p>${esc(r.body)}</p></div>`).join("") +
      (ro ? "</div>" : `<div class="acts2"><button class="lnk" type="button" data-rep="${esc(c.id)}">Reply</button>${c.kind !== "approve" ? `<button class="lnk" type="button" data-res="${esc(c.id)}">${c.resolved_at ? "Reopen" : "Resolve"}</button>` : ""}${del(c)}</div></div>`);
  }).join("") || `<p class="meta">${v ? "No feedback yet." + (ro ? "" : " Turn on comment mode and click the prototype to pin a comment.") : ""}</p>`;
  $("cForm").hidden = !v || ro;
  renderCtx();
  syncPins();
}

function renderCtx() {
  const x = $("cCtx");
  if (pending) { x.hidden = false; x.innerHTML = `<span class="badge">+</span> New pin on <b>${esc(screenName(pending.screen))}</b> <button class="lnk" type="button" data-cx>Cancel</button>`; $("cLbl").textContent = "Comment on this spot"; }
  else if (replyTo) { const c = comments.find((z) => z.id === replyTo); x.hidden = false; x.innerHTML = `Replying to <b>${esc(c?.author_name || "Someone")}</b> <button class="lnk" type="button" data-cx>Cancel</button>`; $("cLbl").textContent = "Your reply"; }
  else { x.hidden = true; x.innerHTML = ""; $("cLbl").textContent = "Add feedback on this version"; }
}

function syncPins() {
  for (const f of frames) {
    if (!f.el.contentWindow || !f.page) continue;
    const pins = f.i === 0 ? comments.filter((c) => !c.parent_id && c.pin_number && c.screen === f.page && (showRes || !c.resolved_at)).map((c) => ({ id: c.id, n: c.pin_number, x: c.x, y: c.y, r: !!c.resolved_at })) : [];
    if (f.i === 0 && pending && pending.screen === f.page) pins.push({ n: "+", x: pending.x, y: pending.y });
    f.el.contentWindow.postMessage({ vrMode: cmode && f.i === 0 ? "comment" : "browse", vrPins: pins, focus: f.i === 0 ? focusId : null }, "*");
  }
}

function showScreen(screen, focus) {
  const f = frames[0]; if (!f) return;
  focusId = focus || null;
  if (f.page === screen) { renderSide(); return; }
  cur.page = screen; $("pageSel").value = screen; f.page = null;
  f.el.src = version.preview_base + encodePath(screen);
  $("openNew").href = version.preview_base + encodePath(screen);
  renderSide();
}
function setCmode(on) {
  cmode = on && !!version && !project?.archived;
  $("cmBtn").classList.toggle("on", cmode); $("cmBtn").setAttribute("aria-pressed", cmode); $("cmHint").hidden = !cmode;
  if (cmode && cur.grid) { cur.grid = false; render(true); }
  if (!cmode) pending = null;
  renderCtx(); syncPins();
}

// ---------- messages from prototype frames ----------
window.addEventListener("message", (e) => {
  const f = frames.find((x) => x.el.contentWindow === e.source); if (!f) return; // frames are sandboxed (origin "null"), so match by window
  const d = e.data || {};
  if (typeof d.vrReady === "string") {
    f.page = d.vrReady;
    if (f.i === 0 && f.page !== cur.page && version.screens.includes(f.page)) { cur.page = f.page; $("pageSel").value = f.page; $("openNew").href = version.preview_base + encodePath(f.page); }
    syncPins(); return;
  }
  if (d.vrPin && f.i === 0 && cmode) {
    const x = Number(d.vrPin.x), y = Number(d.vrPin.y);
    if (!isFinite(x) || !isFinite(y)) return;
    pending = { x: Math.min(100, Math.max(0, x)), y: Math.max(0, y), screen: f.page };
    replyTo = null; renderCtx(); syncPins(); $("cText").focus(); return;
  }
  if (typeof d.vrOpen === "string") {
    focusId = d.vrOpen; if (comments.find((c) => c.id === d.vrOpen)?.resolved_at) showRes = true;
    renderSide(); document.querySelector(`[data-cid="${CSS.escape(d.vrOpen)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
});

// ---------- events ----------
document.addEventListener("click", async (e) => {
  const a = e.target.closest("a[data-nav]");
  if (a && !e.metaKey && !e.ctrlKey && e.button === 0) { e.preventDefault(); go(a.getAttribute("href")); return; }
  const d = e.target.closest("[data-del]");
  if (d) { try { await api("/comments/" + d.dataset.del, { method: "DELETE" }); await refreshComments(); } catch (err) { toast(err.message); } return; }
  const rp = e.target.closest("[data-rep]");
  if (rp) { replyTo = rp.dataset.rep; pending = null; renderCtx(); syncPins(); $("cText").focus(); return; }
  const rs = e.target.closest("[data-res]");
  if (rs) { const c = comments.find((z) => z.id === rs.dataset.res); if (!c) return;
    try { await api("/comments/" + c.id, { method: "PATCH", json: { resolved: !c.resolved_at } }); toast(c.resolved_at ? "Reopened" : "Resolved"); await refreshComments(); } catch (err) { toast(err.message); } return; }
  if (e.target.closest("[data-cx]")) { pending = null; replyTo = null; renderCtx(); syncPins(); return; }
  const sc = e.target.closest("[data-scr]");
  if (sc) { cur.grid = false; cur.page = sc.dataset.scr; render(true); return; }
  if (e.target.closest("[data-newspace]")) { openSpace(null); return; }
  if (e.target.closest("[data-sharespace]") || e.target.closest("#spPeople")) { openSpacePeople(); return; }
  const sd = e.target.closest("[data-spdel]"); if (sd) { removeSpacePerson(sd.dataset.spdel); return; }
  const es = e.target.closest("[data-editspace]"); if (es) { openSpace(spaces.find((s) => s.id === es.dataset.editspace)); return; }
  const np = e.target.closest("[data-newproj]"); if (np) { openProj(np.dataset.newproj === "unsorted" ? "" : np.dataset.newproj); return; }
  const pn = e.target.closest("[data-pin]");
  if (pn && !e.target.closest("button")) { const c = comments.find((z) => z.id === pn.dataset.pin); if (c) { if (cur.grid) { cur.grid = false; cur.page = c.screen; render(true); } showScreen(c.screen, c.id); } }
});
$("projSel").onchange = (e) => go("/p/" + e.target.value);
document.addEventListener("change", async (e) => {
  if (e.target.id !== "moveSel" || !project) return;
  try { await api("/projects/" + project.id, { method: "PATCH", json: { space_id: e.target.value || null } }); toast("Moved"); load(); } catch (err) { toast(err.message); }
});
$("pageSel").onchange = (e) => { if (cur.grid) { cur.grid = false; cur.page = e.target.value; render(true); } else showScreen(e.target.value); };
$("cmpSel").onchange = async (e) => { cur.cmp = e.target.value; cur.cmpVersion = cur.cmp ? await api("/versions/" + cur.cmp).catch(() => null) : null; render(true); };
$("sizes").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; cur.size = b.dataset.s; for (const x of $("sizes").children) x.classList.toggle("on", x === b); for (const d of document.querySelectorAll(".dev")) d.className = "dev " + cur.size; };
$("cmBtn").onclick = () => setCmode(!cmode);
$("gridBtn").onclick = () => { cur.grid = !cur.grid; if (cur.grid) setCmode(false); render(true); };
$("resTog").onclick = () => { showRes = !showRes; renderSide(); };
$("copyBtn").onclick = async () => { try { await navigator.clipboard.writeText($("shareUrl").value); toast("Link copied"); } catch { $("shareUrl").select(); toast("Select and copy the link"); } };
$("logoutBtn").onclick = async () => { await fetch("/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {}); location.href = "/auth/login"; };
$("vStatus").onchange = async (e) => { try { await api("/versions/" + version.id, { method: "PATCH", json: { status: e.target.value } }); version.status = e.target.value; const pv = project.versions.find((x) => x.id === version.id); if (pv) pv.status = e.target.value; render(false); toast("Status updated"); } catch (err) { toast(err.message); } };
document.addEventListener("keydown", (e) => {
  if (e.key.toLowerCase() === "c" && !e.metaKey && !e.ctrlKey && !e.altKey && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "") && !document.querySelector("dialog[open]") && !$("appMain").hidden) setCmode(!cmode);
  if (e.key === "Escape" && (pending || cmode)) setCmode(false);
});

$("cForm").onsubmit = async (e) => {
  e.preventDefault();
  const kind = e.submitter?.dataset.k || "comment", body = $("cText").value.trim();
  if (kind !== "approve" && !body) { $("cText").focus(); return; }
  const payload = { body, kind };
  if (replyTo) { payload.parent_id = replyTo; payload.kind = "comment"; }
  else if (pending) Object.assign(payload, { screen: pending.screen, x: pending.x, y: pending.y });
  try {
    const c = await api(`/versions/${version.id}/comments`, { method: "POST", json: payload });
    $("cText").value = ""; if (c.pin_number) focusId = c.id; pending = null; replyTo = null;
    toast(payload.parent_id ? "Reply added" : kind === "approve" ? "Approved" : kind === "changes" ? "Change request sent" : c.pin_number ? "Pin added" : "Comment added");
    await refreshComments();
  } catch (err) { toast(err.message); }
};
async function refreshComments() {
  if (!version) return;
  comments = await api(`/versions/${version.id}/comments`);
  renderSide();
}
setInterval(() => { if (document.visibilityState === "visible" && version && !$("appMain").hidden) refreshComments().catch(() => {}); }, 15000);

// ---------- create project / version ----------
$("newProj").onclick = () => openProj(view === "space" ? spaces.find((s) => s.slug === curSpace)?.id || "" : project?.space_id || "");
$("dProj").addEventListener("close", async () => {
  if ($("dProj").returnValue !== "ok") return;
  try {
    const p = await api("/projects", { method: "POST", json: { name: $("pnName").value, description: $("pnDesc").value, linear_team_id: $("pnLinear").value || undefined, monday_board_id: $("pnMonday").value || undefined, space_id: $("pnSpace").value || null } });
    go("/p/" + p.slug); $("newVer").click();
  } catch (err) { toast(err.message); }
});
let picked = [];
const showFiles = () => { const h = picked.filter((f) => /\.html?$/i.test(f.name)).length; $("fileList").textContent = picked.length ? `${picked.length} file${picked.length > 1 ? "s" : ""}, ${h} HTML page${h === 1 ? "" : "s"}` : "Drop files or a folder here, or choose them above."; };
$("newVer").onclick = () => { picked = []; $("fVer").reset(); $("vErr").textContent = ""; showFiles(); $("dvTitle").textContent = `Upload version ${(project.versions.at(-1)?.number || 0) + 1}`; $("dVer").showModal(); };
$("vFiles").onchange = (e) => { picked = [...e.target.files]; showFiles(); };
$("vDir").onchange = (e) => { picked = [...e.target.files].filter((f) => !/(^|\/)(node_modules|\.git)\//.test(f.webkitRelativePath || "")); showFiles(); };
const dz = $("drop");
dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("hot"); };
dz.ondragleave = () => dz.classList.remove("hot");
dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("hot"); picked = [...e.dataTransfer.files]; showFiles(); };
$("fVer").addEventListener("submit", async (e) => {
  if (e.submitter?.value !== "ok") return;
  e.preventDefault();
  if (!picked.length) { $("vErr").textContent = "Choose your HTML file or folder first."; return; }
  if (!$("vnWhat").value.trim()) { $("vErr").textContent = "Add a note on what changed."; return; }
  const fd = new FormData();
  for (const f of picked) fd.append("files", f, f.webkitRelativePath || f.name);
  for (const [k, id] of [["what", "vnWhat"], ["why", "vnWhy"], ["status", "vnStatus"], ["source", "vnSrc"], ["figma_url", "vnFig"], ["ticket_url", "vnTicket"]]) fd.append(k, $(id).value);
  $("vSave").disabled = true; $("vErr").textContent = "Uploading…";
  try {
    const v = await api(`/projects/${project.slug}/versions`, { method: "POST", body: fd });
    $("dVer").close(); toast(`Version ${v.number} saved`); go("/v/" + v.id);
  } catch (err) { $("vErr").textContent = err.message; } finally { $("vSave").disabled = false; }
});

// ---------- settings: CLI tokens ----------
async function loadSettings() {
  $("cmdSetup").textContent = `curl -o vibe.mjs ${location.origin}/cli/vibe.mjs   # needs Node 20 or later\nnode vibe.mjs login ${location.origin} --token <your token>`;
  const list = await api("/tokens").catch((e) => { toast(e.message); return []; });
  $("tokList").innerHTML = list.map((t) => `<div class="c" style="margin-bottom:8px"><div class="h"><b>${esc(t.name)}</b><span>Created ${esc(fmt(t.created_at))} · ${t.last_used_at ? "last used " + esc(fmt(t.last_used_at)) : "never used"} <button class="lnk" data-tokdel="${esc(t.id)}">Revoke</button></span></div></div>`).join("") || `<p class="meta">No tokens yet.</p>`;
}
$("tokNew").onclick = async () => { try { const t = await api("/tokens", { method: "POST", json: { name: $("tokName").value || "CLI" } }); $("tokOut").hidden = false; $("tokVal").textContent = t.token; loadSettings(); } catch (err) { toast(err.message); } };
document.addEventListener("click", async (e) => { const b = e.target.closest("[data-tokdel]"); if (b) { await api("/tokens/" + b.dataset.tokdel, { method: "DELETE" }).catch((err) => toast(err.message)); loadSettings(); } });

// ---------- collaborators ----------
function renderPeople() {
  const show = view === "project" && !!project && !!members && members.pid === project.id;
  $("people").hidden = !show; $("inviteBtn").hidden = !(show && members.can_edit) || !!project.archived;
  if (!show) return;
  const all = [members.owner, ...members.members.filter((m) => !m.pending)].filter(Boolean);
  const pend = members.members.filter((m) => m.pending).length;
  $("people").innerHTML = all.slice(0, 4).map((u) => avatar(u.name, u.email || u.name)).join("") + (all.length > 4 ? `<span class="av more">+${all.length - 4}</span>` : "");
  $("people").title = all.map((u) => u.name).join(", ") + (pend ? ` and ${pend} invited` : "");
  if ($("dInvite").open) renderInvite();
}
function renderInvite() {
  const m = members; if (!m) return;
  $("invAdd").hidden = !m.can_edit || !!project?.archived;
  $("invIntro").textContent = m.can_edit
    ? "Collaborators can upload new versions, change status and edit this project. " + (freelancer() ? "People invited to its client space can already view it and leave feedback." : "Everyone in your company can already view it and leave feedback.")
    : "These people can upload new versions of this project. Ask one of them to invite you if you need to.";
  const row = (u, tag, del) => `<div class="mrow">${avatar(u.name, u.email || u.name)}<div class="who2"><b>${esc(u.name)}</b><span>${esc(u.email && u.email !== u.name ? u.email : tag === "Invited" ? "Joins when they first sign in" : "")}</span></div>${tag ? `<span class="tag">${tag}</span>` : ""}${del ? `<button class="lnk" type="button" data-mdel="${esc(u.id)}">${u.user_id === me?.id ? "Leave" : "Remove"}</button>` : ""}</div>`;
  $("invList").innerHTML = (m.owner ? row(m.owner, "Owner", false) : "") +
    m.members.map((u) => row(u, u.pending ? "Invited" : "", m.can_edit || u.user_id === me?.id)).join("");
  $("invLink").value = `${location.origin}/p/${project.slug}`;
}
$("people").onclick = $("inviteBtn").onclick = () => { $("invErr").textContent = ""; $("invEmail").value = ""; renderInvite(); $("dInvite").showModal(); if (members?.can_edit) $("invEmail").focus(); };
$("fInvite").onsubmit = async (e) => {
  if (e.submitter?.value !== "invite") return;
  e.preventDefault();
  const email = $("invEmail").value.trim(); if (!email) { $("invEmail").focus(); return; }
  try {
    const r = await api(`/projects/${project.id}/members`, { method: "POST", json: { email } });
    $("invEmail").value = ""; $("invErr").textContent = "";
    toast(r.emailed ? `Invited ${r.email}. They'll get an email.` : r.pending ? `Invited ${r.email}. Send them the project link.` : `${r.name} can now upload versions`);
    members = { ...(await api(`/projects/${project.id}/members`)), pid: project.id }; renderPeople(); renderInvite();
  } catch (err) { $("invErr").textContent = err.message; }
};
$("invCopy").onclick = async () => { try { await navigator.clipboard.writeText($("invLink").value); toast("Link copied"); } catch { $("invLink").select(); toast("Select and copy the link"); } };
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-mdel]"); if (!b) return;
  const leaving = members?.members.find((m) => m.id === b.dataset.mdel)?.user_id === me?.id;
  try {
    await api(`/projects/${project.id}/members/${b.dataset.mdel}`, { method: "DELETE" });
    toast(leaving ? "You left this project" : "Removed");
    if (leaving) { $("dInvite").close(); members = null; load(); return; }
    members = { ...(await api(`/projects/${project.id}/members`)), pid: project.id }; renderPeople(); renderInvite();
  } catch (err) { toast(err.message); }
});

// ---------- space people (client access) ----------
const curSpaceObj = () => [...spaces, ...archSpaces].find((s) => s.slug === curSpace);
async function loadSpacePeople() {
  const sp = curSpaceObj(); if (!sp) return;
  if (spacePeople?.sid !== sp.id) { spacePeople = null; renderSpacePeople(); }
  try { spacePeople = { ...(await api(`/spaces/${sp.id}/members`)), sid: sp.id }; } catch { return; }
  renderSpacePeople();
}
function renderSpacePeople() {
  const btn = $("spPeople"); const sp = curSpaceObj();
  if (btn) {
    const ms = spacePeople && sp && spacePeople.sid === sp.id ? spacePeople.members : [];
    const joined = ms.filter((m) => !m.pending), pend = ms.length - joined.length;
    btn.hidden = !ms.length;
    btn.innerHTML = joined.slice(0, 4).map((u) => avatar(u.name, u.email || u.name)).join("") + (joined.length > 4 ? `<span class="av more">+${joined.length - 4}</span>` : "") + (pend ? `<span class="meta" style="margin-left:8px">${pend} invited</span>` : "");
    btn.title = ms.map((u) => u.name).join(", ");
  }
  if (!$("dSpacePeople").open || !spacePeople || !sp) return;
  const m = spacePeople;
  $("spTitle").textContent = `Share ${sp.name}`;
  $("spAdd").hidden = !m.can_edit || !!sp.archived_at;
  $("spIntro").textContent = freelancer()
    ? `People you invite see every project in ${sp.name} and can leave feedback. They don't see your other clients.${m.email_enabled ? " They'll get an email and sign in with it; no password needed." : ""}`
    : `People you invite can find every project in ${sp.name} from their home page.`;
  const row = (u) => `<div class="mrow">${avatar(u.name, u.email || u.name)}<div class="who2"><b>${esc(u.name)}</b><span>${esc(u.pending ? "Invited, hasn't signed in yet" : u.email && u.email !== u.name ? u.email : "")}</span></div>${u.pending ? `<span class="tag">Invited</span>` : u.role && u.role !== "reviewer" ? `<span class="tag">${u.role === "admin" ? "Admin" : "Designer"}</span>` : ""}${m.can_edit || u.user_id === me?.id ? `<button class="lnk" type="button" data-spdel="${esc(u.id)}">${u.user_id === me?.id ? "Leave" : "Remove"}</button>` : ""}</div>`;
  $("spList").innerHTML = m.members.map(row).join("") || `<p class="meta">${m.can_edit ? "Nobody else yet. Invite your client contacts above." : ""}</p>`;
  $("spLink").value = `${location.origin}/s/${sp.slug}`;
}
function openSpacePeople() {
  $("spErr").textContent = ""; $("spEmail").value = "";
  $("dSpacePeople").showModal(); renderSpacePeople(); loadSpacePeople();
  if (isDesigner()) $("spEmail").focus();
}
$("fSpacePeople").onsubmit = async (e) => {
  if (e.submitter?.value !== "invite") return;
  e.preventDefault();
  const sp = curSpaceObj(); const email = $("spEmail").value.trim(); if (!sp) return; if (!email) { $("spEmail").focus(); return; }
  try {
    const r = await api(`/spaces/${sp.id}/members`, { method: "POST", json: { email } });
    $("spEmail").value = ""; $("spErr").textContent = "";
    toast(r.emailed ? `Invited ${r.email}. They'll get an email.` : `Invited ${r.email}. Send them the space link.`);
    await loadSpacePeople(); load();
  } catch (err) { $("spErr").textContent = err.message; }
};
async function removeSpacePerson(id) {
  const sp = curSpaceObj(); if (!sp) return;
  const leaving = spacePeople?.members.find((m) => m.id === id)?.user_id === me?.id;
  try {
    await api(`/spaces/${sp.id}/members/${id}`, { method: "DELETE" });
    toast(leaving ? "You left this space" : "Removed");
    if (leaving) { $("dSpacePeople").close(); go("/"); return; }
    await loadSpacePeople();
  } catch (err) { toast(err.message); }
}
$("spCopy").onclick = async () => { try { await navigator.clipboard.writeText($("spLink").value); toast("Link copied"); } catch { $("spLink").select(); toast("Select and copy the link"); } };

// ---------- boot ----------
(async () => {
  try { me = await api("/me"); } catch { return; }
  $("whoName").textContent = `${me.name} · ${me.role === "reviewer" ? "Reviewer" : me.role === "admin" ? "Admin" : "Designer"}`;
  $("settingsBtn").hidden = !isDesigner() && freelancer(); // clients only review; they never push
  $("settingsBtn").onclick = (e) => { e.preventDefault(); go("/settings"); };
  load();
})();

// ---------- theme ----------
{
  let theme = "system";
  try { theme = localStorage.getItem("vr-theme") || "system"; } catch {}
  const apply = () => {
    if (theme === "system") document.documentElement.removeAttribute("data-theme"); else document.documentElement.setAttribute("data-theme", theme);
    for (const b of $("theme").children) b.classList.toggle("on", b.dataset.t === theme);
  };
  $("theme").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; theme = b.dataset.t; try { localStorage.setItem("vr-theme", theme); } catch {} apply(); };
  apply();
}
