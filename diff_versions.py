#!/usr/bin/env python3
"""Compare two versions of the program and write the changes for the site's
"What's changed" page.

Usage:
    python diff_versions.py OLD_SESSIONS NEW_SESSIONS FROM_LABEL TO_LABEL [OUT]

OLD_SESSIONS and NEW_SESSIONS are docs/data/sessions.json files (with ids),
for example the previous one from git:

    git show <old-commit>:docs/data/sessions.json > /tmp/old.json
    python diff_versions.py /tmp/old.json docs/data/sessions.json v2.0 v4.0

OUT defaults to docs/data/changes.json.

Sessions are matched by id (date, start time and title). A session left
unmatched on both sides is paired when it kept its title on the same day
(it moved) or kept its day, time and room (it was renamed). The rest are
added or removed.
"""

import json
import sys
from datetime import date

from normalize import affiliation_key, fold


def people(ps):
    return [p["name"] + (f", {p['affiliation']}" if p["affiliation"] else "") for p in ps]


def person_diff(a, b):
    """(added, removed) between two people lists, ignoring differences that are
    only in how a name or school is written ("at El Paso" vs ", El Paso")."""
    key = lambda p: (" ".join(fold(p["name"]).split()), affiliation_key(p["affiliation"] or ""))
    ka, kb = {key(p) for p in a}, {key(p) for p in b}
    return people([p for p in b if key(p) not in ka]), people([p for p in a if key(p) not in kb])


def paper_key(p):
    return p["title"] or " / ".join(n["name"] for n in p["names"])


def compare(a, b):
    """Changes from session a to session b, as a list of dicts."""
    out = []
    if a["title"] != b["title"]:
        out.append({"field": "title", "from": a["title"], "to": b["title"]})
    if (a["date"], a["start_time"], a["end_time"]) != (b["date"], b["start_time"], b["end_time"]):
        out.append({"field": "time", "from": [a["date"], a["start_time"], a["end_time"]],
                    "to": [b["date"], b["start_time"], b["end_time"]]})
    for f in ("location", "topic"):
        if a[f] != b[f]:
            out.append({"field": f, "from": a[f], "to": b[f]})
    if (a.get("description") or "") != (b.get("description") or ""):
        out.append({"field": "description", "from": a.get("description"), "to": b.get("description")})
    for f in ("chair", "discussants"):
        added, removed = person_diff(a[f], b[f])
        if added or removed:
            out.append({"field": f, "added": added, "removed": removed})

    pa = {paper_key(p): p for p in a["participants"]}
    pb = {paper_key(p): p for p in b["participants"]}
    added = [{"title": p["title"], "names": people(p["names"])} for k, p in pb.items() if k not in pa]
    removed = [{"title": p["title"], "names": people(p["names"])} for k, p in pa.items() if k not in pb]
    if added or removed:
        out.append({"field": "papers", "added": added, "removed": removed})
    for k, p in pb.items():
        if k in pa and p["title"]:
            added, removed = person_diff(pa[k]["names"], p["names"])
            if added or removed:
                out.append({"field": "authors", "paper": p["title"], "added": added, "removed": removed})
    return out


def diff(old, new):
    o = {s["id"]: s for s in old}
    n = {s["id"]: s for s in new}
    gone = [s for s in old if s["id"] not in n]
    fresh = [s for s in new if s["id"] not in o]

    pairs = [(o[i], n[i]) for i in n if i in o]
    for match in (lambda a, b: a["title"] == b["title"] and a["date"] == b["date"],
                  lambda a, b: (a["date"], a["start_time"], a["location"]) == (b["date"], b["start_time"], b["location"])):
        for a in list(gone):
            b = next((b for b in fresh if match(a, b)), None)
            if b:
                pairs.append((a, b))
                gone.remove(a)
                fresh.remove(b)

    entries = []
    for a, b in pairs:
        changes = compare(a, b)
        if changes:
            entries.append({"kind": "changed", "id": b["id"], "old_id": a["id"] if a["id"] != b["id"] else None,
                            "title": b["title"], "date": b["date"], "start_time": b["start_time"],
                            "changes": changes})
    for s in fresh:
        entries.append({"kind": "added", "id": s["id"], "title": s["title"], "date": s["date"],
                        "start_time": s["start_time"]})
    for s in gone:
        entries.append({"kind": "removed", "old_id": s["id"], "title": s["title"], "date": s["date"],
                        "start_time": s["start_time"], "end_time": s["end_time"], "location": s["location"],
                        "topic": s["topic"]})
    entries.sort(key=lambda e: (e["date"], e["start_time"], e["title"]))
    return entries


def main():
    if len(sys.argv) not in (5, 6):
        sys.exit(__doc__)
    old_path, new_path, from_label, to_label = sys.argv[1:5]
    out = sys.argv[5] if len(sys.argv) == 6 else "docs/data/changes.json"
    old = json.load(open(old_path, encoding="utf-8"))
    new = json.load(open(new_path, encoding="utf-8"))
    entries = diff(old, new)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"from": from_label, "to": to_label, "generated": date.today().isoformat(),
                   "entries": entries}, f, ensure_ascii=False, separators=(",", ":"))
    kinds = {k: sum(e["kind"] == k for e in entries) for k in ("added", "removed", "changed")}
    print(f"{from_label} -> {to_label}: {kinds} written to {out}")


if __name__ == "__main__":
    main()
