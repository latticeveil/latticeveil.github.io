"""Write chapters/index.json — the catalogue the reader app syncs from.

Run by PUSH.bat before staging, or by hand after adding, editing or removing
chapters:

    python tools/chapter-index.py

chapters/novels.json lists every novel, including the ones that have not been
written yet. The app shows a novel only once it has a chapter, so a planned
title stays in the catalogue (and comes alive the moment its first chapter is
published) without ever showing up empty.

Each chapter entry carries the file name, reading title, byte size and a
content hash. The app uses them to mirror the site exactly: a chapter that is
new downloads, one whose hash changed replaces the local copy, and one that is
gone from this index disappears from the device.
"""
import hashlib
import json
import os
import re
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CHAPTERS = os.path.join(ROOT, "chapters")
OUT = os.path.join(CHAPTERS, "index.json")
NOVELS_FILE = os.path.join(CHAPTERS, "novels.json")

TITLE_PREFIX = re.compile(r"^(FRAME|KNOT|CHAPTER)\s*\d+\s*[:.\u2014-]?\s*", re.IGNORECASE)
SECTION = re.compile(r'<section data-chapter="(\d+)"[^>]*>(.*?)</section>', re.S)
HEADING = re.compile(r'<h2 class="chapter-title">(.*?)</h2>', re.S)


def load_novels():
    try:
        with open(NOVELS_FILE, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        raise SystemExit(f"missing {NOVELS_FILE}")
    except ValueError as error:
        raise SystemExit(f"{NOVELS_FILE} is not valid JSON: {error}")

    novels = []
    seen = set()
    for position, entry in enumerate(data.get("novels", [])):
        if not isinstance(entry, dict):
            raise SystemExit(f"novels.json entry {position} is not an object")
        novel_id = str(entry.get("id") or "").strip().lower()
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", novel_id):
            raise SystemExit(f"bad novel id in novels.json: {entry.get('id')!r}")
        if novel_id in seen:
            raise SystemExit(f"duplicate novel id in novels.json: {novel_id}")
        seen.add(novel_id)
        title = str(entry.get("title") or novel_id.replace("-", " ").title()).strip()
        novels.append({
            "id": novel_id,
            "title": title,
            "short": str(entry.get("short") or title).strip().upper(),
            "unit": str(entry.get("unit") or "CHAPTER").strip().upper(),
            "prefix": str(entry.get("prefix") or "chapter-"),
            "kind": str(entry.get("kind") or "").strip().upper(),
            "order": int(entry.get("order", position + 1)),
        })
    novels.sort(key=lambda item: (item["order"], item["id"]))
    return novels


def markdown_title(path, unit, number):
    """Reading title from the markdown headings.

    Echoes opens with "# FRAME 07" then "# AFTERIMAGE"; Odyssey opens with
    "# Knot 04: The Unapproved Mark". Both collapse to the words only, skipping
    a heading that is just the number.
    """
    try:
        with open(path, "r", encoding="utf-8") as handle:
            for line in handle:
                text = line.strip()
                if not text:
                    continue
                if not text.startswith("#"):
                    break
                title = TITLE_PREFIX.sub("", text.lstrip("#").strip()).strip()
                if title:
                    return title.upper()
    except OSError:
        pass
    return f"{unit} {number:02d}"


def published_titles(novel_id):
    """Titles exactly as the website prints them (some frames have no heading)."""
    titles = {}
    path = os.path.join(ROOT, f"{novel_id}.html")
    if not os.path.exists(path):
        return titles
    with open(path, "r", encoding="utf-8") as handle:
        page = handle.read()
    for section in SECTION.finditer(page):
        heading = HEADING.search(section.group(2))
        if not heading:
            continue
        text = re.sub(r"<[^>]+>", "", heading.group(1)).strip()
        if text:
            titles[int(section.group(1))] = text.upper()
    return titles


def read_chapters(novel):
    folder = os.path.join(CHAPTERS, novel["id"])
    if not os.path.isdir(folder):
        return []
    published = published_titles(novel["id"])
    entries = []
    for name in sorted(os.listdir(folder)):
        if not (name.startswith(novel["prefix"]) and name.lower().endswith(".md")):
            continue
        digits = re.sub(r"\D", "", name)
        if not digits:
            continue
        number = int(digits)
        path = os.path.join(folder, name)
        with open(path, "rb") as handle:
            raw = handle.read()
        entries.append({
            "n": number,
            "file": name,
            "title": published.get(number) or markdown_title(path, novel["unit"], number),
            "bytes": len(raw),
            "sha1": hashlib.sha1(raw).hexdigest()[:16],
        })
    entries.sort(key=lambda item: item["n"])
    return entries


def main():
    novels = load_novels()
    catalogue = {"version": 2, "novels": [], "chapters": {}}

    for novel in novels:
        entries = read_chapters(novel)
        catalogue["chapters"][novel["id"]] = entries
        catalogue["novels"].append({
            "id": novel["id"],
            "title": novel["title"],
            "short": novel["short"],
            "unit": novel["unit"],
            "prefix": novel["prefix"],
            "kind": novel["kind"],
            "order": novel["order"],
            "count": len(entries),
            "newest": entries[-1]["n"] if entries else 0,
        })

    catalogue["generated"] = (
        datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    )

    with open(OUT, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(catalogue, handle, indent=2, ensure_ascii=False)
        handle.write("\n")

    live = [n for n in catalogue["novels"] if n["count"]]
    waiting = [n for n in catalogue["novels"] if not n["count"]]
    print(f"wrote {OUT}: {len(live)} live, {len(waiting)} waiting")
    for novel in catalogue["novels"]:
        state = f'{novel["count"]} chapters' if novel["count"] else "no chapters yet (hidden in the app)"
        print(f'  {novel["id"]:<10} {novel["title"]:<28} {state}')


if __name__ == "__main__":
    main()
