/* Semantic search in the browser: a trimmed, int8 multilingual-e5-small stored in this repo (docs/models),
   run with transformers.js (onnxruntime-web, WASM). No server, no API key, no per-query cost. */
const REL = "v=13";   // bump on each release (also in index.html and the import URLs)
const TRANSFORMERS = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";
const MODEL = "e5-small-he";

export class Semantic {
  constructor() { this.state = "idle"; this.ext = null; this.P = null; }

  async loadVectors() {
    if (this.P) return;
    const [meta, i8, sc] = await Promise.all([
      fetch("data/passages.json?" + REL).then(r => r.json()),
      fetch("data/passages.i8?" + REL).then(r => r.arrayBuffer()),
      fetch("data/passages.scale.f32?" + REL).then(r => r.arrayBuffer()),
    ]);
    this.P = {meta, V: new Int8Array(i8), S: new Float32Array(sc), dim: 384};
  }

  /** onProgress(fraction 0..1) */
  async load(onProgress = () => {}) {
    if (this.ext) return this.ext;
    if (this._loading) return this._loading;
    this.state = "loading";
    this._loading = (async () => {
      try {
        await this.loadVectors();
        const T = await import(TRANSFORMERS);
        T.env.allowRemoteModels = false;
        T.env.allowLocalModels = true;
        T.env.localModelPath = new URL("models/", location.href).href;
        const seen = {};
        this.ext = await T.pipeline("feature-extraction", MODEL, {
          dtype: "q8", device: "wasm",
          progress_callback: e => {
            if (e.status === "progress" && e.total) {
              seen[e.file] = [e.loaded, e.total];
              const v = Object.values(seen), done = v.reduce((s, x) => s + x[0], 0), tot = v.reduce((s, x) => s + x[1], 0);
              onProgress(tot ? done / tot : 0);
            }
          },
        });
        this.state = "ready";
        return this.ext;
      } catch (err) {
        console.warn("semantic model unavailable", err);
        this.state = "failed";
        this.ext = null;
        return null;
      }
    })();
    return this._loading;
  }

  async embed(texts, prefix) {
    const out = await this.ext(texts.map(t => prefix + t), {pooling: "mean", normalize: true});
    const dim = out.dims[out.dims.length - 1], data = out.data, res = [];
    for (let i = 0; i < texts.length; i++) res.push(data.subarray(i * dim, (i + 1) * dim));
    return res;
  }

  /** cosine of the query with every passage; returns [{p, s}] best first */
  search(qv, k = 300) {
    const {V, S, dim, meta} = this.P, n = meta.length, scores = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0; const o = i * dim;
      for (let j = 0; j < dim; j++) s += V[o + j] * qv[j];
      scores[i] = s * S[i];
    }
    const idx = Array.from(scores.keys()).sort((a, b) => scores[b] - scores[a]).slice(0, k);
    return idx.map(p => ({p, s: scores[p]}));
  }

  passageText(p, docs, texts) {
    const [di, a, b] = this.P.meta[p], d = docs[di];
    const t = a < 0 ? "" : (texts[d.id] || "").slice(a, b);       // a report's text may still be loading
    return t || (d.title + ". " + (d.summary || ""));
  }
}

/** split text into readable sentences */
export function sentences(text) {
  return text.replace(/\s+/g, " ").split(/(?<=[.!?;:])\s+(?=[א-ת"(0-9])/)
    .map(s => s.trim()).filter(s => s.length >= 60 && s.length <= 420 && /[א-ת]{3}/.test(s) && !/[:;]$/.test(s));
}
