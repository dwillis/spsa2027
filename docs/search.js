// Keyword (MiniSearch), semantic (EmbeddingGemma vectors) and hybrid search.
import MiniSearch from "https://cdn.jsdelivr.net/npm/minisearch@7.2.0/dist/es/index.js";
import { loadEmbedder, embed } from "./embed.js";
export { MiniSearch };

const RRF_K = 60;
const TOP_N = 50;

export class Search {
  constructor(sessions, units, meta, vectorsBuf) {
    this.sessions = sessions;
    this.byId = new Map(sessions.map((s) => [s.id, s]));
    this.units = units;
    this.meta = meta;
    this.q8 = new Int8Array(vectorsBuf);
    this.scales = Float32Array.from(meta.scales);
    this.sessionUnit = new Map(units.filter((u) => u.type === "session").map((u) => [u.session_id, u.id]));
    this.embedder = null;
    this.mini = new MiniSearch({
      fields: ["title", "papers", "people", "affiliations", "topic", "location", "description"],
      storeFields: [],
      searchOptions: {
        prefix: true,
        fuzzy: 0.2,
        combineWith: "AND",
        // Affiliations are down-weighted: many contain place names ("Florida")
        // that would otherwise outrank sessions actually about the place.
        boost: { title: 3, people: 2, papers: 1.5, topic: 1.2, affiliations: 0.3, location: 0.5 },
      },
    });
    this.mini.addAll(units.map((u) => this.unitFields(u)));
  }

  unitFields(u) {
    const s = this.byId.get(u.session_id);
    const names = (ps) => ps.map((p) => p.name).join(" ");
    const affs = (ps) => ps.map((p) => p.affiliation || "").join(" ");
    if (u.type === "paper") {
      const p = s.participants[u.paper_index];
      return { id: u.id, title: p.title, papers: "", people: names(p.names), affiliations: affs(p.names),
               topic: s.topic, location: s.location, description: "" };
    }
    // Session units index everything except paper authors, which belong to paper units.
    // (Meetings/roundtables list people under untitled participant entries; include those.)
    const untitled = s.participants.filter((p) => !p.title).flatMap((p) => p.names);
    const people = [...s.chair, ...s.discussants, ...untitled];
    return { id: u.id, title: s.title, papers: s.participants.map((p) => p.title || "").join(" "),
             people: names(people), affiliations: affs(people), topic: s.topic, location: s.location,
             description: s.description || "" };
  }

  get semanticReady() { return !!this.embedder; }

  async loadModel(onProgress) {
    this.embedder = await loadEmbedder(this.meta.browser_model, { dtype: this.meta.browser_dtype || "q4", onProgress });
    return this.embedder;
  }

  keyword(q) {
    let hits = this.mini.search(q);
    if (!hits.length) hits = this.mini.search(q, { combineWith: "OR" });
    return hits.slice(0, TOP_N).map((h) => h.id);
  }

  /** True when every query term matched a person's name exactly in the top keyword hit.
   *  Names carry no meaning for the embedding model, so hybrid search sticks to keywords. */
  isNameQuery(q) {
    const [top] = this.mini.search(q, { fuzzy: false, prefix: false });
    if (!top) return false;
    const terms = MiniSearch.getDefault("tokenize")(q).map((t) => t.toLowerCase()).filter(Boolean);
    return terms.length > 0 && terms.every((t) => (top.match[t] || []).includes("people"));
  }

  /** Dot product of a query vector against every unit; returns [unitId, score] best first. */
  scoreAll(vec, n = TOP_N) {
    const { dim } = this.meta, q8 = this.q8, scales = this.scales;
    const scores = new Float32Array(this.units.length);
    for (let i = 0; i < scores.length; i++) {
      let dot = 0;
      const off = i * dim;
      for (let j = 0; j < dim; j++) dot += q8[off + j] * vec[j];
      scores[i] = dot * scales[i];
    }
    const idx = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]);
    return idx.slice(0, n).map((i) => [i, scores[i]]);
  }

  async semantic(q) {
    const prompt = this.meta.query_prompt.replace("{query}", q);
    const [vec] = await embed(this.embedder, [prompt], this.meta.dim);
    return this.scoreAll(vec).map(([id]) => id);
  }

  /** Run a search; returns sessions ranked, each with the matching paper indexes. */
  async run(q, mode) {
    let ranked;
    if (mode === "keyword" || !this.embedder || (mode === "hybrid" && this.isNameQuery(q))) {
      ranked = this.keyword(q);
    } else if (mode === "semantic") {
      ranked = await this.semantic(q);
    } else {
      const [kw, sem] = [this.keyword(q), await this.semantic(q)];
      const score = new Map();
      for (const list of [kw, sem]) list.forEach((id, r) => score.set(id, (score.get(id) || 0) + 1 / (RRF_K + r + 1)));
      ranked = [...score.keys()].sort((a, b) => score.get(b) - score.get(a)).slice(0, TOP_N);
    }
    return this.groupBySession(ranked);
  }

  groupBySession(unitIds) {
    const groups = new Map();
    for (const id of unitIds) {
      const u = this.units[id];
      if (!groups.has(u.session_id)) groups.set(u.session_id, { session: this.byId.get(u.session_id), papers: [] });
      if (u.type === "paper") groups.get(u.session_id).papers.push(u.paper_index);
    }
    return [...groups.values()];
  }

  /** Sessions most similar to a session, using the stored session vectors. */
  similarSessions(sessionId, n = 5) {
    const uid = this.sessionUnit.get(sessionId);
    if (uid === undefined) return [];
    const { dim } = this.meta;
    const vec = new Float32Array(dim);
    for (let j = 0; j < dim; j++) vec[j] = this.q8[uid * dim + j] * this.scales[uid];
    const out = [];
    for (const [id] of this.scoreAll(vec, 200)) {
      const u = this.units[id];
      if (u.type !== "session" || u.session_id === sessionId) continue;
      const s = this.byId.get(u.session_id);
      if (s.topic === "Meetings") continue;
      out.push(s);
      if (out.length === n) break;
    }
    return out;
  }
}
