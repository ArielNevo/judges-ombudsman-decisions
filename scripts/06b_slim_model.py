"""Make the browser's download smaller without changing one result.

06 leaves in the model's table word pieces of scripts that a question on this site is not written in (Chinese, Korean, Thai, Greek ...).
A piece can only be used when its letters are in the text, so without them every Hebrew, English, Arabic or Russian text gets
exactly the same vector. The passage vectors are written dimension by dimension, which compresses better; the page turns them back.

  in:   docs/models/e5-small-he (from 06, removed afterwards), docs/data/passages.i8 (removed afterwards)
  out:  docs/models/e5-small-he-2, docs/data/passages.col.i8
Browsers keep the model by its address, so every new model needs a new folder name: change NEW here and MODEL in docs/js/semantic.js
(and the name in tests/embed_questions.py, scripts/07_answers.py, video/render.mjs). An existing folder is never written over.
Stops, and leaves the site as it was, if one vector of the check differs.
  python3 ~/AI-Studio/scripts/heavy_guard.py --label "slim model" -- .venv/bin/python scripts/06b_slim_model.py
"""
import glob
import importlib.util
import json
import os
import re
import shutil

import numpy as np
import onnx
from onnx import numpy_helper

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
at = lambda *p: os.path.join(ROOT, *p)
OLD, NEW, DATA = at("docs", "models", "e5-small-he"), at("docs", "models", "e5-small-he-2"), at("docs", "data")
# Latin, Cyrillic, Hebrew, Arabic, digits, punctuation, signs and emoji; and every character the documents themselves use
OK = re.compile("^[\u0000-\u024f\u02b0-\u036f\u0400-\u04ff\u0590-\u06ff\u2000-\u2bff\ufb1d-\ufdff\ufe00-\ufeff\U0001f000-\U0001faff]*$")


def slim():
    tok = json.load(open(os.path.join(OLD, "tokenizer.json"), encoding="utf-8"))
    vocab, low = tok["model"]["vocab"], min(s for _, s in tok["model"]["vocab"])
    seen = set("".join(open(os.path.join(DATA, f), encoding="utf-8").read() for f in ("decisions.json", "texts.json", "texts-reports.json"))) | {"▁"}
    keep = {i for i, (p, _) in enumerate(vocab) if OK.match(p) or set(p) <= seen} | {t["id"] for t in tok["added_tokens"]} | {tok["model"]["unk_id"]}
    keep.add(next(i for i, (_, s) in enumerate(vocab) if s == low))       # the price of an unknown letter is set by the lowest score
    keep = sorted(keep); new = {o: n for n, o in enumerate(keep)}
    tok["model"]["vocab"] = [vocab[i] for i in keep]; tok["model"]["unk_id"] = new[tok["model"]["unk_id"]]
    for t in tok["added_tokens"]:
        t["id"] = new[t["id"]]
    for sp in ((tok.get("post_processor") or {}).get("special_tokens") or {}).values():
        sp["ids"] = [new[i] for i in sp["ids"]]
    m = onnx.load(os.path.join(OLD, "onnx", "model_quantized.onnx"))
    table = [i for i in m.graph.initializer if i.dims and i.dims[0] == len(vocab)]
    assert len(table) == 1, "one word table expected"
    table[0].CopyFrom(numpy_helper.from_array(numpy_helper.to_array(table[0])[np.array(keep)], table[0].name))
    os.makedirs(os.path.join(NEW, "onnx"), exist_ok=True)
    onnx.save(m, os.path.join(NEW, "onnx", "model_quantized.onnx"))
    json.dump(tok, open(os.path.join(NEW, "tokenizer.json"), "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    for f in ("config.json", "tokenizer_config.json", "special_tokens_map.json"):
        shutil.copy(os.path.join(OLD, f), os.path.join(NEW, f))
    info = json.load(open(os.path.join(OLD, "build-info.json"))); info["vocab"] = len(keep)
    json.dump(info, open(os.path.join(NEW, "build-info.json"), "w"), indent=1)
    print("word pieces", len(vocab), "->", len(keep))


def same():
    """bit for bit: every question of the tests, every title, and passages from all over the corpus"""
    spec = importlib.util.spec_from_file_location("m", at("scripts", "06_build_web_model.py")); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
    decisions, texts = m.corpus_texts(); psg = m.passages(decisions, texts)
    T = ["query: " + x["q"] for x in json.load(open(at("tests", "search_exam.json"), encoding="utf-8"))]
    T += ["query: " + x["q"] for l in json.load(open(at("tests", "answers.json"), encoding="utf-8")).values() for x in l]
    for f in sorted(glob.glob(at("answers", "[a-d].json"))):
        T += ["query: " + w for a in json.load(open(f, encoding="utf-8"))["qa"] for w in [a["q"], *a["alts"]]]
    T += ["query: judge shouting at a lawyer", "query: القاضي صرخ على المحامي", "query: судья кричал на адвоката", "query: שופט 😡 צעק!! №5 § 17(א)", "query: ﬁle “x” – ½"]
    T += ["query: " + d["title"] for d in decisions[::3]] + ["passage: " + p[3] for p in psg[::25]]
    load = lambda d: m.embedder(os.path.join(d, "onnx", "model_quantized.onnx"), os.path.join(d, "tokenizer.json"))
    a, b = load(OLD), load(NEW); bad = [t for t in T if not np.array_equal(a([t]), b([t]))]
    print("texts compared", len(T), "different", len(bad), bad[:5])
    return not bad


if __name__ == "__main__":
    if os.path.exists(NEW):
        raise SystemExit(f"{NEW} exists: a new model needs a new folder name (see above)")
    slim()
    if not same():
        shutil.rmtree(NEW)                                              # made a moment ago by slim()
        raise SystemExit("the vectors differ: nothing was replaced")
    V = np.fromfile(os.path.join(DATA, "passages.i8"), dtype=np.int8).reshape(-1, 384)
    V.T.copy().tofile(os.path.join(DATA, "passages.col.i8"))
    assert np.array_equal(np.fromfile(os.path.join(DATA, "passages.col.i8"), dtype=np.int8).reshape(384, -1).T, V)
    shutil.rmtree(OLD); os.remove(os.path.join(DATA, "passages.i8"))
