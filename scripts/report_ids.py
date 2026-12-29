"""Keeps the identifiers of the report chapters steady. Chapters are cut by headings, so a better reading of a PDF can add or remove one,
and numbering them in order would then send a link that someone saved to another chapter.
data/report_ids.json holds, for every identifier ever published, a sample of its text. A chapter takes the identifier whose text it holds;
an identifier left without a chapter points to the chapter that now holds most of its text (docs/data/moved.json)."""
import hashlib, json, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PATH, MOVED = os.path.join(ROOT, "data", "report_ids.json"), os.path.join(ROOT, "docs", "data", "moved.json")
SAMPLE = 80


def shingles(text):
    w = re.findall(r"[א-ת]{2,16}(?![א-ת])", text)
    return {int(hashlib.md5(" ".join(w[i:i + 3]).encode()).hexdigest()[:10], 16) for i in range(max(1, len(w) - 2))}


def assign(rows):
    known = json.load(open(PATH)) if os.path.exists(PATH) else {}      # identifier → [number of shingles, a sample of them]
    retired = set(json.load(open(MOVED))) if os.path.exists(MOVED) else set()      # once a pointer, always a pointer
    full = [shingles(r["text"]) for r in rows]
    group = lambda i: i.rsplit("-", 1)[0]
    pairs = []
    for old, (size, sample) in known.items():
        for k, r in enumerate(rows):
            if group(r["id"]) == group(old):
                share = sum(h in full[k] for h in sample) / max(1, len(sample))
                if share > .2:
                    pairs.append((share, min(size, len(full[k])) / max(1, size, len(full[k])), old, k))
    ids, taken, best = {}, set(), {}
    for share, _, old, k in sorted(pairs, key=lambda p: (-round(p[0], 1), -p[1], p[2])):
        best.setdefault(old, k)
        if share >= .5 and k not in ids and old not in taken and old not in retired:
            ids[k] = old; taken.add(old)
    top = {}
    for old in known:
        top[group(old)] = max(top.get(group(old), 0), int(old.rsplit("-", 1)[1]))
    for k, r in enumerate(rows):
        if k not in ids:
            g = group(r["id"]); top[g] = top.get(g, 0) + 1; ids[k] = f"{g}-{top[g]:03d}"
    moved = {old: ids[best[old]] for old in known if old not in taken and old in best}
    lost = [old for old in known if old not in taken and old not in best]
    for k, r in enumerate(rows):
        r["id"] = ids[k]; known[r["id"]] = [len(full[k]), sorted(full[k])[:SAMPLE]]
    json.dump(known, open(PATH, "w"), separators=(",", ":"))
    json.dump(moved, open(MOVED, "w"), indent=0)
    print("chapter ids:", len(rows), "kept or new, moved", len(moved), "without a chapter", lost)
    return rows
