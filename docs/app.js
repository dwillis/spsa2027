// SPSA 2027 program browser: data loading, hash routing, views, filters.
import { Search } from "./search.js";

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

function person(p) {
  return `<a href="#/person/${esc(slug(p.name))}">${highlight(p.name)}</a>${p.affiliation ? `, <span class="aff">${highlight(p.affiliation)}</span>` : ""}`;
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
const search = new Search(sessions, units, meta, vecBuf);
const byId = search.byId;

const people = new Map(); // slug -> {name, entries: [{session, role, paper}]}
for (const s of sessions) {
  const add = (p, role, paper = null) => {
    const k = slug(p.name);
    if (!people.has(k)) people.set(k, { name: p.name, entries: [] });
    people.get(k).entries.push({ session: s, role, paper });
  };
  s.chair.forEach((p) => add(p, "Chair"));
  s.participants.forEach((pp) => pp.names.forEach((p) => add(p, pp.title ? "Presenter" : "Participant", pp.title)));
  s.discussants.forEach((p) => add(p, "Discussant"));
}

const uniq = (xs) => [...new Set(xs)].filter(Boolean).sort((a, b) => a.localeCompare(b));
const days = [...new Map(sessions.map((s) => [s.date, s.day]))].sort();
const topics = uniq(sessions.map((s) => s.topic));
const locations = uniq(sessions.map((s) => s.location));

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
  return `<article class="card">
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
  view.innerHTML = `<p class="result-summary">${groups.length} matching sessions${esc(note)}</p>` +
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
    <div class="meta"><span>${esc(dateLabel(s.date))}, ${esc(timeRange(s))}</span><span>${esc(s.location)}</span>
      <a class="topic-tag" href="#/topic/${esc(slug(s.topic))}">${esc(s.topic)}</a></div>
    ${s.description ? `<section><h2>About</h2><p class="description">${esc(s.description)}</p></section>` : ""}
    ${list(s.chair.length > 1 ? "Chairs" : "Chair", s.chair)}
    ${papers}
    ${list(s.discussants.length > 1 ? "Discussants" : "Discussant", s.discussants)}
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
    <p class="muted">${entries.length} appearance${entries.length === 1 ? "" : "s"}</p>
    ${entries.map((e) => `<article class="card"><div class="meta"><strong>${esc(e.role)}</strong><span>${esc(e.session.day)} ${esc(timeRange(e.session))}</span><span>${esc(e.session.location)}</span></div>
      <h3><a href="#/session/${esc(e.session.id)}">${esc(e.session.title)}</a></h3>${e.paper ? `<div class="authors">${esc(e.paper)}</div>` : ""}</article>`).join("")}
  </article>`;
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
  if (kind === "session") renderSession(arg, params);
  else if (kind === "person") renderPerson(arg);
  else if (kind === "topic") renderTopic(arg, params);
  else await renderHome(params);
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

render();
