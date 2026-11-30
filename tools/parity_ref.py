#!/usr/bin/env python3
"""Write reference Ollama embeddings for tools/parity.html to compare
against the browser (ONNX) model. Run from the repo root with Ollama up:

    python tools/parity_ref.py
"""

import json

import numpy as np
import requests

meta = json.load(open("docs/data/embeddings.json"))
sessions = json.load(open("docs/data/sessions.json"))

queries = [
    "young voters becoming conservative",
    "teaching undergraduates statistics",
    "hurricanes and disaster response",
    "AI chatbots in local government",
    "Supreme Court legitimacy",
]
docs = [
    meta["doc_prompt"].format(
        title=s["title"],
        text=f"Topic: {s['topic']}",
    )
    for s in sessions[100:105]
]
texts = [meta["query_prompt"].format(query=q) for q in queries] + docs

r = requests.post("http://localhost:11434/api/embed",
                  json={"model": meta["ollama_model"], "input": texts}, timeout=120)
r.raise_for_status()
vecs = np.array(r.json()["embeddings"], dtype=np.float32)[:, :meta["dim"]]
vecs /= np.linalg.norm(vecs, axis=1, keepdims=True)

json.dump({"texts": texts, "vectors": vecs.round(6).tolist()},
          open("tools/parity_ref.json", "w"))
print(f"Wrote {len(texts)} reference vectors to tools/parity_ref.json")
