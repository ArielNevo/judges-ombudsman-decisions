"""Official yearly statistics from the annual reports (דין וחשבון שנתי), with evidence.

Input : data/report_stats/<report>.json — one file per report, extracted by careful reading of the report
        (fields, a page number and a verbatim quote for every number; see the schema in the skill reference).
Checks: every quote is looked up again on its page in the PDF (digits and spacing ignored, since the
        legacy-font reports were re-decoded after extraction), and every printed number must appear on that page.
Output: docs/data/official.json — the series the site charts, plus the comparison with the published archive.
"""
import glob
import json
import os
import re
import sys
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import pdftext  # noqa: E402

BASE_URL = "https://www.gov.il/BlobFolder/reports/account/he/"
FIELDS = ["complaints_received", "complaints_decided", "rejected_outright", "discontinued", "decided_on_merits",
          "justified", "justified_pct_of_merits", "justified_pct_of_all", "avg_days_to_resolve"]
# the reports name the grounds differently over the years; four stable groups for the chart
TOPIC_GROUPS = [
    ("עיכוב והתמשכות הליכים", r"עיכוב|התמשכות"),
    ("ניהול משפט ומינהל שיפוטי", r"ניהול|מינהל|פרוטוקול"),
    ("התנהגות והתבטאות שופט", r"התנהג|התבטא|לחץ|כפייה|מחוץ לכס"),
    ("פגיעה בצדק הטבעי ומשוא פנים", r"צדק|משוא"),
]
SKEL = re.compile(r"[\s\dμµ,.%\-–־:;'\"״׳()•]+")


def skeleton(s):
    return SKEL.sub("", s)


def group_topic(name):
    # "ליקויים בניהול משפט (לרבות התמשכות הליכים)" (2025) belongs with case management, so check that first
    for g, pat in sorted(TOPIC_GROUPS, key=lambda t: t[0] != "ניהול משפט ומינהל שיפוטי"):
        if re.search(pat, name):
            return g
    return "אחר"


def main():
    pages_cache = {}

    def page_text(f, n):
        if f not in pages_cache:
            pages, _ = pdftext.pdf_lines(os.path.join(ROOT, "docs", "files", "reports", f))
            pages_cache[f] = ["\n".join(t for _, _, t in pg) for pg in pages]
        p = pages_cache[f]
        return p[n - 1] if 0 < n <= len(p) else ""

    years, bad, checked = [], [], 0
    for path in sorted(glob.glob(os.path.join(ROOT, "data", "report_stats", "*.json"))):
        rep = json.load(open(path, encoding="utf-8"))
        f = rep["file"]
        for y in rep["years"]:
            ev = []
            for e in y.get("evidence", []):
                if e.get("kind") == "image":
                    # read by eye from a chart that is an image in the PDF (no text layer to check against);
                    # shown on the site as "נקרא מתרשים" so the reader knows it was not machine-verified
                    ok = "image"
                else:
                    txt = page_text(f, e["page"])
                    near = "".join(page_text(f, e["page"] + k) for k in (-1, 0, 1))
                    ok = skeleton(e["quote"]) in skeleton(txt) or skeleton(e["quote"]) in skeleton(near)
                    checked += 1
                    if not ok:
                        bad.append((f, y["year"], e["field"], e["page"], e["quote"][:60]))
                ev.append({"field": e["field"], "page": e["page"], "quote": re.sub(r"\s+", " ", e["quote"]).strip(),
                           "url": f"{BASE_URL}{f}#page={e['page']}", "local": f"files/reports/{f}#page={e['page']}", "ok": ok})
            # every printed scalar should appear somewhere on a page its evidence cites
            for k in FIELDS:
                v = y.get(k)
                if v is None or any(e["field"] == k and e.get("kind") == "image" for e in y["evidence"]):
                    continue
                pages = {e["page"] for e in y["evidence"] if e["field"] == k} or {e["page"] for e in y["evidence"]}
                num = f"{v:g}" if isinstance(v, float) else str(v)
                hay = " ".join(page_text(f, p) for p in pages)
                hay_n = hay.replace(",", "")
                if num not in hay_n and num[::-1] not in hay_n:
                    bad.append((f, y["year"], k, sorted(pages), f"value {num} not on page"))
            topics = Counter()
            for name, n in (y.get("by_topic_justified") or {}).items():
                topics[group_topic(name)] += n
            years.append({
                "year": y["year"], "file": f, "period": rep.get("period"), "url": BASE_URL + f,
                **{k: y.get(k) for k in FIELDS},
                "courts": y.get("by_court_received") or {}, "courts_justified": y.get("by_court_justified") or {},
                "topics": dict(topics), "topics_raw": y.get("by_topic_justified") or {},
                "notes": y.get("notes", ""), "evidence": ev,
            })
    years.sort(key=lambda r: r["year"])

    # the published archive against the official totals: how much of the commission's output is public
    dec = [json.loads(l) for l in open(os.path.join(ROOT, "data", "corpus.jsonl"), encoding="utf-8")]
    pub = Counter(r["year"] for r in dec if r["source"] in ("essence", "authorized") and r.get("year"))
    for r in years:
        r["published"] = pub.get(r["year"], 0)
    full = [r for r in years if r["complaints_decided"] and 2004 <= r["year"] <= 2023]
    tot_dec = sum(r["complaints_decided"] for r in full)
    tot_pub = sum(r["published"] for r in full)
    tot_rec = sum(r["complaints_received"] or 0 for r in years)
    tot_just = sum(r["justified"] or 0 for r in years)
    summary = {
        "years": [years[0]["year"], years[-1]["year"]], "n_reports": len({r["file"] for r in years}),
        "received_total": tot_rec, "justified_total": tot_just,
        "decided_2004_2023": tot_dec, "published_2004_2023": tot_pub,
        "published_share_pct": round(100 * tot_pub / tot_dec, 1) if tot_dec else None,
        "checked_quotes": checked, "failed_checks": len(bad),
        "image_reads": sum(1 for r in years for e in r["evidence"] if e["ok"] == "image"),
        "avg_days_latest": next(({"year": r["year"], "days": r["avg_days_to_resolve"]} for r in reversed(years) if r["avg_days_to_resolve"]), None),
    }
    out = {"summary": summary, "years": years, "topic_groups": [g for g, _ in TOPIC_GROUPS],
           "source": "https://www.gov.il/he/pages/account"}
    json.dump(out, open(os.path.join(ROOT, "docs", "data", "official.json"), "w", encoding="utf-8"),
              ensure_ascii=False, separators=(",", ":"))
    print(json.dumps(summary, ensure_ascii=False))
    for b in bad:
        print("CHECK", b)


if __name__ == "__main__":
    main()
