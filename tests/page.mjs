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
  // the clipboard is one for the whole computer and the scenes run together, so each page gets its own
  await p.addInitScript(() => { let t = ""; Object.defineProperty(navigator, "clipboard", {value: {writeText: async x => { t = x; }, readText: async () => t}}); });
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
const typed = async (w, h) => {       // Back, saved searches, one kind of document, and the keyboard
  const {c, p, errs} = await open(w, h), at = `${w}`, hash = () => p.evaluate(() => decodeURIComponent(location.hash)), isOpen = () => p.evaluate(() => document.querySelector("#doc").open), first = () => p.evaluate(() => document.querySelector("#list h3")?.textContent);
  await p.goto(url + "#q=" + encodeURIComponent("הקלטת דיון") + "&mode=exact"); await p.waitForTimeout(300); await p.reload(); await p.waitForFunction(() => /מסמכים/.test(document.querySelector(".tolist")?.textContent || ""), null, {timeout: 60000}); await p.waitForTimeout(1500);
  const list = await first(), y = () => p.evaluate(() => Math.round(scrollY));
  await p.evaluate(() => document.querySelectorAll("#list h3 a")[4].scrollIntoView({block: "center", behavior: "instant"})); await p.waitForTimeout(300); const y0 = await y();
  await p.evaluate(() => document.querySelectorAll("#list h3 a")[4].click()); await p.waitForTimeout(500); say(await isOpen() && /doc=/.test(await hash()), `${at} a document has its own address`);
  await p.goBack(); await p.waitForTimeout(700); say(!await isOpen() && !/doc=/.test(await hash()) && await first() === list && Math.abs(await y() - y0) < 40, `${at} Back closes the document and stays at the same place in the list`);
  await p.goForward(); await p.waitForTimeout(700); say(await isOpen(), `${at} Forward opens it again`);
  await p.evaluate(() => document.querySelector("#doc-similar a").click()); await p.waitForTimeout(500); const second = await hash();
  await p.goBack(); await p.waitForTimeout(500); say(await isOpen() && await hash() !== second, `${at} Back from a similar document returns to the first one`);
  await p.goForward(); await p.waitForTimeout(500); await p.click("#doc-close"); await p.waitForTimeout(700); say(!await isOpen() && !/doc=/.test(await hash()) && await first() === list, `${at} closing the second document returns to the list`);
  await p.evaluate(() => document.querySelectorAll("#list h3 a")[1].click()); await p.waitForTimeout(400); await p.keyboard.press("Escape"); await p.waitForTimeout(600); say(!await isOpen() && !/doc=/.test(await hash()), `${at} Escape closes the document`);
  await p.fill("#q", "מותב תלתא"); await p.press("#q", "Enter"); await p.waitForTimeout(1200); await p.goBack(); await p.waitForTimeout(1500); say(await p.inputValue("#q") === "הקלטת דיון" && await first() === list, `${at} Back returns to the question before`);
  await p.click('#quick [data-quick="חוות דעת"]'); await p.waitForTimeout(900);
  say(await p.evaluate(() => { const n = +document.querySelector('#quick [aria-pressed=true] .num').textContent, k = [...document.querySelectorAll("#list .src")]; return n > 0 && k.every(x => x.textContent === "חוות דעת") && document.querySelector(".tolist, .answer-head").textContent.length > 0 && Math.min(20, n) === k.length; }), `${at} one tap shows one kind of document, as many as its number says`);
  await p.click("#save-search"); await p.waitForTimeout(200); const kept = await hash();
  await p.click('#quick [data-quick=""]'); await p.waitForTimeout(900); await p.reload(); await p.waitForFunction(() => document.querySelectorAll("#list li").length > 3, null, {timeout: 30000}); await p.waitForTimeout(800);
  say(await p.evaluate(() => document.querySelector("#saved .one")?.textContent.includes("הקלטת דיון · חוות דעת")), `${at} a saved search is there after a reload`);
  await p.click("[data-saved]"); await p.waitForTimeout(1500); say(await hash() === kept && await p.evaluate(() => [...document.querySelectorAll("#list .src")].every(x => x.textContent === "חוות דעת")) && await p.getAttribute("#save-search", "aria-pressed") === "true", `${at} a saved search opens with its filter`);
  await p.click("[data-unsave]"); await p.waitForTimeout(200); say(await p.evaluate(() => document.querySelector("#saved").hidden && localStorage.length <= 1), `${at} and can be removed`);
  // keyboard only
  await p.goto("about:blank"); await p.goto(url); await p.waitForFunction(() => document.querySelectorAll("#list li").length > 3, null, {timeout: 30000}); await p.keyboard.press("Tab"); await p.keyboard.press("Enter");
  say(await p.evaluate(() => document.activeElement.id === "main"), `${at} keyboard: the skip link reaches the content`);
  await p.keyboard.press("Tab"); say(await p.evaluate(() => document.activeElement.id === "q"), `${at} keyboard: the next stop is the question box`);
  await p.keyboard.type("טרדן"); await p.keyboard.press("Enter"); await p.waitForFunction(() => document.querySelector(".tolist"), null, {timeout: 60000}); await p.waitForTimeout(1500);
  let seen = 0; for (let i = 0; i < 120; i++) { await p.keyboard.press("Tab"); const r = await p.evaluate(() => { const a = document.activeElement, o = getComputedStyle(a); return [a.closest("#list h3") ? 1 : 0, o.outlineStyle !== "none" || o.boxShadow !== "none"]; }); if (!r[1]) seen++; if (r[0]) break; }
  await p.keyboard.press("Enter"); await p.waitForTimeout(500); const kb = await isOpen(); await p.keyboard.press("Escape"); await p.waitForTimeout(600);
  say(kb && !await isOpen() && await p.evaluate(() => !!document.activeElement.closest("#list h3")), `${at} keyboard: a result opens, closes, and the focus returns to it (stops without a visible mark: ${seen})`);
  say(!errs.length, `${at} no script errors ${errs.join("|")}`); await c.close();
};
const answers = async (w, h) => {       // the prepared answers and the questionnaire
  const {c, p, errs, out} = await open(w, h), at = `${w} answers:`, hash = () => p.evaluate(() => decodeURIComponent(location.hash)), side = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const list = () => p.evaluate(() => [...document.querySelectorAll("#list h3 a")].map(a => a.dataset.open || a.getAttribute("href")).join());
  // offered under the results, and the results stay as they are
  const Q = "תוך כמה זמן צריך להגיש תלונה על שופט"; await ask(p, Q); await p.waitForFunction(() => /ready/.test(document.querySelector("#model-state").className), null, {timeout: 90000}); await ask(p, Q);
  await p.waitForSelector("#offer a", {timeout: 15000}).catch(() => {}); const with_ = await list();
  say(await p.evaluate(() => { const o = document.querySelector("#offer"), n = document.querySelector(".near"); return !!o?.querySelector("a") && !!(n.compareDocumentPosition(o) & 4) && /לא אושרו בידי הנציבות/.test(o.textContent); }), `${at} a close question is offered, below the documents, and marked as not approved`);
  const d = await open(w, h, false, x => x.route("**/data/answers.*", r => r.abort())); await ask(d.p, Q); await d.p.waitForFunction(() => /ready/.test(document.querySelector("#model-state").className), null, {timeout: 90000}); await ask(d.p, Q); await d.p.waitForTimeout(800);
  say(await d.p.evaluate(() => [...document.querySelectorAll("#list h3 a")].map(a => a.dataset.open || a.getAttribute("href")).join()) === with_ && with_.length > 20 && !d.errs.length && !await d.p.$("#offer a"), `${at} the list is the same when the answers file is missing`); await d.c.close();
  await p.click("#offer a"); await p.waitForTimeout(900); const id = (await hash()).match(/a=([a-d]-\d+)/)?.[1];
  say(id && await p.evaluate(i => { const e = document.getElementById("qa-" + i), r = e.getBoundingClientRect(); return e.open && r.top >= document.querySelector("header").getBoundingClientRect().bottom && r.top < innerHeight * .5 && document.activeElement === e.querySelector("summary") && e.querySelectorAll("blockquote").length > 0; }, id) && await side() <= 0, `${at} it opens at its own address (${id}), in view, with quotes`);
  // a quote opens the document at the quote
  const quote = await p.evaluate(i => { const a = document.querySelector(`#qa-${i} blockquote a`); a.click(); return a.dataset.quote; }, id); await p.waitForFunction(() => document.querySelector("#doc").open && document.querySelector("#doc mark.cur"), null, {timeout: 30000}).catch(() => {}); await p.waitForTimeout(400);
  const m = await p.evaluate(() => { const k = document.querySelector("#doc mark.cur"), r = k?.getBoundingClientRect(); return k && {t: k.textContent, ok: r.top >= 0 && r.top < innerHeight}; }), bare = t => (t || "").replace(/[^\p{L}\p{N}]/gu, "");
  say(m?.ok && bare(m.t) === bare(quote), `${at} a quote opens the document at the quote`);
  await p.goBack(); await p.waitForTimeout(700); say(!await p.evaluate(() => document.querySelector("#doc").open) && await p.evaluate(i => document.getElementById("qa-" + i).open, id), `${at} Back returns to the answer`);
  await p.goBack(); await p.waitForTimeout(1200); say(await p.inputValue("#q") === Q && await list() === with_, `${at} Back again returns to the search`);
  // an answer by its address, search among the questions, a copied link
  await p.goto("about:blank"); await p.goto(url + "#view=answers&a=" + id); await p.waitForFunction(i => document.getElementById("qa-" + i)?.open, id, {timeout: 30000}).catch(() => {}); await p.waitForTimeout(400);
  say(await p.evaluate(i => { const e = document.getElementById("qa-" + i); return e?.open && e.getBoundingClientRect().top < innerHeight * .5; }, id), `${at} a saved address opens the answer`);
  await p.click(`#qa-${id} [data-copyanswer]`); await p.waitForTimeout(200); say((await p.evaluate(() => navigator.clipboard.readText())).endsWith("#view=answers&a=" + id), `${at} its link can be copied`);
  const all = await p.evaluate(() => document.querySelectorAll(".qa").length); await p.fill("#qa-q", "פרוטוקול"); await p.waitForTimeout(500);
  const some = await p.evaluate(() => [...document.querySelectorAll(".qa summary")].map(x => x.textContent)); say(all >= 60 && some.length > 1 && some.length < 20 && /פרוטוקול/.test(some[0]), `${at} search among ${all} questions: ${some.length} on the protocol`);
  await p.click('#qa-for [data-qafor=staff]'); await p.waitForTimeout(300); say(await p.evaluate(() => { const b = document.querySelector("#qa-for [aria-pressed=true]"); return b.dataset.qafor === "staff" && +b.querySelector(".num").textContent === document.querySelectorAll(".qa").length; }), `${at} the filter shows as many as its number says`);
  await p.fill("#qa-q", "צוללת גרעינית"); await p.waitForTimeout(500); say(/אין שאלה מוכנה/.test(await p.textContent("#qa-count")), `${at} no prepared question: the page says so`);
  // the questionnaire
  const pick = async l => { for (const [i, j] of l.entries()) await p.check(`#checkup-form input[name=ck${i}][value="${j}"]`); await p.waitForTimeout(250); return p.evaluate(() => [document.querySelector("#checkup-result .ck")?.className, document.querySelectorAll("#checkup-result blockquote").length, document.querySelector("#checkup-result a.btn")?.host]); };
  await p.goto(url + "#view=commission"); await p.waitForTimeout(500); await p.click("[data-checkup]"); await p.waitForSelector("#checkup-form input", {timeout: 15000}); await p.waitForTimeout(500);
  say(await p.evaluate(() => { const r = document.querySelector("#checkup").getBoundingClientRect(); return r.top >= document.querySelector("header").getBoundingClientRect().bottom && r.top < innerHeight * .6; }), `${at} the questionnaire opens from the page about the office`);
  await p.check('#checkup-form input[name=ck0][value="0"]'); await p.waitForTimeout(200); say(/נשארו 4/.test(await p.textContent("#checkup-result")), `${at} no verdict before all is answered`);
  const ok = await pick([0, 0, 0, 0, 0]), maybe = await pick([0, 2, 0, 0, 0]), no = await pick([0, 1, 0, 0, 0]);
  say(ok[0] === "ck ok" && maybe[0] === "ck maybe" && no[0] === "ck no" && [ok, maybe, no].every(r => r[1] > 0 && r[2] === "www.gov.il"), `${at} questionnaire: fits, perhaps, does not fit, each with its quotes and the official form`);
  say(await side() <= 0 && !/ck\d|=0/.test(await hash()) && await p.evaluate(() => !JSON.stringify({...localStorage}).includes("ck")), `${at} the choices are not kept and not in the address`);
  await p.click("[data-ckreset]"); await p.waitForTimeout(200); say(await p.evaluate(() => !document.querySelector("#checkup-form input:checked") && !document.querySelector("#checkup-result").textContent.trim()), `${at} it can be started again`);
  say(!errs.length && !out.size, `${at} no script errors, no outside hosts ${errs.join("|")} ${[...out].join()}`); await c.close();
};
const research = async (w, h) => {
  const {c, p, errs, out} = await open(w, h), at = `${w} research`, hash = () => p.evaluate(() => decodeURIComponent(decodeURIComponent(location.hash))), side = () => p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  const csv = async sel => { const [d] = await Promise.all([p.waitForEvent("download"), p.click(sel)]); return (await import("node:fs")).readFileSync(await d.path(), "utf8"); };
  await p.waitForFunction(() => document.querySelectorAll("#f-src label").length > 0, null, {timeout: 30000}); await p.click(".nav [data-view=research]"); await p.waitForSelector("#rs-law", {timeout: 15000}); await p.waitForTimeout(300);
  // a page for every law: what is counted is what is listed
  await p.selectOption("#rs-law", {index: 1}); await p.waitForTimeout(150); const law = await p.inputValue("#rs-law");
  const sec = await p.evaluate(() => { const b = document.querySelector(".rs-secs button"); return [b.dataset.sec, +b.querySelector(".num").textContent.replace(/,/g, "")]; }); await p.click(".rs-secs button"); await p.waitForTimeout(150);
  const n = await p.evaluate(() => [+document.querySelector("[data-kind=''] .num").textContent.replace(/,/g, ""), document.querySelector(".rs-secs button").getAttribute("aria-pressed"), [...document.querySelectorAll(".rs-docs small")].every(x => /סעיפים|סעיף|תקנ|כלל/.test(x.textContent))]);
  say(sec[1] > 0 && n[0] === sec[1] && n[1] === "true" && n[2] && (await hash()).includes("sec=" + sec[0]) && await side() <= 0, `${at} ${law}: ${sec[1]} documents cite section ${sec[0]}, and the list has as many`);
  await p.click(".rs-docs a"); await p.waitForTimeout(500); say(await p.evaluate(() => document.querySelector("#doc").open), `${at} a document opens`);
  // comparison, from open documents
  await p.click("#doc-actions [data-compare]"); await p.waitForTimeout(200); const first = await p.evaluate(() => location.hash.match(/doc=([^&]+)/)[1]); await p.goBack(); await p.waitForTimeout(700);
  say((await p.evaluate(() => !document.querySelector("#doc").open)) && await p.inputValue("#rs-law") === law, `${at} Back returns to the page of the law`);
  await p.click(".rs-docs li:nth-child(2) a"); await p.waitForTimeout(500); await p.click("#doc-actions [data-compare]"); await p.click("#doc-actions [data-opencompare]"); await p.waitForSelector(".rs-cmp", {timeout: 8000}); await p.waitForTimeout(300);
  say(await p.evaluate(() => document.querySelectorAll(".rs-cmp thead a").length === 2 && document.querySelectorAll(".rs-cmp li.all").length > 0 && !document.querySelector("#doc").open) && (await hash()).includes(decodeURIComponent(first)), `${at} two documents side by side, with what they share`);
  await p.fill("#rs-add", "824/26"); await p.press("#rs-add", "Enter"); await p.waitForTimeout(200); say(await p.evaluate(() => document.querySelectorAll(".rs-cmp thead a").length === 3 && document.querySelector("#rs-add").disabled), `${at} a third by its number, and no fourth`);
  const c1 = await csv("[data-act=cmpcsv]"); say(c1.startsWith("\ufeff") && c1.split("\r\n").every(l => l.split('","').length === 4), `${at} the comparison is exported`);
  await p.click(".rs-cmp [data-out]"); await p.waitForTimeout(200); await p.fill("#rs-add", "פרוטוקול"); await p.press("#rs-add", "Enter"); await p.waitForTimeout(200); say(await p.evaluate(() => document.querySelectorAll(".rs-pick button").length > 1), `${at} several documents fit: the page asks which`);
  await p.fill("#rs-add", "צוללת"); await p.press("#rs-add", "Enter"); await p.waitForTimeout(200); say(/לא נמצא/.test(await p.textContent("#rs-msg")) && await side() <= 0, `${at} no such document: the page says so`);
  // the table: the file holds every row and every chosen column
  await p.click("#rs-t-table"); await p.selectOption("#rs-f-outcome", "מוצדקת"); await p.selectOption("#rs-y0", "2024"); await p.click("#rs-c-laws"); await p.waitForTimeout(200);
  const t = await p.evaluate(() => [+document.querySelector("#rs-count").textContent.match(/[\d,]+/)[0].replace(/,/g, ""), document.querySelectorAll(".rs-t th").length, [...document.querySelectorAll(".rs-t .c-outcome")].every(x => x.textContent === "מוצדקת")]), f = (await csv("[data-act=csv]")).split("\r\n");
  say(t[0] > 20 && f.length === t[0] + 1 && f.every(l => l.split('","').length === t[1] + 1) && t[2] && f[1].includes("#doc="), `${at} the table: ${t[0]} rows and ${t[1]} columns, and the file has them all`);
  const saved = await p.evaluate(() => location.href); await p.goto("about:blank"); await p.goto(saved); await p.waitForSelector("#rs-count", {timeout: 30000}); say(new RegExp("^" + t[0].toLocaleString("he-IL") + " ").test(await p.textContent("#rs-count")), `${at} its address opens the same table`);
  // the rows of the present search, in its order
  await p.click(".nav [data-view=search]"); await p.waitForTimeout(300); await p.click('.modes [data-mode=exact]'); await ask(p, "הקלטת דיון"); const ids = await p.evaluate(() => [...document.querySelectorAll("#list h3 a")].slice(0, 10).map(a => a.dataset.open).join());
  await p.click(".nav [data-view=research]"); await p.waitForSelector("#rs-t-table"); await p.waitForTimeout(300); if (await p.$("#rs-clear")) await p.click("#rs-clear"); await p.selectOption("#rs-from", "search"); await p.waitForTimeout(200);
  say(await p.evaluate(() => [...document.querySelectorAll(".rs-t .c-title a")].slice(0, 10).map(a => a.dataset.open).join()) === ids && ids.length > 20, `${at} the table takes the rows of the search, in its order`);
  // an address with nonsense, and a failed file
  await p.goto("about:blank"); await p.goto(url + "#view=research&r=" + encodeURIComponent("tool=<img src=x onerror=alert(1)>&law=\"><b>&ids=zz,<i>&n=-4&cols=q")); await p.waitForSelector("#rs-law", {timeout: 30000}); say(await p.evaluate(() => !document.querySelector("#research img,#research p b") && document.querySelectorAll(".rs-docs li").length === 15), `${at} an address with nonsense opens the plain page`);
  for (const x of ["tool=__proto__", "tool=constructor", "tool=table&cols=constructor,__proto__&sort=constructor"]) { await p.goto("about:blank"); await p.goto(url + "#view=research&r=" + encodeURIComponent(x)); await p.waitForSelector(x.includes("table") ? "#rs-count" : "#rs-law", {timeout: 30000}).catch(() => say(false, `${at} ${x}`)); }
  const d = await open(w, h, false, x => x.route("**/data/statutes.json*", r => r.abort())); await d.p.goto(url + "#view=research"); await d.p.waitForSelector("#research [role=alert]", {timeout: 30000}).catch(() => {}); const told = await d.p.$("#research [role=alert]"); await d.p.unroute("**/data/statutes.json*"); await d.p.click("#research [role=alert] button"); await d.p.waitForSelector("#rs-law", {timeout: 15000}).catch(() => {});
  say(told && await d.p.$("#rs-law") && !d.errs.length, `${at} the file did not load: the page says so, and a second try works`); await d.c.close();
  say(!errs.length && !out.size, `${at} no script errors, no outside hosts ${errs.join("|")} ${[...out].join()}`); await c.close();
};
// the full texts arrive while someone is on a result with the keyboard: the list is drawn again, and the place in it is kept
const place = async () => {
  let go; const gate = new Promise(ok => { go = ok; }), {c, p, errs} = await open(1280, 900, false, x => x.route("**/data/texts*.json*", async r => { await gate; await r.continue(); }));
  await p.waitForFunction(() => document.querySelectorAll("#list li").length > 3, null, {timeout: 30000}); await p.click(".modes [data-mode=exact]"); await p.fill("#q", "עיכוב"); await p.press("#q", "Enter"); await p.waitForFunction(() => document.querySelector("#turn .answer"), null, {timeout: 30000}); await p.waitForTimeout(500);
  const id = await p.evaluate(() => { const a = document.querySelector("#list h3 a"); a.focus(); window.__old = a; return a.dataset.open; }); await p.keyboard.press("Enter"); await p.waitForTimeout(400); const opened = await p.evaluate(() => document.querySelector("#doc").open);
  // the texts change the order, so the first result of before may leave the first page: "more" keeps it in the list
  go(); await p.waitForFunction(() => !/נטען/.test(document.querySelector("#notice").textContent) && !window.__old.isConnected, null, {timeout: 60000}); await p.waitForTimeout(600); const still = await p.evaluate(i => [...document.querySelectorAll("#list h3 a")].some(a => a.dataset.open === i), id);
  await p.keyboard.press("Escape"); await p.waitForTimeout(600); const at = () => p.evaluate(() => document.activeElement.closest("#list h3")?.querySelector("a").dataset.open);
  say(opened && still && await at() === id, `keyboard: the list was drawn again under an open document, and the focus returns to the same result (still listed: ${still})`);
  await p.evaluate(() => { const a = document.querySelectorAll("#list h3 a")[2]; a.focus(); window.__old = a; window.__id = a.dataset.open; document.querySelector("#opt-sort").dispatchEvent(new Event("change")); }); await p.waitForTimeout(800);
  say(await p.evaluate(() => !window.__old.isConnected) && await at() === await p.evaluate(() => window.__id) && !errs.length, "keyboard: the list was drawn again, and the focus stays on the same result"); await c.close();
};
// every other scene asks for less motion. This one does not: whatever has text must be visible once it has been scrolled into view
const moving = async (w, h) => {
  const c = await b.newContext({viewport: {width: w, height: h}, reducedMotion: "no-preference", locale: "he-IL", bypassCSP: true});
  const hidden = p => p.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight * .7) { scrollTo({top: y, behavior: "instant"}); await new Promise(ok => setTimeout(ok, 120)); } await new Promise(ok => setTimeout(ok, 1600));
    return [...document.querySelectorAll("main *")].filter(x => x.checkVisibility() && getComputedStyle(x).opacity < .05 && x.innerText?.trim() && !x.closest("[aria-hidden=true]")).map(x => `${x.tagName}.${x.className}: ${x.innerText.slice(0, 30)}`);
  });
  const p = await c.newPage(); await p.goto(url); await ask(p, "סמכות הנציב לברר תלונה על שופט שפרש מכהונתו בגין אירוע שקרה במהלך הכהונה"); await p.click(".tolist"); await p.waitForTimeout(2500);
  const seen = () => p.evaluate(() => { const li = [...document.querySelectorAll("#list li.item")]; return [li.length, li.filter(x => getComputedStyle(x).opacity > .95).length, li.filter(x => { const r = x.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; }).length]; });
  let s = await seen(); say(s[0] === 20 && s[1] === 20 && s[2] > 0, `${w} moving: the button shows the full list, ${s[1]} of ${s[0]} results visible`);
  const all = +(await p.textContent(".tolist")).match(/\d+/)[0]; while (await p.isVisible("#more")) { await p.click("#more"); await p.waitForTimeout(150); } await p.waitForTimeout(1500); s = await seen(); say(s[0] === all && s[1] === all, `${w} moving: "more" reaches all ${all}, ${s[1]} visible`);
  await p.close();
  await Promise.all(["", "#q=" + encodeURIComponent("הקלטת דיון") + "&mode=exact", "#view=insights", "#view=topics", "#view=answers", "#view=research", "#view=commission", "#view=about", "#view=quality"].map(async v => {
    const p = await c.newPage(); await p.goto(url + v); await p.waitForTimeout(2500); const x = await hidden(p); say(!x.length, `${w} moving ${v.slice(0, 18) || "home"}: nothing stays hidden ${x.length} ${x.slice(0, 3).join(" | ")}`); await p.close(); }));
  await c.close();
};
const views = async (w, h, dark) => {
  const c = await b.newContext({viewport: {width: w, height: h}, colorScheme: dark ? "dark" : "light", reducedMotion: "reduce", locale: "he-IL", bypassCSP: true});
  const todo = ["", "#q=" + encodeURIComponent("הקלטת דיון") + "&mode=exact", "#view=insights", "#view=insights&p=issues", "#view=insights&p=time", "#view=insights&p=heat", "#view=insights&p=flow", "#view=answers", "#view=answers&a=b-1", "!checkup", "#view=research", "#view=research&r=" + encodeURIComponent("tool=compare&ids=701-26,824-26,op-1-26"), "#view=research&r=" + encodeURIComponent("tool=table&cols=date,title,laws,summary,gov"), "accessibility.html", "!guide", "!drawer", "#view=topics", "#view=about", "#view=commission", "#view=quality", "#doc=622-20", "#q=" + encodeURIComponent("טלפון") + "&mode=exact&doc=622-20"];
  const next = async () => { for (let v; (v = todo.shift()) !== undefined;) {            // four pages at a time
    const p = await c.newPage(), errs = []; p.on("pageerror", e => errs.push(e.message)); await p.goto(url + v.replace(/^!.*/, "")); await p.waitForTimeout(2200); if (v === "!guide") await p.click("#syntax-btn"); if (v === "!drawer") await p.click("#open-filters"); if (v === "!checkup") { await p.click('.nav [data-view=answers]'); await p.waitForSelector("#checkup-form input"); for (const i of [0, 1, 2, 3, 4]) await p.check(`#checkup-form input[name=ck${i}][value="${i === 1 ? 1 : 0}"]`); } if (v[0] === "!") await p.waitForTimeout(700);
    const side = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), r = await new Axe({page: p}).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    say(!r.violations.length && !errs.length && side <= 0, `${w}${dark ? " dark" : ""} ${v.slice(0, 16) || "home"} side ${side} ${errs.join("|")} ${r.violations.map(x => `${x.id}(${x.nodes.length}): ${x.nodes.slice(0, 2).map(n => n.target.join(" ") + " " + (n.any[0]?.message || "").slice(0, 110)).join(" ; ")}`).join(" || ")}`); await p.close();
  } };
  await Promise.all([1, 2, 3, 4].map(next)); await c.close();
};
const keepWorkers = p => p.addInitScript(() => { const W = window.Worker; window.__w = []; window.Worker = class extends W { constructor(...a) { super(...a); window.__w.push(this); } }; });
await Promise.all(axe ? [views(1280, 860, false), views(375, 800, false), views(1280, 860, true)]
  : [reported(1280, 908), reported(375, 740), broken("model blocked", p => p.route("**/vendor/**", r => r.abort())), broken("model stops", keepWorkers, true), race(), slow(), place(), typed(1280, 900), typed(375, 740), answers(1280, 900), answers(375, 740), research(1280, 900), research(375, 740), moving(1366, 768), moving(375, 812)]).catch(e => { bad++; console.log("FAIL", e.message.slice(0, 600)); });
await b.close(); console.log(bad ? `${bad} problems` : "all passed"); process.exit(bad ? 1 : 0);
