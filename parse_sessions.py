#!/usr/bin/env python3
"""Parse the SPSA conference program PDF into a JSON list of sessions.

Usage:
    python parse_sessions.py [program.pdf] [output.json]

Each session has the keys:
    day, date (YYYY-MM-DD), start_time, end_time, location, title, topic,
    chair:        [{name, affiliation}]
    participants: [{title, names: [{name, affiliation}]}]
    discussants:  [{name, affiliation}]
    description:  (only present when the session has one)

The PDF uses a two-column layout. The left column holds the session code,
day (bold italic), time and room (italic). The right column holds the title
and topic (bold), bold section headers (Chair, Participants, Discussants...),
paper titles (plain, first indent), people (plain, deeper indent) and an
optional free-text description (plain, first indent).
"""

import datetime
import json
import re
import sys

import fitz  # PyMuPDF

# Column x-positions observed in the PDF (in points).
RIGHT_COL_X = 130      # anything left of this is the left (day/time/room) column
PEOPLE_X = 150         # people (and wrapped paper titles) are indented to ~161
FOOTER_X = (280, 320)  # session code repeated in the page footer
WRAPPED_X1 = 440       # a line ending past this point may have wrapped

SECTION_HEADERS = {
    "chair": "chair",
    "chairs": "chair",
    "participants": "participants",
    "participant": "participants",
    "author": "author",
    "authors": "author",
    "discussant": "discussants",
    "discussants": "discussants",
    "critic": "discussants",
    "critics": "discussants",
}

TIME_RE = re.compile(r"^(\d{1,2}:\d{2}\s*[ap]m)\s*[-–]\s*(\d{1,2}:\d{2}\s*[ap]m)$", re.I)
CODE_RE = re.compile(r"^\d{4}$")
TITLE_WORDS = {"of", "the", "and", "in", "for", "to", "a", "an", "on", "with", "from",
               "at", "by", "as", "under", "after", "across", "into", "through", "&"}
NAME_SUFFIXES = {"jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "v", "phd", "ph.d."}


def extract_lines(pdf_path):
    """Yield every non-empty text line as a dict, in reading order."""
    doc = fitz.open(pdf_path)
    for page_no, page in enumerate(doc):
        lines = []
        for block in page.get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                spans = [s for s in line["spans"] if s["text"].strip()]
                if not spans:
                    continue
                text = " ".join("".join(s["text"] for s in line["spans"]).split())
                lines.append({
                    "page": page_no,
                    "text": text,
                    "x0": spans[0]["bbox"][0],
                    "x1": spans[-1]["bbox"][2],
                    "y": round(spans[0]["bbox"][1], 0),
                    "font": spans[0]["font"],
                })
        lines.sort(key=lambda l: (l["y"], l["x0"]))
        yield from lines


def looks_like_person(text):
    """Heuristic for a 'Name, Affiliation' line (vs. a wrapped title/affiliation)."""
    if "," not in text:
        return False
    name = text.split(",")[0].split()
    if not 2 <= len(name) <= 7:
        return False
    if any(ch.isdigit() for ch in text.split(",")[0]) or any(c in text.split(",")[0] for c in ":?;"):
        return False
    return not any(w in TITLE_WORDS for w in name)  # case-sensitive: "A" is an initial


def people_list(section, participants, chair, discussants, authors):
    if section == "participants":
        return participants[-1]["names"]
    return {"chair": chair, "discussants": discussants, "author": authors}[section]


def to_24h(t):
    """'8:00am' -> '08:00', '12:30pm' -> '12:30', '12:15am' -> '00:15'."""
    m = re.match(r"(\d{1,2}):(\d{2})\s*([ap]m)", t.strip(), re.I)
    hour, minute, ampm = int(m.group(1)), m.group(2), m.group(3).lower()
    hour = hour % 12 + (12 if ampm == "pm" else 0)
    return f"{hour:02d}:{minute}"


def is_bold(line):
    return "Bold" in line["font"] and "Italic" not in line["font"]


def split_person(text):
    """'Name, Affiliation, With, Commas' -> {name, affiliation}."""
    parts = [p.strip() for p in text.split(",")]
    name = parts[0]
    rest = parts[1:]
    # Keep suffixes such as "Jr." or "III" with the name.
    while rest and rest[0].lower() in NAME_SUFFIXES:
        name += ", " + rest.pop(0)
    affiliation = ", ".join(rest) or None
    return {"name": name, "affiliation": affiliation}


def group_sessions(lines):
    """Split the line stream into per-session lists of lines."""
    sessions, current = [], None
    for line in lines:
        x, text = line["x0"], line["text"]
        if FOOTER_X[0] < x < FOOTER_X[1] and CODE_RE.match(text):
            continue  # page footer
        if x < RIGHT_COL_X and CODE_RE.match(text) and "Italic" not in line["font"]:
            current = {"code": text, "lines": []}
            sessions.append(current)
            continue
        if current is not None:
            current["lines"].append(line)
    return sessions


def parse_session(raw):
    left = [l for l in raw["lines"] if l["x0"] < RIGHT_COL_X]
    right = [l for l in raw["lines"] if l["x0"] >= RIGHT_COL_X]

    # ---- left column: day, time, location ----
    day = start = end = None
    location_parts = []
    for l in left:
        m = TIME_RE.match(l["text"])
        if "BoldItalic" in l["font"] and day is None:
            day = l["text"]
        elif m and start is None:
            start, end = to_24h(m.group(1)), to_24h(m.group(2))
        elif "Italic" in l["font"]:
            location_parts.append(l["text"])
    location = " ".join(location_parts) or None
    if location:
        location = re.sub(r"\s*[-–]\s*$", "", location)  # stray trailing dash

    # ---- right column ----
    title_lines, topic_lines = [], []
    chair, discussants, participants, authors = [], [], [], []
    desc_lines = []
    section = None
    header_done = False  # becomes True once the topic line is seen
    prev = None          # kind of the previous line: title / person / description
    prev_line = None

    # The topic sits on the same baseline as the day in the left column;
    # bold lines above it are the (possibly wrapped) session title.
    day_pos = next(((l["page"], l["y"]) for l in left if "BoldItalic" in l["font"]), None)

    for l in right:
        text, x = l["text"], l["x0"]
        key = text.lower().rstrip(":")

        if not header_done:
            if is_bold(l) and key not in SECTION_HEADERS:
                same_row = day_pos and l["page"] == day_pos[0] and abs(l["y"] - day_pos[1]) <= 2
                if same_row or (title_lines and day_pos is None):
                    topic_lines.append(text)
                    header_done = True
                else:
                    title_lines.append(text)
                continue
            header_done = True  # no topic line found

        if is_bold(l) and key in SECTION_HEADERS:
            section = SECTION_HEADERS[key]
            prev = prev_line = None
            continue

        if x >= PEOPLE_X:  # deeper indent: a person, or a wrapped line
            long_prev = prev_line is not None and prev_line["x1"] > WRAPPED_X1
            if section == "participants" and prev == "title" and long_prev and not looks_like_person(text):
                participants[-1]["title"] += " " + text  # wrapped paper title
            elif prev == "person" and long_prev and not looks_like_person(text):
                person = people_list(section, participants, chair, discussants, authors)[-1]
                key_ = "affiliation" if person["affiliation"] else "name"
                person[key_] = f"{person[key_]} {text}"  # wrapped affiliation
            elif section in ("participants", "chair", "discussants", "author"):
                if section == "participants" and not participants:
                    participants.append({"title": None, "names": []})
                people_list(section, participants, chair, discussants, authors).append(split_person(text))
                prev = "person"
            else:
                desc_lines.append(text)
            prev_line = l
            continue

        # first indent, plain text: a paper title or description
        if section == "participants" and not desc_lines:
            participants.append({"title": text, "names": []})
            prev = "title"
        else:
            desc_lines.append(text)
            prev = "description"
        prev_line = l

    # Trailing "papers" with no authors are really description paragraphs.
    trailing = []
    while participants and not participants[-1]["names"]:
        trailing.insert(0, participants.pop()["title"])
    desc_lines = trailing + desc_lines

    # Book panels list the "Author" separately; treat them as a participant.
    if authors:
        participants.append({"title": None, "names": authors})

    session = {
        "day": day,
        "start_time": start,
        "end_time": end,
        "location": location,
        "title": " ".join(title_lines) or None,
        "topic": " ".join(topic_lines) or None,
        "chair": chair,
        "participants": participants,
        "discussants": discussants,
    }
    if desc_lines:
        session["description"] = " ".join(desc_lines)
    return session


def conference_dates(pdf_path):
    """Map weekday name -> ISO date, using the 'January 13-16, 2027' range
    printed on the program's cover page."""
    cover = fitz.open(pdf_path)[0].get_text()
    m = re.search(r"([A-Z][a-z]+)\s+(\d{1,2})\s*[-–]\s*(\d{1,2}),\s*(\d{4})", cover)
    if not m:
        raise ValueError("Could not find the conference date range on the cover page")
    month = datetime.datetime.strptime(m.group(1), "%B").month
    first, last, year = int(m.group(2)), int(m.group(3)), int(m.group(4))
    dates = {}
    for day in range(first, last + 1):
        d = datetime.date(year, month, day)
        dates[d.strftime("%A")] = d.isoformat()
    return dates


def add_date(session, dates):
    """Return a copy of the session with 'date' placed right after 'day'."""
    out = {}
    for key, value in session.items():
        out[key] = value
        if key == "day":
            out["date"] = dates.get(value)
    return out


def main():
    pdf_path = sys.argv[1] if len(sys.argv) > 1 else "2027SPSAprogram2.0.pdf"
    out_path = sys.argv[2] if len(sys.argv) > 2 else "sessions.json"
    dates = conference_dates(pdf_path)
    sessions = [add_date(parse_session(s), dates)
                for s in group_sessions(extract_lines(pdf_path))]
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(sessions, f, indent=2, ensure_ascii=False)
    print(f"Wrote {len(sessions)} sessions to {out_path}")


if __name__ == "__main__":
    main()
