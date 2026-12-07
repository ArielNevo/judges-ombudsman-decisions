"""Build the small semantic model the website runs in the browser, and the passage vectors it searches.

Model: intfloat/multilingual-e5-small (Xenova ONNX export, MIT licence). Most of its 118M parameters are a
250k-token embedding table for ~100 languages. We keep only the tokens Hebrew text and this corpus need,
then quantise to int8. The result runs in the browser with transformers.js: no server, no API, no cost.

Outputs:
  docs/models/e5-small-he/          config, tokenizer and onnx/model_quantized.onnx
  docs/data/passages.json           [[doc_index, start, end], ...] offsets into docs/data/texts.json bodies
  docs/data/passages.i8             int8 vectors, row-major [n, 384], with per-row scale in passages.scale.f32
Run (local model, so under the heavy-work guard):
  python3 ~/AI-Studio/scripts/heavy_guard.py --label "web model" -- .venv/bin/python -I scripts/06_build_web_model.py
"""
import json
import os
import re
import shutil
import time

import numpy as np
import onnx
from onnx import numpy_helper
import onnxruntime as ort
from onnxruntime.quantization import QuantType, quantize_dynamic
from tokenizers import Tokenizer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, ".cache", "e5-small-src")
WORK = os.path.join(ROOT, ".cache", "e5-small-work")
OUT = os.path.join(ROOT, "docs", "models", "e5-small-he")
DATA = os.path.join(ROOT, "docs", "data")
HEB = re.compile(r"[֐-׿]")
MAXLEN = 384


def corpus_texts():
    decisions = json.load(open(os.path.join(DATA, "decisions.json"), encoding="utf-8"))
    texts = json.load(open(os.path.join(DATA, "texts.json"), encoding="utf-8"))
    extra = os.path.join(DATA, "texts-reports.json")          # annual-report chapters (05 writes them apart)
    if os.path.exists(extra):
        texts.update(json.load(open(extra, encoding="utf-8")))
    return decisions, texts


def passages(decisions, texts):
    """Paragraph-based passages with character offsets into the stored body text."""
    out = []
    for di, d in enumerate(decisions):
        body = texts.get(d["id"], "")
        head = (d["title"] + ". " + (d.get("summary") or "")).strip()
        out.append((di, -1, -1, head))                      # title + summary
        start, cur_s, cur_e = 0, None, None
        for m in re.finditer(r"[^\n]+", body):
            s, e = m.start(), m.end()
            if cur_s is None:
                cur_s, cur_e = s, e
            elif e - cur_s > 700:
                out.append((di, cur_s, cur_e, body[cur_s:cur_e]))
                cur_s, cur_e = s, e
            else:
                cur_e = e
            while cur_e - cur_s > 1100:                     # very long paragraph: cut at a space
                cut = body.rfind(" ", cur_s, cur_s + 800)
                cut = cut if cut > cur_s else cur_s + 800
                out.append((di, cur_s, cut, body[cur_s:cut]))
                cur_s = cut + 1
        if cur_s is not None and cur_e > cur_s:
            out.append((di, cur_s, cur_e, body[cur_s:cur_e]))
    return out


def trim(tok_json, used_ids):
    vocab = tok_json["model"]["vocab"]
    keep = set(used_ids) | {0, 1, 2, 3} | {t["id"] for t in tok_json.get("added_tokens", [])}
    for i, (piece, score) in enumerate(vocab):
        p = piece.replace("▁", "")
        if HEB.search(piece):                          # every Hebrew piece: queries may use words the corpus lacks
            keep.add(i)
        elif len(p) <= 1:                              # single characters keep any word spellable
            keep.add(i)
        elif re.fullmatch(r"[A-Za-z0-9]+", p) and i < 30000:   # frequent Latin/digit pieces
            keep.add(i)
    keep = sorted(keep)
    if tok_json["model"].get("unk_id") is not None and tok_json["model"]["unk_id"] not in keep:
        keep.append(tok_json["model"]["unk_id"]); keep.sort()
    old2new = {o: n for n, o in enumerate(keep)}
    tok_json["model"]["vocab"] = [vocab[i] for i in keep]
    if tok_json["model"].get("unk_id") is not None:
        tok_json["model"]["unk_id"] = old2new[tok_json["model"]["unk_id"]]
    for t in tok_json.get("added_tokens", []):
        t["id"] = old2new[t["id"]]
    pp = tok_json.get("post_processor") or {}
    for sp in (pp.get("special_tokens") or {}).values():
        sp["ids"] = [old2new[i] for i in sp["ids"]]
    return keep, tok_json


def embedder(model_path, tok_path):
    sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    tok = Tokenizer.from_file(tok_path)
    tok.enable_truncation(MAXLEN)
    tok.enable_padding(pad_id=tok.token_to_id("<pad>"), pad_token="<pad>")
    names = [i.name for i in sess.get_inputs()]

    def embed(texts, bs=32):
        res = []
        for k in range(0, len(texts), bs):
            enc = tok.encode_batch(texts[k:k + bs])
            ids = np.array([e.ids for e in enc], dtype=np.int64)
            mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
            feed = {"input_ids": ids, "attention_mask": mask}
            if "token_type_ids" in names:
                feed["token_type_ids"] = np.zeros_like(ids)
            h = sess.run(None, feed)[0]
            v = (h * mask[..., None]).sum(1) / mask.sum(1, keepdims=True)
            res.append(v / np.linalg.norm(v, axis=1, keepdims=True))
        return np.concatenate(res).astype(np.float32)
    return embed


def main():
    os.makedirs(WORK, exist_ok=True)
    decisions, texts = corpus_texts()
    psg = passages(decisions, texts)
    print("passages", len(psg), flush=True)

    tok_json = json.load(open(os.path.join(SRC, "tokenizer.json"), encoding="utf-8"))
    tok_full = Tokenizer.from_file(os.path.join(SRC, "tokenizer.json"))
    sample = ["query: " + d["title"] for d in decisions] + ["passage: " + p[3] for p in psg]
    sample += ["query: " + w for w in json.load(open(os.path.join(DATA, "topics.json"), encoding="utf-8"))[0]["keywords"]]
    used = set()
    for e in tok_full.encode_batch(sample):
        used.update(e.ids)
    keep, tok_trim = trim(tok_json, used)
    print("vocab", len(tok_json["model"]["vocab"]), "kept", len(keep), "used by corpus", len(used), flush=True)

    m = onnx.load(os.path.join(SRC, "onnx", "model.onnx"))
    emb_init = next(i for i in m.graph.initializer if i.dims and i.dims[0] == 250037)
    W = numpy_helper.to_array(emb_init)
    new = numpy_helper.from_array(W[np.array(keep)], emb_init.name)
    emb_init.CopyFrom(new)
    trimmed = os.path.join(WORK, "model_trimmed.onnx")
    onnx.save(m, trimmed)
    tok_trim_path = os.path.join(WORK, "tokenizer.json")
    json.dump(tok_trim, open(tok_trim_path, "w", encoding="utf-8"), ensure_ascii=False)

    q = os.path.join(WORK, "model_quantized.onnx")
    quantize_dynamic(trimmed, q, weight_type=QuantType.QUInt8, op_types_to_quantize=["MatMul", "Gather"])
    print("sizes MB: fp32-full", os.path.getsize(os.path.join(SRC, "onnx", "model.onnx")) // 2**20,
          "trimmed", os.path.getsize(trimmed) // 2**20, "int8", os.path.getsize(q) // 2**20, flush=True)

    # parity check against the original model
    full = embedder(os.path.join(SRC, "onnx", "model.onnx"), os.path.join(SRC, "tokenizer.json"))
    small = embedder(q, tok_trim_path)
    probe = ["query: עיכוב במתן פסק דין", "query: שופט שצעק על בעל דין", "query: ניגוד עניינים של דיין",
             "query: הקלטת דיונים ותיעוד בפרוטוקול", "query: judge delay"] + ["passage: " + p[3][:600] for p in psg[::400]]
    cos = (full(probe) * small(probe)).sum(1)
    print("parity cosine min/mean", round(float(cos.min()), 4), round(float(cos.mean()), 4), flush=True)

    # passage vectors with the browser model
    t0 = time.time()
    V = small(["passage: " + (decisions[p[0]]["title"] + ". " if p[1] >= 0 else "") + p[3] for p in psg])
    print("embedded", V.shape, f"{time.time() - t0:.0f}s", flush=True)
    scale = np.abs(V).max(1, keepdims=True) / 127.0
    V8 = np.round(V / scale).astype(np.int8)
    os.makedirs(os.path.join(OUT, "onnx"), exist_ok=True)
    shutil.copy(q, os.path.join(OUT, "onnx", "model_quantized.onnx"))
    shutil.copy(tok_trim_path, os.path.join(OUT, "tokenizer.json"))
    for f in ("config.json", "tokenizer_config.json", "special_tokens_map.json"):
        shutil.copy(os.path.join(SRC, f), os.path.join(OUT, f))
    V8.tofile(os.path.join(DATA, "passages.i8"))
    scale.astype(np.float32).tofile(os.path.join(DATA, "passages.scale.f32"))
    json.dump([[p[0], p[1], p[2]] for p in psg], open(os.path.join(DATA, "passages.json"), "w"), separators=(",", ":"))
    # sanity: retrieval agreement with the large e5 index is not comparable (different models); check self-retrieval
    deq = V8.astype(np.float32) * scale
    qv = small(["query: " + decisions[i]["title"] for i in range(0, len(decisions), 25)])
    hits = 0
    for j, i in enumerate(range(0, len(decisions), 25)):
        top = np.argsort(-(deq @ qv[j]))[:5]
        hits += any(psg[t][0] == i for t in top)
    print("title->own passage in top5:", hits, "/", len(qv))
    json.dump({"model": "intfloat/multilingual-e5-small (trimmed vocab, int8)", "vocab": len(keep), "dim": int(V.shape[1]),
               "passages": len(psg), "parity_min": float(cos.min()), "parity_mean": float(cos.mean())},
              open(os.path.join(OUT, "build-info.json"), "w"), indent=1)


if __name__ == "__main__":
    main()
