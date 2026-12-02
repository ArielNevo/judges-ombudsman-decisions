"""Export the data the static website needs into docs/data/.

  decisions.json  metadata + tags + similar decisions for every entry (small, loaded first)
  texts.json      extracted full text per decision (loaded in the background for full-text search)
  topics.json     topic communities (GraphRAG layer)
  graph.json      2-D layout + similarity edges for the graph view
  decisions.csv   metadata for spreadsheets
"""
import csv
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAG = os.path.join(ROOT, "rag")
OUT = os.path.join(ROOT, "docs", "data")


def main():
    os.makedirs(OUT, exist_ok=True)
    rows = [json.loads(l) for l in open(os.path.join(ROOT, "data", "decisions.jsonl"), encoding="utf-8")]
    tags = json.load(open(os.path.join(RAG, "doc_tags.json"), encoding="utf-8"))
    similar = json.load(open(os.path.join(RAG, "similar.json"), encoding="utf-8"))
    comms = json.load(open(os.path.join(RAG, "communities.json"), encoding="utf-8"))
    layout = json.load(open(os.path.join(RAG, "layout.json")))

    rows.sort(key=lambda r: (r["date"] or ""), reverse=True)
    decisions, texts = [], {}
    for r in rows:
        t = tags[r["id"]]
        f = r["files"][0] if r["files"] else None
        decisions.append({
            "id": r["id"], "title": r["title"], "date": r["date"], "year": r["year"],
            "court": r.get("court") or "", "outcome": r.get("outcome") or "", "commissioner": r.get("commissioner") or "",
            "summary": r.get("summary") or "", "sk": r.get("summary_kind") or "",
            "file": f["local"] if f else "", "ext": f["ext"] if f else "", "size": f["size"] if f else 0,
            "pages": f.get("pages") if f else None, "gov": f["gov_url"] if f else "",
            "issues": t["issues"], "laws": t["laws"], "kw": t["keywords"], "topic": t["community"],
            "similar": [[o, round(s, 3)] for o, s in similar[r["id"]][:6]],
        })
        texts[r["id"]] = r.get("body") or r.get("text") or ""

    json.dump(decisions, open(os.path.join(OUT, "decisions.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    json.dump(texts, open(os.path.join(OUT, "texts.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    topics = [{k: c[k] for k in ("id", "label", "keywords", "size", "years", "courts", "outcomes", "top_issues", "representative")} for c in comms]
    json.dump(topics, open(os.path.join(OUT, "topics.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))

    edges = set()
    for d, sims in similar.items():
        for o, s in sims[:3]:
            if s >= 0.80:
                edges.add(tuple(sorted((d, o))))
    json.dump({"pos": layout, "edges": sorted(edges)}, open(os.path.join(OUT, "graph.json"), "w", encoding="utf-8"), separators=(",", ":"))

    with open(os.path.join(OUT, "decisions.csv"), "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["מזהה", "תאריך", "כותרת", "ערכאה", "תוצאה (זיהוי אוטומטי)", "נציב", "סוגיות", "חקיקה", "נושא", "קובץ", "קישור gov.il"])
        for d in decisions:
            w.writerow([d["id"], d["date"], d["title"], d["court"], d["outcome"], d["commissioner"], "; ".join(d["issues"]),
                        "; ".join(d["laws"]), comms[d["topic"]]["label"], d["file"], d["gov"]])
    sizes = {f: os.path.getsize(os.path.join(OUT, f)) // 1024 for f in os.listdir(OUT)}
    print("site data (KB):", sizes)


if __name__ == "__main__":
    main()
