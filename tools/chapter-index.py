"""Write chapters/index.json — the catalogue the reader app syncs from.

Drop chapter files in a folder and run PUSH.bat. That is the whole workflow:
PUSH.bat runs this script, which walks chapters/ and writes the list for you.
chapters/index.json is generated — never edit it by hand.

    chapters/<novel>/frame-01.md      one folder per novel
    chapters/<novel>/frame-02.md      the number in the name is the order

A folder that was never registered still appears: the novel takes its title
from the folder name (Echoes_of_the_continuist -> "Echoes of the Continuist")
and its unit from the file prefix (frame-01.md -> FRAME). It only reaches the
app once it holds at least one chapter, so a new novel can be published by
creating its folder. Chapters/novels.json is optional; it exists only to give
a novel a prettier label, a kind such as MAIN STORY, or a fixed order.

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
CHAPTER_FILE = re.compile(r"^(.*?)(\d+)\.md$", re.IGNORECASE)
FOLDER = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
UNFETCHABLE = re.compile(r"[#?%]")
SMALL_WORDS = {
    "a", "an", "and", "as", "at", "but", "by", "for", "from", "in", "into",
    "nor", "of", "on", "or", "the", "to", "via", "vs", "with",
}
SKIP_FILES = {"readme.md", "index.md", "license.md"}


def warn(message):
    print(f"  warning: {message}")


def prettify(folder):
    """Echoes_of_the_continuist -> Echoes of the Continuist."""
    words = [word for word in re.split(r"[-_\s]+", folder.strip()) if word]
    out = []
    for position, word in enumerate(words):
        if word.isupper() and len(word) > 1:
            out.append(word)
        elif position and word.lower() in SMALL_WORDS:
            out.append(word.lower())
        else:
            out.append(word[:1].upper() + word[1:].lower())
    return " ".join(out) or folder


def load_registry():
    """Optional: chapters/novels.json, a stable label list, not a chapter list."""
    try:
        with open(NOVELS_FILE, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except FileNotFoundError:
        return []
    except ValueError as error:
        raise SystemExit(f"{NOVELS_FILE} is not valid JSON: {error}")

    novels = []
    seen = set()
    for position, entry in enumerate(data.get("novels", [])):
        if not isinstance(entry, dict):
            raise SystemExit(f"novels.json entry {position} is not an object")
        novel_id = str(entry.get("id") or "").strip()
        if not FOLDER.fullmatch(novel_id):
            raise SystemExit(f"bad novel folder in novels.json: {entry.get('id')!r}")
        if novel_id.lower() in seen:
            raise SystemExit(f"duplicate novel in novels.json: {novel_id}")
        seen.add(novel_id.lower())
        title = str(entry.get("title") or prettify(novel_id)).strip()
        novels.append({
            "id": novel_id,
            "title": title,
            "short": str(entry.get("short") or title.split(" ")[0]).strip().upper(),
            "unit": str(entry.get("unit") or "CHAPTER").strip().upper(),
            "prefix": str(entry.get("prefix") or ""),
            "kind": str(entry.get("kind") or "").strip().upper(),
            "order": int(entry.get("order", position + 1)),
        })
    novels.sort(key=lambda item: (item["order"], item["id"]))
    return novels


def loose_markdown(folder):
    """Markdown in a chapter folder that cannot become chapters on its own."""
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    return sorted(
        name for name in names
        if name.lower().endswith(".md")
        and name.lower() not in SKIP_FILES
        and not name.startswith((".", "_"))
        and os.path.isfile(os.path.join(folder, name))
    )


def md_files(folder):
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    return sorted(
        name for name in names
        if name.lower().endswith(".md")
        and name.lower() not in SKIP_FILES
        and not name.startswith((".", "_"))
        and CHAPTER_FILE.match(name)
        and not UNFETCHABLE.search(name)
        and os.path.isfile(os.path.join(folder, name))
    )


def report_strays(folder, novel_id):
    """Warn about .md files in a novel folder that cannot become chapters."""
    usable = set(md_files(folder))
    for name in loose_markdown(folder):
        if name in usable:
            continue
        where = f"chapters/{novel_id}/{name}"
        if UNFETCHABLE.search(name):
            warn(f"{where} has #, ? or % in its name; a web address cannot fetch "
                 "it. Rename it (frame-01.md) and push again")
        elif "(" in name:
            warn(f"{where} looks like a copy (the ' (1)' a drag-copy adds); give it "
                 "the next chapter number or delete it; ignored")
        else:
            warn(f"{where} has no chapter number (like frame-01.md); ignored")


def file_prefix(names):
    counts = {}
    for name in names:
        match = CHAPTER_FILE.match(name)
        if match and match.group(1):
            counts[match.group(1)] = counts.get(match.group(1), 0) + 1
    if not counts:
        return "chapter-"
    return max(counts.items(), key=lambda item: (item[1], item[0]))[0]


def unit_from(prefix):
    unit = re.sub(r"[^A-Za-z0-9]+", " ", prefix).strip().upper()
    return unit or "CHAPTER"


def discover(registered):
    """Folders with chapters that were never added to novels.json."""
    known = {item["id"].lower() for item in registered}
    found = []
    try:
        names = sorted(os.listdir(CHAPTERS))
    except OSError:
        return found
    for name in names:
        folder = os.path.join(CHAPTERS, name)
        if not os.path.isdir(folder):
            continue
        files = md_files(folder)
        if not files:
            report_strays(folder, name)
            continue
        if not FOLDER.fullmatch(name):
            warn(f"chapters/{name}/ has chapter files but cannot be a novel id; "
                 "use letters, digits, - _ or . with no spaces; folder skipped")
            continue
        if name.lower() in known:
            continue
        prefix = file_prefix(files)
        title = prettify(name)
        found.append({
            "id": name,
            "title": title,
            "short": title.split(" ")[0].upper(),
            "unit": unit_from(prefix),
            "prefix": prefix,
            "kind": "",
            "order": 1000 + len(found),
        })
        print(f"  new folder {name!r} registered as {title!r}")
    return found


def markdown_title(path, unit, number):
    """Reading title from the markdown headings.

    Echoes opens with "# FRAME 07" then "# AFTERIMAGE"; Odyssey opens with
    "# Knot 04: The Unapproved Mark". Both collapse to the words only, skipping
    a heading that is just the number.
    """
    own_prefix = re.compile(rf"^{re.escape(unit)}\s*\d+\s*[:.\u2014-]?\s*", re.IGNORECASE)
    try:
        # Not every file in a chapter folder is guaranteed to be clean UTF-8;
        # a bad byte must not abort the whole push.
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            for line in handle:
                text = line.strip()
                if not text:
                    continue
                if not text.startswith("#"):
                    break
                heading = text.lstrip("#").strip()
                title = own_prefix.sub("", heading)
                if title == heading:
                    title = TITLE_PREFIX.sub("", heading)
                title = title.strip()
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
    names = md_files(folder)
    report_strays(folder, novel["id"])
    if not names:
        return []
    published = published_titles(novel["id"])
    entries = []
    seen = set()
    for name in names:
        number = int(CHAPTER_FILE.match(name).group(2))
        if number in seen:
            warn(f"chapters/{novel['id']}/{name} repeats number {number}; skipped")
            continue
        seen.add(number)
        path = os.path.join(folder, name)
        with open(path, "rb") as handle:
            raw = handle.read()
        if not raw.strip():
            warn(f"chapters/{novel['id']}/{name} is empty; skipped")
            continue
        try:
            raw.decode("utf-8")
        except UnicodeDecodeError:
            warn(f"chapters/{novel['id']}/{name} is not valid UTF-8; "
                 "the app may show broken characters")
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
    registered = load_registry()
    novels = registered + discover(registered)
    catalogue = {"version": 2, "novels": [], "chapters": {}}

    on_disk = {}
    loose = []
    try:
        for name in os.listdir(CHAPTERS):
            if os.path.isdir(os.path.join(CHAPTERS, name)):
                on_disk.setdefault(name.lower(), name)
            elif (name.lower().endswith(".md")
                  and name.lower() not in SKIP_FILES
                  and not name.startswith((".", "_"))):
                loose.append(name)
    except OSError:
        pass

    if loose:
        shown = ", ".join(sorted(loose)[:4]) + (", ..." if len(loose) > 4 else "")
        warn(f"{len(loose)} .md file(s) sit directly in chapters/ outside any novel "
             f"folder; ignored: {shown}")

    for novel in novels:
        actual = on_disk.get(novel["id"].lower())
        if actual and actual != novel["id"]:
            warn(f"the registry says {novel['id']!r} but the folder is {actual!r}; the "
                 "live site is case-sensitive, so those chapters would 404. Rename "
                 "the folder to match; hidden until then")
            entries = []
        else:
            entries = read_chapters(novel)
        catalogue["chapters"][novel["id"]] = entries
        catalogue["novels"].append({
            "id": novel["id"],
            "title": novel["title"],
            "short": novel["short"],
            "unit": novel["unit"],
            "prefix": novel["prefix"] or file_prefix([entry["file"] for entry in entries]),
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
        print(f'  {novel["id"]:<24} {novel["title"]:<30} {state}')
    print("Add .md files to chapters/<novel>/, push, done - no other file needs editing.")


if __name__ == "__main__":
    main()
