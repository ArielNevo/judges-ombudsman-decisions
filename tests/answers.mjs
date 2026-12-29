/* node tests/answers.mjs VECTORS.json     Which prepared questions are offered next to a search.
   tests/answers.json was written by a reader who saw only the main questions, not the other wordings and not the answers:
   "close" - the same question in other words, "near" - another question of the same world, "far" - nothing to do with judges.
   The thresholds in docs/js/answers.js were chosen on this set, so its numbers are a guard against getting worse, not a forecast.
   A near question may bring up a neighbour (only its title is offered, and the visitor chooses); a far one must bring nothing. */
import fs from "node:fs";
import {ROOT} from "./load.mjs";
import {Answers, quoteRe, verdict} from "../docs/js/answers.js";
const read = f => fs.readFileSync(ROOT + f), A = new Answers(JSON.parse(read("docs/data/answers.json"))), b = read("docs/data/answers.i8"), V = JSON.parse(fs.readFileSync(process.argv[2])), T = JSON.parse(read("tests/answers.json"));
A.setVectors(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); let bad = 0;
const say = (ok, t) => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", t); }, show = process.argv.includes("--show");
const first3 = T.close.filter(x => A.rank(x.q, V[x.q]).slice(0, 3).some(r => x.ids.includes(r.a.id))).length;
say(first3 >= 52, `the right question is among the first three for ${first3} of ${T.close.length}`);
for (const [name, vec, floor, near] of [["with the model", q => V[q], 26, 15], ["by words alone", () => null, 12, 5]]) {
  const got = k => T[k].map(x => ({...x, o: A.offer(x.q, vec(x.q))})), c = got("close"), hit = c.filter(x => x.o.some(a => x.ids.includes(a.id))).length, wrong = c.filter(x => x.o.length && !x.o.some(a => x.ids.includes(a.id)));
  const n = got("near").filter(x => x.o.length), f = got("far").filter(x => x.o.length);
  say(hit >= floor && n.length <= near && !f.length, `${name}: offered for ${hit} of ${c.length} (only others for ${wrong.length}), a neighbour for ${n.length} of ${T.near.length} near questions, ${f.length} of ${T.far.length} unrelated ones`);
  if (show) [...wrong, ...n, ...f].forEach(x => console.log("     ", x.q, "->", x.o.map(a => a.q).join(" | ")));
}
const self = A.qa.flatMap(a => [a.q, ...a.alts].map(w => [a, w])), lost = self.filter(([a, w]) => A.offer(w, null)[0] !== a);
say(!lost.length, `every one of the ${self.length} wordings brings its own question first ${lost.map(x => x[1]).join(" | ")}`);
const most = Math.max(...Object.values(T).flat().map(x => A.offer(x.q, V[x.q]).length)); say(most <= 3, `never more than three (${most})`);
const D = {...JSON.parse(read("docs/data/texts.json")), ...JSON.parse(read("docs/data/texts-reports.json"))}, title = new Map(JSON.parse(read("docs/data/decisions.json")).map(d => [d.id, d.title]));
const cites = [...A.qa.flatMap(a => [...a.answer, ...a.caveat].flatMap(x => x.c)), ...A.check.flatMap(s => s.o.map(o => o.c))], miss = cites.filter(c => !quoteRe(c.q).test(D[c.u] || "") && !quoteRe(c.q).test(title.get(c.u) || ""));
say(!miss.length, `the page finds all ${cites.length} quotes in the documents ${miss.slice(0, 5).map(c => c.u + ": " + c.q.slice(0, 50)).join(" | ")}`);
say(A.qa.every(a => a.answer.length && a.answer.every(x => x.c.length)), "every sentence of every answer has a quote");
const o = v => ({v}); say(verdict([o("ok"), o("maybe")]).k === "maybe" && verdict([o("maybe"), o("no")]).k === "no" && verdict([o("ok")]).k === "ok", "the questionnaire goes by its strictest answer");
console.log(bad ? `${bad} problems` : "all passed"); process.exit(bad ? 1 : 0);
