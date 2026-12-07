"""GraphRAG layer, built without an LLM.

Inputs : data/corpus.jsonl, rag/chunks.jsonl, rag/embeddings.npy
Outputs (rag/):
  doc_embeddings.npy   one vector per decision (mean of its chunks, normalised), row order = doc_ids.json
  doc_ids.json
  similar.json         {doc_id: [[other_id, cosine], ...]}  top-10 semantic neighbours
  communities.json     topic communities (Louvain over the semantic kNN graph) with extractive "reports"
  community_embeddings.npy
  doc_tags.json        {doc_id: {issues, laws, keywords, community}}
  graph.json / graph.graphml   knowledge graph: decisions, issues, laws, courts, commissioners,
                               outcomes, communities, with typed edges
  layout.json          2-D positions for the site's graph view
"""
import json
import os
import re
import sys
from collections import Counter, defaultdict

import networkx as nx
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from hebrew import DOMAIN_STOP, STOP, Stemmer, tokens  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAG = os.path.join(ROOT, "rag")
K = 10

ISSUES = {
    "עיכוב במתן פסק דין או החלטה": r"עיכוב|שיהוי|התמשכות|התארכות|באיחור ניכר|טרם ניתן|ממתין למתן|לא ניתן פסק|דיווח על תיקים",
    "דחיית דיונים וקביעת מועדים": r"דחיית (?:ה)?דיון|נדח(?:ה|ו) (?:ה)?דיונ|מועדי (?:ה)?דיונ|ביטול (?:ה)?דיונ|קביעת מועד|יומן",
    "איחור בפתיחת דיון והמתנה באולם": r"איחור בפתיחת|פתיחת (?:ה)?דיון באיחור|המתנה ממושכת|המתינו שעות|ממתינים",
    "התבטאויות ויחס לבעלי דין": r"התבטא|אמירות|לשון (?:פוגענית|בוטה|משתלחת|מזלזלת)|יחס (?:מזלזל|משפיל|פוגעני)|צעק|הרים את קולו|עלבון|השפלה|ציני|נימה",
    "פרוטוקול ותיעוד הדיון": r"פרוטוקול|תיעוד|הקלטה|תמליל",
    "ניגוד עניינים ופסלות": r"ניגוד עניינים|פסלות|לפסול את עצמ|היכרות (?:אישית|מוקדמת)|זיקה",
    "זכות הטיעון ומעמד צד אחד": r"זכות הטיעון|במעמד צד אחד|הזדמנות להגיב|ללא תגובת|בלי לשמוע|שמיעת (?:ה)?צד",
    "יחס לעורכי דין וייצוג": r"עורך הדין|עורכת הדין|באת[- ]כוח|בא[- ]כוח|ייצוג|הסנגור|הסניגור|לשכת עורכי הדין",
    "הליכים פליליים, מעצר ונאשמים": r"מעצר|עצור|אזיקים|כבילה|נאשם|כתב אישום|גזר הדין|שב\"ס|שירות בתי הסוהר",
    "דיני משפחה, קטינים ומשמורת": r"משמורת|הסדרי (?:שהות|ראייה)|מזונות|קטין|קטינה|קטינים|גירושין|תסקיר|עובדת סוציאלית|הורות",
    "הוצאות ושכר טרחה": r"הוצאות אישיות|חיוב בהוצאות|הטלת הוצאות|שכר טרחה|הוצאות משפט",
    "מינוי בעלי תפקידים וחדלות פירעון": r"בעלי תפקידים|בעל תפקיד|חדלות פ[י]?רעון|מפרק|נאמן|כונס נכסים|כונסת נכסים|פירוק",
    "מומחים מטעם בית המשפט": r"מומחה מטעם|חוות דעת מומחה|מומחה רפואי|מומחית מטעם",
    "מזכירות, נט-המשפט ותפעול": r"מזכירות|נט[- ]?המשפט|קלדנית|קלדן|מערכת (?:ה)?מחשוב|הקלדה",
    "הנמקה וניסוח החלטות": r"הנמקה|לא נומק|ניסוח|סגנון (?:ה)?כתיבה|החלטה לקונית",
    "פומביות הדיון ופרסום": r"דלתיים סגורות|פומביות|פרסום (?:ה)?החלטה|איסור פרסום",
    "גישור, פשרה ולחץ להסדר": r"גישור|פשרה|להגיע להסדר|לחץ על (?:ה)?צדדים|הפעלת לחץ",
    "נגישות, שפה ותרגום": r"מתורגמן|תרגום|נגישות|מוגבלות|שפה העברית|ערבית",
    "התנהגות מחוץ לאולם ותקשורת": r"רשתות חברתיות|פייסבוק|ראיון|כלי התקשורת|עיתונאי|התנהגות מחוץ",
    "טענות כלפי שיקול דעת שיפוטי": r"שיקול (?:ה)?דעת השיפוטי|ערכאת ערעור|ערכאות הערעור|דרך הערעור|בירור.{0,20}מסור|אינו בגדר סמכות|סעיף 18",
}

# Issues whose words appear in almost every decision's body: tag them from title + summary only.
HEAD_ONLY = {"יחס לעורכי דין וייצוג", "פרוטוקול ותיעוד הדיון"}

EXTRA_STOP = set("""
הצדדים הצד לדברי לדבריו לדבריה פסק מתן הגשת הגיש הגישה אינו אינה הבקשה בקשה מועד יום ימים טעות כאשר
לאחר מכן במהלך עת בעת נקבע נקבעה ניתנה ניתן נתן נתנה הוא היא עליו כי זה שלא רבה רב כך לפיכך מן ועל
""".split())

LAWS = {
    "חוק נציב תלונות הציבור על שופטים": r"חוק נציב תלונות הציבור על שופטים",
    "חוק בתי המשפט": r"חוק בתי המשפט(?! לעני)",
    "תקנות סדר הדין האזרחי": r"תקנות סדר הדין האזרחי|תקנות סדר הדין החדשות",
    "חוק סדר הדין הפלילי": r"חוק סדר הדין הפלילי(?! \(סמכויות)",
    "חוק המעצרים": r"סמכויות אכיפה|חוק המעצרים",
    "כללי האתיקה לשופטים": r"כללי (?:ה)?אתיקה|כללי שפיטה|האתיקה (?:השיפוטית|לשופטים)",
    "חוק־יסוד: השפיטה": r"חוק[- ]יסוד:? השפיטה",
    "חוק הדיינים": r"חוק הדיינים",
    "חוק בית המשפט לענייני משפחה": r"חוק בית המשפט לעני?ני משפחה",
    "חוק הנוער": r"חוק הנוער",
    "חוק חדלות פירעון": r"חוק חדלות פ[י]?רעון",
    "חוק בית הדין לעבודה": r"חוק בית הדין לעבודה",
    "תקנות תביעות קטנות": r"תקנות.{0,40}תביעות קטנות",
    "חוק הכשרות המשפטית והאפוטרופסות": r"הכשרות המשפטית",
    "חוק זכויות נפגעי עבירה": r"נפגעי עבירה",
    "הנחיות נשיא/ת בית המשפט העליון": r"הנחי(?:ות|ית|יה) (?:ה)?נשיא|נוהל (?:ה)?נשיא",
    "חוק בתי דין דתיים / שיפוט רבני": r"חוק שיפוט בתי דין רבניים|תקנות הדיון בבתי הדין הרבניים",
}


TOPIC_NAMES_PATH = os.path.join(RAG, "topic_names.json")
TOPIC_NAMES = json.load(open(TOPIC_NAMES_PATH, encoding="utf-8")) if os.path.exists(TOPIC_NAMES_PATH) else []


def load():
    rows = [json.loads(l) for l in open(os.path.join(ROOT, "data", "corpus.jsonl"), encoding="utf-8")]
    chunks = [json.loads(l) for l in open(os.path.join(RAG, "chunks.jsonl"), encoding="utf-8")]
    emb = np.load(os.path.join(RAG, "embeddings.npy"))
    return rows, chunks, emb


def doc_vectors(rows, chunks, emb):
    ids = [r["id"] for r in rows]
    idx = {d: i for i, d in enumerate(ids)}
    acc = np.zeros((len(ids), emb.shape[1]), dtype=np.float32)
    for c, v in zip(chunks, emb):
        # the head chunk (title + summary) counts double: it states the decision's point
        acc[idx[c["doc_id"]]] += v * (2.0 if c["ord"] == 0 else 1.0)
    acc /= np.linalg.norm(acc, axis=1, keepdims=True)
    return ids, acc


def tag(rec):
    head = rec["title"] + " " + (rec.get("summary") or "")
    body = rec.get("body") or ""
    issues = [k for k, p in ISSUES.items()
              if re.search(p, head) or (k not in HEAD_ONLY and len(re.findall(p, body)) >= 3)]
    laws = [k for k, p in LAWS.items() if re.search(p, rec.get("text") or "")]
    return issues, laws


PHRASES = None   # bigrams seen in at least 3 decisions (set in main)


def ctfidf(groups, stemmer, surface, topn=8):
    """class-based TF-IDF: terms that characterise each group of documents (uni + bigrams)."""
    drop = STOP | DOMAIN_STOP | EXTRA_STOP
    tf = {}
    df = Counter()
    for g, texts in groups.items():
        c = Counter()
        for tx in texts:
            # bigrams only from words adjacent inside one sentence/clause
            for seg in re.split(r"[.,;:!?\n()\[\]\"״–-]+", tx):
                seq = []
                for raw in tokens(seg):
                    st = stemmer(raw)
                    ok = raw not in drop and st not in drop and len(st) > 2 and not st.isdigit()
                    seq.append(st if ok else None)
                c.update(t for t in seq if t)
                c.update(a + " " + b for a, b in zip(seq, seq[1:]) if a and b)
        tf[g] = c
        df.update(set(c))
    n = len(groups)
    out = {}
    for g, c in tf.items():
        total = sum(c.values()) or 1
        scored = []
        for t, f in c.items():
            if f < 3 and n < 100:
                continue
            if " " in t and PHRASES is not None and t not in PHRASES:
                continue
            if n >= 100 and f < 2:
                continue
            w = (f / total) * np.log(1 + n / df[t])
            if " " in t:
                w *= 1.8
            scored.append((w, t))
        scored.sort(reverse=True)
        picked = []
        for _, t in scored:
            if any(t in p or p in t for p in picked):
                continue
            picked.append(t)
            if len(picked) == topn:
                break
        out[g] = [" ".join(surface.get(x, x) for x in t.split(" ")) for t in picked]
    return out


def main():
    all_rows, chunks, emb = load()
    all_by_id = {r["id"]: r for r in all_rows}
    all_ids, all_dv = doc_vectors(all_rows, chunks, emb)
    np.save(os.path.join(RAG, "doc_embeddings.npy"), all_dv)
    json.dump(all_ids, open(os.path.join(RAG, "doc_ids.json"), "w"))
    # Annual-report sections are searchable and get neighbours, but the topic map, the topics and the
    # keyword statistics are built from decisions, opinions and positions only: 1,000 long report sections
    # would otherwise swamp the clusters.
    core = np.array([r["source"] != "reports" for r in all_rows])
    rows = [r for r in all_rows if r["source"] != "reports"]
    extra = [r for r in all_rows if r["source"] == "reports"]
    by_id = {r["id"]: r for r in rows}
    ids, dv = [d for d, c in zip(all_ids, core) if c], all_dv[core]

    sim = dv @ dv.T
    np.fill_diagonal(sim, -1)
    similar = {}
    xsim = all_dv[~core] @ all_dv.T
    xids = [d for d, c in zip(all_ids, core) if not c]
    for i, d in enumerate(xids):
        xsim[i, all_ids.index(d)] = -1
        top = np.argsort(-xsim[i])[:K]
        similar[d] = [[all_ids[j], round(float(xsim[i, j]), 4)] for j in top]
    knn = nx.Graph()
    knn.add_nodes_from(ids)
    for i, d in enumerate(ids):
        top = np.argsort(-sim[i])[:K]
        similar[d] = [[ids[j], round(float(sim[i, j]), 4)] for j in top]
        for j in top[:8]:
            w = float(sim[i, j])
            if knn.has_edge(d, ids[j]):
                knn[d][ids[j]]["weight"] = max(knn[d][ids[j]]["weight"], w)
            else:
                knn.add_edge(d, ids[j], weight=w)
    json.dump(similar, open(os.path.join(RAG, "similar.json"), "w", encoding="utf-8"), ensure_ascii=False)

    # Sharpen weights so Louvain separates topics rather than one giant blob.
    for a, b, e in knn.edges(data=True):
        e["w2"] = max(e["weight"] - 0.75, 0.001) ** 2
    comms = nx.community.louvain_communities(knn, weight="w2", resolution=1.7, seed=42)
    comms = sorted(comms, key=len, reverse=True)
    comm_of = {d: ci for ci, c in enumerate(comms) for d in c}

    stemmer = Stemmer([r["title"] + " " + (r.get("text") or "") for r in rows])
    surface = {}
    sc = Counter()
    for r in rows:
        for t in tokens(r["title"] + " " + (r.get("body") or "")):
            sc[(stemmer(t), t)] += 1
    for (s, t), n in sc.most_common():
        surface.setdefault(s, t)

    groups = {ci: [(by_id[d]["title"] + " ") * 3 + (by_id[d].get("summary") or "") for d in c] for ci, c in enumerate(comms)}
    global PHRASES
    df_bi = Counter()
    for r in rows:
        bis = set()
        for seg in re.split(r"[.,;:!?\n()\[\]\"״–-]+", r["title"] + "\n" + (r.get("body") or "")):
            seq = [stemmer(t) for t in tokens(seg) if t not in STOP]
            bis.update(a + " " + b for a, b in zip(seq, seq[1:]))
        df_bi.update(bis)
    PHRASES = {b for b, n in df_bi.items() if n >= 3}
    labels = ctfidf(groups, stemmer, surface)
    doc_kw = ctfidf({r["id"]: [r["title"] + " " + r["title"] + " " + (r.get("summary") or "") + " " + (r.get("body") or "")] for r in rows},
                    stemmer, surface, topn=6)

    tags = {}
    for r in rows:
        issues, laws = tag(r)
        tags[r["id"]] = {"issues": issues, "laws": laws, "keywords": doc_kw.get(r["id"], []), "community": comm_of[r["id"]]}
    if extra:
        # report sections: issues/laws from the title and opening only (a long chapter mentions everything)
        x_kw = ctfidf({r["id"]: [r["title"] + " " + r["title"] + " " + (r.get("body") or "")[:6000]] for r in extra},
                      stemmer, surface, topn=6)
        for r in extra:
            issues, laws = tag({**r, "text": (r.get("title") or "") + "\n" + (r.get("text") or "")[:1500],
                                "body": (r.get("body") or "")[:1500], "summary": r.get("summary") or ""})
            tags[r["id"]] = {"issues": issues, "laws": laws, "keywords": x_kw.get(r["id"], []), "community": None}

    idx = {d: i for i, d in enumerate(ids)}
    reports, cents = [], []
    for ci, c in enumerate(comms):
        members = list(c)
        cv = dv[[idx[d] for d in members]].mean(0)
        cv /= np.linalg.norm(cv)
        cents.append(cv)
        central = sorted(members, key=lambda d: -float(dv[idx[d]] @ cv))
        years = sorted(by_id[d]["year"] for d in members if by_id[d]["year"])
        issue_c = Counter(i for d in members for i in tags[d]["issues"])
        n_all = len(rows)
        glob = Counter(i for t in tags.values() for i in t["issues"])
        enriched = sorted(((issue_c[i] / len(members)) / (glob[i] / n_all) * (issue_c[i] ** 0.5), i)
                          for i in issue_c if issue_c[i] >= 4)
        main_issue = enriched[-1][1] if enriched else ""
        kws = [k for k in labels[ci] if k not in main_issue][:2]
        named = next((t for t in TOPIC_NAMES if len(set(t["signature"]) & set(central[:12])) >= 3), None)
        rep = {
            "id": ci,
            "label": named["name"] if named else (main_issue + " – " if main_issue else "") + " · ".join(kws),
            "blurb": named["blurb"] if named else "",
            "auto_label": (main_issue + " – " if main_issue else "") + " · ".join(kws),
            "main_issue": main_issue,
            "keywords": labels[ci],
            "size": len(members),
            "years": [years[0], years[-1]] if years else None,
            "courts": Counter(by_id[d]["court"] or "לא זוהה" for d in members).most_common(),
            "outcomes": Counter(by_id[d]["outcome"] or "לא זוהה" for d in members).most_common(),
            "top_issues": issue_c.most_common(6),
            "representative": central[:6],
            "members": central,
            # extractive report: the summaries of the most central decisions
            "report": [{"id": d, "title": by_id[d]["title"], "summary": (by_id[d].get("summary") or "")[:400]} for d in central[:3]],
        }
        reports.append(rep)
    json.dump(reports, open(os.path.join(RAG, "communities.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    np.save(os.path.join(RAG, "community_embeddings.npy"), np.asarray(cents, dtype=np.float32))
    json.dump(tags, open(os.path.join(RAG, "doc_tags.json"), "w", encoding="utf-8"), ensure_ascii=False)

    # Knowledge graph
    G = nx.Graph()
    for r in rows:
        d = r["id"]
        G.add_node(f"doc:{d}", type="decision", label=r["title"], date=r["date"] or "", year=r["year"] or 0)
        links = [("community", f"community:{comm_of[d]}", reports[comm_of[d]]["label"], "in_topic")]
        if r.get("court"):
            links.append(("court", f"court:{r['court']}", r["court"], "court"))
        if r.get("commissioner"):
            links.append(("commissioner", f"commissioner:{r['commissioner']}", r["commissioner"], "decided_by"))
        if r.get("outcome"):
            links.append(("outcome", f"outcome:{r['outcome']}", r["outcome"], "outcome"))
        links += [("issue", f"issue:{i}", i, "raises_issue") for i in tags[d]["issues"]]
        links += [("law", f"law:{l}", l, "cites") for l in tags[d]["laws"]]
        for typ, nid, label, rel in links:
            if nid not in G:
                G.add_node(nid, type=typ, label=label)
            G.add_edge(f"doc:{d}", nid, rel=rel)
    for a, b, e in knn.edges(data=True):
        G.add_edge(f"doc:{a}", f"doc:{b}", rel="similar_to", weight=round(e["weight"], 4))
    for r in extra:                           # report sections: own node type, linked to issues and neighbours
        d = r["id"]
        G.add_node(f"doc:{d}", type="report_section", label=r["title"], date=r.get("date") or "", year=r.get("year") or 0)
        for i in tags[d]["issues"]:
            G.add_node(f"issue:{i}", type="issue", label=i) if f"issue:{i}" not in G else None
            G.add_edge(f"doc:{d}", f"issue:{i}", rel="raises_issue")
        for o, w in similar[d][:4]:
            G.add_edge(f"doc:{d}", f"doc:{o}", rel="similar_to", weight=w)
    json.dump(nx.node_link_data(G, edges="edges"), open(os.path.join(RAG, "graph.json"), "w", encoding="utf-8"), ensure_ascii=False)
    ctrl = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
    for _, data in G.nodes(data=True):
        for k, v in list(data.items()):
            if isinstance(v, str):
                data[k] = ctrl.sub("", v)
    nx.write_graphml(G, os.path.join(RAG, "graph.graphml"))

    pos = nx.spring_layout(knn, weight="w2", seed=7, iterations=300, k=0.08)
    xs = np.array([p[0] for p in pos.values()]); ys = np.array([p[1] for p in pos.values()])
    layout = {d: [round(float((p[0] - xs.min()) / (np.ptp(xs) or 1)), 4), round(float((p[1] - ys.min()) / (np.ptp(ys) or 1)), 4)]
              for d, p in pos.items()}
    json.dump(layout, open(os.path.join(RAG, "layout.json"), "w"))

    print("communities", len(comms), [len(c) for c in comms])
    for rep in reports:
        print(rep["id"], rep["size"], rep["label"], "|", rep["top_issues"][:3])
        for d in rep["members"][:10]:
            print("     ", d, by_id[d]["title"][:110])
    print("graph", G.number_of_nodes(), "nodes", G.number_of_edges(), "edges")
    print("issues", Counter(i for t in tags.values() for i in t["issues"]).most_common())
    print("laws", Counter(i for t in tags.values() for i in t["laws"]).most_common())


if __name__ == "__main__":
    main()
