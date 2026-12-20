#!/usr/bin/env python3
"""Standardize people's names and affiliations in the parsed program.

The program is built from what each participant typed into the submission
system, so the same person or school can appear in several forms:
"DIANA ORCES" and "Diana Orcés", "Steve Lem" and "Steve B. Lem",
"UNC Charlotte" and "University of North Carolina at Charlotte".

build_index.py runs this on every build. It can also be run on its own to
rewrite a sessions file in place, which needs no Ollama because names and
affiliations are not part of the embedded text:

    python normalize.py docs/data/sessions.json

Rules, in order:
  0. Known misspellings of a person's name are corrected (NAME_ALIASES).
  1. Paper titles that wrapped onto a line the parser took for a person are
     put back together (TITLE_FIXES).
  2. Affiliations: known abbreviations and typos are mapped to a full name
     (AFFILIATION_ALIASES); then forms that differ only in case, accents,
     punctuation, "&"/"and", or a "The"/"at" are merged into the form used
     most often.
  3. Names in ALL CAPS or all lower case are put in title case; a single
     shouted surname ("Yike CHEN") or lower-case first name is fixed too.
  4. Forms of one person's name are merged when they are the same apart
     from case and accents, or when they share a first and last name and an
     affiliation and differ only by a middle name or initial. The merged form
     keeps accents and the fullest middle name.
"""

import collections
import json
import re
import sys
import unicodedata

# A wrapped paper title the parser read as a person:
# (bad name, bad affiliation) -> text to append to the paper's title.
TITLE_FIXES = {
    ("Authority (NDMA)", "Pakistan"): "Authority (NDMA), Pakistan",
}

# Misspellings of one person's name that the rules below can't catch:
# (name as printed, affiliation as printed) -> the name to use.
NAME_ALIASES = {
    ("Bryson Lyon", "Florida State University"): "Bryson Lyons",
}

# Abbreviations and typos -> the full name used elsewhere in the program.
AFFILIATION_ALIASES = {
    "-": None,
    "N/A": None,
    "BYU": "Brigham Young University",
    "FSU": "Florida State University",
    "JMU": "James Madison University",
    "MIT": "Massachusetts Institute of Technology",
    "NCAT": "North Carolina A&T State University",
    "NYU": "New York University",
    "UCF": "University of Central Florida",
    "UCLA": "University of California, Los Angeles",
    "UGA": "University of Georgia",
    "UMBC": "University of Maryland Baltimore County",
    "UVA": "University of Virginia",
    "A&M Texarkana": "Texas A&M University-Texarkana",
    "st edwards university": "St. Edward's University",
    "LSU": "Louisiana State University",
    "UNC Chapel Hill": "University of North Carolina at Chapel Hill",
    "UNC Charlotte": "University of North Carolina at Charlotte",
    "UNC Charotte": "University of North Carolina at Charlotte",
    "UNC Greensboro": "University of North Carolina at Greensboro",
    "UT Dallas": "University of Texas at Dallas",
    "UC San Diego": "University of California San Diego",
    "UC SAN DIEGO": "University of California San Diego",
    "UW-Whitewater": "University of Wisconsin-Whitewater",
    "Univ. of Central Florida": "University of Central Florida",
    "University of. Central Florida": "University of Central Florida",
    "University of Texas a Austin": "University of Texas at Austin",
    "Texas A&M": "Texas A&M University",
    "Washington University, St. Louis": "Washington University in St. Louis",
    "Eastern Connecticut State Universirty": "Eastern Connecticut State University",
    "North Carolina Agricultural and Technical State University": "North Carolina A&T State University",
    "North Carolina Agricultural & Technical State University": "North Carolina A&T State University",
    "North Carolina Agriculture and Technical State University": "North Carolina A&T State University",
    "North Carolina Agriculture & Technical State University": "North Carolina A&T State University",
    "North Carolina A & T State University": "North Carolina A&T State University",
    "North Carolina A&T": "North Carolina A&T State University",
    "North Carolina A and T": "North Carolina A&T State University",
    "State and Local Innovation, The Federation of American Scientist":
        "State and Local Innovation, The Federation of American Scientists",
}

PARTICLES = {"de", "da", "del", "della", "der", "den", "di", "do", "dos", "das", "du",
             "la", "le", "van", "von", "ter", "ten", "bin", "binti", "al", "el"}
ROMAN = {"II", "III", "IV", "V", "VI"}


def fold(text):
    return unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().lower()


# ---------- affiliations ----------

def affiliation_key(a):
    a = fold(a).replace("&", " and ")
    a = re.sub(r"\bst\.", "st", a)
    a = re.sub(r"[^a-z0-9]+", " ", a)
    return " ".join(w for w in a.split() if w not in {"the", "at"})


def canonical_affiliations(people):
    counts = collections.Counter(p["affiliation"] for p in people if p["affiliation"])
    groups = collections.defaultdict(list)
    for a, n in counts.items():
        groups[affiliation_key(a)].append((a, n))
    best = {}
    for forms in groups.values():
        # Most used wins; on a tie prefer a form not in all caps, then the shorter.
        pick = max(forms, key=lambda f: (f[1], not f[0].isupper(), -len(f[0]), f[0]))[0]
        for a, _ in forms:
            best[a] = pick
    return best


# ---------- names ----------

def cap_word(w):
    # "o'brien" -> "O'Brien", "yao-kouame" -> "Yao-Kouame"
    return re.sub(r"[^\W\d_]+", lambda m: m.group(0)[0].upper() + m.group(0)[1:].lower(), w)


def fix_case(name):
    words = name.split()
    letters = [c for c in name if c.isalpha()]
    whole_upper = letters and all(c.isupper() for c in letters)
    whole_lower = letters and all(c.islower() for c in letters)
    out = []
    for i, w in enumerate(words):
        alpha = [c for c in w if c.isalpha()]
        if not alpha or w.strip(".") in ROMAN:
            out.append(w)
        elif whole_upper or whole_lower:
            out.append(w.lower() if i and w.lower() in PARTICLES else cap_word(w))
        elif len(alpha) >= 3 and all(c.isupper() for c in alpha):
            out.append(cap_word(w))  # "Yike CHEN" -> "Yike Chen"
        elif i == 0 and alpha[0].islower() and w.lower() not in PARTICLES:
            out.append(w[0].upper() + w[1:])  # "david Niven" -> "David Niven"
        else:
            out.append(w)
    return " ".join(out)


def name_parts(name):
    words = [w for w in re.sub(r"\([^)]*\)|'[^']*'", " ", fold(name)).replace(".", " ").split()
             if w not in {x.lower() for x in ROMAN} | {"jr", "sr", "dr", "prof"}]
    if len(words) < 2:
        return None
    return words[0], tuple(words[1:-1]), words[-1]


def middles_compatible(a, b):
    """('b',) fits ('bruce',); () fits anything."""
    if not a or not b:
        return True
    if len(a) != len(b):
        return False
    return all(x.startswith(y) or y.startswith(x) for x, y in zip(a, b))


def canonical_names(people):
    """Return {(name, affiliation): merged name}."""
    counts = collections.Counter((p["name"], p["affiliation"]) for p in people)
    by_first_last = collections.defaultdict(list)
    for (name, aff), n in counts.items():
        parts = name_parts(name)
        if parts:
            by_first_last[(parts[0], parts[2])].append((name, aff, parts[1], n))

    out = {}
    for entries in by_first_last.values():
        # Union-find over the forms in one first+last group.
        parent = list(range(len(entries)))
        def find(i):
            while parent[i] != i:
                parent[i] = parent[parent[i]]
                i = parent[i]
            return i
        for i, (ni, ai, mi, _) in enumerate(entries):
            for j in range(i):
                nj, aj, mj, _ = entries[j]
                same_spelling = fold(ni) == fold(nj)
                same_place = ai and aj and affiliation_key(ai) == affiliation_key(aj)
                if same_spelling or (same_place and middles_compatible(mi, mj)):
                    parent[find(i)] = find(j)
        clusters = collections.defaultdict(list)
        for i, e in enumerate(entries):
            clusters[find(i)].append(e)
        for members in clusters.values():
            names = collections.Counter()
            for name, _, _, n in members:
                names[name] += n
            # Keep accents, then the fullest middle name, then the most used form.
            pick = max(names, key=lambda x: (x != fold(x) and x.lower() != fold(x),
                                             len(name_parts(x)[1]), len(x), names[x], x))
            for name, aff, _, _ in members:
                out[(name, aff)] = pick
    return out


# ---------- driver ----------

def all_people(sessions):
    for s in sessions:
        yield from s["chair"]
        yield from s["discussants"]
        for p in s["participants"]:
            yield from p["names"]


def normalize(sessions, log=None):
    """Standardize sessions in place and return them. If log is a list,
    (kind, before, after) tuples are appended for each distinct change."""
    changes = set()

    for s in sessions:
        for paper in s["participants"]:
            kept = []
            for p in paper["names"]:
                fix = TITLE_FIXES.get((p["name"], p["affiliation"]))
                if fix:
                    changes.add(("title", paper["title"], f"{paper['title']} {fix}"))
                    paper["title"] = f"{paper['title']} {fix}"
                else:
                    kept.append(p)
            paper["names"] = kept

    people = list(all_people(sessions))
    for p in people:
        alias = NAME_ALIASES.get((p["name"], p["affiliation"]))
        if alias:
            changes.add(("name", p["name"], alias))
            p["name"] = alias
    original = {id(p): p["affiliation"] for p in people}
    for p in people:
        a = (p["affiliation"] or "").strip() or None
        if a in AFFILIATION_ALIASES:
            a = AFFILIATION_ALIASES[a]
        # "TEXAS TECH UNIVERSITY" -> "Texas Tech University"; a lone acronym ("ESADE")
        # and short words like "UC" stay as written.
        if a and a.isupper() and len(a.split()) > 1:
            small = {"of", "and", "at", "the", "in", "for"}
            a = " ".join(w.lower() if i and w.lower() in small else
                         w if len(w) <= 2 and w.lower() not in small else cap_word(w)
                         for i, w in enumerate(a.split()))
        p["affiliation"] = a
    affs = canonical_affiliations(people)

    for p in people:
        new = fix_case(" ".join(p["name"].split()))
        if new != p["name"]:
            changes.add(("name", p["name"], new))
        p["name"] = new
    names = canonical_names(people)

    for p in people:
        aff = affs.get(p["affiliation"], p["affiliation"])
        name = names.get((p["name"], p["affiliation"]), p["name"])
        if aff != original[id(p)]:
            changes.add(("affiliation", original[id(p)], aff))
        if name != p["name"]:
            changes.add(("name", p["name"], name))
        p["affiliation"], p["name"] = aff, name

    if log is not None:
        log.extend(sorted(changes, key=lambda c: (c[0], fold(str(c[1])))))
    return sessions


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    path = sys.argv[1]
    with open(path, encoding="utf-8") as f:
        raw = f.read()
    log = []
    sessions = normalize(json.loads(raw), log)
    for kind, before, after in log:
        print(f"{kind:12} {before!s:60} -> {after}")
    with open(path, "w", encoding="utf-8") as f:
        if raw.lstrip().startswith("[\n"):
            json.dump(sessions, f, indent=2, ensure_ascii=False)
        else:
            json.dump(sessions, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(log)} changes written to {path}", file=sys.stderr)


if __name__ == "__main__":
    main()
