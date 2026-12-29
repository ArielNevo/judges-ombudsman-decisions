"""Vectors of the exam questions, made with the model the browser runs (docs/models). Small, but a local model all the same:
  python3 ~/AI-Studio/scripts/heavy_guard.py --label "exam questions" -- .venv/bin/python tests/embed_questions.py OUT.json"""
import json, os, sys, importlib.util
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
spec = importlib.util.spec_from_file_location("m", os.path.join(ROOT, "scripts", "06_build_web_model.py")); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
qs = [x["q"] for x in json.load(open(os.path.join(ROOT, "tests", "search_exam.json"), encoding="utf-8"))]
qs += [x["q"] for l in json.load(open(os.path.join(ROOT, "tests", "answers.json"), encoding="utf-8")).values() for x in l]
d = os.path.join(ROOT, "docs", "models", "e5-small-he-2")
emb = m.embedder(os.path.join(d, "onnx", "model_quantized.onnx"), os.path.join(d, "tokenizer.json"))
V = [emb(["query: " + q])[0] for q in qs]                      # one at a time, as in the browser
json.dump({q: [round(float(x), 6) for x in v] for q, v in zip(qs, V)}, open(sys.argv[1], "w"), ensure_ascii=False)
