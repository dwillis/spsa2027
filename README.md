# SPSA 2027 Program Browser

A static site for browsing and searching the sessions of the 2027 Southern Political Science Association annual conference (St. Pete Beach, January 13–16, 2027). It supports keyword, semantic and hybrid search. It runs entirely on GitHub Pages: no server and no API keys.

## How it works

```
2027SPSAprogram4.0.pdf ─► parse_sessions.py ─► sessions.json
sessions.json ─► build_index.py (Ollama embeddinggemma) ─► docs/data/*
docs/ (static HTML/JS) ─► GitHub Pages
```

- **`parse_sessions.py`** reads the program PDF with PyMuPDF and writes `sessions.json`. Each session has day, date, times (24h), location, title, topic, chair, participants (papers with authors), discussants and an optional description.
- **`normalize.py`** standardizes people's names and affiliations, which come from what each participant typed: ALL-CAPS and lower-case names get title case, forms of one person's name are merged ("Steve Lem" and "Steve B. Lem" at the same school; "DIANA ORCES" and "Diana Orcés"), and forms of one school are merged ("UNC Charlotte", "University of North Carolina Charlotte" and "The University of North Carolina at Charlotte"). Abbreviations and typos it can't work out on its own are listed in `NAME_ALIASES` and `AFFILIATION_ALIASES`. `build_index.py` runs it on every build; `python normalize.py docs/data/sessions.json` applies it to the site data on its own, with no Ollama needed, and prints each change.
- **`diff_versions.py`** compares the previous version's `docs/data/sessions.json` (from git) with the new one and writes `docs/data/changes.json` for the site's *What's changed* page: sessions added, removed, moved or renamed, and changes to rooms, descriptions, chairs, discussants, papers and authors. People are compared by normalized name and school, so a school written two ways isn't reported as a change.
- **`build_index.py`** adds stable session ids and builds search units: one per session and one per titled paper, 1,724 in all. It embeds them with `embeddinggemma:latest` through a local Ollama, keeps the first 256 of the 768 dimensions, quantizes to int8 (about 460 KB) and writes `docs/data/`. Embeddings are cached by text hash in `.embed_cache.json`, so a rebuild only embeds new or changed text.
- **The site** (`docs/`) is plain HTML, CSS and ES modules:
  - *Keyword* search uses [MiniSearch](https://lucaong.github.io/minisearch/), with prefix and fuzzy matching.
  - *Semantic* search embeds the query in the browser with the ONNX build of the same model ([`onnx-community/embeddinggemma-300m-ONNX`](https://huggingface.co/onnx-community/embeddinggemma-300m-ONNX), q4, about 200 MB, on WebGPU; q8, about 300 MB, in browsers without WebGPU, since the WASM backend can't run the q4 build; cached after the first load) through Transformers.js, then compares it against every stored vector.
  - *Hybrid* search (the default) merges the keyword and semantic rankings with reciprocal rank fusion. Queries that match a person's name use the keyword results alone.
  - On phones and data-saver connections, the model loads only after the visitor opts in. If it can't load, the site falls back to keyword search.
  - Session pages list "Similar sessions" using the stored vectors.
  - *People and schools*: a search that matches a person's name or an affiliation lists them above the session results. Each affiliation links to a page (`#/affiliation/…`) with everyone from that school or organization and the sessions they appear in.
  - *What's changed* (`#/changes`) lists every change from the previous version of the program, with filters for time and room, papers, chairs and discussants, and the visitor's own saved sessions. Changed sessions also say so on their own page. Saved sessions and old links follow sessions that moved or were renamed; saved sessions that were dropped are listed on the My schedule page.
  - *My schedule*: the ☆ on any session saves it to a personal schedule kept in the browser's `localStorage` (no account, nothing sent anywhere). The `#/my` page flags overlapping sessions, downloads the schedule as an `.ics` calendar file, and copies a share link (`#/my?ids=…`) that opens the schedule on another device or for someone else, who can add it to their own.

## Rebuilding the data

```bash
pip install -r requirements.txt
ollama pull embeddinggemma
python parse_sessions.py 2027SPSAprogram4.0.pdf sessions.json
python build_index.py
```

To list what changed since the version the site last showed, before committing:

```bash
git show HEAD:docs/data/sessions.json > /tmp/old.json
python diff_versions.py /tmp/old.json docs/data/sessions.json v4.0 v5.0
```

Then commit `docs/`.

## Running locally

```bash
python3 -m http.server 8000
```

Open http://localhost:8000/docs/.

## Checking that the browser and Ollama embeddings match

The browser model has to produce vectors close to Ollama's, or semantic search would compare mismatched vectors. To check:

```bash
python tools/parity_ref.py
```

Then open http://localhost:8000/tools/parity.html?dtype=q4. The page reports the cosine similarity for each sample text and the top-10 result overlap.

| dtype | download | min cosine | mean top-10 overlap |
|---|---|---|---|
| q4 (default) | ~197 MB | 0.978 | 8.2 / 10 |
| q8 | ~309 MB | 0.996 | — |

The site always uses q8 on browsers without WebGPU. To trade download size for closer results everywhere, set `BROWSER_DTYPE = "q8"` in `build_index.py` and rerun it.

## Deploying to GitHub Pages

Live at http://thescoop.org/spsa2027/. Pages deploys from branch `main`, folder `/docs` (Settings → Pages).
