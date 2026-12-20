// SPSA 2027 program browser: data loading, hash routing, views, filters.
import { Search, MiniSearch } from "./search.js";

const $ = (sel) => document.querySelector(sel);
const view = $("#view");
const filtersEl = $("#filters");
const qInput = $("#q");
const statusEl = $("#model-status");

// ---------- helpers ----------
const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
const slug = (s) => String(s).normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const dateLabel = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US",
  { weekday: "long", month: "long", day: "numeric" });
const timeRange = (s) => `${s.start_time}–${s.end_time}`;

let terms = [];
function highlight(text) {
  const safe = esc(text);
  if (!terms.length) return safe;
  const re = new RegExp(`\\b(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return safe.replace(re, "<mark>$1</mark>");
}

const affLink = (a) => `<a class="aff" href="#/affiliation/${esc(slug(a))}">${highlight(a)}</a>`;
function person(p) {
  return `<a href="#/person/${esc(slug(p.name))}">${highlight(p.name)}</a>${p.affiliation ? `, ${affLink(p.affiliation)}` : ""}`;
}

// ---------- routing state ----------
function parseHash() {
  const raw = location.hash.replace(/^#/, "") || "/";
  const [path, query = ""] = raw.split("?");
  return { parts: path.split("/").filter(Boolean).map(decodeURIComponent), params: new URLSearchParams(query) };
}

function setParams(updates, { push = false } = {}) {
  const { parts, params } = parseHash();
  if (parts.length) { parts.length = 0; }
  for (const [k, v] of Object.entries(updates)) v ? params.set(k, v) : params.delete(k);
  if (params.get("mode") === "hybrid") params.delete("mode");
  const qs = params.toString();
  const url = `#/${qs ? "?" + qs : ""}`;
  if (push) location.hash = url;
  else { history.replaceState(null, "", url); render(); }
}

// ---------- data ----------
const [sessions, units, meta, vecBuf] = await Promise.all([
  fetch("data/sessions.json").then((r) => r.json()),
  fetch("data/docs.json").then((r) => r.json()),
  fetch("data/embeddings.json").then((r) => r.json()),
  fetch("data/embeddings.bin").then((r) => r.arrayBuffer()),
]);
// Changes from the previous version of the program (optional).
const changelog = await fetch("data/changes.json").then((r) => r.ok ? r.json() : null).catch(() => null);
const changeLog = changelog?.entries || [];
const changesById = new Map(changeLog.filter((e) => e.id).map((e) => [e.id, e]));
const renamedIds = new Map(changeLog.filter((e) => e.old_id && e.id).map((e) => [e.old_id, e.id]));
const removedById = new Map(changeLog.filter((e) => e.kind === "removed").map((e) => [e.old_id, e]));
const search = new Search(sessions, units, meta, vecBuf);
const byId = search.byId;

const people = new Map(); // slug -> {name, affiliations: Set, entries: [{session, role, paper, affiliation}]}
const affiliations = new Map(); // slug -> {name, people: Set of person slugs, entries: [...]}
for (const s of sessions) {
  const add = (p, role, paper = null) => {
    const k = slug(p.name);
    const entry = { session: s, role, paper, affiliation: p.affiliation, person: k };
    if (!people.has(k)) people.set(k, { name: p.name, affiliations: new Set(), entries: [] });
    people.get(k).entries.push(entry);
    if (!p.affiliation) return;
    people.get(k).affiliations.add(p.affiliation);
    const a = slug(p.affiliation);
    if (!affiliations.has(a)) affiliations.set(a, { name: p.affiliation, people: new Set(), entries: [] });
    affiliations.get(a).people.add(k);
    affiliations.get(a).entries.push(entry);
  };
  s.chair.forEach((p) => add(p, "Chair"));
  s.participants.forEach((pp) => pp.names.forEach((p) => add(p, pp.title ? "Presenter" : "Participant", pp.title)));
  s.discussants.forEach((p) => add(p, "Discussant"));
}

// Index of people and schools by name, for the "People" and "Schools" lists above search results.
const entityIndex = new MiniSearch({
  fields: ["name"],
  storeFields: ["kind", "key"],
  searchOptions: { prefix: true, fuzzy: 0.15, combineWith: "AND" },
});
entityIndex.addAll([
  ...[...people].map(([key, p]) => ({ id: "p:" + key, kind: "person", key, name: p.name })),
  ...[...affiliations].map(([key, a]) => ({ id: "a:" + key, kind: "aff", key, name: a.name })),
]);
const sessionCount = (entries) => new Set(entries.map((e) => e.session.id)).size;
const plural = (n, word) => `${n} ${n === 1 ? word : word === "person" ? "people" : word + "s"}`;

function entityHits(q) {
  const hits = entityIndex.search(q);
  const ps = hits.filter((h) => h.kind === "person").slice(0, 8).map((h) => people.get(h.key));
  const as = hits.filter((h) => h.kind === "aff").slice(0, 6).map((h) => [h.key, affiliations.get(h.key)]);
  const nP = hits.filter((h) => h.kind === "person").length, nA = hits.length - nP;
  const more = (n, shown) => n > shown ? `<li class="muted">+${n - shown} more</li>` : "";
  let html = "";
  if (ps.length) html += `<section class="entities"><h2>People</h2><ul>${ps.map((p) =>
    `<li><a href="#/person/${esc(slug(p.name))}">${highlight(p.name)}</a>
      <span class="muted">${esc([...p.affiliations].join("; "))}${p.affiliations.size ? " · " : ""}${plural(sessionCount(p.entries), "session")}</span></li>`).join("")}${more(nP, ps.length)}</ul></section>`;
  if (as.length) html += `<section class="entities"><h2>Schools &amp; organizations</h2><ul>${as.map(([k, a]) =>
    `<li><a href="#/affiliation/${esc(k)}">${highlight(a.name)}</a>
      <span class="muted">${plural(a.people.size, "person")} · ${plural(sessionCount(a.entries), "session")}</span></li>`).join("")}${more(nA, as.length)}</ul></section>`;
  return html;
}

const uniq = (xs) => [...new Set(xs)].filter(Boolean).sort((a, b) => a.localeCompare(b));
const days = [...new Map(sessions.map((s) => [s.date, s.day]))].sort();
const topics = uniq(sessions.map((s) => s.topic));
const locations = uniq(sessions.map((s) => s.location));

// ---------- my schedule (saved sessions, kept in this browser) ----------
const SAVE_KEY = "spsa2027:saved";
// Saved ids from an earlier version follow sessions that moved or were renamed;
// ones whose session was dropped are kept aside until the visitor dismisses the notice.
const migrateId = (id) => renamedIds.get(id) || id;
let savedGone = [];
function loadSaved() {
  let raw = [];
  try { raw = JSON.parse(localStorage.getItem(SAVE_KEY) || "[]"); } catch { /* ignore */ }
  savedGone = raw.filter((id) => removedById.has(id));
  return new Set(raw.map(migrateId).filter((id) => byId.has(id)));
}
let saved = loadSaved();
function persist() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify([...saved, ...savedGone])); } catch { /* private mode: keep in memory */ }
  updateNav();
}
function toggleSaved(id) {
  saved.has(id) ? saved.delete(id) : saved.add(id);
  persist();
  document.querySelectorAll(`[data-save="${CSS.escape(id)}"]`).forEach(syncStar);
  if (parseHash().parts[0] === "my") render();
}
function syncStar(btn) {
  const on = saved.has(btn.dataset.save);
  btn.setAttribute("aria-pressed", on);
  btn.title = on ? "Remove from my schedule" : "Add to my schedule";
  btn.innerHTML = on ? "★" : "☆";
  if (btn.classList.contains("labeled")) btn.innerHTML += on ? " In my schedule" : " Add to my schedule";
}
const star = (s, labeled = false) =>
  `<button type="button" class="star${labeled ? " labeled" : ""}" data-save="${esc(s.id)}" aria-pressed="false" aria-label="Save ${esc(s.title)}"></button>`;
function updateNav() {
  $("#my-count").textContent = saved.size ? ` (${saved.size})` : "";
}

// Sessions that overlap in time with s among the given list.
const mins = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
const overlaps = (a, b) => a.id !== b.id && a.date === b.date &&
  mins(a.start_time) < mins(b.end_time) && mins(b.start_time) < mins(a.end_time);

// iCalendar export. The conference is in Florida in January (EST, UTC-5).
function icsTime(date, time) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d, mins(time) / 60 + 5 | 0, mins(time) % 60))
    .toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}
const icsText = (t) => String(t).replace(/\\/g, "\\\\").replace(/([;,])/g, "\\$1").replace(/\r?\n/g, "\\n");
function fold(line) {
  const out = [];
  while (line.length > 74) { out.push(line.slice(0, 74)); line = " " + line.slice(74); }
  return [...out, line].join("\r\n");
}
function buildIcs(list) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const base = location.href.split("#")[0];
  const events = list.map((s) => {
    const desc = [
      s.chair.length ? `Chair: ${s.chair.map((p) => p.name).join(", ")}` : "",
      ...s.participants.map((p) => (p.title ? `${p.title} — ` : "") + p.names.map((n) => n.name).join(", ")),
      s.discussants.length ? `Discussant: ${s.discussants.map((p) => p.name).join(", ")}` : "",
      s.description || "",
    ].filter(Boolean).join("\n");
    return ["BEGIN:VEVENT", `UID:${s.id}@spsa2027-program`, `DTSTAMP:${stamp}`,
      `DTSTART:${icsTime(s.date, s.start_time)}`, `DTEND:${icsTime(s.date, s.end_time)}`,
      `SUMMARY:${icsText(s.title)}`, `LOCATION:${icsText(s.location)}`,
      `DESCRIPTION:${icsText(desc)}`, `URL:${base}#/session/${s.id}`, "END:VEVENT"].map(fold).join("\r\n");
  });
  return ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//SPSA 2027 Program Browser//EN",
    "CALSCALE:GREGORIAN", "X-WR-CALNAME:SPSA 2027 – My schedule", ...events, "END:VCALENDAR"].join("\r\n") + "\r\n";
}

// ---------- semantic model loading ----------
let modelState = "idle"; // idle | loading | ready | failed
const constrained = () => window.matchMedia("(max-width: 700px)").matches ||
  navigator.connection?.saveData || /(^|-)2g$/.test(navigator.connection?.effectiveType || "");

function showStatus(html) { statusEl.hidden = !html; statusEl.innerHTML = html || ""; }

async function startModel() {
  if (modelState === "loading" || modelState === "ready") return;
  modelState = "loading";
  showStatus(`Loading semantic search model… <progress max="1" value="0"></progress> <span id="pct">0%</span>`);
  try {
    await search.loadModel((f) => {
      const bar = statusEl.querySelector("progress");
      if (bar) { bar.value = f; $("#pct").textContent = `${Math.round(f * 100)}%`; }
    });
    modelState = "ready";
    showStatus("");
    render();
  } catch (err) {
    console.error(err);
    modelState = "failed";
    showStatus("Semantic search couldn't load in this browser, so results are keyword matches only.");
    render();
  }
}

function offerModel() {
  if (modelState !== "idle") return;
  showStatus(`Results are keyword matches. <button class="btn" id="enable-sem">Enable semantic search (~200–300 MB, one-time)</button>`);
  $("#enable-sem").addEventListener("click", startModel);
}

// ---------- filters ----------
function renderFilters(params) {
  const sel = (name, label, options) => `
    <select data-filter="${name}" aria-label="${label}">
      <option value="">${label}</option>
      ${options.map(([v, t]) => `<option value="${esc(v)}"${params.get(name) === v ? " selected" : ""}>${esc(t)}</option>`).join("")}
    </select>`;
  const any = ["day", "topic", "room"].some((k) => params.get(k));
  filtersEl.innerHTML =
    sel("day", "All days", days.map(([d, name]) => [d, `${name}, ${dateLabel(d).split(", ")[1]}`])) +
    sel("topic", "All topics", topics.map((t) => [t, t])) +
    sel("room", "All rooms", locations.map((l) => [l, l])) +
    (any ? `<button class="btn clear" id="clear-filters">Clear filters</button>` : "");
  filtersEl.querySelectorAll("select").forEach((el) =>
    el.addEventListener("change", () => setParams({ [el.dataset.filter]: el.value })));
  $("#clear-filters")?.addEventListener("click", () => setParams({ day: "", topic: "", room: "" }));
}

function passesFilters(s, params) {
  return (!params.get("day") || s.date === params.get("day")) &&
    (!params.get("topic") || s.topic === params.get("topic")) &&
    (!params.get("room") || s.location === params.get("room"));
}

// ---------- views ----------
function card(s, paperIdx = []) {
  const matches = paperIdx.length ? `<ul class="matches">${paperIdx.map((i) => {
    const p = s.participants[i];
    return `<li>${highlight(p.title)} <span class="authors">— ${p.names.map((n) => highlight(n.name)).join(", ")}</span></li>`;
  }).join("")}</ul>` : "";
  const hl = paperIdx.length ? `?hl=${paperIdx.join(",")}` : "";
  return `<article class="card">${star(s)}
    <h3><a href="#/session/${esc(s.id)}${hl}">${highlight(s.title)}</a></h3>
    <div class="meta"><span>${esc(s.day)} ${esc(timeRange(s))}</span><span>${esc(s.location)}</span>
      <a class="topic-tag" href="#/topic/${esc(slug(s.topic))}">${esc(s.topic)}</a></div>
    ${matches}</article>`;
}

function scheduleList(list) {
  let html = "", day = null, slot = null;
  for (const s of list) {
    if (s.date !== day) { day = s.date; slot = null; html += `<h2 class="day-heading">${esc(dateLabel(s.date))}</h2>`; }
    const t = timeRange(s);
    if (t !== slot) { slot = t; html += `<h3 class="slot-heading">${esc(t)}</h3>`; }
    html += card(s);
  }
  return html || `<p class="muted">No sessions match these filters.</p>`;
}

const sorted = [...sessions].sort((a, b) =>
  (a.date + a.start_time + a.end_time).localeCompare(b.date + b.start_time + b.end_time) || a.title.localeCompare(b.title));

let searchSeq = 0;
async function renderHome(params) {
  filtersEl.hidden = false;
  renderFilters(params);
  const q = (params.get("q") || "").trim();
  const mode = params.get("mode") || "hybrid";
  qInput.value = q;
  document.querySelector(`input[name="mode"][value="${mode}"]`).checked = true;

  if (!q) {
    terms = [];
    const list = sorted.filter((s) => passesFilters(s, params));
    view.innerHTML = `<p class="result-summary">${list.length} sessions</p>` + scheduleList(list);
    return;
  }

  const wantsSemantic = mode !== "keyword";
  if (wantsSemantic && modelState === "idle") constrained() ? offerModel() : startModel();
  const effective = wantsSemantic && modelState !== "ready" ? "keyword" : mode;
  terms = effective === "semantic" ? [] : q.split(/\s+/).filter((t) => t.length > 2);

  const seq = ++searchSeq;
  const groups = (await search.run(q, effective)).filter((g) => passesFilters(g.session, params));
  if (seq !== searchSeq) return; // a newer search finished first
  const note = effective !== mode
    ? (modelState === "loading" ? " · keyword results for now; semantic search is loading" : " · keyword results")
    : ` · ${mode} search`;
  view.innerHTML = entityHits(q) + `<p class="result-summary">${plural(groups.length, "matching session")}${esc(note)}</p>` +
    (groups.map((g) => card(g.session, g.papers)).join("") || `<p class="muted">No matches. Try different words${mode === "keyword" ? " or semantic search" : ""}.</p>`);
}

function renderSession(id, params) {
  filtersEl.hidden = true;
  terms = [];
  const s = byId.get(id);
  if (!s) { view.innerHTML = `<p>Session not found. <a href="#/">Back to the program</a></p>`; return; }
  const hl = new Set((params.get("hl") || "").split(",").filter(Boolean).map(Number));
  const list = (title, ps) => ps.length ? `<section><h2>${title}</h2><ul class="people">${ps.map((p) => `<li>${person(p)}</li>`).join("")}</ul></section>` : "";
  const papers = s.participants.length ? `<section><h2>${s.participants.some((p) => p.title) ? "Papers" : "Participants"}</h2><ul class="papers">${
    s.participants.map((p, i) => `<li class="${hl.has(i) ? "hit" : ""}">${p.title ? `<div class="ptitle">${esc(p.title)}</div>` : ""}
      <div>${p.names.map(person).join("<br>")}</div></li>`).join("")}</ul></section>` : "";
  const similar = s.topic === "Meetings" ? [] : search.similarSessions(s.id);
  view.innerHTML = `<article class="session-detail">
    <a class="back" href="javascript:history.back()">← Back</a>
    <h1>${esc(s.title)}</h1>
    <div class="detail-actions">${star(s, true)}</div>
    <div class="meta"><span>${esc(dateLabel(s.date))}, ${esc(timeRange(s))}</span><span>${esc(s.location)}</span>
      <a class="topic-tag" href="#/topic/${esc(slug(s.topic))}">${esc(s.topic)}</a></div>
    ${s.description ? `<section><h2>About</h2><p class="description">${esc(s.description)}</p></section>` : ""}
    ${list(s.chair.length > 1 ? "Chairs" : "Chair", s.chair)}
    ${papers}
    ${list(s.discussants.length > 1 ? "Discussants" : "Discussant", s.discussants)}
    ${changesById.has(s.id) ? `<section class="session-changes"><h2>Changed in program ${esc(changelog.to)}</h2>
      <ul class="chg">${changeItems(changesById.get(s.id)).join("")}</ul></section>` : ""}
    ${similar.length ? `<section><h2>Similar sessions</h2>${similar.map((x) => card(x)).join("")}</section>` : ""}
  </article>`;
  window.scrollTo(0, 0);
}

function renderPerson(key) {
  filtersEl.hidden = true;
  terms = [];
  const p = people.get(key);
  if (!p) { view.innerHTML = `<p>Person not found. <a href="#/">Back to the program</a></p>`; return; }
  const entries = [...p.entries].sort((a, b) => (a.session.date + a.session.start_time).localeCompare(b.session.date + b.session.start_time));
  view.innerHTML = `<article class="session-detail">
    <a class="back" href="javascript:history.back()">← Back</a>
    <h1>${esc(p.name)}</h1>
    ${p.affiliations.size ? `<p class="affs">${[...p.affiliations].map(affLink).join("; ")}</p>` : ""}
    <p class="muted">${entries.length} appearance${entries.length === 1 ? "" : "s"}</p>
    ${entries.map((e) => `<article class="card">${star(e.session)}<div class="meta"><strong>${esc(e.role)}</strong><span>${esc(e.session.day)} ${esc(timeRange(e.session))}</span><span>${esc(e.session.location)}</span></div>
      <h3><a href="#/session/${esc(e.session.id)}">${esc(e.session.title)}</a></h3>${e.paper ? `<div class="authors">${esc(e.paper)}</div>` : ""}</article>`).join("")}
  </article>`;
  window.scrollTo(0, 0);
}

function renderAffiliation(key) {
  filtersEl.hidden = true;
  terms = [];
  const a = affiliations.get(key);
  if (!a) { view.innerHTML = `<p>School or organization not found. <a href="#/">Back to the program</a></p>`; return; }
  document.title = `${a.name} · SPSA 2027`;
  const bySession = new Map();
  for (const e of a.entries) {
    if (!bySession.has(e.session.id)) bySession.set(e.session.id, { session: e.session, who: [] });
    bySession.get(e.session.id).who.push(e);
  }
  const list = sorted.filter((s) => bySession.has(s.id));
  let html = "", day = null;
  for (const s of list) {
    if (s.date !== day) { day = s.date; html += `<h2 class="day-heading">${esc(dateLabel(s.date))}</h2>`; }
    const who = bySession.get(s.id).who.map((e) =>
      `<a href="#/person/${esc(e.person)}">${esc(people.get(e.person).name)}</a> <span class="muted">(${esc(e.role.toLowerCase())})</span>`);
    html += card(s).replace("</article>", `<p class="who">${[...new Set(who)].join(", ")}</p></article>`);
  }
  const roster = [...a.people].map((k) => people.get(k)).sort((x, y) =>
    x.name.split(" ").at(-1).localeCompare(y.name.split(" ").at(-1)) || x.name.localeCompare(y.name));
  view.innerHTML = `<article class="session-detail">
    <a class="back" href="javascript:history.back()">← Back</a>
    <h1>${esc(a.name)}</h1>
    <p class="muted">${plural(a.people.size, "person")} · ${plural(list.length, "session")}</p>
    <section><h2>People</h2><ul class="roster">${roster.map((p) =>
      `<li><a href="#/person/${esc(slug(p.name))}">${esc(p.name)}</a></li>`).join("")}</ul></section>
    <section><h2>Sessions</h2>${html}</section>
  </article>`;
  window.scrollTo(0, 0);
}

// ---------- changes from the previous version ----------
const shortDay = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "short" });
const slotText = ([d, a, b]) => `${shortDay(d)} ${a}–${b}`;
const listText = (xs) => xs.map(esc).join("; ");
const paperLine = (p) => `${p.title ? `“${esc(p.title)}”` : "Participant"}${p.names.length ? ` <span class="authors">— ${listText(p.names)}</span>` : ""}`;

function changeItems(e) {
  if (e.kind === "added") return [`<li class="chg-add">New session</li>`];
  if (e.kind === "removed") return [`<li class="chg-del">Removed from the program (was ${esc(shortDay(e.date))} ${esc(e.start_time)}–${esc(e.end_time)}, ${esc(e.location)})</li>`];
  const out = [];
  for (const c of e.changes) {
    if (c.field === "time") out.push(`<li class="chg-move"><b>Time:</b> ${esc(slotText(c.from))} → ${esc(slotText(c.to))}</li>`);
    else if (c.field === "location") out.push(`<li class="chg-move"><b>Room:</b> ${esc(c.from)} → ${esc(c.to)}</li>`);
    else if (c.field === "title") out.push(`<li><b>Renamed</b> from “${esc(c.from)}”</li>`);
    else if (c.field === "topic") out.push(`<li><b>Topic:</b> ${esc(c.from)} → ${esc(c.to)}</li>`);
    else if (c.field === "description") out.push(`<li><b>Description</b> ${!c.to ? "removed" : !c.from ? "added" : "updated"}</li>`);
    else if (c.field === "chair" || c.field === "discussants") {
      const label = c.field === "chair" ? "Chair" : "Discussant";
      c.added.forEach((x) => out.push(`<li class="chg-add"><b>${label} added:</b> ${esc(x)}</li>`));
      c.removed.forEach((x) => out.push(`<li class="chg-del"><b>${label} removed:</b> ${esc(x)}</li>`));
    } else if (c.field === "papers") {
      c.added.forEach((p) => out.push(`<li class="chg-add"><b>Paper added:</b> ${paperLine(p)}</li>`));
      c.removed.forEach((p) => out.push(`<li class="chg-del"><b>Paper withdrawn:</b> ${paperLine(p)}</li>`));
    } else if (c.field === "authors") {
      out.push(`<li><b>Authors changed</b> on “${esc(c.paper)}”:${c.added.length ? ` added ${listText(c.added)}` : ""}${c.added.length && c.removed.length ? ";" : ""}${c.removed.length ? ` removed ${listText(c.removed)}` : ""}</li>`);
    }
  }
  return out;
}

const CHANGE_FILTERS = [
  ["", "All changes"],
  ["schedule", "Time & room", (e) => e.kind !== "changed" || e.changes.some((c) => ["time", "location", "title"].includes(c.field))],
  ["papers", "Papers", (e) => e.kind === "changed" && e.changes.some((c) => c.field === "papers" || c.field === "authors")],
  ["people", "Chairs & discussants", (e) => e.kind === "changed" && e.changes.some((c) => c.field === "chair" || c.field === "discussants")],
  ["mine", "My schedule", (e) => saved.has(e.id) || savedGone.includes(e.old_id)],
];

function renderChanges(params) {
  filtersEl.hidden = true;
  terms = [];
  document.title = "What's changed · SPSA 2027";
  if (!changelog) { view.innerHTML = `<p>No change list is available. <a href="#/">Back to the program</a></p>`; return; }
  const show = params.get("show") || "";
  const test = CHANGE_FILTERS.find(([k]) => k === show)?.[2] || (() => true);
  const list = changeLog.filter(test);

  const count = (f) => changeLog.reduce((n, e) => n + (e.changes || []).filter((c) => c.field === "papers")
    .reduce((m, c) => m + c[f].length, 0), 0);
  const changed = changeLog.filter((e) => e.kind === "changed");
  const moved = changed.filter(CHANGE_FILTERS[1][2]).length;
  const removed = changeLog.filter((e) => e.kind === "removed").length;
  const added = changeLog.filter((e) => e.kind === "added").length;
  let html = "", day = null;
  for (const e of list) {
    if (e.date !== day) { day = e.date; html += `<h2 class="day-heading">${esc(dateLabel(e.date))}</h2>`; }
    const s = e.id && byId.get(e.id);
    html += `<article class="card change ${e.kind}">${s ? star(s) : ""}
      <h3>${s ? `<a href="#/session/${esc(s.id)}">${esc(s.title)}</a>` : `<s>${esc(e.title)}</s>`}</h3>
      ${s ? `<div class="meta"><span>${esc(s.day)} ${esc(timeRange(s))}</span><span>${esc(s.location)}</span><span>${esc(s.topic)}</span></div>`
          : `<div class="meta"><span>${esc(e.topic)}</span></div>`}
      <ul class="chg">${changeItems(e).join("")}</ul></article>`;
  }
  view.innerHTML = `<article class="session-detail">
    <h1>What's changed</h1>
    <p class="muted">From program ${esc(changelog.from)} to ${esc(changelog.to)}:
      ${plural(changed.length, "session")} changed${added ? `, ${added} added` : ""}${removed ? `, ${removed} removed` : ""}.
      ${moved} changed time, room or title; ${plural(count("added"), "paper")} added and ${plural(count("removed"), "paper")} withdrawn.</p>
    <div class="chg-filters" role="group" aria-label="Show">${CHANGE_FILTERS.map(([k, label]) =>
      `<a class="btn${k === show ? " on" : ""}" href="#/changes${k ? "?show=" + k : ""}">${label}</a>`).join("")}</div>
    ${html || `<p class="muted">${show === "mine" ? "None of your saved sessions changed." : "Nothing in this group."}</p>`}
  </article>`;
  window.scrollTo(0, 0);
}

function renderMy(params) {
  filtersEl.hidden = true;
  terms = [];
  const shared = (params.get("ids") || "").split(",").map(migrateId).filter((id) => byId.has(id));
  const viewingShared = params.has("ids");
  const ids = viewingShared ? shared : [...saved];
  const list = sorted.filter((s) => ids.includes(s.id));
  document.title = viewingShared ? "Shared schedule · SPSA 2027" : "My schedule · SPSA 2027";

  let html = "", day = null;
  for (const s of list) {
    if (s.date !== day) { day = s.date; html += `<h2 class="day-heading">${esc(dateLabel(s.date))}</h2>`; }
    const clash = list.filter((o) => overlaps(s, o));
    const changed = !viewingShared && changesById.has(s.id) ? `<p class="changed-flag"><a href="#/session/${esc(s.id)}">Changed in ${esc(changelog.to)}</a></p>` : "";
    html += card(s).replace("</article>", changed + "</article>").replace("</article>", clash.length
      ? `<p class="conflict">Overlaps with ${clash.map((o) => `<a href="#/session/${esc(o.id)}">${esc(o.title)}</a>`).join(", ")}</p></article>`
      : "</article>");
  }

  const newOnes = shared.filter((id) => !saved.has(id)).length;
  const actions = viewingShared
    ? `<p class="muted">Someone shared ${list.length} session${list.length === 1 ? "" : "s"} with you.</p>
       <div class="my-actions">
         ${newOnes ? `<button class="btn" id="import-shared">Add ${newOnes === list.length ? "all" : `${newOnes} new`} to my schedule</button>` : `<span class="muted">All of these are already in your schedule.</span>`}
         <a class="btn" href="#/my">Go to my schedule</a>
       </div>`
    : list.length
      ? `<p class="muted">Saved in this browser only. Use a share link to move it to another device or send it to someone.</p>
         <div class="my-actions">
           <button class="btn" id="dl-ics">Download calendar (.ics)</button>
           <button class="btn" id="share-link">Copy share link</button>
           <button class="btn subtle" id="clear-my">Clear all</button>
           <span id="my-msg" class="muted" role="status"></span>
         </div>`
      : "";

  const changedMine = viewingShared ? [] : list.filter((s) => changesById.has(s.id));
  const notices = viewingShared ? "" : [
    savedGone.length ? `<div class="notice">No longer in the program: ${savedGone.map((id) => `<s>${esc(removedById.get(id).title)}</s>`).join(", ")}.
      <button class="btn subtle" id="dismiss-gone">Remove from my schedule</button></div>` : "",
    changedMine.length ? `<div class="notice">${plural(changedMine.length, "saved session")} changed in program ${esc(changelog.to)}.
      <a href="#/changes?show=mine">See what changed</a></div>` : "",
  ].join("");

  view.innerHTML = `<article class="session-detail">
    <h1>${viewingShared ? "Shared schedule" : "My schedule"}</h1>
    ${notices}
    ${actions}
    ${html || (viewingShared ? `<p class="muted">This link has no sessions in it.</p>`
      : `<p class="muted">No sessions saved yet. Tap ☆ on any session to add it here.</p>`)}
  </article>`;

  $("#dismiss-gone")?.addEventListener("click", () => {
    savedGone = [];
    persist();
    render();
  });
  $("#import-shared")?.addEventListener("click", () => {
    shared.forEach((id) => saved.add(id));
    persist();
    location.hash = "#/my";
  });
  $("#dl-ics")?.addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([buildIcs(list)], { type: "text/calendar" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: "spsa2027-my-schedule.ics" });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $("#share-link")?.addEventListener("click", async () => {
    const link = `${location.href.split("#")[0]}#/my?ids=${list.map((s) => s.id).join(",")}`;
    const msg = $("#my-msg");
    try { await navigator.clipboard.writeText(link); msg.textContent = "Link copied."; }
    catch { window.prompt("Copy this link:", link); }
  });
  $("#clear-my")?.addEventListener("click", () => {
    if (!confirm(`Remove all ${list.length} sessions from your schedule?`)) return;
    saved.clear();
    persist();
    render();
  });
  window.scrollTo(0, 0);
}

function renderTopic(key, params) {
  const topic = topics.find((t) => slug(t) === key);
  if (!topic) { view.innerHTML = `<p>Topic not found. <a href="#/">Back to the program</a></p>`; return; }
  history.replaceState(null, "", `#/?topic=${encodeURIComponent(topic)}`);
  render();
}

async function render() {
  const { parts, params } = parseHash();
  const [kind, arg] = parts;
  document.title = "SPSA 2027 Program";
  if (kind === "session" && !byId.has(arg) && renamedIds.has(arg)) {
    history.replaceState(null, "", `#/session/${renamedIds.get(arg)}`);
    return render();
  }
  if (kind === "session") renderSession(arg, params);
  else if (kind === "changes") renderChanges(params);
  else if (kind === "person") renderPerson(arg);
  else if (kind === "topic") renderTopic(arg, params);
  else if (kind === "my") renderMy(params);
  else if (kind === "affiliation") renderAffiliation(arg);
  else await renderHome(params);
  view.querySelectorAll("[data-save]").forEach(syncStar);
}

// ---------- events ----------
let debounce;
qInput.addEventListener("input", () => {
  clearTimeout(debounce);
  debounce = setTimeout(() => setParams({ q: qInput.value.trim() }), 250);
});
$("#search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  clearTimeout(debounce);
  setParams({ q: qInput.value.trim() });
});
document.querySelectorAll('input[name="mode"]').forEach((r) =>
  r.addEventListener("change", () => {
    if (r.value !== "keyword" && modelState === "idle") startModel();
    setParams({ mode: r.value });
  }));
window.addEventListener("hashchange", render);
view.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-save]");
  if (btn) { e.preventDefault(); toggleSaved(btn.dataset.save); }
});
// Keep other open tabs in step.
window.addEventListener("storage", (e) => {
  if (e.key !== SAVE_KEY) return;
  saved = loadSaved();
  updateNav();
  render();
});
updateNav();

render();
