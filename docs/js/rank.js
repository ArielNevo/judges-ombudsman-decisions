/* The smart search: words and meaning in one ranking. No page code here, so tests/search_exam.mjs runs exactly what the site runs. */
import {tokenize, normalize} from "./engine.js?v=16";
import {PHRASES} from "./lexicon.js?v=16";

export const LEX = 25, NEAR = 40;          // how many documents each way brings to the list

/** A passage, and when it stops at a colon, the list that follows it: "the office does not deal with complaints about:" says nothing alone */
export function passage(ENG, sem, p) {
  const t = sem.passageText(p, ENG.D, ENG.TEXT), next = sem.P.meta[p + 1];
  return /:\s*$/.test(t) && next?.[0] === sem.P.meta[p][0] ? t + "\n" + sem.passageText(p + 1, ENG.D, ENG.TEXT) : t;
}
/** passages: up to three passages of each document that are closest to the question, best first.
    sem: the loaded Semantic object, or null while the model is not in.
    opt.scope: which documents the filters leave. As many closest documents are then brought from inside them, after the ones found without it. */
export async function smartSearch(ENG, sem, q, opt) {
  // Forms with another ending (תלונה, תלונות) do not change the order or the quotes of a question, where meaning already covers them:
  // the documents that only they bring join a short search at the end of the list, and are counted.
  const n = tokenize(q).length, o = {...opt, swap: false}, wide = n <= 3, shortQ = n <= 2;      // one or two words: where do they appear?
  const strict = ENG.run(q, {...o, substring: true}), loose = ENG.runLoose(q, o), more = wide ? ENG.run(q, {...opt, substring: true}) : strict;
  const hl = wide ? ENG.runLoose(q, opt).hl : loose.hl, semDocs = new Map(), passages = new Map(), fused = new Map();
  (strict.hl.subs || []).forEach(x => hl.subs.push(x));
  const add = (d, s) => fused.set(d, (fused.get(d) || 0) + s);
  const lexRank = [...loose.scores.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  lexRank.forEach((d, r) => add(d, 1 / (60 + r)));
  for (const [d, sc] of strict.scores) add(d, shortQ ? (sc > .2 ? .06 : .03) : .01);
  const keep = new Set([...strict.scores.keys(), ...lexRank.slice(0, LEX)]);
  const nq = normalize(q), hand = opt.syn === false ? [] : PHRASES.filter(p => p.see && p.when.test(nq)), guided = [...new Set(hand.flatMap(p => p.see))].map(id => ENG.D.findIndex(d => d.id === id)).filter(d => d >= 0);
  guided.forEach((d, i) => { add(d, .2 - i * .001); keep.add(d); });
  if (sem) {
    const qv = await sem.one(q, "query: "), seen = new Map();
    for (const {p, s} of sem.search(qv, 400)) { const d = sem.P.meta[p][0]; const x = seen.get(d); if (!x) seen.set(d, {p: [p], s}); else if (x.p.length < 3) x.p.push(p); }
    [...seen.entries()].forEach(([d, v], r) => { add(d, 1.2 / (60 + r)); semDocs.set(d, v.s); passages.set(d, v.p); if (r < NEAR) keep.add(d); });
  }
  if (sem && guided.length) {                          // the passages of these documents that are closest to the question
    const all = sem.search(await sem.one(q, "query: "), sem.P.meta.length);
    for (const d of guided) passages.set(d, all.filter(h => sem.P.meta[h.p][0] === d).slice(0, 3).map(h => h.p));
  }
  if (opt.scope) {                                     // a filter: go on until as many documents of this kind are in
    const extra = new Map();
    const close = (order, w, n) => { let r = 0, k = 0; for (const d of order) { if (opt.scope(d)) { if (!keep.has(d)) extra.set(d, (extra.get(d) || 0) + w / (60 + r)); if (++k === n) break; } r++; } };
    close(lexRank, 1, LEX);
    if (sem) {
      const all = new Map();
      for (const {p, s} of sem.search(await sem.one(q, "query: "), sem.P.meta.length)) { const d = sem.P.meta[p][0], x = all.get(d); if (!x) all.set(d, {p: [p], s}); else if (x.p.length < 3) x.p.push(p); }
      close(all.keys(), 1.2, NEAR);
      for (const d of extra.keys()) { semDocs.set(d, all.get(d).s); passages.set(d, all.get(d).p); }
    }
    for (const [d, s] of extra) { keep.add(d); fused.set(d, s * 1e-3); }
  }
  for (const [d, sc] of more.scores) if (!keep.has(d)) { keep.add(d); fused.set(d, sc * 1e-5); }
  return {scores: new Map([...fused].filter(([d]) => keep.has(d))), hl, exactHits: more.scores.size, semDocs, passages, guided, quotes: hand.map(p => p.quote).filter(Boolean)};
}
