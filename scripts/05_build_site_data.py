"""Export the data the static website needs into docs/data/.

  decisions.json  metadata, tags, similar decisions (with relative similarity labels)
  texts.json      extracted full text per decision (loaded in the background for full-text search)
  topics.json     topic communities (GraphRAG layer)
  graph.json      semantic map layout + edges, issue co-occurrence network
  stats.json      counts and "did you know" insights, all computed here from the data
  quality.json    field coverage and how every field was derived
  decisions.csv   metadata for spreadsheets
"""
import csv
import json
import os
from collections import Counter, defaultdict

import networkx as nx
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAG = os.path.join(ROOT, "rag")
OUT = os.path.join(ROOT, "docs", "data")
JUST = {"מוצדקת", "מוצדקת בחלקה"}
CLASSIFIED = {"מוצדקת", "מוצדקת בחלקה", "מוצתה בהערה", "לא מוצדקת", "בירור לא נפתח / הופסק", "המלצה מערכתית / אחר"}
COURT_NAME = {"שלום": "בתי משפט השלום", "משפחה": "בתי המשפט לענייני משפחה", "רבני": "בתי הדין הרבניים",
              "מחוזי": "בתי המשפט המחוזיים", "עבודה": "בתי הדין לעבודה", "תביעות קטנות": "בתי המשפט לתביעות קטנות",
              "שרעי": "בתי הדין השרעיים", "העליון": "בית המשפט העליון", "תעבורה": "בתי המשפט לתעבורה"}


def pct(a, b):
    return round(100 * a / b) if b else 0


def main():
    os.makedirs(OUT, exist_ok=True)
    rows = [json.loads(l) for l in open(os.path.join(ROOT, "data", "corpus.jsonl"), encoding="utf-8")]
    tags = json.load(open(os.path.join(RAG, "doc_tags.json"), encoding="utf-8"))
    similar = json.load(open(os.path.join(RAG, "similar.json"), encoding="utf-8"))
    comms = json.load(open(os.path.join(RAG, "communities.json"), encoding="utf-8"))
    layout = json.load(open(os.path.join(RAG, "layout.json")))
    quality = json.load(open(os.path.join(ROOT, "data", "quality.json"), encoding="utf-8"))
    by_id = {r["id"]: r for r in rows}

    # Relative similarity: thresholds from the distribution of all neighbour similarities, so labels mean
    # "unusually close for this archive" rather than raw cosine (which is 0.87-1.0 for everything).
    allsims = np.array([s for v in similar.values() for _, s in v[:6]])
    p_hi, p_mid = np.percentile(allsims, 80), np.percentile(allsims, 40)

    rows.sort(key=lambda r: (r["date"] or ""), reverse=True)
    decisions, texts, texts_rep = [], {}, {}
    for r in rows:
        t = tags[r["id"]]
        f = r["files"][0] if r["files"] else None
        decisions.append({
            "id": r["id"], "aliases": r.get("aliases", []), "case": r.get("case_no") or "", "title": r["title"],
            "date": r["date"], "year": r["year"], "date_src": r.get("date_source"),
            "court": r.get("court") or "", "outcome": r.get("outcome") or "", "out_src": r.get("outcome_source") or "",
            "commissioner": r.get("commissioner") or "", "comm_src": r.get("commissioner_source") or "",
            "publisher": r.get("letterhead") if r.get("publisher_mismatch") else "",
            "summary": r.get("summary") or "", "sk": r.get("summary_kind") or "",
            "source": r.get("source", "essence"), "src_label": r.get("source_label", "תמצית החלטה"),
            "crumb": r.get("breadcrumb", ""), "page": r.get("book_page"),
            "file": f["local"] if f else "", "ext": f["ext"] if f else "", "size": f["size"] if f else 0,
            "pages": f.get("pages") if f else None, "gov": f["gov_url"] if f else "",
            "issues": t["issues"], "laws": t["laws"], "kw": t["keywords"], "topic": t["community"],
            "similar": [[o, 2 if s >= p_hi else 1 if s >= p_mid else 0] for o, s in similar[r["id"]][:6] if o in by_id],
        })
        (texts_rep if r.get("source") == "reports" else texts)[r["id"]] = r.get("body") or r.get("text") or ""
    idx = {d["id"]: i for i, d in enumerate(decisions)}

    json.dump(decisions, open(os.path.join(OUT, "decisions.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump(texts, open(os.path.join(OUT, "texts.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    # the annual reports' full text is large: a second file, loaded after the rest (see boot() in main.js)
    json.dump(texts_rep, open(os.path.join(OUT, "texts-reports.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    topics = [{k: c.get(k) for k in ("id", "label", "blurb", "auto_label", "keywords", "size", "years", "courts", "outcomes",
                                       "top_issues", "representative")} for c in comms]
    json.dump(topics, open(os.path.join(OUT, "topics.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    # ---- semantic map + centrality ("leading decisions": most connected in the similarity graph)
    G = nx.Graph()
    for d, sims in similar.items():
        for o, s in sims[:8]:
            if d in layout and o in layout:          # the map and its centrality: report sections stay out
                G.add_edge(d, o, weight=s)
    pr = nx.pagerank(G, weight="weight")
    edges = sorted({tuple(sorted((d, o))) for d, sims in similar.items() for o, s in sims[:3] if s >= p_mid and d in layout and o in layout})
    centroids = {}
    for c in comms:
        pts = [layout[d] for d in c["members"] if d in layout]
        centroids[c["id"]] = [round(float(np.mean([p[0] for p in pts])), 4), round(float(np.mean([p[1] for p in pts])), 4)]

    # ---- issue co-occurrence network
    issue_docs = defaultdict(set)
    for d in decisions:
        if d["source"] == "reports":
            continue
        for i in d["issues"]:
            issue_docs[i].add(d["id"])
    IN = nx.Graph()
    for i, ds in issue_docs.items():
        IN.add_node(i, n=len(ds))
    names = list(issue_docs)
    for a in range(len(names)):
        for b in range(a + 1, len(names)):
            inter = len(issue_docs[names[a]] & issue_docs[names[b]])
            if inter >= 3:
                IN.add_edge(names[a], names[b], w=inter, j=inter / len(issue_docs[names[a]] | issue_docs[names[b]]))
    ipos = nx.kamada_kawai_layout(IN, weight=None)   # even spread keeps labels readable
    xs = [p[0] for p in ipos.values()]; ys = [p[1] for p in ipos.values()]
    norm = lambda v, lo, hi: round((v - lo) / ((hi - lo) or 1), 4)
    issue_net = {
        "nodes": [{"id": i, "n": len(issue_docs[i]),
                   "just": pct(sum(1 for d in issue_docs[i] if by_id[d]["outcome"] in JUST),
                               sum(1 for d in issue_docs[i] if by_id[d]["outcome"] in CLASSIFIED)),
                   "x": norm(ipos[i][0], min(xs), max(xs)), "y": norm(ipos[i][1], min(ys), max(ys))} for i in names],
        "edges": [[a, b, e["w"]] for a, b, e in IN.edges(data=True)],
    }
    json.dump({"pos": {d: layout[d] for d in by_id if d in layout}, "edges": edges, "centroids": centroids,
               "pagerank": {d: round(v * 1000, 3) for d, v in pr.items()}, "issues": issue_net},
              open(os.path.join(OUT, "graph.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    # ---- stats + insights
    classified = [d for d in decisions if d["outcome"] in CLASSIFIED]
    n_cls = len(classified)
    just = [d for d in classified if d["outcome"] in JUST]
    court_rates = []
    for c, ds in defaultdict(list, {k: [d for d in classified if d["court"] == k] for k in {d["court"] for d in classified}}).items():
        if c and c != "לא זוהה" and len(ds) >= 20:
            court_rates.append((pct(sum(d["outcome"] in JUST for d in ds), len(ds)), c, len(ds)))
    court_rates.sort(reverse=True)
    comm_rates = []
    for c in ("אליעזר ריבלין", "אורי שהם", "אשר קולה"):
        ds = [d for d in classified if d["commissioner"] == c]
        comm_rates.append({"name": c, "n": len(ds), "just": pct(sum(d["outcome"] in JUST for d in ds), len(ds))})
    dec = [d for d in decisions if d["source"] in ("essence", "authorized")]      # complaint decisions only
    issue_c = Counter(i for d in dec for i in d["issues"])
    top_issue, top_issue_n = issue_c.most_common(1)[0]
    delay = [d for d in dec if "עיכוב במתן פסק דין או החלטה" in d["issues"]]
    by_year = Counter(d["year"] for d in dec if d["year"])
    peak_year, peak_n = max(by_year.items(), key=lambda x: x[1])
    paged = [d for d in decisions if d["pages"] and d["source"] == "essence"]
    longest = max(paged, key=lambda d: d["pages"])
    leading = sorted(dec, key=lambda d: -pr.get(d["id"], 0))[:8]
    topic_rates = []
    for c in comms:
        ds = [by_id[d] for d in c["members"] if by_id[d]["outcome"] in CLASSIFIED]
        if len(ds) >= 15:
            topic_rates.append((pct(sum(d["outcome"] in JUST for d in ds), len(ds)), c["id"], c["label"], len(ds)))
    topic_rates.sort(reverse=True)
    topic_rates = [t for t in topic_rates if "בתי הדין" not in t[2]] or topic_rates
    systemic = [d for d in decisions if d["outcome"] == "המלצה מערכתית / אחר"]
    remark = sum(1 for d in decisions if d["outcome"] == "מוצתה בהערה")
    ethics = [d for d in dec if "כללי האתיקה לשופטים" in d["laws"]]
    by_src = Counter(d["src_label"] for d in decisions)
    ops = [d for d in decisions if d["source"] == "opinions"]
    ops_sc = sum(1 for d in ops if d["commissioner"] == "טובה שטרסברג-כהן")
    rabbinic = [d for d in classified if d["court"] == "רבני"]
    y2024 = by_year.get(2024, 0)
    off = json.load(open(os.path.join(OUT, "official.json"), encoding="utf-8"))      # written by 05a_official_stats.py
    OS, oy = off["summary"], {r["year"]: r for r in off["years"]}
    note = f"מתוך ההחלטות שפורסמו (כ־{OS['published_share_pct']:g}% מכלל ההחלטות של הנציבות), ולא מכלל התלונות."
    full_years = [r for r in off["years"] if r["justified_pct_of_merits"] is not None and 2004 <= r["year"] <= 2023]
    hi_y = max(full_years, key=lambda r: r["justified_pct_of_merits"])
    lo_y = min(full_years, key=lambda r: (r["justified_pct_of_merits"], -r["year"]))
    last_full = max(r["year"] for r in full_years)
    fam = oy[last_full]["courts"].get("משפחה")
    official_insights = [
        {"icon": "📊", "big": f"{OS['received_total']:,}", "text": f"תלונות הוגשו לנציבות בשנים {OS['years'][0]}–{OS['years'][1]}, לפי {OS['n_reports']} הדוחות השנתיים שלה.", "view": "insights"},
        {"icon": "🔎", "big": f"{OS['published_share_pct']:g}%", "text": f"מההחלטות שנתנה הנציבות בשנים 2004–2023 פורסמו כתמצית או כהחלטה מלאה: {OS['published_2004_2023']} מתוך {OS['decided_2004_2023']:,}. לכן הפילוחים במאגר מתארים את מה שפורסם.", "view": "insights"},
        {"icon": "📉", "big": f"{lo_y['justified_pct_of_merits']}%", "text": f"מהתלונות שבוררו לגופן נמצאו מוצדקות ב־{lo_y['year']}, לעומת {hi_y['justified_pct_of_merits']}% ב־{hi_y['year']}, לפי הדוחות השנתיים.", "view": "insights"},
        {"icon": "⏱️", "big": f"{oy[2025]['avg_days_to_resolve']} ימים", "text": f"נמשך בממוצע בירור תלונה לגופה ב־2025, אחרי שנה שבה לא כיהן נציב. ב־{last_full} נמשך הבירור {oy[last_full]['avg_days_to_resolve']} ימים בממוצע.", "view": "insights"} if oy.get(2025, {}).get("avg_days_to_resolve") else None,
        {"icon": "👪", "big": str(fam), "text": f"מתוך {oy[last_full]['complaints_received']} התלונות של {last_full} עסקו בבתי המשפט לענייני משפחה, הערכאה השנייה בשכיחותה אחרי בתי משפט השלום.", "view": "insights"} if fam else None,
        {"icon": "🗂️", "big": str(by_src.get("דוח שנתי", 0)), "text": f"פרקים מתוך {OS['n_reports']} הדוחות השנתיים (2003–2025) נוספו למאגר. אפשר לחפש בהם כמו בכל מסמך אחר, וכל פרק מקושר לעמוד שלו בדוח.", "f": {"src": ["דוח שנתי"]}},
    ]

    insights = [i for i in official_insights[:3] if i] + [
        {"icon": "⚖️", "big": f"{pct(len(just), n_cls)}%", "text": f"מההחלטות שפורסמו ונוסחה בהן הכרעה, נמצאו מוצדקות במלואן או בחלקן ({len(just)} מתוך {n_cls}).", "note": note, "q": "", "f": {"outcome": ["מוצדקת", "מוצדקת בחלקה"]}},
        {"icon": "🏛️", "big": f"{court_rates[-1][0]}%", "text": f"שיעור ההחלטות המוצדקות ב{COURT_NAME.get(court_rates[-1][1], court_rates[-1][1])} הוא הנמוך ביותר מבין הערכאות עם 20 החלטות לפחות ({court_rates[-1][2]} החלטות).", "note": note, "f": {"court": [court_rates[-1][1]]}},
        {"icon": "⏳", "big": str(len(delay)), "text": "החלטות עוסקות בעיכוב במתן פסק דין או החלטה, אחת הסוגיות השכיחות במאגר.", "doc": max(delay, key=lambda d: pr.get(d["id"], 0))["id"], "f": {"issue": ["עיכוב במתן פסק דין או החלטה"]}},
        {"icon": "🗣️", "big": str(top_issue_n), "text": f"החלטות מתויגות בסוגיה \"{top_issue}\", הסוגיה הנפוצה ביותר.", "f": {"issue": [top_issue]}},
        {"icon": "📈", "big": str(peak_year), "text": f"השנה שבה פורסמו הכי הרבה החלטות בתלונות: {peak_n} החלטות.", "f": {"y": peak_year}},
        {"icon": "⏸️", "big": str(y2024), "text": "תמציות בלבד מ־2024: כהונת הנציב אורי שהם הסתיימה במאי 2024, ועד מאי 2025 לא כיהן נציב.", "f": {"y": 2024}},
        {"icon": "💬", "big": str(remark), "text": "החלטות הסתיימו בהערה של הנציב גם בלי קביעה שהתלונה מוצדקת: הבירור מוצה, והנציב העיר לשופט.", "f": {"outcome": ["מוצתה בהערה"]}},
        {"icon": "📜", "big": str(len(ethics)), "text": "החלטות מצטטות את כללי האתיקה לשופטים.", "f": {"law": ["כללי האתיקה לשופטים"]}},
        {"icon": "🕍", "big": f"{pct(sum(d['outcome'] in JUST for d in rabbinic), len(rabbinic))}%", "text": f"מההחלטות על דיינים בבתי הדין הרבניים נמצאו מוצדקות במלואן או בחלקן ({len(rabbinic)} החלטות), השיעור הגבוה ביותר מבין הערכאות.", "note": note, "f": {"court": ["רבני"]}},
        {"icon": "🧭", "big": f"{topic_rates[0][0]}%", "text": f"הנושא עם שיעור ההחלטות המוצדקות הגבוה ביותר: \"{topic_rates[0][2]}\".", "note": note, "f": {"topic": [str(topic_rates[0][1])]}},
        {"icon": "📄", "big": f"{longest['pages']} עמ'", "text": f"התמצית הארוכה במאגר: \"{longest['title']}\".", "doc": longest["id"]},
        {"icon": "🔗", "big": "מרכזית", "text": f"ההחלטה הקשורה ביותר לשאר ההחלטות במאגר: \"{leading[0]['title']}\".", "doc": leading[0]["id"]},
        {"icon": "🧩", "big": str(len(systemic)), "text": "תמציות הן בעיקרן המלצה כללית למערכת, ולא הכרעה בתלונה מסוימת.", "f": {"outcome": ["המלצה מערכתית / אחר"]}},
        {"icon": "📚", "big": str(len(ops)), "text": f"חוות דעת שפרסמו נציבי התלונות מאז 2003; {ops_sc} מהן מתקופת הנציבה הראשונה, טובה שטרסברג־כהן.", "f": {"src": ["חוות דעת"]}},
        {"icon": "📖", "big": str(by_src.get("ריכוז החלטות וחוות דעת", 0)), "text": "פרקים מתוך \"ריכוז החלטות וחוות דעת\" (2003–2019). כל פרק ניתן לחיפוש ומקושר לעמוד שלו בספר.", "f": {"src": ["ריכוז החלטות וחוות דעת"]}},
        {"icon": "🧾", "big": str(by_src.get("החלטה מלאה שהותרה לפרסום", 0)), "text": "החלטות מלאות שהנציב התיר לפרסם בנוסחן המלא, ולא רק כתמצית.", "f": {"src": ["החלטה מלאה שהותרה לפרסום"]}},
    ] + [{"icon": "👤", "big": f"{c['just']}%", "text": f"שיעור ההחלטות המוצדקות (מלא או חלקי) בתקופת הנציב {c['name']} ({c['n']} החלטות מסווגות).", "note": note, "f": {"comm": [c["name"]]}} for c in comm_rates] + [i for i in official_insights[3:] if i]

    stats = {
        "total_unique": len(decisions), "total_essences": sum(1 for d in decisions if d["source"] == "essence"),
        "records_on_gov_il": quality["records_on_gov_il"],
        "by_source": by_src.most_common(),
        "by_year": sorted(by_year.items()),
        "by_outcome": Counter(d["outcome"] for d in dec).most_common(),
        "by_court": Counter(d["court"] or "לא זוהה" for d in dec).most_common(),
        "by_commissioner": Counter(d["commissioner"] for d in decisions if d["commissioner"]).most_common(),
        "commissioner_rates": comm_rates, "court_rates": court_rates,
        "leading": [d["id"] for d in leading],
        "terms": [{"name": "טובה שטרסברג־כהן", "from": "2003-10-01", "to": "2008-07-01"}, {"name": "אליעזר גולדברג", "from": "2008-07-01", "to": "2013-09-01"},
                  {"name": "אליעזר ריבלין", "from": "2013-09-01", "to": "2018-11-15"}, {"name": "אורי שהם", "from": "2018-11-15", "to": "2024-05-11"},
                  {"name": "תקופה ללא נציב", "from": "2024-05-11", "to": "2025-05-08"}, {"name": "אשר קולה", "from": "2025-05-08", "to": None}],
        "history": [{"when": "2002", "what": "חוק נציב תלונות הציבור על שופטים נחקק"},
                    {"when": "אוקטובר 2003", "what": "הנציבות מתחילה לפעול"},
                    {"when": "2003 – 2008", "what": "הנציבה טובה שטרסברג־כהן"},
                    {"when": "2008 – 2013", "what": "הנציב אליעזר גולדברג"},
                    {"when": "ספטמבר 2013 – נובמבר 2018", "what": "הנציב אליעזר ריבלין"},
                    {"when": "נובמבר 2018 – מאי 2024", "what": "הנציב אורי שהם"},
                    {"when": "מאי 2024 – מאי 2025", "what": "תקופה ללא נציב מכהן"},
                    {"when": "מאי 2025 – היום", "what": "הנציב אשר קולה"}],
        "insights": insights,
    }
    json.dump(stats, open(os.path.join(OUT, "stats.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    cov = quality["coverage"]
    n = len(decisions)
    quality_site = {
        "records_on_gov_il": quality["records_on_gov_il"], "unique": n, "unique_essences": quality["unique_decisions"], "duplicates": quality["duplicates"],
        "with_file": quality["with_file"],
        "fields": [
            {"field": "תאריך", "how": "מאתר gov.il (\"תאריך קבלת ההחלטה\"); בהיעדרו, התאריך שבראש המסמך", "cov": cov["date"]},
            {"field": "מספר תיק", "how": "שורת \"מספרנו\" בראש המסמך; אחרת נגזר מהמזהה ב־gov.il", "cov": cov["case_no"]},
            {"field": "נציב", "how": "חתימה בסוף ההחלטה; אחרת תקופת הכהונה ביום ההחלטה", "cov": cov["commissioner"]},
            {"field": "ערכאה", "how": "שורת \"מספרנו\"; אחרת כותרת ותקציר; 52 סווגו בקריאה פרטנית של מודל שפה (Claude)", "cov": cov["court"]},
            {"field": "תוצאה", "how": "כללים על התקציר ועל פסקאות הסיום; 128 סווגו בקריאה פרטנית של מודל שפה (Claude)", "cov": cov["outcome_source"]},
            {"field": "תקציר", "how": "סעיף \"תקציר\"; בהחלטות בלי תקציר מוצגת פסקת הפתיחה", "cov": cov["summary"]},
        ],
        "issues_coverage": round(100 * sum(1 for d in decisions if d["issues"]) / n),
        "laws_coverage": round(100 * sum(1 for d in decisions if d["laws"]) / n),
        "publisher_mismatch": sum(1 for d in decisions if d["publisher"]),
        "sources": [
            {"label": "תמצית החלטה", "n": by_src.get("תמצית החלטה", 0), "url": "https://www.gov.il/he/departments/dynamiccollectors/decision_essence",
             "how": "553 רשומות ב־gov.il, שתי כפילויות אוחדו; שדות מובנים מלאים (ערכאה, תוצאה, נציב)"},
            {"label": "החלטה מלאה שהותרה לפרסום", "n": by_src.get("החלטה מלאה שהותרה לפרסום", 0), "url": "https://www.gov.il/he/Departments/DynamicCollectors/authorized-decisions-db",
             "how": "ההחלטות המלאות; ערכאה ותוצאה זוהו בכללים, הנציב לפי חתימה או נייר המכתבים"},
            {"label": "חוות דעת", "n": by_src.get("חוות דעת", 0), "url": "https://www.gov.il/he/Departments/DynamicCollectors/opinion-ombudsman-for-judges",
             "how": "כותרת, מספר ותאריך מ־gov.il; הנציב לפי חתימה, נייר המכתבים או תקופת הכהונה; אין תוצאה (אינה הכרעה בתלונה)"},
            {"label": "עמדת נציב", "n": by_src.get("עמדת נציב", 0), "url": "https://www.gov.il/he/Departments/DynamicCollectors/commissioner",
             "how": "ב־gov.il מופיע רק מספר; הכותרת נבנתה מהמשפט הפותח של המסמך"},
            {"label": "ריכוז החלטות וחוות דעת", "n": by_src.get("ריכוז החלטות וחוות דעת", 0), "url": "https://www.gov.il/BlobFolder/reports/concentration-of-decisions/he/Concentration-of-decisions.pdf",
             "how": "ספר אחד של 250 עמודים, חולק לפי תוכן העניינים הממוספר לפרקים; כל פרק מקושר לעמוד שלו"},
            {"label": "דוח שנתי", "n": by_src.get("דוח שנתי", 0), "url": "https://www.gov.il/he/pages/account",
             "how": f"{OS['n_reports']} דוחות (2003–2025), חולקו לפרקים לפי הכותרות. בדוחות 2004–2013 הטקסט נכתב בגופן עברי ישן ופוענח מחדש. הנתונים הרשמיים לכל שנה נקראו מהדוחות, ו־{OS['checked_quotes']} הציטוטים שמאחוריהם נבדקו מול עמודי הדוחות"},
        ],
    }
    json.dump(quality_site, open(os.path.join(OUT, "quality.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    with open(os.path.join(OUT, "decisions.csv"), "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["מזהה", "סוג מסמך", "מספר", "תאריך", "כותרת", "ערכאה", "תוצאה", "מקור התוצאה", "נציב", "סוגיות", "חקיקה", "נושא", "קובץ", "קישור gov.il"])
        for d in decisions:
            w.writerow([d["id"], d["src_label"], d["case"], d["date"], d["title"], d["court"], d["outcome"], d["out_src"], d["commissioner"],
                        "; ".join(d["issues"]), "; ".join(d["laws"]), comms[d["topic"]]["label"] if d["topic"] is not None else "", d["file"], d["gov"]])
    print("site data (KB):", {f: os.path.getsize(os.path.join(OUT, f)) // 1024 for f in sorted(os.listdir(OUT))})
    for i in insights:
        print(" *", i["big"], i["text"])


if __name__ == "__main__":
    main()
