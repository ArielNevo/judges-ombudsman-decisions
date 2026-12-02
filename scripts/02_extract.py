"""Extract clean text + structured fields from every downloaded decision.

Output: data/decisions.jsonl (one JSON object per decision, all 553 entries).
Run:  .venv/bin/python -I scripts/02_extract.py
"""
import json
import os
import re
from collections import Counter
from datetime import datetime, timedelta, timezone

import docx
import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FILES = os.path.join(ROOT, "docs", "files")
META = os.path.join(ROOT, "data", "meta_raw.json")
OUT = os.path.join(ROOT, "data", "decisions.jsonl")

HEB = re.compile(r"[֐-׿]")

# Lines of the commission letterhead that repeat on every page and add only noise.
BOILER = [
    r"^_{5,}$", r"נחום חפצדי", r"גבעת שאול", r"^:?\s*דואר אלקטרוני", r"Shoftim@", r"shoftim\.justice",
    r"^:?\s*אינטרנט", r"kolzchut", r"כל זכות בכתובת", r"הזכות לדעת מהן הזכויות", r"^'?\s*טל[:']",
    r"^'?\s*פקס", r"^\d{1,2}$", r"^\s*-?\s*\d+\s*-?\s*$",
]
BOILER_RE = re.compile("|".join(BOILER))


def israel_date(iso):
    if not iso:
        return None
    dt = datetime.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    # gov.il stores local midnight as UTC (21:00/22:00 the previous day); +3h lands on the right day.
    return (dt + timedelta(hours=3)).date().isoformat()


def fix_line(line):
    line = re.sub(r"\s+", " ", line).strip()
    if not line:
        return line
    # Visual-order artefact: sentence punctuation that belongs at the end shows up at the start.
    m = re.match(r"^([.,:;]+)\s*(.*)$", line)
    if m and HEB.search(m.group(2) or ""):
        line = m.group(2) + m.group(1)
    return line


def pdf_text(path):
    doc = pymupdf.open(path)
    blocks = []
    for page in doc:
        for b in page.get_text("blocks"):
            if b[6] != 0:
                continue
            lines = [fix_line(l) for l in b[4].splitlines()]
            lines = [l for l in lines if l and not BOILER_RE.search(l)]
            if lines:
                blocks.append(" ".join(lines))
    return "\n".join(blocks), doc.page_count


def docx_text(path):
    d = docx.Document(path)
    paras = [fix_line(p.text) for p in d.paragraphs]
    return "\n".join(p for p in paras if p and not BOILER_RE.search(p)), None


COURTS = [
    ("העליון", r"בית המשפט העליון|העליון"),
    ("מחוזי", r"מחוזי"),
    ("שלום", r"שלום"),
    ("משפחה", r"משפחה"),
    ("עבודה", r"עבודה"),
    ("תעבורה", r"תעבורה"),
    ("נוער", r"נוער"),
    ("רבני", r"רבני|דיין|דיינים"),
    ("שרעי", r"שרעי|קאדי"),
    ("תביעות קטנות", r"תביעות קטנות"),
    ("רשם/הוצאה לפועל", r"רשם|רשמת|הוצאה לפועל"),
    ("מנהלי/מעצרים", r"מעצר|מעצרים"),
]

OUTCOME_PATTERNS = {
    "justified": r"(?<!לא )(?<!אינה )(?<!בלתי )(?<!לא נמצאה )מוצדקת(?! בחלקה)|בדין יסודה|הוצדקה",
    "partial": r"מוצדקת בחלקה|בחלקה מוצדקת|מוצדקת חלקית|מוצדקת בהיבט|מוצדקת בנושא|מוצדקת בחלק",
    "rejected": r"לא מוצדקת|אינה מוצדקת|לא נמצאה מוצדקת|נדחתה|נדחו|דחה את(?: ה)?\.?התלונה|דחה את התלונה|אין בה ממש|דין התלונה להידחות",
    "remark": r"מוצתה|מוצה הבירור|בכפוף להערה|בהערה",
    "stopped": r"הופסק הבירור|הבירור הופסק|הפסקת (?:ה)?בירור|אי[- ]+בירור|לא לברר|החליט שלא לברר|הוחלט שלא לברר",
}


def classify_outcome(title, summary, text):
    if re.search(r"^\s*אי\s*-?\s*בירור", title):
        return "בירור לא נפתח / הופסק"
    zone = summary + " " + text[-2200:]
    hit = {k: bool(re.search(p, zone)) for k, p in OUTCOME_PATTERNS.items()}
    if hit["partial"] or (hit["justified"] and hit["rejected"]):
        return "מוצדקת בחלקה"
    if hit["justified"]:
        return "מוצדקת"
    if hit["stopped"]:
        return "בירור לא נפתח / הופסק"
    if hit["remark"]:
        return "מוצתה בהערה"
    if hit["rejected"]:
        return "לא מוצדקת"
    return "לא זוהה"


def first_match(text, table):
    for name, pat in table:
        if re.search(pat, text):
            return name
    return None


def parse(text, title):
    head = text[:1500]
    out = {}
    m = re.search(r"לשכת הנציב[הת]?\s*(.{3,60}?)\s*(?:שופט|שופטת|משנה לנשיא|נשיא|המשנה|\n)", head)
    if m:
        out["commissioner_raw"] = re.sub(r"[\"'׳״]", "", m.group(1)).replace("פרופ ", "").replace("פרופסור ", "").strip()
    # Court / tribunal: first look at the docket line ("מספרנו: 515/18 / שלום"), then title + summary.
    m = re.search(r"מספרנו\s*:?[^\n]{0,25}", head)
    docket_line = m.group(0) if m else ""
    out["court"] = first_match(docket_line, COURTS)
    # Summary ("תקציר")
    m = re.search(r"תקציר\s*:?\s*(.+?)(?=\n\s*\d{1,2}\s*\.|\n1\.|$)", text, re.S)
    summary = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
    out["summary_kind"] = "תקציר" if summary else ""
    # Body: from the summary (or the "תמצית החלטה" heading) on, so hits are about content, not letterhead.
    pos = text.find("תקציר")
    if pos < 0:
        pos = text.find("תמצית")
    out["body"] = text[pos:] if pos > 0 else text
    if not summary:
        # Newer decisions have no "תקציר": use the opening paragraph as an excerpt.
        m = re.search(r"(?:^|\n)\s*1\s*\.\s*(.+?)(?=\n\s*2\s*\.|$)", out["body"], re.S)
        if m:
            summary = re.sub(r"\s+", " ", m.group(1)).strip()
            summary = summary[:420].rsplit(" ", 1)[0] + "…" if len(summary) > 420 else summary
            out["summary_kind"] = "פתיחה"
    out["summary"] = summary[:1200]
    if not out["court"]:
        out["court"] = first_match(title + " " + summary, COURTS)
    out["outcome"] = classify_outcome(title, summary if out["summary_kind"] == "תקציר" else "", text)
    return out


def main():
    meta = json.load(open(META, encoding="utf-8"))
    rows = []
    for r in meta["results"]:
        d = r["Data"]
        files = d.get("file") or []
        rec = {
            "id": r["UrlName"],
            "title": (d.get("title") or "").strip(),
            "date": israel_date(d.get("date")),
            "source_url": "https://www.gov.il/he/departments/dynamiccollectors/decision_essence",
            "files": [],
            "text": "",
        }
        rec["year"] = int(rec["date"][:4]) if rec["date"] else None
        for i, f in enumerate(files):
            ext = (f.get("Extension") or "pdf").lower()
            local = f"{r['UrlName']}{'' if i == 0 else '_' + str(i + 1)}.{ext}"
            rec["files"].append({
                "local": f"files/{local}",
                "original_name": f["FileName"],
                "size": int(f.get("FileSize") or 0),
                "ext": ext,
                "gov_url": f"https://www.gov.il/BlobFolder/dynamiccollectorresultitem/{r['UrlName']}/he/{f['FileName']}",
            })
        texts = []
        for f in rec["files"]:
            p = os.path.join(ROOT, "docs", f["local"])
            t, pages = pdf_text(p) if f["ext"] == "pdf" else docx_text(p)
            f["pages"] = pages
            texts.append(t)
        rec["text"] = "\n".join(texts)
        rec.update(parse(rec["text"], rec["title"]) if rec["text"] else {"summary": "", "body": "", "court": None, "outcome": None})
        rows.append(rec)

    # Normalise commissioner names to the most common spelling of each surname.
    known = ["גולדברג", "שטרסברג", "ריבלין", "שהם", "מלצר", "גרוניס", "חיות", "רובינשטיין", "דנציגר", "זילברטל", "הנדל", "מינץ", "עמית", "קולה"]
    for rec in rows:
        raw = rec.pop("commissioner_raw", "") or ""
        name = next((k for k in known if k in raw), None)
        if not name and rec["year"]:
            name = None
        rec["commissioner"] = {
            "גולדברג": "אליעזר גולדברג", "שטרסברג": "טובה שטרסברג-כהן", "ריבלין": "אליעזר ריבלין",
            "שהם": "אורי שהם", "מלצר": "חנן מלצר", "גרוניס": "אשר גרוניס", "רובינשטיין": "אליקים רובינשטיין",
            "דנציגר": "יורם דנציגר", "זילברטל": "צבי זילברטל", "הנדל": "ניל הנדל", "מינץ": "דוד מינץ", "עמית": "יצחק עמית",
            "חיות": "אסתר חיות", "קולה": "אשר קולה",
        }.get(name) if name else None
        rec["commissioner_raw"] = raw

    # Fill gaps (letterhead unreadable) with the commissioner of the nearest-dated decision.
    dated = sorted((r["date"], r["commissioner"]) for r in rows if r["date"] and r["commissioner"])
    for rec in rows:
        if not rec["commissioner"] and rec["date"]:
            rec["commissioner"] = min(dated, key=lambda x: abs((datetime.fromisoformat(x[0]) - datetime.fromisoformat(rec["date"])).days))[1]
            rec["commissioner_inferred"] = True

    with open(OUT, "w", encoding="utf-8") as fh:
        for rec in rows:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

    print("decisions", len(rows), "with text", sum(1 for r in rows if r["text"]))
    print("commissioner", Counter(r["commissioner"] for r in rows).most_common())
    print("unmatched raw", Counter(r["commissioner_raw"] for r in rows if not r["commissioner"]).most_common(15))
    print("court", Counter(r["court"] for r in rows).most_common())
    print("outcome", Counter(r["outcome"] for r in rows).most_common())
    print("years", sorted(Counter(r["year"] or 0 for r in rows).items()))
    print("no summary", sum(1 for r in rows if r["text"] and not r["summary"]))


if __name__ == "__main__":
    main()
