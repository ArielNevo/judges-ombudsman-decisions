"""Search the decisions from the terminal.

Examples
  .venv/bin/python scripts/search.py "עיכוב במתן פסק דין בבית משפט לענייני משפחה"
  .venv/bin/python scripts/search.py "התבטאויות פוגעניות של דיין" --mode local --court רבני
  .venv/bin/python scripts/search.py "מה עמדת הנציב לגבי עיכובים" --mode global
  .venv/bin/python scripts/search.py "הקלטת דיונים" --context        # RAG context block for an LLM
  .venv/bin/python scripts/search.py "פרוטוקול" --no-dense --json     # BM25 only, JSON output
  .venv/bin/python scripts/search.py --doc 588-26                     # one decision with its graph links
"""
import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rag_search import Engine  # noqa: E402


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("query", nargs="?")
    ap.add_argument("--mode", choices=["hybrid", "local", "global"], default="hybrid")
    ap.add_argument("-k", type=int, default=8)
    ap.add_argument("--no-dense", action="store_true", help="BM25 only, no embedding model")
    ap.add_argument("--court"); ap.add_argument("--outcome"); ap.add_argument("--commissioner"); ap.add_argument("--issue")
    ap.add_argument("--from", dest="year_from", type=int); ap.add_argument("--to", dest="year_to", type=int)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--context", action="store_true", help="print a citation-ready context block")
    ap.add_argument("--doc", help="show one decision by id")
    a = ap.parse_args()

    eng = Engine()
    filters = {k: v for k, v in vars(a).items() if k in ("court", "outcome", "commissioner", "issue", "year_from", "year_to") and v}
    dense = not a.no_dense
    if a.doc:
        print(json.dumps(eng.get(a.doc), ensure_ascii=False, indent=1)); return
    if not a.query:
        ap.error("query required")
    if a.context:
        print(eng.context(a.query, k=a.k, dense=dense, filters=filters)); return
    if a.mode == "global":
        res = eng.global_(a.query, k=a.k if a.k < 8 else 5, dense=dense)
    elif a.mode == "local":
        res = eng.local(a.query, k=a.k, dense=dense, filters=filters)
    else:
        res = eng.search(a.query, k=a.k, dense=dense, filters=filters)
    if a.json:
        print(json.dumps(res, ensure_ascii=False, indent=1)); return

    print(f"[{res['mode']}] {res.get('note') or ''}")
    if a.mode == "global":
        for c in res["communities"]:
            print(f"\n■ נושא {c['id']}: {c['label']}  ({c['size']} החלטות, {c['years']})  score={c['score']}")
            print("  מילות מפתח:", ", ".join(c["keywords"]))
            print("  סוגיות:", ", ".join(f"{i} ({n})" for i, n in c["top_issues"]))
            for r in c["representative"]:
                print(f"   - {r['date']}  {r['title']}  [{r['id']}]")
        return
    for i, r in enumerate(res["results"], 1):
        print(f"\n{i}. {r['title']}\n   {r['date']} · {r.get('court') or '-'} · {r.get('outcome') or '-'} · {r.get('commissioner') or '-'} · [{r['id']}]")
        print(f"   נושא: {r['topic']}   סוגיות: {', '.join(r['issues'][:4])}")
        print("   ", (r["passage"] or "")[:300].replace("\n", " "), "…")
        print("   ", r["gov_url"] or "")
    if a.mode == "local":
        print("\n— הרחבה דרך הגרף (החלטות סמוכות סמנטית שלא עלו בחיפוש):")
        for r in res["graph_neighbours"]:
            print(f"   - {r['date']}  {r['title']}  [{r['id']}]")
        print("— סוגיות:", ", ".join(f"{i} ({n})" for i, n in res["issues"][:8]))
        print("— חקיקה:", ", ".join(f"{i} ({n})" for i, n in res["laws"][:8]))
        print("— נושאים:", ", ".join(f"{t['label']} ({t['hits']}/{t['size']})" for t in res["topics"]))


if __name__ == "__main__":
    main()
