/* Lexical search engine: inverted index with BM25 over title / summary+tags / body.
   Hebrew morphology without a dictionary: prefix clusters (ו/ה/ב/ל/מ/ש/כ), inflection suffixes and derived
   forms (הומור → ההומור, בהומור, הומוריסטי), "=word" for one exact form only; exact phrases, OR / NOT,
   wildcard, fuzzy. Every query term reports the forms it matched (hl.forms), so the UI can show them. */
import {SYNONYMS, PHRASES} from "./lexicon.js?v=15";
export const PREFIXES = ["וכש","וש","וה","וב","ול","ומ","וכ","שה","שב","של","שמ","מה","בה","לה","כש","כה","ו","ה","ב","ל","מ","ש","כ"];
const STOP = new Set("של על את עם אל אם כי לא גם או אך רק זה זו זאת הוא היא הם הן כל כמו בין לפי אשר היה היתה יש אין כך כן עוד מה מי איך האם למה".split(" "));
const TOKEN_RE = /[א-תa-z0-9]+(?:["'][א-ת]+)?/g;
export const LETTER = "[\\u05D0-\\u05EAa-zA-Z0-9]";
const FIELD_W = [3.0, 1.6, 1.0];

// Hebrew inflection endings tried after a query word (final letters folded): plural, feminine, possessive
const SUFFIXES = ["", "ה", "ת", "ים", "ות", "ית", "יות", "יים", "י", "ו", "יו", "יה", "יהמ", "יהנ", "ני", "נו", "כ", "כמ", "כנ", "המ", "הנ", "תו", "תה", "תי", "תמ", "תנ", "ותיו", "ותיה", "ותיהמ"];
const fold = s => s.replace(/[ךםןףץ]/g, c => ({"ך": "כ", "ם": "מ", "ן": "נ", "ף": "פ", "ץ": "צ"}[c]));
SUFFIXES.forEach((x, i) => { SUFFIXES[i] = fold(x); });     // compare in folded form (ים → ימ)
// what may remain after a prefix is cut but is another word altogether: שאלה → אלה, מוכן → וכן
const NOT_A_STEM = new Set("אלה אלו וכן אשר אותו אותה אותם יתר ידי לאה כאן שהו".split(" "));
/** synonym groups by word (folded letters) */
const SYN = new Map();
for (const {words, keys, skip = "", only = false} of SYNONYMS) {
  const g = {words: words.split(" "), skip: new Set(skip.split(" ")), only};
  for (const w of keys ? keys.split(" ") : g.words) SYN.set(fold(w), g);
}
/** singular and plural of words whose ending is replaced, not added to (folded letters): ביצה → ביצים, דירה → דירות and דירת, דירות → דירה, שכנים → שכן */
export function numberForms(term) {
  const f = fold(term), cut = n => f.slice(0, -n), join = (s, xs) => s.length < 3 ? [] : xs.map(x => s + fold(x));
  if (/ה$/.test(f)) return join(cut(1), ["ת", "ות", "ים", "תי", "תו", "תם", "תנו", "ותי", "ותיו", "ותיה", "ותיהם", "ותינו"]);
  if (/ות$/.test(f) && !/יות$/.test(f)) return join(cut(2), ["ה", "ת", "ים"]);
  if (/ימ$/.test(f)) return join(cut(2), ["", "ה", "ות", "י"]);
  return [];
}
export const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const normalize = s => String(s || "").replace(/[֑-ׇ]/g, "").replace(/״/g, '"').replace(/׳/g, "'").replace(/[־–]/g, " ").toLowerCase();
export const tokenize = s => (normalize(s).match(TOKEN_RE) || []).map(t => t.replace(/["']/g, ""));

export class Engine {
  constructor(docs) { this.D = docs; this.TEXT = {}; this.build(false); }

  build(withBody) { const g = this.buildSteps(withBody); while (!g.next().done); }

  /** the index build as small steps, so that it can be spread over many frames; the old index serves queries until the last step */
  *buildSteps(withBody) {
    let work = 0;
    const post = new Map(), len = [];
    const add = (tok, d, f) => {
      let m = post.get(tok); if (!m) post.set(tok, m = new Map());
      let a = m.get(d); if (!a) m.set(d, a = [0, 0, 0]);
      a[f]++;
    };
    for (let d = 0; d < this.D.length; d++) {
      const doc = this.D[d];
      const fields = [doc.title, [doc.summary, doc.case, doc.kw.join(" "), doc.issues.join(" "), doc.laws.join(" ")].join(" "), withBody ? (this.TEXT[doc.id] || "") : ""];
      const l = [0, 0, 0];
      fields.forEach((txt, fi) => { const ts = tokenize(txt); l[fi] = ts.length; ts.forEach(t => add(t, d, fi)); });
      len.push(l);
      if ((work += l[0] + l[1] + l[2]) > 1500) { work = 0; yield; }
    }
    const avg = [0, 1, 2].map(i => len.reduce((s, l) => s + l[i], 0) / Math.max(1, len.length) || 1);
    const bases = new Map();
    const addBase = (b, t) => { let s = bases.get(b); if (!s) bases.set(b, s = new Set()); s.add(t); };
    for (const t of post.keys()) {
      addBase(t, t);
      if (/^[א-ת]/.test(t)) for (const p of PREFIXES) if (t.length - p.length >= 2 && t.startsWith(p)) addBase(t.slice(p.length), t);
      if (++work > 1500) { work = 0; yield; }
    }
    // final-letter-folded bases, for suffix matching (טרדן → טרדנית, טרדנים)
    const fbases = new Map();
    for (const [b, ts] of bases) { const k = fold(b); let s = fbases.get(k); if (!s) fbases.set(k, s = new Set()); ts.forEach(t => s.add(t)); if (++work > 3000) { work = 0; yield; } }
    Object.assign(this, {post, len, avg, bases, fbases, withBody, norm: null, stems: new Map()});
  }

  setTexts(texts) { this.TEXT = texts; this.build(true); }

  /** same index as setTexts, built in slices of a few milliseconds so the page never freezes */
  async setTextsAsync(texts, slice = 10) {
    this.TEXT = texts; this.norm = null;
    const g = this.buildSteps(true);
    const pause = globalThis.scheduler?.yield ? () => scheduler.yield() : () => new Promise(r => setTimeout(r));
    for (;;) {
      const end = performance.now() + slice;
      while (performance.now() < end) if (g.next().done) return;
      await pause();
    }
  }

  /** normalised full text per document, for the substring safety net */
  normTexts() {
    if (!this.norm) this.norm = this.D.map(doc => normalize([doc.title, doc.summary, this.TEXT[doc.id] || ""].join("\n")).replace(/["']/g, ""));
    return this.norm;
  }

  /** documents whose text contains the term anywhere, also inside a longer word ("וטרדן", "טרחןוטרדן") */
  substring(term) {
    const out = new Map(), t = normalize(term).replace(/["'*]/g, "");
    if (t.length < 3) return out;
    this.normTexts().forEach((tx, d) => { let n = 0, i = tx.indexOf(t); while (i >= 0 && n < 50) { n++; i = tx.indexOf(t, i + t.length); } if (n) out.set(d, n); });
    return out;
  }

  /** the word a query term carries after its prefix: בטלפון → טלפון, שפרש → פרש. Null when the first letter belongs to the word itself
      (מכתב, בקשה, שכר): such a word takes prefixes of its own in the archive (המכתב, לבקשה), and what remains is rarely met with several prefixes. */
  stem(term) {
    if (this.stems.has(term)) return this.stems.get(term);
    const df = t => this.post.get(t)?.size || 0, own = df(term);
    let best = null, bn = 0;
    const whole = df("ה" + term) >= 3 || df("ב" + term) + df("ל" + term) >= 3;
    if (!whole && /^[\u05D0-\u05EA]{4,}$/.test(term) && !SYN.has(fold(term))) for (const p of PREFIXES) {
      const r = term.slice(p.length), n = df(r);
      if (!term.startsWith(p) || r.length < 3 || NOT_A_STEM.has(r) || STOP.has(r)) continue;
      const known = SYN.has(fold(r));
      if (!known && (n < 3 || n < own * (p === "מ" ? 4 : .25) || ["ה", "ב", "ל", "ו", "ש", "מ", "וה"].filter(x => this.post.has(x + r)).length < 3)) continue;
      if (n > bn || (known && !best)) { best = r; bn = n; }
    }
    this.stems.set(term, best);
    return best;
  }

  /** words of the same meaning (lexicon.js), with their prefixes */
  synonyms(term, opt) {
    const out = new Set(), g = opt.syn === false || opt.exactForm ? null : SYN.get(fold(term)) || (opt.prefix && SYN.get(fold(this.stem(term) || "")));
    if (g) for (const w of g.words) for (const t of (opt.prefix ? this.bases.get(w) : this.post.has(w) ? [w] : null) || []) if (!g.skip.has(t)) out.add(t);
    return {group: g, tokens: out};
  }

  /** every form of a query term: of the term as typed, and of the word after its prefix */
  expand(term, opt) {
    const st = !opt.exactForm && opt.prefix && !term.endsWith("*") ? this.stem(term) : null, g = opt.syn === false ? null : SYN.get(fold(st || term));
    if (g?.only && !opt.exactForm && opt.prefix) { const out = this.synonyms(term, opt).tokens; if (this.post.has(term)) out.add(term); return out; }
    const out = this.forms(term, opt);
    if (st) this.forms(st, opt).forEach(t => out.add(t));
    return out;
  }

  forms(term, opt) {
    const out = new Set();
    if (opt.exactForm) { if (this.post.has(term)) out.add(term); return out; }
    if (term.endsWith("*")) {
      const p = term.slice(0, -1);
      if (p.length < 2) return out;
      if (opt.prefix) { for (const [b, ts] of this.bases) if (b.startsWith(p)) ts.forEach(t => out.add(t)); }
      else for (const t of this.post.keys()) if (t.startsWith(p)) out.add(t);
      return out;
    }
    if (this.post.has(term)) out.add(term);
    if (opt.prefix && this.bases.has(term)) this.bases.get(term).forEach(t => out.add(t));
    if (opt.suffix !== false && /^[\u05D0-\u05EA]{2,}$/.test(term)) {
      const f = fold(term);
      const take = ts => ts && ts.forEach(t => (opt.prefix || t.startsWith(term.slice(0, 1))) && out.add(t));
      if (opt.swap !== false) numberForms(term).forEach(v => take(this.fbases.get(v)));
      for (const suf of SUFFIXES) { const ts = this.fbases.get(f + suf); if (ts) ts.forEach(t => (opt.prefix || t.startsWith(term.slice(0, 1))) && out.add(t)); }
    }
    // derived forms: the same stem followed by up to 5 more letters (הומור → הומוריסטי, הומוריסטית)
    if (opt.derive !== false && /^[\u05D0-\u05EA]{5,}$/.test(term)) {
      const f = fold(term);
      for (const [b, ts] of this.fbases) if (b.length > f.length && b.length - f.length <= 5 && b.startsWith(f)) ts.forEach(t => (opt.prefix || t.startsWith(term.slice(0, 1))) && out.add(t));
    }
    if (opt.fuzzy && term.length >= 4) {
      const max = term.length >= 8 ? 2 : 1;
      for (const [b, ts] of this.bases) if (Math.abs(b.length - term.length) <= max && lev(term, b, max) <= max) ts.forEach(t => out.add(t));
    }
    return out;
  }

  /** closest frequent corpus word, for "did you mean" */
  suggest(term) {
    if (term.length < 3) return null;
    let best = null, bd = 3, bn = 0;
    for (const [b, ts] of this.bases) {
      if (Math.abs(b.length - term.length) > 2) continue;
      const d = lev(term, b, 2);
      if (d === 0 || d > 2) continue;
      let n = 0; ts.forEach(t => n += this.post.get(t)?.size || 0);
      if (d < bd || (d === bd && n > bn)) { best = b; bd = d; bn = n; }
    }
    return best;
  }

  parse(q) {
    const groups = [], neg = [];
    const re = /(-|NOT\s+)?(?:(כותרת|title|תקציר|head):)?(=)?("([^"]+)"|\S+)/gi;
    let m, pendingOr = false;
    while ((m = re.exec(q))) {
      const raw = m[4], eq = !!m[3];
      if (/^(OR|\||או)$/i.test(raw) && !m[1] && !eq) { pendingOr = true; continue; }
      const isNeg = !!m[1];
      const field = m[2] ? (/^(כותרת|title)$/i.test(m[2]) ? 0 : 1) : null;
      let atom;
      if (m[5] !== undefined) {
        const toks = tokenize(m[5]); if (!toks.length) continue;
        atom = toks.length === 1 ? {type: "term", v: toks[0], field, eq} : {type: "phrase", v: toks, field};
      } else {
        const star = raw.endsWith("*"), toks = tokenize(raw);
        if (!toks.length) continue;
        atom = toks.length > 1 ? {type: "phrase", v: toks, field} : {type: "term", v: toks[0] + (star ? "*" : ""), field, eq};
      }
      if (isNeg) { neg.push(atom); pendingOr = false; continue; }
      if (pendingOr && groups.length) groups[groups.length - 1].push(atom); else groups.push([atom]);
      pendingOr = false;
    }
    const kept = groups.filter(g => !(g.length === 1 && g[0].type === "term" && STOP.has(g[0].v)));
    return {groups: kept.length ? kept : groups, neg};
  }

  fieldsFor(atom, glob) {
    if (atom.field === 0 || glob === "title") return [0];
    if (atom.field === 1 || glob === "head") return [0, 1];
    return [0, 1, 2];
  }

  scoreTokens(tokens, fields) {
    const per = new Map();
    for (const t of tokens) {
      const m = this.post.get(t); if (!m) continue;
      for (const [d, a] of m) { let s = per.get(d); if (!s) per.set(d, s = [0, 0, 0]); s[0] += a[0]; s[1] += a[1]; s[2] += a[2]; }
    }
    const N = this.D.length; let df = 0;
    for (const [, s] of per) if (fields.some(f => s[f] > 0)) df++;
    const idf = Math.log(1 + (N - df + .5) / (df + .5)), out = new Map();
    for (const [d, s] of per) {
      let sc = 0;
      for (const f of fields) {
        if (!s[f]) continue;
        const k1 = 1.2, b = .75, L = this.len[d][f] / this.avg[f];
        sc += FIELD_W[f] * idf * s[f] * (k1 + 1) / (s[f] + k1 * (1 - b + b * L));
      }
      if (sc > 0) out.set(d, sc);
    }
    return out;
  }

  docText(d, fields) {
    const doc = this.D[d], parts = [];
    if (fields.includes(0)) parts.push(doc.title);
    if (fields.includes(1)) parts.push(doc.summary, doc.kw.join(" "), doc.issues.join(" "), doc.laws.join(" "));
    if (fields.includes(2)) parts.push(this.TEXT[doc.id] || "");
    return normalize(parts.join("\n")).replace(/["']/g, "");
  }

  phraseRe(toks, opt) {
    const first = opt.prefix ? `(?:${PREFIXES.map(reEsc).join("|")})?` : "";
    return new RegExp(`(?<!${LETTER})${first}${toks.map(reEsc).join("[\\s\\p{P}]+")}(?!${LETTER})`, "gu");
  }

  evalAtom(atom, opt, hl) {
    const fields = this.fieldsFor(atom, opt.field);
    if (atom.type === "term") {
      const toks = this.expand(atom.v, atom.eq ? {...opt, exactForm: true} : opt);
      toks.forEach(t => hl.tokens.add(t));
      if (hl.forms && !hl.forms.some(f => f.term === atom.v)) {
        const forms = [...toks].map(t => [t, this.post.get(t)?.size || 0]).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
        hl.forms.push({term: atom.v, eq: !!atom.eq, forms});
      }
      const syn = atom.eq || atom.v.endsWith("*") ? new Set() : new Set([...this.synonyms(atom.v, opt).tokens].filter(t => !toks.has(t)));
      if (!toks.size && !syn.size) hl.missing.push(atom.v);
      const near = atom.eq || opt.exactForm || atom.v.endsWith("*") || !numberForms(atom.v).length ? toks : this.expand(atom.v, {...opt, swap: false});
      const far = new Set([...toks].filter(t => !near.has(t))), sc = this.scoreTokens(near, fields);
      // forms with another ending count for half and apart: some are other words (חלקה → חלקים), and a common one must not cheapen a rare one (לדיונים, לדיון)
      if (far.size) for (const [d, s] of this.scoreTokens(far, fields)) sc.set(d, (sc.get(d) || 0) + s / 2);
      if (syn.size) { for (const [d, s] of this.scoreTokens(syn, fields)) sc.set(d, (sc.get(d) || 0) + s * .7); syn.forEach(t => hl.tokens.add(t)); }
      const row = hl.forms?.find(f => f.term === atom.v); if (row) { row.far = far; row.only = !!this.synonyms(atom.v, opt).group?.only && !atom.eq; row.syn = [...syn].map(t => [t, this.post.get(t)?.size || 0]).sort((a, b) => b[1] - a[1]); }
      // safety net for rare words only: a common word already has plenty of whole-word matches
      if (opt.substring && !atom.eq && fields.includes(2) && !atom.v.endsWith("*") && atom.v.length >= 3 && sc.size < 15) {
        const sub = this.substring(atom.v);
        let added = 0;
        for (const [d, n] of sub) if (!sc.has(d)) { sc.set(d, .05 + .01 * Math.min(n, 10)); added++; }
        if (added) { hl.subs.push(atom.v); hl.subDocs = (hl.subDocs || 0) + added; }
      }
      return sc;
    }
    let cand = null;
    atom.v.forEach((w, i) => {
      const toks = i === 0 ? this.expand(w, opt) : new Set([w]);
      const s = new Set();
      toks.forEach(t => { const m = this.post.get(t); if (m) m.forEach((_, d) => s.add(d)); });
      cand = cand ? new Set([...cand].filter(d => s.has(d))) : s;
    });
    const re = this.phraseRe(atom.v, opt);
    hl.phrases.push(re);
    const out = new Map();
    for (const d of cand || []) {
      const n = (this.docText(d, fields).match(re) || []).length;
      if (n) out.set(d, (2 + Math.log(1 + n)) * (fields.length === 1 ? 2 : 1));
    }
    return out;
  }

  /** returns {scores: Map(docIndex -> score), hl, empty, missing} */
  run(q, opt) {
    const hl = {tokens: new Set(), phrases: [], missing: [], subs: [], forms: []};
    const {groups, neg} = this.parse(q);
    let scores = null;
    if (!groups.length) scores = new Map(this.D.map((_, d) => [d, 0]));
    else for (const g of groups) {
      const gs = new Map();
      for (const atom of g) for (const [d, s] of this.evalAtom(atom, opt, hl)) gs.set(d, (gs.get(d) || 0) + s);
      if (scores === null) scores = gs;
      else { const nx = new Map(); for (const [d, s] of scores) if (gs.has(d)) nx.set(d, s + gs.get(d)); scores = nx; }
    }
    for (const atom of neg) for (const d of this.evalAtom(atom, opt, {tokens: new Set(), phrases: [], missing: [], subs: []}).keys()) scores.delete(d);
    return {scores, hl, empty: !groups.length, terms: groups.flat().filter(a => a.type === "term").map(a => a.v)};
  }

  /** "any word" scoring for natural-language questions: OR over content words */
  runLoose(q, opt) {
    const hl = {tokens: new Set(), phrases: [], missing: [], subs: [], forms: []};
    const words = tokenize(q).filter(w => !STOP.has(w) && w.length > 1);
    const scores = new Map();
    for (const w of words) for (const [d, s] of this.evalAtom({type: "term", v: w, field: null}, opt, hl)) scores.set(d, (scores.get(d) || 0) + s);
    // the documents' own words for what was asked (lexicon.js), at a lower weight
    hl.related = opt.syn === false ? [] : [...new Set(PHRASES.filter(p => p.when.test(normalize(q))).flatMap(p => p.add))].filter(w => !words.includes(w));
    for (const w of hl.related) for (const [d, s] of this.evalAtom({type: "term", v: w, field: null}, opt, {tokens: hl.tokens, phrases: [], missing: [], subs: []})) scores.set(d, (scores.get(d) || 0) + s * .6);
    return {scores, hl, empty: !words.length};
  }
}

export function lev(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({length: b.length + 1}, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

export function hlRegex(hl) {
  if (!hl) return null;
  const parts = [...hl.tokens].sort((a, b) => b.length - a.length).slice(0, 400).map(reEsc);
  hl.phrases.forEach(re => parts.unshift(re.source.replace(/^\(\?<!.*?\)/, "").replace(/\(\?!.*?\)$/, "")));
  const subs = (hl.subs || []).map(reEsc);
  if (!parts.length && !subs.length) return null;
  const whole = parts.length ? `(?<!${LETTER})(?:${parts.join("|")})(?!${LETTER})` : "";
  return new RegExp(`(${[whole, ...subs].filter(Boolean).join("|")})`, "giu");
}
