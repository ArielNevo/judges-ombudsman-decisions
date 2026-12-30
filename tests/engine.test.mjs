/* node --test tests/engine.test.mjs   Word search rules, on the site's real data. */
import test from "node:test";
import assert from "node:assert/strict";
import {D, TEXT, ENG, OPT} from "./load.mjs";
import fs from "node:fs";
import {smartSearch} from "../docs/js/rank.js";
const run = (q, o = {}) => ENG.run(q, {...OPT, ...o});

test("a prefix is cut from the visitor's word", () => {
  for (const [w, s] of Object.entries({שפרש: "פרש", בטלפון: "טלפון", לשימוש: "שימוש", מהאולם: "אולם", בתלונה: "תלונה", המשפט: "משפט"})) assert.equal(ENG.stem(w), s, w);
});
test("a first letter that belongs to the word stays", () => {
  for (const w of "מכתב בקשה שכר שאלה מועד מותב הליך הקלטה משפחה לשון שלום כבוד בירור בעל שופט מוכן הוצאה תלונה מזונות הודעה".split(" ")) assert.equal(ENG.stem(w), null, w);
});
test("a word finds the same documents with and without its prefix", () => {
  const a = run("טלפון").scores, b = run("בטלפון").scores;
  assert.ok([...a.keys()].every(d => b.has(d)), "בטלפון covers טלפון");
});
test("spellings of a mobile phone meet", () => {
  const n = w => run(w).scores.size;
  assert.ok(n("סלולארי") >= 40, `סלולארי ${n("סלולארי")}`);
  assert.ok(Math.abs(n("סלולארי") - n("סלולרי")) <= 3 && Math.abs(n("סלולארי") - n("פלאפון")) <= 3);
  assert.ok(run("סלולארי", {syn: false}).scores.size < 10, "the checkbox turns it off");
});
test("retirement does not bring פרשה and פרשנות", () => {
  const f = [...ENG.expand("שפרש", OPT)];
  for (const w of ["פרשו", "לפרישתו", "פרישה", "לגמלאות"]) assert.ok(f.includes(w), w);
  for (const w of ["פרשת", "בפרשה", "פרשנות", "לפרש", "הפרש"]) assert.ok(!f.includes(w), w);
});
test("= and quotes stay literal", () => {
  assert.deepEqual([...ENG.expand("סלולארי", {...OPT, exactForm: true})], ["סלולארי"]);
  const q = run('"טלפון נייד"').scores; assert.ok(q.size > 5);
  for (const d of q.keys()) assert.match((D[d].title + " " + D[d].summary + " " + TEXT[D[d].id]).replace(/[\s־–.,()]+/g, " "), /טלפון נייד/);
  assert.ok(run("=סלולארי").scores.size <= 6);
});
test("AND, OR and NOT", () => {
  const n = q => run(q).scores.size;
  assert.ok(n("צעק עדה") <= Math.min(n("צעק"), n("עדה")));
  assert.ok(n("טרדן או הומור") >= Math.max(n("טרדן"), n("הומור")));
  assert.equal(n("הקלטה -פרוטוקול") + [...run("הקלטה").scores.keys()].filter(d => run("פרוטוקול").scores.has(d)).length, n("הקלטה"));
});
test("earlier findings still hold", () => {
  assert.ok(run("טרדן").scores.size >= 5);
  assert.ok(run("הומור").scores.size >= 5 && run("ביצה").scores.size >= 1);
});
test("no opinion or position has lost its final letters", () => {
  for (const d of D.filter(d => d.source === "opinions" || d.source === "commissioner")) {
    const w = (TEXT[d.id] || "").match(/[א-ת]{2,}/g) || []; if (w.length < 80) continue;
    assert.ok(w.filter(x => /[םןךףץ]$/.test(x)).length / w.length > .09, d.id);
    assert.ok(!/[א-ת][#$][ ,.]/.test(TEXT[d.id]), "signs instead of letters: " + d.id);
  }
});
test("the 2022 report reads page after page", () => {
  assert.ok(Object.entries(TEXT).some(([k, t]) => k.startsWith("rep-2022") && /עשרה דיינים בדימוס, אשר כיום הם אינם בגדר "שופט" או "דיין"/.test(t.replace(/\s+/g, " "))));
});
test("a model that fails leaves a search by words", async () => {
  const bad = {one: async () => { throw new Error("out of memory"); }};
  await assert.rejects(smartSearch(ENG, bad, "עיכוב במתן פסק דין", OPT));                // the page catches this and repeats without the model
  assert.ok((await smartSearch(ENG, null, "עיכוב במתן פסק דין", OPT)).scores.size > 50);
});

test("pointers chosen by hand: they exist, and open only for their own question", async () => {
  const {PHRASES} = await import("../docs/js/lexicon.js"), all = new Set(D.map(d => d.id));
  PHRASES.flatMap(p => p.see || []).forEach(id => assert.ok(all.has(id), id));
  assert.match(TEXT["book-ב"], /אינה עוסקת בתלונות על[^]{0,90}שופט שפרש מכס השיפוט/); assert.match(TEXT["rep-2022-057"].replace(/\s+/g, " "), /בדימוס, אשר כיום הם אינם בגדר[^]{0,60}אינה מצויה בסמכות הנציב/);
  const g = async q => (await smartSearch(ENG, null, q, OPT)).guided.length;
  for (const q of ["האם הנציבות מוסמכת לטפל בתלונה נגד שופט שפרש ביחס לאירוע שהיה בתקופת כהונתו", "מה סמכות הנציבות לברר תלונה על שופט שפרש", "סמכות נציב לגבי שופט שפרש", "אפשר להתלונן על דיין בדימוס"]) assert.ok(await g(q), q);
  for (const q of ["תלונה על שופט בפרשה תקשורתית", "תלונה על בן זוג לשעבר", "סמכות הנציב לברר תלונה על פרשנות של שופט", "סמכות הנציב"]) assert.equal(await g(q), 0, q);
});
test("links to report chapters that moved still open", () => {
  const all = new Set(D.map(d => d.id)), moved = JSON.parse(fs.readFileSync(new URL("../docs/data/moved.json", import.meta.url)));
  for (const [a, b] of Object.entries(moved)) assert.ok(!all.has(a) && all.has(b), a + " " + b);
});
test("retirement does not bring מפורש", () => {
  const f = ENG.runLoose("שפרש", OPT).hl.forms[0].forms.map(x => x[0]); assert.ok(f.includes("פרישתו") && !f.some(w => /מפורש/.test(w)), f.join(" "));
});
test("decisions that end with a remark are labelled so, also when the word מוצדקת is about something else", () => {
  for (const id of ["1032-26", "1066-26-000", "750-26-000", "747-24-000", "305-25-000",
    "512-26", "977-26", "decision-essence-600-26", "329-25-000", "592-23", "386-22", "926-20", "68219", "51615"]) assert.equal(D.find(d => d.id === id).outcome, "מוצתה בהערה", id);
  const s = JSON.parse(fs.readFileSync(new URL("../docs/data/stats.json", import.meta.url)));
  for (const [o, n] of s.by_outcome) if (n > 20) assert.equal(D.filter(d => d.outcome === o).length, n, o);      // the figures and the list agree
});
test("the 43 outcomes corrected after all the justified decisions were read", () => {
  const read = {"לא מוצדקת": ["335-23", "329-23", "439-24-000", "63115", "516-26-000", "auth-516-26"], "מוצתה בהערה": ["4-22", "278-16", "680-21", "235-21"], "המלצה מערכתית / אחר": ["11-318"], "מוצדקת בחלקה": ["5219", "1148-26", "296-26-000", "693-22", "414-20"], "מוצדקת": ["779-21", "356-14", "724-21", "12618", "18-23", "428-14", "197-19", "590-20", "56218", "445-20", "decision-essence-26-26", "856-19", "13517", "186-20", "56715", "11219", "442-23", "116-22", "260-14", "923-25-000", "82517", "196-16", "385-19", "30517", "657-16", "625-15", "56216"]};
  for (const [o, ids] of Object.entries(read)) for (const id of ids) assert.equal(D.find(d => d.id === id).outcome, o, id);
});
test("the 32 outcomes corrected after the other decisions were read", () => {
  const read = {"מוצתה בהערה": ["916-26", "182-25-000", "451-23", "325_14", "13615", "769-25-000", "453-26-000", "20100705", "954-26", "17219", "auth-db-368-26", "auth-db-61200-01-24"], "לא מוצדקת": ["339-24-000", "82-22", "350-20", "11216", "602-21", "523-23", "627-25-000", "2115-2", "auth-500-26", "auth-db-206-26", "auth-db-375-20", "auth-db-361-362-17"], "מוצדקת": ["68317", "auth-db-116-22-1", "auth-db-116-22-2"], "מוצדקת בחלקה": ["auth-db-65-25", "auth-db-65-25-2"], "בירור לא נפתח / הופסק": ["669-25-000", "682-25-000"], "המלצה מערכתית / אחר": ["389-21"]};
  for (const [o, ids] of Object.entries(read)) for (const id of ids) assert.equal(D.find(d => d.id === id).outcome, o, id);
});
test("an event from the time in office brings the documents that speak of it", async () => {
  const at = D.findIndex(d => d.id === "rep-2007-007"), g = async q => (await smartSearch(ENG, null, q, OPT)).guided.includes(at);
  for (const q of ["סמכות הנציב לברר תלונה על שופט שפרש מכהונתו בגין אירוע שקרה במהלך הכהונה", "האם הנציבות מוסמכת לטפל בתלונה נגד שופט שפרש ביחס לאירוע שהיה בתקופת כהונתו", "תלונה על שופט שפרש, על מה שעשה כשכיהן"]) assert.ok(await g(q), q);
  for (const q of ["מה סמכות הנציבות לברר תלונה על שופט שפרש", "תלונה על שופט במהלך הכהונה", "התנהגות שופט בתקופת כהונתו"]) assert.ok(!await g(q), q);
});
test("no two animations share a name: the later one silently replaces the first", () => {
  const css = fs.readFileSync(new URL("../docs/style.css", import.meta.url), "utf8"), names = [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map(m => m[1]);
  assert.deepEqual(names.filter((x, i) => names.indexOf(x) !== i), []);
});
