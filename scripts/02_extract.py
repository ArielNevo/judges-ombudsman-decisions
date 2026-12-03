"""Extract clean text + structured fields from every downloaded decision.

Output: data/decisions.jsonl (one JSON object per unique decision) and data/quality.json (field coverage).
Run:  .venv/bin/python -I scripts/02_extract.py

Fields and how they are derived (see also docs/data-dictionary in the site's "איכות הנתונים" page):
  id, title, date      gov.il API (date = "תאריך קבלת ההחלטה" as published there)
  case_no              docket number "NNN/YY" from the letterhead, else from the gov.il id
  commissioner         signature at the end of the decision, else letterhead, else term dates
  court                docket line ("מספרנו: … / בית משפט השלום"), else title + summary
  outcome              rules over the summary and the closing paragraphs; data/manual_review.json
                       overrides rules where a decision was read by hand
"""
import json
import os
import re
import statistics
import sys
from collections import Counter
from datetime import date, datetime, timedelta, timezone

import docx

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import pdftext  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
META = os.path.join(ROOT, "data", "meta_raw.json")
OUT = os.path.join(ROOT, "data", "decisions.jsonl")
MANUAL = os.path.join(ROOT, "data", "manual_review.json")

HEB = re.compile(r"[֐-׿]")

# Letterhead lines that repeat on every page and add only noise.
BOILER_RE = re.compile("|".join([
    r"^_{5,}$", r"נחום חפצדי", r"גבעת שאול", r"דואר אלקטרוני", r"Shoftim@", r"shoftim\.justice", r"^:?\s*אינטרנט",
    r"kolzchut", r"כל זכות בכתובת", r"הזכות לדעת מהן הזכויות", r"^'?\s*טל[:'\s]", r"^'?\s*פקס", r"^\s*-?\s*\d+\s*-?\s*$",
    r"^\d{7}$", r"ירושלים\s*\d", r"^[,\s]*בית עופר",
]))

# Commissioners in this archive. Terms: Shoham's ended in May 2024; no commissioner served until Kula
# was chosen in May 2025. Start/end dates inside the archive are taken from signed decisions.
COMMISSIONERS = {"שטרסברג": "טובה שטרסברג-כהן", "גולדברג": "אליעזר גולדברג", "ריבלין": "אליעזר ריבלין", "שהם": "אורי שהם", "קולה": "אשר קולה"}

MONTHS = {m: i + 1 for i, m in enumerate("ינואר פברואר מרץ אפריל מאי יוני יולי אוגוסט ספטמבר אוקטובר נובמבר דצמבר".split())}


def israel_date(iso):
    if not iso:
        return None
    dt = datetime.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
    # gov.il stores local midnight as UTC (21:00/22:00 the previous day); +3h lands on the right day.
    return (dt + timedelta(hours=3)).date().isoformat()


def reflow(lines):
    """Join PDF lines into paragraphs: break before numbered paragraphs and after short lines."""
    if not lines:
        return ""
    med = statistics.median(len(l) for l in lines) if lines else 60
    paras, cur = [], ""
    for l in lines:
        starts_new = bool(re.match(r"^(\d{1,2}|[א-י])\s*[.)]\s", l)) or l.startswith("תקציר") or l.startswith("תמצית")
        if cur and (starts_new or len(cur_last) < 0.62 * med):
            paras.append(cur)
            cur = l
        else:
            cur = (cur + " " + l).strip()
        cur_last = l
    if cur:
        paras.append(cur)
    return "\n".join(paras)


def pdf_text(path):
    pages, n = pdftext.pdf_lines(path)
    lines = [t for pg in pages for _, _, t in pg if not BOILER_RE.search(t)]
    return reflow(lines), n


def docx_text(path):
    d = docx.Document(path)
    paras = [re.sub(r"\s+", " ", p.text).strip() for p in d.paragraphs]
    return "\n".join(p for p in paras if p and not BOILER_RE.search(p)), None


# Order matters on the docket line: specific tribunals before general ones.
COURTS = [
    ("תביעות קטנות", r"תביעות קטנות"),
    ("משפחה", r"משפחה"),
    ("נוער", r"נוער"),
    ("תעבורה", r"תעבורה"),
    ("עבודה", r"עבודה"),
    ("רבני", r"רבני|דיין|דיינים|בית הדין הרבני"),
    ("שרעי", r"שרעי|קאדי"),
    ("מחוזי", r"מחוזי"),
    ("שלום", r"שלום"),
    ("העליון", r"בית המשפט העליון|העליון(?! \(?בדימוס)"),
    ("הוצאה לפועל", r"הוצאה לפועל|הוצל\"פ"),
    ("מעצרים", r"מעצר"),
]

OUTCOME_PATTERNS = {
    "partial": r"מוצדקת בחלקה|בחלקה מוצדקת|מוצדקת חלקית|מוצדקת בהיבט|מוצדקת בנושא|מוצדקת בחלק|מוצדקת באשר|מוצדקת לגבי|יתר (?:חלקי |רכיבי |טענות )?(?:ה)?תלונה נדח|יתר הטענות נדח",
    "justified": r"(?<!לא )(?<!אינה )(?<!בלתי )(?<!לא נמצאה )(?<!לא נמצאו )מוצדק(?:ת|ות|ים)(?! בחלקה)|בדין יסודה|הוצדקה|התלונה נמצאה מוצדקת|נמצאו מוצדקות",
    "remark": r"מוצתה|מוצה הבירור|בכפוף להערה|בהערה|הוער כי|העיר הנציב|מצא (?:ה)?נציב להעיר|הנציב העיר|תוך הערה",
    "rejected": r"לא מוצדקת|אינה מוצדקת|לא נמצאה מוצדקת|נדחתה|נדחו|דחה את(?: ה)?התלונה|אין בה ממש|דין התלונה להידחות|אין ממש",
    "stopped": r"הופסק הבירור|הבירור הופסק|הפסקת (?:ה)?בירור|אי[- ]+בירור|לא לברר|החליט שלא לברר|הוחלט שלא לברר|שלא לברר את התלונה",
    "systemic": r"המלצ(?:ה|ות) מערכתי|המליץ|ממליץ|הנחיה כללית|יש לרענן|להפיץ את תמצית",
}


def classify_outcome(title, summary, tail):
    if re.search(r"^\s*אי\s*-?\s*בירור", title):
        return "בירור לא נפתח / הופסק", "rule:title"
    zone = summary + " " + tail
    hit = {k: bool(re.search(p, zone)) for k, p in OUTCOME_PATTERNS.items()}
    if hit["partial"] or (hit["justified"] and hit["rejected"] and not re.search(r"(?:לא|אינה) מוצדקת", zone)):
        return "מוצדקת בחלקה", "rule"
    if hit["justified"]:
        return "מוצדקת", "rule"
    if hit["stopped"]:
        return "בירור לא נפתח / הופסק", "rule"
    if hit["remark"]:
        return "מוצתה בהערה", "rule"
    if hit["rejected"]:
        return "לא מוצדקת", "rule"
    if hit["systemic"]:
        return "המלצה מערכתית / אחר", "rule"
    return "לא זוהה", "rule"


def first_match(text, table):
    for name, pat in table:
        if re.search(pat, text):
            return name
    return None


def text_date(head):
    m = re.search(r"(\d{1,2})\s*ב?(" + "|".join(MONTHS) + r")\s*,?\s*((?:19|20)\d\d)", head)
    if not m:
        return None
    try:
        return date(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1))).isoformat()
    except ValueError:
        return None


def case_number(head, rec_id, year):
    m = re.search(r"מספרנו\s*:?\s*(\d{1,5})\s*/\s*(\d{2})\b", head)
    if m and year and int(m.group(2)) in ((year - 1) % 100, year % 100, (year + 1) % 100):
        return f"{int(m.group(1))}/{m.group(2)}", "letterhead"
    s = re.sub(r"decision-essence[-_]?|[-_]?decision-essence", "", rec_id)
    m = re.match(r"^(\d{1,5})[-.](\d{2})(?:-\d+)?$", s)
    if m:
        return f"{int(m.group(1))}/{m.group(2)}", "gov.il id"
    m = re.match(r"^(\d{2,4})(\d{2})$", s)
    if m and year and int(m.group(2)) in ((year - 1) % 100, year % 100):
        return f"{int(m.group(1))}/{m.group(2)}", "gov.il id"
    return None, None


def commissioner_of(text, head):
    """Signature (full name, in the closing lines) wins; the letterhead is kept separately because essences
    of earlier decisions were sometimes issued later on the next commissioner's letterhead."""
    tail = re.sub(r"\s+", "", text[-260:])           # letters are sometimes spaced out ("ר י בלין")
    # a signature is the name followed by the title, or the very last words (not a citation of a former commissioner)
    norm = lambda v: v.replace(" ", "").replace("-", "")
    tail = tail.replace("-", "")
    sig = next((v for v in COMMISSIONERS.values()
                if norm(v) + "נציב" in tail or tail.rstrip(".").endswith(norm(v))), None)
    m = re.search(r"לשכת הנציב[הת]?\s*(.{3,60})", head)
    lh = None
    if m:
        lh = next((v for k, v in COMMISSIONERS.items() if re.search(r"(?:אליעזר|אורי|אשר|טובה)\s*" + k, m.group(1))), None)
    return sig, lh


# Terms (decision date). Rivlin's last signed decision in the archive is 11.11.2018 and Shoham's first
# 22.11.2018; Shoham's term ended 11.5.2024; Kula was chosen 8.5.2025.
TERMS = [("טובה שטרסברג-כהן", "2003-10-01", "2008-07-01"), ("אליעזר גולדברג", "2008-07-01", "2013-09-01"),
         ("אליעזר ריבלין", "2013-09-01", "2018-11-15"), ("אורי שהם", "2018-11-15", "2024-05-11"),
         ("אשר קולה", "2025-05-08", "2099-01-01")]
VACANCY = ("2024-05-12", "2025-05-07")


def parse(text, title):
    head = text[:1600]
    out = {}
    m = re.search(r"מספרנו[^\n]{0,60}", head)
    docket_line = m.group(0) if m else ""
    out["court"] = first_match(docket_line, COURTS)
    out["court_source"] = "docket line" if out["court"] else None
    m = re.search(r"תקציר\s*:?\s*(.+?)(?=\n\s*1\s*[.)]|\n\s*\d\s*[.)]\s|$)", text, re.S)
    summary = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
    out["summary_kind"] = "תקציר" if summary else ""
    pos = text.find("תקציר")
    if pos < 0:
        pos = text.find("תמצית החלטה")
    if pos < 0:
        pos = text.find("תמצית")
    out["body"] = text[pos:] if pos > 0 else text
    if not summary:
        m = re.search(r"(?:^|\n)\s*1\s*[.)]\s*(.+?)(?=\n\s*2\s*[.)]|$)", out["body"], re.S)
        if m:
            summary = re.sub(r"\s+", " ", m.group(1)).strip()
            out["summary_kind"] = "פתיחה"
        elif out["body"]:
            # no numbered paragraphs: the first lines after the title
            lines = [l for l in out["body"].split("\n")[1:] if len(l) > 40]
            if lines:
                summary = " ".join(lines)[:600]
                out["summary_kind"] = "פתיחה"
        if len(summary) > 420:
            summary = summary[:420].rsplit(" ", 1)[0] + "…"
    out["summary"] = summary[:1400]
    if not out["court"]:
        out["court"] = first_match(title + " " + summary, COURTS)
        out["court_source"] = "title/summary" if out["court"] else None
    tail = out["body"][-1600:]
    out["outcome"], out["outcome_source"] = classify_outcome(title, summary if out["summary_kind"] == "תקציר" else "", tail)
    out["signed_by"], out["letterhead"] = commissioner_of(text, head)
    out["text_date"] = text_date(head)
    return out


def main():
    meta = json.load(open(META, encoding="utf-8"))
    manual = json.load(open(MANUAL, encoding="utf-8")) if os.path.exists(MANUAL) else {}
    rows = []
    for r in meta["results"]:
        d = r["Data"]
        files = d.get("file") or []
        rec = {
            "id": r["UrlName"],
            "title": re.sub(r"\s+", " ", (d.get("title") or "")).strip(),
            "date": israel_date(d.get("date")),
            "date_source": "gov.il",
            "files": [],
            "text": "",
        }
        for i, f in enumerate(files):
            ext = (f.get("Extension") or "pdf").lower()
            local = f"{r['UrlName']}{'' if i == 0 else '_' + str(i + 1)}.{ext}"
            rec["files"].append({
                "local": f"files/{local}", "original_name": f["FileName"], "size": int(f.get("FileSize") or 0), "ext": ext,
                "gov_url": f"https://www.gov.il/BlobFolder/dynamiccollectorresultitem/{r['UrlName']}/he/{f['FileName']}",
            })
        texts = []
        for f in rec["files"]:
            p = os.path.join(ROOT, "docs", f["local"])
            if not os.path.exists(p):          # byte-identical duplicate removed from docs/files (merged below)
                f["pages"] = None
                continue
            t, pages = pdf_text(p) if f["ext"] == "pdf" else docx_text(p)
            f["pages"] = pages
            texts.append(t)
        rec["text"] = "\n".join(texts)
        if rec["text"]:
            rec.update(parse(rec["text"], rec["title"]))
        else:
            rec.update({"summary": "", "summary_kind": "", "body": "", "court": first_match(rec["title"], COURTS),
                        "court_source": "title", "outcome": "ללא קובץ", "outcome_source": "no file",
                        "signed_by": None, "letterhead": None, "text_date": None})
        if not rec["date"] and rec.get("text_date"):
            rec["date"], rec["date_source"] = rec["text_date"], "טקסט ההחלטה"
        rec["year"] = int(rec["date"][:4]) if rec["date"] else None
        rec["case_no"], rec["case_no_source"] = case_number(rec["text"][:1600], rec["id"], rec["year"])
        rows.append(rec)

    # Duplicates: the same decision published twice under two ids (same title, date and file size).
    seen, uniq, dups = {}, [], []
    for rec in rows:
        key = (rec["title"], rec["date"], tuple(f["size"] for f in rec["files"]))
        if key in seen and rec["files"]:
            keep = seen[key]
            keep.setdefault("aliases", []).append(rec["id"])
            dups.append([keep["id"], rec["id"]])
            continue
        seen[key] = rec
        uniq.append(rec)
    rows = uniq

    # Commissioner: signature, else the term in force on the decision date, else the letterhead.
    for rec in rows:
        term = next((c for c, a, b in TERMS if rec["date"] and a <= rec["date"] < b), None)
        if rec.get("signed_by"):
            rec["commissioner"], rec["commissioner_source"] = rec["signed_by"], "signature"
        elif term:
            rec["commissioner"], rec["commissioner_source"] = term, "term dates"
        elif rec["date"] and VACANCY[0] <= rec["date"] <= VACANCY[1]:
            rec["commissioner"], rec["commissioner_source"] = rec.get("letterhead") or "תקופה ללא נציב", "vacancy period"
        else:
            rec["commissioner"], rec["commissioner_source"] = rec.get("letterhead"), "letterhead" if rec.get("letterhead") else None
        rec["publisher_mismatch"] = bool(rec.get("letterhead") and rec["letterhead"] != rec["commissioner"])
    terms = {c: [a, b] for c, a, b in TERMS}

    # Manual review (decisions read by hand where the rules did not decide).
    for rec in rows:
        for field, val in (manual.get(rec["id"]) or {}).items():
            if field in ("outcome", "court", "commissioner"):
                rec[field], rec[field + "_source"] = val, "manual review"

    with open(OUT, "w", encoding="utf-8") as fh:
        for rec in rows:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")

    n = len(rows)
    quality = {
        "records_on_gov_il": len(meta["results"]), "unique_decisions": n, "duplicates": dups,
        "with_file": sum(1 for r in rows if r["files"]),
        "commissioner_terms_in_archive": terms,
        "coverage": {
            "date": Counter(r["date_source"] if r["date"] else "חסר" for r in rows),
            "case_no": Counter(r["case_no_source"] or "חסר" for r in rows),
            "commissioner": Counter(r["commissioner_source"] or "חסר" for r in rows),
            "court": Counter(r["court_source"] or "לא זוהה" for r in rows),
            "outcome": Counter(r["outcome"] for r in rows),
            "outcome_source": Counter(r["outcome_source"] for r in rows),
            "summary": Counter(r["summary_kind"] or "חסר" for r in rows),
        },
    }
    json.dump(quality, open(os.path.join(ROOT, "data", "quality.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("records", len(meta["results"]), "unique", n, "dups", dups)
    for k, v in quality["coverage"].items():
        print(k, dict(v))
    print("letterhead differs from commissioner:", sum(r["publisher_mismatch"] for r in rows))
    print("sig vs term conflicts:", [(r["id"], r["date"], r["signed_by"]) for r in rows if r.get("signed_by") and r["date"] and
          next((c for c, a, b in TERMS if a <= r["date"] < b), r["signed_by"]) != r["signed_by"]])
    print("court", Counter(r["court"] for r in rows).most_common())


if __name__ == "__main__":
    main()
