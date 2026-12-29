"""Extract the additional sources and merge everything into data/corpus.jsonl (read by 03/04/05).

  essence       תמצית החלטה                     data/decisions.jsonl (from 02_extract.py)
  authorized    החלטה שהותרה לפרסום             full decisions, data/sources/authorized.json
  opinions      חוות דעת                         data/sources/opinions.json
  commissioner  עמדת נציב                        data/sources/commissioner.json
  book          ריכוז החלטות וחוות דעת          one 250-page PDF, split into its numbered sections

Run after 02_extract.py:  .venv/bin/python -I scripts/02b_extract_sources.py
"""
import importlib.util
import json
import os
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import pdftext  # noqa: E402

spec = importlib.util.spec_from_file_location("ext", os.path.join(HERE, "02_extract.py"))
ext = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ext)
MANUAL = json.load(open(ext.MANUAL, encoding="utf-8"))

SOURCES = {
    "essence": "תמצית החלטה",
    "authorized": "החלטה מלאה שהותרה לפרסום",
    "opinions": "חוות דעת",
    "commissioner": "עמדת נציב",
    "book": "ריכוז החלטות וחוות דעת",
    "reports": "דוח שנתי",
}
LISTING = {
    "authorized": "https://www.gov.il/he/Departments/DynamicCollectors/authorized-decisions-db",
    "opinions": "https://www.gov.il/he/Departments/DynamicCollectors/opinion-ombudsman-for-judges",
    "commissioner": "https://www.gov.il/he/Departments/DynamicCollectors/commissioner",
    "reports": "https://www.gov.il/he/pages/account",
}
BOOK_URL = "https://www.gov.il/BlobFolder/reports/concentration-of-decisions/he/Concentration-of-decisions.pdf"
BOOK_LOCAL = "files/book/concentration-of-decisions.pdf"


def first_sentence(text, n=110):
    t = re.sub(r"\s+", " ", text).strip().strip('"').strip()
    m = re.match(r"(.{25,}?[.:;])\s", t)
    s = (m.group(1) if m else t)[:n]
    return s.rstrip(" ,:;") + ("…" if len(s) == n else "")


def body_after(text, markers):
    for mk in markers:
        i = text.find(mk)
        if i > 0:
            return text[i:]
    return text


def gov_record(key, r):
    d = r["Data"]
    files, texts = [], []
    for i, f in enumerate(d.get("file") or []):
        ext_ = (f.get("Extension") or "pdf").lower()
        local = f"files/{key}/{r['UrlName']}{'' if i == 0 else '_' + str(i + 1)}.{ext_}"
        files.append({"local": local, "original_name": f["FileName"], "size": int(f.get("FileSize") or 0), "ext": ext_,
                      "gov_url": f"https://www.gov.il/BlobFolder/dynamiccollectorresultitem/{r['UrlName']}/he/{f['FileName']}"})
        t, pages = ext.pdf_text(os.path.join(ROOT, "docs", local)) if ext_ == "pdf" else ext.docx_text(os.path.join(ROOT, "docs", local))
        files[-1]["pages"] = pages
        texts.append(t)
    text = "\n".join(texts)
    return d, files, text


def common(rec, text):
    head = text[:1600]
    rec["signed_by"], rec["letterhead"] = ext.commissioner_of(text, head)
    rec["text_date"] = ext.text_date(head)
    if not rec.get("date") and rec["text_date"]:
        rec["date"], rec["date_source"] = rec["text_date"], "טקסט המסמך"
    rec["year"] = int(rec["date"][:4]) if rec.get("date") else None
    term = next((c for c, a, b in ext.TERMS if rec.get("date") and a <= rec["date"] < b), None)
    # positions/opinions are issued at their date, so the letterhead is reliable here
    who, src = (rec["signed_by"], "signature") if rec["signed_by"] else (rec["letterhead"], "letterhead") if rec["letterhead"] else (term, "term dates") if term else (None, None)
    rec["commissioner"], rec["commissioner_source"] = who, src
    rec["case_no"], rec["case_no_source"] = ext.case_number(head, rec["id"].split("-", 1)[-1], rec["year"])


def authorized(r):
    d, files, text = gov_record("authorized", r)
    rec = {"id": "auth-" + r["UrlName"], "source": "authorized", "files": files, "text": text,
           "date": ext.israel_date(d.get("date")), "date_source": "gov.il"}
    common(rec, text)
    who = re.sub(r"\s+", " ", d.get("decision") or "").strip()
    m = re.search(r"מספרנו[^\n]{0,60}", text[:1600])
    rec["court"] = ext.first_match((m.group(0) if m else "") + " " + who, ext.COURTS) or ""
    rec["court_source"] = "docket line" if rec["court"] else None
    body = body_after(text, ["\nהחלטה\n", "החלטה\n", "תמצית התלונה"])
    rec["body"] = body
    lead = re.search(r"(?:^|\n)\s*1\s*[.)]\s*(.+?)(?=\n\s*2\s*[.)]|$)", body, re.S)
    rec["summary"] = re.sub(r"\s+", " ", lead.group(1)).strip()[:600] if lead else first_sentence(body, 400)
    rec["summary_kind"] = "פתיחה"
    rec["title"] = f"החלטת הנציב{(' ' + rec['case_no']) if rec.get('case_no') else ''}: {who}" if who else f"החלטת הנציב {rec.get('case_no') or r['UrlName']}"
    rec["subject"] = who
    rec["outcome"], rec["outcome_source"] = ext.classify_outcome(rec["title"], "", body[-1800:])
    read = MANUAL.get(rec["id"], {}).get("outcome")            # read by hand, as in 02_extract.py
    if read:
        rec["outcome"], rec["outcome_source"] = read, "manual review"
    return rec


def opinion(r):
    d, files, text = gov_record("opinions", r)
    rec = {"id": "op-" + r["UrlName"], "source": "opinions", "files": files, "text": text,
           "date": ext.israel_date(d.get("year") or d.get("date")), "date_source": "gov.il"}
    common(rec, text)
    num = (d.get("number") or "").strip()
    rec["case_no"], rec["case_no_source"] = (num, "gov.il") if num else (rec["case_no"], rec["case_no_source"])
    rec["title"] = re.sub(r"\s+", " ", d.get("title") or "").strip() or f"חוות דעת {num}"
    rec["body"] = body_after(text, ["חוות דעת", "חוות הדעת"])
    rec["summary"] = first_sentence(rec["body"].split("\n", 2)[-1], 420)
    rec["summary_kind"] = "פתיחה"
    rec["court"], rec["court_source"] = "", None
    rec["outcome"], rec["outcome_source"] = "", "not a complaint decision"
    return rec


def position(r):
    d, files, text = gov_record("commissioner", r)
    rec = {"id": "pos-" + r["UrlName"], "source": "commissioner", "files": files, "text": text,
           "date": ext.israel_date(d.get("date")), "date_source": "gov.il"}
    common(rec, text)
    num = re.sub(r"\s+", "", d.get("title") or r["UrlName"].replace("-", "/"))
    rec["case_no"], rec["case_no_source"] = num, "gov.il"
    body = body_after(text, ["עמדת נציב", "עמדת הנציב"])
    rest = body.split("\n", 1)[-1]
    rec["body"] = body
    rec["summary"] = first_sentence(rest, 420)
    rec["summary_kind"] = "פתיחה"
    rec["title"] = f"עמדת נציב {num}: {first_sentence(rest, 95)}"
    rec["court"], rec["court_source"] = "", None
    rec["outcome"], rec["outcome_source"] = "", "not a complaint decision"
    return rec


# ---------------- the book ----------------
TOC_RE = re.compile(r"^(?P<num>[א-ו]\.|\d+(?:\.\d+)*)\s+(?P<title>.+?)\s*\.{3,}\s*(?P<page>\d{1,3})\s*$")


def book_sections():
    path = os.path.join(ROOT, "docs", BOOK_LOCAL)
    pages, n = pdftext.pdf_lines(path)
    P = [[t for _, _, t in pg] for pg in pages]
    # 1. table of contents (physical pages 3-6); wrapped titles end on the next line
    toc, pending = [], None
    for pi in range(2, 6):
        for line in P[pi]:
            line = line.strip()
            m = TOC_RE.match(line)
            if not m and pending:
                m = TOC_RE.match(pending + " " + line)
            if m:
                toc.append((m.group("num"), m.group("title").strip(" .\"'"), int(m.group("page"))))
                pending = None
            elif re.match(r"^(\d+(?:\.\d+)*|[א-ו]\.)\s", line) and "..." not in line:
                pending = line
    # 2. lines repeated on many pages are running headers/footers
    rep = Counter(l.strip() for pg in P for l in set(pg))
    drop = {l for l, c in rep.items() if c >= 4}
    clean = [[l for l in pg if l.strip() not in drop and not re.fullmatch(r"\s*\d{1,3}\s*", l)] for pg in P]
    # 3. printed → physical page offset, from the first numbered chapter that can be located
    def find(num, title, start):
        key = title.split()[0] if title else ""
        for pi in range(max(0, start - 2), min(n, start + 4)):
            for li, l in enumerate(clean[pi]):
                s = l.strip()
                if (s.startswith(num + " ") or s.startswith(num + "\t") or s == num) and (not key or key in s or key in "".join(clean[pi][li:li + 2])):
                    return pi, li
        return None
    offset = None
    for num, title, pg in toc:
        for off in range(0, 6):
            hit = find(num, title, pg - 1 + off)
            if hit and hit[0] == pg - 1 + off:
                offset = off
                break
        if offset is not None:
            break
    offset = offset or 0
    marks = []
    for num, title, pg in toc:
        hit = find(num, title, pg - 1 + offset)
        if hit:
            marks.append((hit, num, title))
    marks.sort()
    # 4. cut the text between consecutive headings
    def text_between(a, b):
        (p0, l0), (p1, l1) = a, b
        out = []
        for pi in range(p0, p1 + 1):
            lines = clean[pi]
            s = l0 + 1 if pi == p0 else 0
            e = l1 if pi == p1 else len(lines)
            out.extend(lines[s:e])
        return out
    parents = {}
    secs = []
    end_pos = (len(clean) - 1, len(clean[-1]))
    for i, (pos, num, title) in enumerate(marks):
        nxt = marks[i + 1][0] if i + 1 < len(marks) else end_pos
        lines = text_between(pos, nxt)
        body = ext.reflow(lines)
        level = num.count(".") + 1 if num[0].isdigit() else 0
        parents[level] = f"{num} {title}"
        crumbs = [parents[k] for k in sorted(parents) if k < level and k in parents]
        for k in [k for k in parents if k > level]:
            parents.pop(k)
        secs.append({"num": num, "title": title, "page": pos[0] + 1, "body": body, "crumbs": crumbs})
    return secs, offset, len(toc), n


def book_records():
    secs, offset, ntoc, n = book_sections()
    out = []
    for s in secs:
        if len(s["body"]) < 150:            # a parent heading with no own text: its children carry it
            continue
        sid = "book-" + re.sub(r"[^\w]+", "-", s["num"]).strip("-")
        text = s["body"]
        rec = {"id": sid, "source": "book", "title": f"{s['num']} {s['title']}", "date": None, "date_source": None, "year": None,
               "files": [{"local": f"{BOOK_LOCAL}#page={s['page']}", "original_name": "Concentration-of-decisions.pdf", "size": 0,
                          "ext": "pdf", "gov_url": f"{BOOK_URL}#page={s['page']}", "pages": None}],
               "text": text, "body": text, "summary": first_sentence(text, 420), "summary_kind": "פתיחה",
               "breadcrumb": " › ".join(s["crumbs"]), "book_page": s["page"],
               "court": "", "court_source": None, "outcome": "", "outcome_source": "not a complaint decision",
               "commissioner": "", "commissioner_source": None, "case_no": s["num"], "case_no_source": "book section"}
        out.append(rec)
    print(f"book: {n} pages, {ntoc} TOC entries, offset {offset}, {len(secs)} headings found, {len(out)} sections kept")
    return out


HEB_TOKEN = re.compile(r"[א-ת]+")


def make_splitter(texts):
    """Split words glued together in PDF extraction ("מתקבלהרושםשלפניבעלדין") into corpus words.
    Viterbi over known words (count >= 3); at most two short unknown pieces; final letters only at word ends."""
    import math
    vocab = Counter(t for tx in texts for t in HEB_TOKEN.findall(tx))
    total = sum(vocab.values())
    known = {w: -math.log(c / total) for w, c in vocab.items() if c >= 3 and len(w) >= 2}
    maxlen = 14

    def split(tok):
        n = len(tok)
        best = [(0.0, 0, None)] + [(math.inf, 0, None)] * n      # (cost, unknown pieces, back)
        for i in range(1, n + 1):
            for j in range(max(0, i - maxlen), i):
                w = tok[j:i]
                if w[0] in "ךםןףץ" or any(ch in "ךםןףץ" for ch in w[:-1]):
                    continue                                  # final letters only end a word
                c0, u0, _ = best[j]
                if c0 == math.inf:
                    continue
                if w in known:
                    c, u = c0 + known[w], u0
                elif 2 <= len(w) <= 6 and u0 < 2:
                    c, u = c0 + 30 + 4 * len(w), 1
                else:
                    continue
                if c < best[i][0]:
                    best[i] = (c, u, j)
        if best[n][0] == math.inf:
            return None
        pieces, i = [], n
        while i > 0:
            j = best[i][2]
            pieces.append(tok[j:i])
            i = j
        pieces.reverse()
        return pieces if len(pieces) >= 2 else None

    def fix(text):
        def rep(m):
            t = m.group(0)
            if len(t) < 11 or t in known:
                return t
            p = split(t)
            return " ".join(p) if p else t
        return HEB_TOKEN.sub(rep, text)
    return fix


def main():
    corpus = []
    for l in open(os.path.join(ROOT, "data", "decisions.jsonl"), encoding="utf-8"):
        r = json.loads(l)
        r["source"] = "essence"
        corpus.append(r)
    for key, fn in (("authorized", authorized), ("opinions", opinion), ("commissioner", position)):
        meta = json.load(open(os.path.join(ROOT, "data", "sources", f"{key}.json"), encoding="utf-8"))
        recs = [fn(r) for r in meta["results"]]
        print(key, len(recs), Counter(r["commissioner"] for r in recs).most_common(), "no date:", sum(1 for r in recs if not r["date"]))
        corpus.extend(recs)
    corpus.extend(book_records())
    rep_path = os.path.join(ROOT, "data", "reports_sections.jsonl")      # written by 02c_reports.py
    if os.path.exists(rep_path):
        reps = [json.loads(l) for l in open(rep_path, encoding="utf-8")]
        for r in reps:
            r["summary"] = first_sentence(r["text"], 420)
        print("reports", len(reps), "sections")
        corpus.extend(reps)
    fix = make_splitter([r.get("text") or "" for r in corpus])
    changed = 0
    for r in corpus:
        for k in ("text", "body", "summary") + (("title",) if r["source"] == "reports" else ()):
            if r.get(k):
                new = fix(r[k])
                changed += new != r[k]
                r[k] = new
    print("glued-word repair: fields changed", changed)
    ctrl = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffe\uffff]")      # PDF control characters break XML/JSON consumers
    for r in corpus:
        for k in ("title", "text", "body", "summary", "subject"):
            if isinstance(r.get(k), str):
                r[k] = ctrl.sub("", r[k])
    for r in corpus:
        r["source_label"] = SOURCES[r["source"]]
        r.setdefault("listing_url", LISTING.get(r["source"], "https://www.gov.il/he/departments/dynamiccollectors/decision_essence" if r["source"] == "essence" else BOOK_URL))
    ids = Counter(r["id"] for r in corpus)
    assert all(c == 1 for c in ids.values()), [i for i, c in ids.items() if c > 1][:5]
    with open(os.path.join(ROOT, "data", "corpus.jsonl"), "w", encoding="utf-8") as fh:
        for r in corpus:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    print("corpus", len(corpus), Counter(r["source"] for r in corpus))


if __name__ == "__main__":
    main()
