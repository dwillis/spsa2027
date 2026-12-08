#!/usr/bin/env python3
"""Build the static site's data files from sessions.json.

Usage:
    python build_index.py [sessions.json] [docs/data]

Requires a running Ollama with the `embeddinggemma:latest` model pulled:
    ollama pull embeddinggemma

Writes:
    docs/data/sessions.json    sessions with stable ids
    docs/data/docs.json        search units (one per session and per titled paper)
    docs/data/embeddings.bin   int8 vectors, row-major, one row per search unit
    docs/data/embeddings.json  model, prompts, dims, per-row scales

Embeddings are cached by text hash in .embed_cache.json, so a rebuild only
embeds new or changed text.
"""

import hashlib
import json
import os
import re
import sys
import unicodedata

import numpy as np
import requests

from normalize import normalize

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://localhost:11434")
OLLAMA_MODEL = "embeddinggemma:latest"
BROWSER_MODEL = "onnx-community/embeddinggemma-300m-ONNX"
# q4 (~197 MB): mean top-10 overlap with Ollama 8.2/10, min cosine 0.978.
# q8 (~309 MB): min cosine 0.996. See tools/parity.html.
BROWSER_DTYPE = "q4"
DIM = 256  # Matryoshka truncation of the 768-dim output
BATCH = 64
CACHE_PATH = ".embed_cache.json"

# EmbeddingGemma task prompts. The browser reads these from embeddings.json,
# so both sides always build query/document text the same way.
DOC_PROMPT = "title: {title} | text: {text}"
QUERY_PROMPT = "task: search result | query: {query}"


def slugify(text, max_len=60):
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return text[:max_len].rstrip("-") or "x"


def clean_topic(topic):
    """The program prints some topics twice, e.g.
    'Campaigns & Elections/Campaigns and Elections' -> 'Campaigns & Elections'."""
    if topic and "/" in topic:
        a, b = topic.split("/", 1)
        norm = lambda t: re.sub(r"\W+", " ", t.replace("&", "and")).lower().strip()
        if norm(a) == norm(b):
            return a.strip()
    return topic


def assign_ids(sessions):
    seen = {}
    for s in sessions:
        s["topic"] = clean_topic(s["topic"])
        base = f"{s['date']}-{s['start_time'].replace(':', '')}-{slugify(s['title'])}"
        n = seen.get(base, 0)
        seen[base] = n + 1
        s["id"] = base if n == 0 else f"{base}-{n + 1}"
    return sessions


def build_units(sessions):
    """Return (search units, document texts to embed).

    A unit only points at its session (and paper); the browser builds the
    keyword-search fields from sessions.json, so text isn't shipped twice.
    People's names are left out of the embedded text on purpose: keyword
    search handles names, and they add noise to semantic matching."""
    units, texts = [], []
    for s in sessions:
        paper_titles = [p["title"] for p in s["participants"] if p["title"]]

        units.append({"type": "session", "session_id": s["id"], "paper_index": None})
        body = ". ".join(x for x in [
            f"Topic: {s['topic']}" if s["topic"] else "",
            s.get("description", ""),
            ("Papers: " + "; ".join(paper_titles)) if paper_titles else "",
        ] if x)
        texts.append(DOC_PROMPT.format(title=s["title"], text=body or s["title"]))

        for i, p in enumerate(s["participants"]):
            if not p["title"]:
                continue  # meetings/roundtables: people only, covered by the session unit
            units.append({"type": "paper", "session_id": s["id"], "paper_index": i})
            body = f"Paper in the session \"{s['title']}\" ({s['topic']})"
            texts.append(DOC_PROMPT.format(title=p["title"], text=body))
    for i, u in enumerate(units):
        u["id"] = i
    return units, texts


def load_cache():
    try:
        with open(CACHE_PATH, encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return {}


def ollama_embed(batch):
    try:
        r = requests.post(f"{OLLAMA_URL}/api/embed",
                          json={"model": OLLAMA_MODEL, "input": batch}, timeout=300)
    except requests.ConnectionError:
        sys.exit(f"Could not reach Ollama at {OLLAMA_URL}. Is it running?")
    if r.status_code == 404 or "not found" in r.text.lower():
        sys.exit(f"Ollama model {OLLAMA_MODEL} not found. Run: ollama pull embeddinggemma")
    r.raise_for_status()
    return r.json()["embeddings"]


def embed_all(texts):
    cache = load_cache()
    key = lambda t: hashlib.sha256(f"{OLLAMA_MODEL}\n{t}".encode()).hexdigest()
    missing = list(dict.fromkeys(t for t in texts if key(t) not in cache))
    print(f"{len(texts)} texts, {len(texts) - len(missing)} cached, {len(missing)} to embed")
    for start in range(0, len(missing), BATCH):
        batch = missing[start:start + BATCH]
        for t, vec in zip(batch, ollama_embed(batch)):
            cache[key(t)] = vec
        print(f"  embedded {min(start + BATCH, len(missing))}/{len(missing)}")
    if missing:
        with open(CACHE_PATH, "w", encoding="utf-8") as f:
            json.dump(cache, f)
    return np.array([cache[key(t)] for t in texts], dtype=np.float32)


def truncate_and_quantize(vectors):
    v = vectors[:, :DIM]
    v = v / np.linalg.norm(v, axis=1, keepdims=True)
    scales = np.abs(v).max(axis=1) / 127.0
    q = np.round(v / scales[:, None]).clip(-127, 127).astype(np.int8)
    return q, scales


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else "sessions.json"
    out_dir = sys.argv[2] if len(sys.argv) > 2 else os.path.join("docs", "data")
    os.makedirs(out_dir, exist_ok=True)

    with open(src, encoding="utf-8") as f:
        sessions = assign_ids(normalize(json.load(f)))
    units, texts = build_units(sessions)
    q, scales = truncate_and_quantize(embed_all(texts))

    def write_json(name, obj):
        with open(os.path.join(out_dir, name), "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))

    write_json("sessions.json", sessions)
    write_json("docs.json", units)
    q.tofile(os.path.join(out_dir, "embeddings.bin"))
    write_json("embeddings.json", {
        "ollama_model": OLLAMA_MODEL,
        "browser_model": BROWSER_MODEL,
        "browser_dtype": BROWSER_DTYPE,
        "dim": DIM,
        "count": len(units),
        "query_prompt": QUERY_PROMPT,
        "doc_prompt": DOC_PROMPT,
        "scales": [round(float(s), 8) for s in scales],
    })
    print(f"Wrote {len(sessions)} sessions and {len(units)} search units to {out_dir}")


if __name__ == "__main__":
    main()
