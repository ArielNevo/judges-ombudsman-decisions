/* node tests/page.mjs [http://localhost:8777/] [--axe]   The real page in Chrome: the questions users reported, on a desktop and a phone,
   with a model that works, a model that cannot load and a model that stops in the middle. Each scene runs in its own context, side by side. */
import {createRequire} from "node:module"; import os from "node:os"; import path from "node:path";
const q = createRequire(path.join(os.homedir(), ".cache/ariel-site/x.js")), {chromium} = q("playwright-core"), Axe = q("@axe-core/playwright").default;
const url = process.argv.find(a => a.startsWith("http")) || "http://localhost:8777/", axe = process.argv.includes("--axe"), b = await chromium.launch({channel: "chrome"}); let bad = 0;
const say = (ok, t) => { if (!ok) bad++; console.log(ok ? "ok  " : "FAIL", t); };
const open = async (w, h, dark, before) => {
  const c = await b.newContext({viewport: {width: w, height: h}, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce", locale: "he-IL", bypassCSP: true, permissions: ["clipboard-read", "clipboard-write"]});
  const p = await c.newPage(), errs = [], out = new Set(); p.on("pageerror", e => errs.push(e.message));
  p.on("request", r => { const u = new URL(r.url()); if (/^http/.test(u.protocol) && u.host !== new URL(url).host) out.add(u.host); });
  if (before) await before(p); await p.goto(url); return {c, p, errs, out};
};
const settled = p => p.waitForFunction(() => document.querySelector("#turn .answer") && !document.querySelector("#turn .typing") && !/נטען/.test(document.querySelector("#notice").textContent), null, {timeout: 90000});
const ask = async (p, t) => { await p.fill("#q", t); await p.press("#q", "Enter"); await p.waitForTimeout(150); await settled(p); };
const QS = ["האם הנציבות מוסמכת לטפל בתלונה נגד שופט שפרש ביחס לאירוע שהיה בתקופת כהונתו", "מה סמכות הנציבות לברר תלונה על שופט שפרש", "הוצאת בעל דין", "שימוש בטלפון סלולארי"];
const reported = async (w, h, dark) => {
  const {c, p, errs, out} = await open(w, h, dark), at = `${w}${dark ? " dark" : ""}`;
  for (const t of QS) {
    await ask(p, t);
    const r = await p.evaluate(() => ({ready: document.querySelector("#model-state").className, near: [...document.querySelectorAll(".near a")].map(a => a.textContent), quotes: [...document.querySelectorAll(".extract p")].map(x => x.textContent.slice(0, 110)), btn: document.querySelector(".tolist")?.textContent.trim(), side: document.documentElement.scrollWidth - innerWidth}));
    say(/ready/.test(r.ready) && r.near.length === 5 && r.quotes.length > 0 && /\d/.test(r.btn) && r.side <= 0, `${at} "${t.slice(0, 40)}" ${r.btn} sideways ${r.side}`);
    if (w > 1000) console.log("      ", r.near.join("\n       "), "\n       >", r.quotes.join("\n       > "));
    if (/שפרש/.test(t)) say(r.quotes.length === 3 && /אינה עוסקת בתלונות.*שפרש/.test((await p.textContent(".extract")).replace(/\s+/g, " ")), `${at} the quotes speak of a retired judge`);
    await p.click(".tolist"); await p.waitForTimeout(200);
    say(await p.evaluate(() => { const y = document.querySelector("#list li").getBoundingClientRect().top; return y >= 0 && y < innerHeight * .6; }), `${at} the button brings the list into view`);
  }
  const n = await p.evaluate(() => document.querySelectorAll("#list li").length); await p.click("#more"); say(await p.evaluate(() => document.querySelectorAll("#list li").length) > n, `${at} more results`);
  await p.click(".exact-line [data-exactonly]"); await p.waitForTimeout(300); await settled(p);
  say(await p.evaluate(() => /נמצאו \d+/.test(document.querySelector(".answer-head").textContent)), `${at} only documents with the words: ${await p.textContent(".answer-head b")}`);
  await p.click(".near a"); await p.waitForTimeout(400); say(await p.evaluate(() => document.querySelector("#doc").open), `${at} a document opens from the card`);
  await p.click("#doc [data-cite]"); await p.waitForTimeout(200); say(/נציבות תלונות הציבור/.test(await p.evaluate(() => navigator.clipboard.readText())), `${at} citation: ${(await p.evaluate(() => navigator.clipboard.readText())).slice(0, 90)}`);
  await p.keyboard.press("Escape");
  say(!errs.length, `${at} no script errors ${errs.join(" | ")}`); console.log("       outside hosts:", [...out].join(", ") || "none"); await c.close();
};
const broken = async (name, before, mid) => {
  const {c, p, errs} = await open(1280, 900, false, before); await ask(p, mid ? QS[1] : QS[3]);
  if (mid) { await p.route("**/*", r => r.continue()); await p.evaluate(() => window.__w.forEach(w => w.terminate())); await p.evaluate(() => window.__w.forEach(w => { w.postMessage = () => { setTimeout(() => w.onerror({message: "killed"}), 50); }; })); await ask(p, QS[3]); }
  const r = await p.evaluate(() => [document.querySelectorAll(".near a").length, document.querySelectorAll(".extract p").length, document.querySelector("#notice").textContent]);
  say(r[0] === 5 && r[1] > 0 && /מילים/.test(r[2]) && !errs.length, `${name}: search goes on by words. ${r[2].slice(0, 90)} ${errs.join("|")}`); await c.close();
};
const race = async () => {
  const {c, p} = await open(1280, 900); await ask(p, QS[1]);
  await p.evaluate(qs => { const t = document.querySelector("#q"), f = document.querySelector("#qform"); for (const x of qs) { t.value = x; f.requestSubmit(); } }, [QS[0], QS[1], QS[3]]);
  await p.waitForTimeout(3500); say(await p.evaluate(x => document.querySelector(".bubble-user").textContent.trim() === x, QS[3]) && await p.evaluate(() => /סלול|טלפון/.test(document.querySelector("#list").textContent)), "three quick questions: the last one is answered"); await c.close();
};
const slow = async () => {              // Enter is pressed before the data is in
  const {c, p, errs} = await open(1280, 900, false, p => p.route("**/data/decisions.json*", async r => { await new Promise(ok => setTimeout(ok, 2500)); await r.continue(); }));
  await p.fill("#q", QS[1]); await p.press("#q", "Enter"); await p.waitForTimeout(100); say(/נטען/.test(await p.textContent("#notice")), "early question: the page says it is loading");
  await p.waitForFunction(() => document.querySelectorAll(".extract p").length > 0, null, {timeout: 60000}).catch(() => {});
  say(await p.evaluate(x => document.querySelector(".bubble-user")?.textContent.trim() === x, QS[1]) && !errs.length, "early question: answered when the data is in " + errs.join("|")); await c.close();
  let n = 0; const d = await open(1280, 900, false, p => p.route("**/data/decisions.json*", r => n++ < 1 ? r.fulfill({status: 503}) : r.continue()));
  await d.p.waitForFunction(() => document.querySelectorAll("#list li").length > 3, null, {timeout: 20000}).catch(() => {}); say(n === 2 && await d.p.evaluate(() => document.querySelectorAll("#list li").length > 3), "data refused once: a second try succeeds"); await d.c.close();
  const f = await open(1280, 900, false, p => p.route("**/data/decisions.json*", r => r.abort())); await f.p.waitForSelector("#notice [role=alert]", {timeout: 15000}).catch(() => {});
  say(/לא נטען/.test(await f.p.textContent("#notice")), "data never comes: the page says so"); await f.c.close();
};
const views = async (w, h, dark) => {
  const c = await b.newContext({viewport: {width: w, height: h}, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce", locale: "he-IL", bypassCSP: true});
  for (const v of ["", "#q=" + encodeURIComponent("הקלטת דיון") + "&mode=exact", "#view=insights", "#view=topics", "#view=about", "#view=commission", "#view=quality", "#doc=622-20"]) {
    const p = await c.newPage(), errs = []; p.on("pageerror", e => errs.push(e.message)); await p.goto(url + v); await p.waitForTimeout(2200);
    const side = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), r = await new Axe({page: p}).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    say(!r.violations.length && !errs.length && side <= 0, `${w}${dark ? " dark" : ""} ${v.slice(0, 16) || "home"} side ${side} ${errs.join("|")} ${r.violations.map(x => `${x.id}(${x.nodes.length}): ${x.nodes.slice(0, 2).map(n => n.target.join(" ") + " " + (n.any[0]?.message || "").slice(0, 110)).join(" ; ")}`).join(" || ")}`); await p.close();
  }
  await c.close();
};
const keepWorkers = p => p.addInitScript(() => { const W = window.Worker; window.__w = []; window.Worker = class extends W { constructor(...a) { super(...a); window.__w.push(this); } }; });
await Promise.all(axe ? [views(1280, 860, false), views(375, 800, false), views(1280, 860, true)]
  : [reported(1280, 908), reported(375, 740), broken("model blocked", p => p.route("**/vendor/**", r => r.abort())), broken("model stops", keepWorkers, true), race(), slow()]).catch(e => { bad++; console.log("FAIL", e.message.slice(0, 600)); });
await b.close(); console.log(bad ? `${bad} problems` : "all passed"); process.exit(bad ? 1 : 0);
