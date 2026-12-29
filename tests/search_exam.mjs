/* node tests/search_exam.mjs VECTORS.json [--words] [--show tune|reported]   Does the site bring the right document?
   Runs the page's own ranking (docs/js/rank.js). First hit in the top 1 / 5 / 10, and mean reciprocal rank. */
import fs from "node:fs";
import {D, ENG, OPT, ROOT, semantic} from "./load.mjs";
import {smartSearch} from "../docs/js/rank.js";
const [file, ...a] = process.argv.slice(2), show = a.includes("--show") ? a[a.indexOf("--show") + 1] : null, sem = a.includes("--words") ? null : semantic(file);
const X = JSON.parse(fs.readFileSync(ROOT + "tests/search_exam.json")).filter(x => x.ids.length), T = {};
for (const x of X) {
  const {scores} = await smartSearch(ENG, sem, x.q, OPT), order = [...scores].sort((p, q) => q[1] - p[1]).map(([d]) => D[d].id), ok = new Set(x.ids);
  const r = order.findIndex(i => ok.has(i)) + 1 || Infinity, hits5 = order.slice(0, 5).filter(i => ok.has(i)).length;
  for (const k of [x.set, x.set + "/" + x.type]) { const t = T[k] ??= {n: 0, top1: 0, top5: 0, top10: 0, mrr: 0, hits5: 0}; t.n++; t.top1 += r === 1; t.top5 += r <= 5; t.top10 += r <= 10; t.mrr += 1 / r; t.hits5 += hits5; }
  if (show === x.set) console.log(String(r).padStart(8), x.q, "|", order.slice(0, 6).join(" "), "| want", x.ids.slice(0, 5).join(" "));
}
for (const t of Object.values(T)) { t.mrr = +(t.mrr / t.n).toFixed(3); t.hits5 = +(t.hits5 / t.n).toFixed(2); }
console.table(T);
