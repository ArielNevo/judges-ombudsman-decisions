"""Build the local RAG index: chunk every decision and embed the chunks.

Model: intfloat/multilingual-e5-large (ONNX via fastembed, runs locally, no API).
Output (rag/):
  chunks.jsonl      one chunk per line: {cid, doc_id, ord, text}
  embeddings.npy    float32 [n_chunks, 1024], L2-normalised
  model.json        model name + settings, so queries use the same model
Run through the heavy-work guard:
  python3 ~/AI-Studio/scripts/heavy_guard.py --label "e5 embeddings" -- .venv/bin/python -I scripts/03_build_rag.py
"""
import json
import os
import re
import time

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAG = os.path.join(ROOT, "rag")
MODEL = "intfloat/multilingual-e5-large"
CACHE = os.path.join(ROOT, ".cache", "fastembed")
TARGET = 900   # characters per chunk
OVERLAP = 150


def chunk_doc(rec):
    title = rec["title"]
    chunks = []
    head = (title + "\n" + (rec.get("summary") or "")).strip()
    chunks.append(head)
    body = rec.get("body") or rec.get("text") or ""
    paras = [p.strip() for p in body.split("\n") if p.strip()]
    cur = ""
    for p in paras:
        if len(cur) + len(p) + 1 > TARGET and cur:
            chunks.append(cur)
            cur = cur[-OVERLAP:] + " " + p
        else:
            cur = (cur + " " + p).strip()
        while len(cur) > TARGET * 1.6:
            cut = cur.rfind(" ", 0, TARGET)
            cut = cut if cut > 0 else TARGET
            chunks.append(cur[:cut])
            cur = cur[max(0, cut - OVERLAP):]
    if cur and (len(chunks) == 1 or cur != chunks[-1]):
        chunks.append(cur)
    return [re.sub(r"\s+", " ", c).strip() for c in chunks if len(c.strip()) > 20]


def previous(as_passage):
    """vectors of the last build by passage text, so that a small change does not embed the whole archive again.
    titles.json holds the titles of that build; delete embeddings.npy to start from nothing."""
    f = {k: os.path.join(RAG, k) for k in ("chunks.jsonl", "embeddings.npy", "titles.json", "model.json")}
    if not all(os.path.exists(x) for x in f.values()) or json.load(open(f["model.json"]))["model"] != MODEL:
        return {}
    old = [json.loads(l) for l in open(f["chunks.jsonl"], encoding="utf-8")]
    emb, titles = np.load(f["embeddings.npy"]), json.load(open(f["titles.json"], encoding="utf-8"))
    return {as_passage(c, titles): v for c, v in zip(old, emb)} if len(old) == len(emb) else {}


def main():
    os.makedirs(RAG, exist_ok=True)
    rows = [json.loads(l) for l in open(os.path.join(ROOT, "data", "corpus.jsonl"), encoding="utf-8")]
    titles = {r["id"]: r["title"] for r in rows}
    # Title is prepended so every chunk carries the decision's subject.
    as_passage = lambda c, titles: f"passage: {titles[c['doc_id']]}. {c['text']}" if c["ord"] else f"passage: {c['text']}"
    known = previous(as_passage)
    chunks = []
    for rec in rows:
        for i, c in enumerate(chunk_doc(rec)):
            chunks.append({"cid": len(chunks), "doc_id": rec["id"], "ord": i, "text": c})
    print("chunks", len(chunks), flush=True)

    from fastembed import TextEmbedding
    model = TextEmbedding(MODEL, cache_dir=CACHE, threads=8)
    passages = [as_passage(c, titles) for c in chunks]
    todo = [i for i, p in enumerate(passages) if p not in known]
    print("reused", len(passages) - len(todo), "to embed", len(todo), flush=True)
    t0 = time.time()
    vecs = [known.get(p) for p in passages]
    for k, v in enumerate(model.embed([passages[i] for i in todo], batch_size=16)):
        vecs[todo[k]] = v
        if k % 500 == 0:
            print(f"{k}/{len(todo)}  {time.time() - t0:.0f}s", flush=True)
    emb = np.asarray(vecs, dtype=np.float32)
    emb /= np.linalg.norm(emb, axis=1, keepdims=True)
    with open(os.path.join(RAG, "chunks.jsonl"), "w", encoding="utf-8") as fh:
        for c in chunks:
            fh.write(json.dumps(c, ensure_ascii=False) + "\n")
    np.save(os.path.join(RAG, "embeddings.npy"), emb)
    json.dump(titles, open(os.path.join(RAG, "titles.json"), "w", encoding="utf-8"), ensure_ascii=False)
    json.dump({"model": MODEL, "dim": int(emb.shape[1]), "query_prefix": "query: ", "passage_prefix": "passage: ",
               "n_chunks": len(chunks)}, open(os.path.join(RAG, "model.json"), "w"), indent=2)
    print("done", emb.shape, f"{time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
