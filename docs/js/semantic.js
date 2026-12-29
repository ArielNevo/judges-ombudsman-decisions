/* Semantic search in the browser: a trimmed, int8 multilingual-e5-small stored in this repo (docs/models),
   run with transformers.js and onnxruntime-web (WASM), both served from this site (docs/vendor), in a thread of their own
   (sem-worker.js). No server, no API key, no per-query cost, and nothing to load from another site. */
const REL = "v=21";   // bump on each release (also in index.html and the import URLs)
const MODEL = "e5-small-he-2";
const BIG = {"passages.col.i8": "h=8a91fb2c"};   // by content, not by release: a browser that has the file keeps it (scripts/bump_release.py)

/** the vectors are stored dimension by dimension, which travels lighter; the search reads them passage by passage */
export function byPassage(C, dim) {
  const n = C.length / dim, V = new Int8Array(C.length);
  for (let j = 0; j < dim; j++) for (let i = 0, o = j * n, p = j; i < n; i++, p += dim) V[p] = C[o + i];
  return V;
}

export class Semantic {
  constructor() { this.state = "idle"; this.P = null; this.worker = null; }

  async loadVectors() {
    if (this.P) return;
    const [meta, i8, sc] = await Promise.all([
      ["passages.json", "json"], ["passages.col.i8", "arrayBuffer"], ["passages.scale.f32", "arrayBuffer"],
    ].map(([f, as]) => fetch(`data/${f}?${BIG[f] || REL}`).then(r => { if (!r.ok) throw new Error(f + " " + r.status); return r[as](); })));
    this.P = {meta, V: byPassage(new Int8Array(i8), 384), S: new Float32Array(sc), dim: 384};
  }

  /** onProgress(fraction 0..1). Three tries: the host sometimes answers 503 for a moment. After a failure the next question may try again. */
  load(onProgress = () => {}) {
    if (this.state === "ready") return Promise.resolve(true);
    return this._loading ??= (async () => {
      this.state = "loading";
      for (let n = 0; n < 3; n++) try {
        if (n) await new Promise(r => setTimeout(r, 1200 * n));
        await Promise.all([this.loadVectors(), this.start(onProgress, n)]);
        this.state = "ready"; this._loading = null;
        return true;
      } catch (err) { console.warn("semantic model unavailable", err); this.stop(); if (n < 2) this.state = "loading"; }
      this._loading = null;
      return false;
    })();
  }

  /** the model lives in a worker: the page can scroll and answer taps while it computes */
  start(onProgress, attempt) {
    const lib = new URL("../vendor/transformers/transformers.min.js", import.meta.url).href + (attempt ? "?retry=" + attempt : "");
    const w = this.worker = new Worker(new URL("sem-worker.js?" + REL, import.meta.url), {type: "module"}), wait = this._wait = new Map();
    this._n = 0;
    w.onerror = e => { for (const [, f] of wait) f[1](new Error(e?.message || "worker")); wait.clear(); };
    w.onmessage = ({data: m}) => {
      if (m.progress !== undefined) { onProgress(m.progress); return; }
      const f = wait.get(m.id); wait.delete(m.id);
      m.error ? f?.[1](new Error(m.error)) : f?.[0](m);
    };
    return this.ask({load: {lib, models: new URL("models/", document.baseURI).href, model: MODEL}}, 600000);
  }

  /** the model stopped working: search goes on by words */
  stop() { for (const [, f] of this._wait || []) f[1](new Error("stopped")); this._wait?.clear(); this.worker?.terminate(); this.worker = null; this.state = "failed"; }

  /** no answer is also a failure: a phone short of memory may stop the thread without a word */
  ask(m, ms = 30000) {
    return new Promise((ok, no) => {
      if (!this.worker) { no(new Error("no model")); return; }
      const id = ++this._n, t = setTimeout(() => { this._wait.delete(id); no(new Error("timeout")); }, ms);
      this._wait.set(id, [x => { clearTimeout(t); ok(x); }, e => { clearTimeout(t); no(e); }]);
      this.worker.postMessage({...m, id});
    });
  }

  async embed(texts, prefix) {
    const {data, dim} = await this.ask({texts: texts.map(t => prefix + t)}), res = [];
    for (let i = 0; i < texts.length; i++) res.push(data.slice(i * dim, (i + 1) * dim));
    return res;
  }

  /** one text at a time, remembered: the same sentence always gets the same vector, and a change of filter costs nothing */
  async one(text, prefix) {
    const k = prefix + text, m = this._mem ??= new Map();
    if (!m.has(k)) { if (m.size > 4000) m.clear(); m.set(k, this.embed([text], prefix).then(x => x[0], e => { m.delete(k); throw e; })); }
    return m.get(k);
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

/** "The office does not deal with complaints about: a; b; c": each item of such a list together with the words that open it.
    What was left out between them is marked with an ellipsis. */
export function listItems(text) {
  const out = [];
  for (const m of text.replace(/\s+/g, " ").matchAll(/([^.!?;:•]{25,200}):\s*•?\s*((?:[^.;:]{6,120};\s*\d{0,3}\s*){2,})/g))
    m[2].split(/;\s*\d{0,3}\s*/).map(x => x.trim()).filter(x => x.length > 5).forEach((x, i) => out.push(`${m[1].replace(/^\s*\d+\s+/, "").trim()}: ${i ? "… " : ""}${x}`));
  return out;
}

/** split text into readable sentences */
export function sentences(text) {
  return listItems(text).concat(text.replace(/\s+/g, " ").split(/(?<=[.!?;:])\s+(?=[א-ת"(0-9])/)
    .map(s => s.trim()).filter(s => s.length >= 60 && s.length <= 420 && /[א-ת]{3}/.test(s) && !/[:;]$/.test(s)));
}
