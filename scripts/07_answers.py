"""The prepared answers of the site, from answers/*.json: checks every quote against the published text, makes the vectors of all wordings.
  python3 ~/AI-Studio/scripts/heavy_guard.py --label "answers" -- .venv/bin/python scripts/07_answers.py
  .venv/bin/python scripts/07_answers.py --check      only the quotes, without the model"""
import json, os, re, sys, importlib.util
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
at = lambda *p: os.path.join(ROOT, *p)
load = lambda *p: json.load(open(at(*p), encoding="utf-8"))
GROUPS = [("a", "הנציבות והתלונה"), ("b", "התנהגות באולם ופרוטוקול"), ("c", "זמן, פשרה, ייצוג ופסקי דין"), ("d", "צדק טבעי, ניגוד עניינים והתנהגות מחוץ לכס")]
letters = lambda s: " ".join(re.findall(r"[^\W_]+", s))            # what the page compares: letters and digits only

D = {d["id"]: d for d in load("docs", "data", "decisions.json")}
T = {**load("docs", "data", "texts.json"), **load("docs", "data", "texts-reports.json")}
NT = {}
bad = quotes = 0
def cite(c, where):
    global bad, quotes
    quotes += 1; u = c["u"]
    if u not in D: bad += 1; print("NO SUCH DOCUMENT", u, where); return
    t = NT.setdefault(u, letters(D[u]["title"] + " \n" + T.get(u, "")))
    if letters(c["q"]) not in t: bad += 1; print("QUOTE NOT IN THE TEXT", u, where, c["q"][:80])

qa, seen = [], {}
for g, _ in GROUPS:
    for a in load("answers", g + ".json")["qa"]:
        for p in a["answer"] + a.get("caveat", []):
            if not p["c"]: bad += 1; print("NO QUOTE", a["id"], p["t"][:60])
            for c in p["c"]: cite(c, a["id"])
        for w in [a["q"], *a["alts"]]:
            k = letters(w)
            if k in seen and seen[k] != a["id"]: bad += 1; print("SAME WORDING", seen[k], a["id"], w)
            seen[k] = a["id"]
        a["see"] = [x for x in a.get("see", []) if x in D]
        qa.append({"id": a["id"], "g": g, **{k: a[k] for k in ("for", "q", "alts", "short", "answer")}, "caveat": a.get("caveat", []), "see": a["see"]})
check = load("answers", "checkup.json")["steps"]
for s in check:
    for o in s["o"]: cite(o["c"], s["q"])
if len({a["id"] for a in qa}) != len(qa): bad += 1; print("AN ID APPEARS TWICE")
print(len(qa), "answers,", quotes, "quotes, problems:", bad)
if bad: sys.exit(1)
if "--check" in sys.argv: sys.exit()

spec = importlib.util.spec_from_file_location("m", at("scripts", "06_build_web_model.py")); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
d = at("docs", "models", "e5-small-he-2"); emb = m.embedder(os.path.join(d, "onnx", "model_quantized.onnx"), os.path.join(d, "tokenizer.json"))
V = np.array([emb(["query: " + w])[0] for a in qa for w in [a["q"], *a["alts"]]], dtype="float32")      # one at a time, as in the browser
np.round(V / np.abs(V).max(1, keepdims=True) * 127).astype("int8").tofile(at("docs", "data", "answers.i8"))
json.dump({"groups": GROUPS, "check": check, "qa": qa}, open(at("docs", "data", "answers.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("wordings", len(V), "| KB", os.path.getsize(at("docs", "data", "answers.json")) // 1024, "+", os.path.getsize(at("docs", "data", "answers.i8")) // 1024)
