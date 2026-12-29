/* Prepared answers: written in advance, every sentence with a quote. Here they are only found and shown.
   They never take part in the ranking of the documents: the search does not know them. */
import {Engine, tokenize} from "./engine.js?v=19";

const OPT = {prefix: true, suffix: true, derive: true, substring: false, fuzzy: false, syn: true, field: "all"};
const SHOW = .4, SHOW_WORDS = .5;         // how close a question must be to be offered: with the model, and by words alone (tests/answers.mjs)

export class Answers {
  constructor(file) {
    this.groups = file.groups; this.qa = file.qa; this.check = file.check; this.by = new Map(this.qa.map((a, i) => [a.id, i]));
    this.words = this.qa.map(a => [a.q, ...a.alts]);
    this.eng = new Engine(this.qa.map(a => ({id: a.id, title: a.q, summary: a.alts.join("\n"), kw: [], issues: [], laws: []})));
    this.eng.setTexts(Object.fromEntries(this.qa.map(a => [a.id, [a.short, ...a.answer.map(x => x.t)].join("\n")])));
    this.V = null;
  }
  /** vectors of every wording, one byte a number; the mean is taken off, since all vectors of this model point the same way */
  setVectors(buf) {
    const I = new Int8Array(buf), dim = 384, n = I.length / dim, V = [], mean = this.mean = new Float32Array(dim);
    for (let i = 0; i < n; i++) { const v = Float32Array.from(I.subarray(i * dim, (i + 1) * dim)); unit(v); V.push(v); for (let j = 0; j < dim; j++) mean[j] += v[j] / n; }
    V.forEach(v => { for (let j = 0; j < dim; j++) v[j] -= mean[j]; unit(v); });
    let k = 0; this.V = this.words.map(w => w.map(() => V[k++]));
  }
  /** all prepared questions with a score from 0 to 1, best first.
      qv: the vector of the visitor's question, if the model is in */
  rank(q, qv) {
    const words = [...new Set(tokenize(q))], {hl} = this.eng.runLoose(q, OPT), N = this.qa.length;
    const rows = hl.forms.map(f => { const set = new Set([...f.forms, ...(f.syn || [])].map(([t]) => t)), df = this.qa.filter((_, d) => [...set].some(t => this.eng.post.get(t)?.has(d))).length; return {set, w: Math.log(1 + N / (.5 + df))}; });
    const sum = rows.reduce((s, r) => s + r.w, 0) || 1;
    let v = null;
    if (qv && this.V) { v = Float32Array.from(qv, (x, j) => x - this.mean[j]); unit(v); }
    return this.qa.map((a, i) => {
      const cover = Math.max(...this.words[i].map(w => { const ts = tokenize(w); return rows.reduce((s, r) => s + (ts.some(t => r.set.has(t)) ? r.w : 0), 0) / sum; }));
      const near = v ? Math.max(...this.V[i].map(x => dot(x, v))) : 0;
      return {a, cover, near, s: v ? .7 * near + .3 * cover : cover, same: this.words[i].some(w => same(w, q)), n: words.length};
    }).sort((x, y) => y.same - x.same || y.s - x.s);
  }
  /** the questions worth offering next to a search: few, and none when nothing is close */
  offer(q, qv) {
    if (tokenize(q).length < 2 && !this.words.some(w => w.some(x => same(x, q)))) return this.rank(q, qv).filter(x => x.cover === 1).slice(0, 3).map(x => x.a);
    const r = this.rank(q, qv), top = r[0]?.s || 0, min = qv && this.V ? SHOW : SHOW_WORDS;
    return r.filter(x => x.same || (x.s >= min && x.s >= top - .14)).slice(0, 3).map(x => x.a);
  }
  /** the list in the answers page: every question that has all the words, or the closest ones when none has */
  find(q) {
    const words = tokenize(q), inQ = new Map(this.qa.map(a => { const t = tokenize(a.q); return [a, words.filter(w => t.some(x => x.includes(w))).length]; }));
    const r = this.rank(q, null).sort((x, y) => y.cover - x.cover || inQ.get(y.a) - inQ.get(x.a)), all = r.filter(x => x.cover > .99);
    return (all.length ? all : r.filter(x => x.cover >= .45).slice(0, 12)).map(x => x.a);
  }
}
const dot = (a, b) => { let s = 0; for (let j = 0; j < a.length; j++) s += a[j] * b[j]; return s; };
const unit = v => { const n = Math.sqrt(dot(v, v)) || 1; for (let j = 0; j < v.length; j++) v[j] /= n; };
const same = (a, b) => tokenize(a).join(" ") === tokenize(b).join(" ");

/** finds a quote in a text whose spaces, dashes and quotation marks may differ */
export const quoteRe = q => new RegExp(q.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join("[^\\p{L}\\p{N}]+"), "u");

/** the verdict of the questionnaire: the strictest of the answers */
export function verdict(picked) {
  const v = picked.map(o => o.v);
  return v.includes("no") ? {k: "no", t: "לפי התשובות, נראה שהפנייה אינה מהסוג שהנציבות מבררת"}
    : v.includes("maybe") ? {k: "maybe", t: "ייתכן שהנציבות תברר את הפנייה, אבל יש תנאי שכדאי לשים לב אליו"}
    : {k: "ok", t: "לפי התשובות, זה סוג הפניות שהנציבות מוסמכת לברר"};
}
