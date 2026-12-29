"""Split the 22 annual reports (דין וחשבון שנתי, 2003–2025) into searchable sections.

Headings are found by font size (larger than the report's body text), so each section gets a real title
("התפלגות התלונות לפי ערכאות", a decision summary title, ...). Running headers/footers are dropped,
short sections are merged into the previous one, very long ones are cut at page boundaries.
Output: data/reports_sections.jsonl (merged into data/corpus.jsonl by 02b_extract_sources.py).
"""
import json
import os
import re
import statistics
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import report_ids
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import pdftext  # noqa: E402

HEB = re.compile(r"[א-ת]")
PUA = re.compile(r"[-]")
GLUED = re.compile(r"[א-ת:]{11,}")


def junk_line(t):
    """running headers drawn right-to-left come out reversed and glued ("פיתוםייוקיל:7קרפ")"""
    toks = t.split()
    return bool(re.search(r"\d+קרפ|קרפ\b", t)) or (len(toks) <= 3 and any(GLUED.fullmatch(x) for x in toks))


def fix_title(t):
    """legacy chapter headings: decorative chapter digits leak into the word ("פר0ק 110" = פרק 10, "פרק33" = פרק 3)"""
    m = re.match(r"^פר(\d)?ק\s*(\d+)\s*(.*)$", t)
    if not m:
        return t
    d = m.group(2)
    if m.group(1):
        d = d[1:] or d
    elif len(d) == 2 and d[0] == d[1]:
        d = d[0]
    return f"פרק {d} {m.group(3)}".strip()


def good_heading(t):
    words = [w for w in t.split() if HEB.search(w)]
    digits = sum(ch.isdigit() for ch in t)
    return (len(words) >= 2 and digits <= len(t) * 0.25 and t.count(",") <= 1 and len(t) <= 80
            and not any(GLUED.fullmatch(w) for w in t.split()) and not t.startswith(("סה\"כ", "סה״כ")))
SUBMITTED = {  # from https://www.gov.il/he/pages/account
    "annual-report-26.pdf": ("2024–2025", 2025, "2026-03-30"), "account-2023.pdf": ("2023", 2023, "2024-03-26"),
    "account-2022.pdf": ("2022", 2022, "2023-07-04"), "account-2021.pdf": ("2021", 2021, "2022-06-08"),
    "account-2020.pdf": ("2020", 2020, "2021-07-28"), "account-2019.pdf": ("2019", 2019, "2020-09-09"),
    "account-2018.pdf": ("2018", 2018, "2019-03-20"), "account-2017.pdf": ("2017", 2017, "2018-05-23"),
    "account-2016.pdf": ("2016", 2016, "2017-06-07"), "account-2015.pdf": ("2015", 2015, "2016-03-23"),
    "account-2014.pdf": ("2014", 2014, "2015-03-22"), "account-2013.pdf": ("2013", 2013, "2014-03-25"),
    "account-2012.pdf": ("2012", 2012, "2013-02-19"), "account-2011.pdf": ("2011", 2011, "2012-05-01"),
    "account-2010.pdf": ("2010", 2010, "2011-04-05"),
}
for y in range(2004, 2010):
    SUBMITTED[f"account-{y}.pdf"] = (str(y), y, None)
SUBMITTED["account-10_2003-3_2004.pdf"] = ("אוקטובר 2003 – מרץ 2004", 2003, None)
MIN_CHARS, MAX_CHARS = 1200, 18000


def sections(path):
    pages, n = pdftext.pdf_lines(path)
    sizes = [round(s, 1) for pg in pages for _, s, t in pg if len(t) > 30]
    body = statistics.median(sizes) if sizes else 11
    rep = Counter(t.strip() for pg in pages for t in {t for _, _, t in pg})
    drop = {t for t, c in rep.items() if c >= 5 and len(t) < 120}
    secs, cur = [], None
    chapter = [""]
    # a "heading" that recurs on 3+ pages is a running header, not a section title
    head_count = Counter(PUA.sub("", t).strip() for pg in pages for _, s, t in pg if s >= body * 1.15)
    running = {t for t, c in head_count.items() if c >= 3}
    for pi, pg in enumerate(pages):
        lines = [(s, PUA.sub("", t).strip()) for _, s, t in pg if t.strip() and t.strip() not in drop and not re.fullmatch(r"[-–\s\d]+", t.strip())]
        lines = [(s, t) for s, t in lines if t and not junk_line(t)]
        prev_head = False
        for s, t in lines:
            is_head = (s >= body * 1.15 and t not in running and good_heading(t) and not t.endswith((".", ",", ";"))
                       and (s >= body * 1.25 or not re.match(r"^\d{1,2}\s*[.)]\s", t)))
            if is_head and re.match(r"^(פרק|חלק)\s", t):
                chapter[0] = t
            if is_head and cur is not None and prev_head and len(cur["text"]) < 3:
                cur["title"] += " " + t                      # heading continues on the next line
            elif is_head:
                cur = {"title": t, "chapter": chapter[0], "p0": pi + 1, "p1": pi + 1, "lines": [], "text": ""}
                secs.append(cur)
            else:
                if cur is None:
                    cur = {"title": "פתח דבר", "chapter": "", "p0": pi + 1, "p1": pi + 1, "lines": [], "text": ""}
                    secs.append(cur)
                cur["lines"].append(t)
                cur["text"] = "x" * min(10, len(cur["text"]) + len(t))  # cheap "has body" marker
                cur["p1"] = pi + 1
            prev_head = is_head
    # body text, merge small, split large
    from importlib.util import spec_from_file_location, module_from_spec
    spec = spec_from_file_location("ext", os.path.join(HERE, "02_extract.py")); ext = module_from_spec(spec); spec.loader.exec_module(ext)
    out = []
    for s in secs:
        s["body"] = ext.reflow(s["lines"])
        if out and len(s["body"]) < MIN_CHARS:
            out[-1]["body"] += "\n" + (s["title"] + "\n" if s["body"] else "") + s["body"]
            out[-1]["p1"] = max(out[-1]["p1"], s["p1"])
        else:
            out.append(s)
    final = []
    for s in out:
        if len(s["body"]) <= MAX_CHARS:
            final.append(s)
            continue
        paras, part, k = s["body"].split("\n"), [], 1
        for p in paras:
            part.append(p)
            if sum(len(x) for x in part) > MAX_CHARS * 0.8:
                final.append({**s, "title": s["title"] + (f" (חלק {k})"), "body": "\n".join(part)}); part, k = [], k + 1
        if part:
            final.append({**s, "title": s["title"] + (f" (חלק {k})" if k > 1 else ""), "body": "\n".join(part)})
    return final, n, body


def main():
    meta = json.load(open(os.path.join(ROOT, "data", "sources", "reports.json")))
    rows = []
    for m in meta["reports"]:
        f = m["file"]
        period, year, submitted = SUBMITTED[f]
        secs, n, body = sections(os.path.join(ROOT, "docs", "files", "reports", f))
        for i, s in enumerate(secs):
            title = fix_title(re.sub(r"\s+", " ", PUA.sub("", s["title"])).strip(" .:-–"))
            chap = fix_title(re.sub(r"\s+", " ", s.get("chapter") or ""))[:60]
            if chap and chap != title and not title.startswith(("פרק", "חלק")):
                title = f"{title} · {chap}"
            rows.append({
                "id": f"rep-{year}-{i + 1:03d}" if f != "account-10_2003-3_2004.pdf" else f"rep-2003-{i + 1:03d}",
                "source": "reports", "title": title, "date": submitted, "date_source": "gov.il (מועד הגשת הדוח)" if submitted else None,
                "year": year, "report_period": period, "book_page": s["p0"],
                "breadcrumb": f"דין וחשבון שנתי {period} · עמ' {s['p0']}{'–' + str(s['p1']) if s['p1'] != s['p0'] else ''}",
                "files": [{"local": f"files/reports/{f}#page={s['p0']}", "original_name": f, "size": 0, "ext": "pdf",
                           "gov_url": f"{m['url']}#page={s['p0']}", "pages": None}],
                "text": s["body"], "body": s["body"], "summary": "", "summary_kind": "פתיחה",
                "court": "", "court_source": None, "outcome": "", "outcome_source": "not a complaint decision",
                "commissioner": "", "commissioner_source": None, "case_no": f"דוח {period}", "case_no_source": "report",
            })
        print(f, n, "pages, body font", round(body, 1), "->", len(secs), "sections")
    rows = report_ids.assign(rows)
    with open(os.path.join(ROOT, "data", "reports_sections.jsonl"), "w", encoding="utf-8") as fh:
        for r in rows:
            fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    print("report sections", len(rows), "chars", sum(len(r["text"]) for r in rows))


if __name__ == "__main__":
    main()
