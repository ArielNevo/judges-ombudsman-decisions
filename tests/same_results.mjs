/* node tests/same_results.mjs OLD_CHECKOUT VECTORS.json   Do the exam questions still get the same documents in the same order as in another copy of the site?
   Prints every question whose first ten changed. Also checks that a filter only adds documents of its kind, after the ones found without it. */
import {pathToFileURL} from "node:url";
import path from "node:path";
import fs from "node:fs";
import * as now from "./load.mjs";
import {smartSearch} from "../docs/js/rank.js";
const [dir, file] = process.argv.slice(2), at = f => pathToFileURL(path.resolve(dir, f)).href;
const was = await import(at("tests/load.mjs")), {smartSearch: old} = await import(at("docs/js/rank.js"));
const Q = JSON.parse(fs.readFileSync(now.ROOT + "tests/search_exam.json")).map(x => x.q), A = now.semantic(file), B = was.semantic(file);
const ids = (r, D) => [...r.scores].sort((a, b) => b[1] - a[1]).map(([d]) => D[d].id);
let first = 0, ten = 0, whole = 0, filter = 0, more = 0, exact = 0;
for (const q of Q) {
  const r = await smartSearch(now.ENG, A, q, now.OPT), n = ids(r, now.D), o = ids(await old(was.ENG, B, q, was.OPT), was.D);
  first += n[0] === o[0]; whole += n.join() === o.join();
  if (n.slice(0, 10).join() === o.slice(0, 10).join()) ten++; else console.log("changed:", q, "\n  was", o.slice(0, 10).join(" "), "\n  now", n.slice(0, 10).join(" "));
  const words = q.split(" ").slice(0, 2).join(" "); exact += [...now.ENG.run(words, now.OPT).scores.keys()].length === [...was.ENG.run(words, was.OPT).scores.keys()].length;
  for (const src of ["opinions", "reports", "essence"]) {
    const scope = d => now.D[d].source === src, kind = new Set(now.D.filter(d => d.source === src).map(d => d.id));
    const s = ids(await smartSearch(now.ENG, A, q, {...now.OPT, scope}), now.D).filter(i => kind.has(i)), plain = n.filter(i => kind.has(i) && r.scores.get(now.D.findIndex(d => d.id === i)) > 2e-3), had = s.filter(i => plain.includes(i));
    filter += had.join() === plain.join(); more += s.length - plain.length;
  }
}
console.log(`${Q.length} questions: same first ${first}, same first ten ${ten}, same whole list ${whole}; word search same count ${exact}`);
console.log(`filters: order kept in ${filter} of ${3 * Q.length}, ${(more / 3 / Q.length).toFixed(1)} more documents on average`);
process.exit(ten === Q.length && filter === 3 * Q.length ? 0 : 1);
