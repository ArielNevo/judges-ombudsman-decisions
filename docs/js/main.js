/* שאלו את הנציבות · UI. Search runs in the browser: BM25 (engine.js) + a small local semantic model (semantic.js). */
import {Engine, tokenize, hlRegex, LETTER, reEsc, normalize} from "./engine.js?v=24";
import {Semantic, sentences} from "./semantic.js?v=24";
import {smartSearch, passage} from "./rank.js?v=24";
import {PERSPECTIVES, draw, JUST, TERM_COLORS} from "./charts.js?v=24";
import {renderOfficial} from "./official.js?v=24";
const REL = "v=24";   // bump on each release (also in index.html, semantic.js and the import URLs)

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[c]));
const PAGE = 20;
const PALETTE = ["#2b3cff", "#e0662b", "#1f9e74", "#c7398b", "#7b5cff", "#c99a06", "#1aa3b8", "#b5452f", "#5c8a1e", "#8e5b3e",
  "#d9578f", "#3b8bc2", "#7f7f2a", "#9b59b6", "#16a085", "#d35400", "#2c3e50"];
const color = t => PALETTE[t % PALETTE.length];
let EXAMPLES = ["שופט שצעק על בעל דין באולם", "עיכוב של חודשים במתן פסק דין", "מה עמדת הנציבות על הקלטת דיונים",
  "דיין שנפגש עם אחד הצדדים בלי השני", "חוות דעת על ייצוג בתביעות קטנות",
  "שופטת שלא הודיעה על היכרות עם עורך הדין", "פרוטוקול שלא תיעד את מה שנאמר בדיון", "לחץ להגיע לפשרה בתביעות קטנות",
  "הערות פוגעניות כלפי אישה בבית הדין", "החלטה שניתנה לפני שהצד השני הגיב"];
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

let MOVED = {}, D = [], TOPICS = [], STATS = null, G = null, TEXT = {}, byId = new Map(), idx = new Map(), ENG = null;
const SEM = new Semantic();
const state = {q: "", mode: "smart", f: {src: new Set(), court: new Set(), outcome: new Set(), issue: new Set(), topic: new Set(), law: new Set(), comm: new Set()},
  y1: null, y2: null, sort: "rel", shown: PAGE, view: "search", persp: "map"};
let last = {list: [], guided: [], quotes: [], hl: null, sem: new Map(), passages: new Map(), base: []};
const history = [];

/* ================= helpers ================= */
const outcomeClass = o => o === "מוצדקת" ? "o-ok" : o === "לא מוצדקת" ? "o-bad" : /בחלקה|הערה/.test(o) ? "o-part" : "o-neutral";
const fmtDate = s => s ? s.split("-").reverse().join(".") : "ללא תאריך";
const kb = n => n > 1e6 ? (n / 1048576).toFixed(1) + "MB" : Math.round(n / 1024) + "KB";
const shortLabel = l => (l || "").split(" – ")[0];
function highlight(text, re) {
  const src = String(text ?? "");
  if (!re) return esc(src);
  let out = "", lastI = 0;
  for (const m of src.matchAll(re)) { out += esc(src.slice(lastI, m.index)) + "<mark>" + esc(m[0]) + "</mark>"; lastI = m.index + m[0].length; }
  return out + esc(src.slice(lastI));
}
function toast(msg) { const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2200); }
async function copy(text, done) { try { await navigator.clipboard.writeText(text); toast(done); } catch { toast("ההעתקה לא הצליחה"); } }
function countUp(el, to, dur = 1400) {
  if (reduce) { el.textContent = to.toLocaleString("he-IL"); return; }
  const t0 = performance.now();
  const step = now => { const p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3); el.textContent = Math.round(to * e).toLocaleString("he-IL"); if (p < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}

/* ================= facets ================= */
const FACETS = {
  court: {el: "#f-court", get: d => [d.court || (d.source === "essence" || d.source === "authorized" ? "לא זוהה" : "לא רלוונטי")]},
  outcome: {el: "#f-outcome", get: d => [d.outcome || (d.source === "essence" || d.source === "authorized" ? "לא זוהה" : "לא רלוונטי (אינו החלטה בתלונה)")]},
  issue: {el: "#f-issue", get: d => d.issues},
  topic: {el: "#f-topic", get: d => d.topic == null ? [] : [String(d.topic)], label: v => shortLabel(TOPICS[+v]?.label) || v},
  law: {el: "#f-law", get: d => d.laws},
  comm: {el: "#f-comm", get: d => [d.commissioner || "—"]},
  src: {el: "#f-src", get: d => [d.src_label]},
};
const passFacets = (doc, except) => Object.entries(FACETS).every(([k, fc]) => k === except || !state.f[k].size || fc.get(doc).some(v => state.f[k].has(v)));
const passYears = doc => !((state.y1 && (!doc.year || doc.year < state.y1)) || (state.y2 && (!doc.year || doc.year > state.y2)));
const nFilters = () => Object.values(state.f).reduce((s, x) => s + x.size, 0) + (state.y1 || state.y2 ? 1 : 0);

function renderFacets(base) {
  for (const [k, fc] of Object.entries(FACETS)) {
    const counts = new Map(), all = new Map();
    for (const d of base) { const doc = D[d]; if (!passYears(doc) || !passFacets(doc, k)) continue; for (const v of fc.get(doc)) counts.set(v, (counts.get(v) || 0) + 1); }
    D.forEach(doc => fc.get(doc).forEach(v => all.set(v, (all.get(v) || 0) + 1)));
    const vals = [...all.keys()].sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0) || all.get(b) - all.get(a));
    $(fc.el).innerHTML = vals.map(v => {
      const n = counts.get(v) || 0, on = state.f[k].has(v);
      return `<label class="${n || on ? "" : "zero"}"><input type="checkbox" data-f="${k}" value="${esc(v)}" ${on ? "checked" : ""}><span>${esc(fc.label ? fc.label(v) : v)}</span><span class="n">${n}</span></label>`;
    }).join("");
  }
  const years = STATS.by_year.map(([y]) => y), y0 = Math.min(...years), y9 = Math.max(...years), cnt = {};
  for (const d of base) { const doc = D[d]; if (doc.year && passFacets(doc)) cnt[doc.year] = (cnt[doc.year] || 0) + 1; }
  const mx = Math.max(1, ...Object.values(cnt));
  let h = "";
  for (let y = y0; y <= y9; y++) {
    const n = cnt[y] || 0, inr = (!state.y1 || y >= state.y1) && (!state.y2 || y <= state.y2);
    h += `<button type="button" class="${inr ? "in" : ""}" data-y="${y}" aria-label="${y}: ${n} החלטות" title="${y}: ${n}" style="height:${Math.max(3, 70 * n / mx)}px"></button>`;
  }
  $("#year-hist").innerHTML = h;
  $("#hist-axis").innerHTML = `<span>${y0}</span><span>${Math.round((y0 + y9) / 2)}</span><span>${y9}</span>`;
  $("#fcount").hidden = !nFilters(); $("#fcount").textContent = nFilters();
}
function renderTerms() {
  const years = STATS.by_year.map(([y]) => y), y0 = Math.min(...years), y9 = Math.max(...years) + 1;
  const tc = TERM_COLORS, frac = s => (Math.min(Math.max(new Date(s || `${y0}-01-01`).getFullYear() + new Date(s || `${y0}-01-01`).getMonth() / 12, y0), y9) - y0) / (y9 - y0);
  $("#terms").innerHTML = STATS.terms.map((t, i) => `<i style="background:${tc[i]};width:${(frac(t.to || `${y9}-01-01`) - frac(t.from)) * 100}%"></i>`).join("");
  $("#terms-legend").innerHTML = STATS.terms.map((t, i) => `<span style="--c:${tc[i]}">${esc(t.name)}</span>`).join("");
}

/* ================= search ================= */
const exactSyntax = q => /["*#]|(^|\s)(-|=|NOT\s|OR\s)|\||כותרת:|title:|תקציר:/.test(q);
const opts = () => ({prefix: $("#opt-prefix").checked, suffix: $("#opt-suffix").checked, derive: $("#opt-derive").checked, substring: $("#opt-substring").checked,
  fuzzy: $("#opt-fuzzy").checked, syn: $("#opt-syn").checked, field: $("#opt-field").value});

let run = 0;                        // each search gets a number, and the late answer of an older one is dropped
async function search({keepPage = false, fromHistory = false} = {}) {
  const me = ++run;
  const q = $("#q").value.trim();
  state.q = q; state.sort = $("#opt-sort").value;
  if (!keepPage) state.shown = PAGE;
  const m = q.match(/^#(\S+)$/);
  if (m && byId.has(m[1])) { openDoc(m[1]); return; }
  if (q && !fromHistory && history[0] !== q) { history.unshift(q); history.splice(6); renderHistory(); }
  const exact = state.mode === "exact" || exactSyntax(q);
  if (q) ensureTexts();
  let notice = "", scores, hl, empty, semDocs = new Map(), passages = new Map(), exactHits = null, guided = [], quotes = [];
  if (!q) {
    ({scores, hl, empty} = ENG.run("", opts()));
  } else if (exact) {
    ({scores, hl, empty} = ENG.run(q, opts()));
    if (!scores.size && !$("#opt-fuzzy").checked) {
      const r2 = ENG.run(q, {...opts(), fuzzy: true});
      const sugg = r2.hl.tokens.size ? ENG.suggest(tokenize(q).find(w => !ENG.post.has(w)) || "") : null;
      if (r2.scores.size) { ({scores, hl} = r2); notice = `לא נמצאו התאמות מדויקות ל"${esc(q)}", ולכן מוצגות תוצאות עם סבילות לשגיאות הקלדה.` + (sugg ? ` האם התכוונתם ל<button class="link" data-suggest="${esc(sugg)}">${esc(sugg)}</button>?` : ""); }
    } else if (scores.size < 4 && texts.state === "ready") {
      // rare spelling: offer a much more common neighbour ("פרוטקול" -> "פרוטוקול")
      const df = w => [...(ENG.bases.get(w) || [])].reduce((n, t) => n + (ENG.post.get(t)?.size || 0), 0);
      // only for clear typos: the neighbour is far more common (פרוטקול 1 vs פרוטוקול 200), not merely a rare real word
      const fix = tokenize(q).map(w => { const s2 = ENG.suggest(w); return s2 && df(s2) >= 20 && df(s2) >= 25 * Math.max(1, df(w)) ? [w, s2] : null; }).filter(Boolean);
      if (fix.length) { const fixed = fix.reduce((acc, [a, b]) => acc.replace(a, b), q); notice = `נמצאו מעט תוצאות. האם התכוונתם ל<button class="link" data-suggest="${esc(fixed)}">${esc(fixed)}</button>?`; }
    }
    if (hl.subDocs) notice = (notice ? notice + " " : "") + `${hl.subDocs === 1 ? "מסמך אחד נוסף מכיל" : hl.subDocs + " מסמכים נוספים מכילים"} את "${esc(hl.subs.join('", "'))}" כחלק ממילה ארוכה יותר; ההופעות מסומנות.`;
  } else {
    if (SEM.state !== "ready" && SEM.state !== "failed") {
      // show word-based results now; re-rank by meaning as soon as the model is in
      notice = "מודל השפה נטען בדפדפן (פעם אחת, כ־33MB). בינתיים מוצגות תוצאות לפי מילים, והן יתעדכנו לפי משמעות בעוד רגע.";
      if (!search.pending) { search.pending = true; ensureModel().then(() => { search.pending = false; if (state.q === q) search({keepPage: true, fromHistory: true}); }); }
    }
    let r; const o = {...opts(), scope: nFilters() ? d => passYears(D[d]) && passFacets(D[d]) : null};
    try { r = await smartSearch(ENG, SEM.state === "ready" ? SEM : null, q, o); }
    catch (e) { console.warn("the language model stopped, searching by words", e); SEM.stop(); modelLine(); r = await smartSearch(ENG, null, q, o); }
    if (me !== run) return;
    ({scores, hl, exactHits, semDocs, passages, guided, quotes} = r); empty = false;
    if (SEM.state === "failed") notice = `מודל השפה לא פועל כרגע בדפדפן הזה, ולכן התוצאות הן לפי מילים בלבד. <button class="link" data-loadmodel="1">ניסיון נוסף</button>`;
  }
  if (q && TEXT_NOTE[texts.state]) notice = (notice ? notice + " " : "") + TEXT_NOTE[texts.state];
  const base = [...scores.keys()];
  let list = base.filter(d => passYears(D[d]) && passFacets(D[d]));
  const byDate = (a, b) => (D[b].date || "").localeCompare(D[a].date || "");
  if (state.sort === "new" || (state.sort === "rel" && empty)) list.sort(byDate);
  else if (state.sort === "old") list.sort((a, b) => -byDate(a, b));
  else list.sort((a, b) => scores.get(b) - scores.get(a) || byDate(a, b));
  last = {list, hl: empty ? null : hl, sem: semDocs, passages, guided, quotes, base, exact, q, exactHits, smart: !!q && !exact};
  renderFacets(base);
  $("#notice").innerHTML = notice ? `<div class="notice">${notice}</div>` : "";
  renderActive(); renderQuick();
  renderList();
  writeHash(); renderSaved();
  await renderTurn(me);
  if (state.view === "insights") drawPerspective();
  if (state.view === "research" && RS) RS.then(m => m.refresh(), () => {});
}

async function ensureModel() {
  const ms = $("#model-state"), bar = $(".bar-mini", ms);
  if (SEM.state === "ready") return;
  ms.className = "model-state loading"; $("span", ms).textContent = "טוען את מודל השפה המקומי…"; bar.hidden = false;
  await SEM.load(p => { $("i", bar).style.width = Math.round(p * 100) + "%"; });
  modelLine();
}
function modelLine() {
  const ms = $("#model-state");
  $(".bar-mini", ms).hidden = true;
  if (SEM.state === "ready") { ms.className = "model-state ready"; $("span", ms).textContent = "מודל השפה פעיל בדפדפן"; }
  else { ms.className = "model-state"; $("span", ms).textContent = "חיפוש מילולי (המודל לא נטען)"; }
}

/* ---- the "assistant" turn: extracted sentences with citations, the closest documents, and the way to all the others ---- */
/** how much of the question a sentence covers: rare words of the question count more */
function coverage() {
  const rows = (last.hl?.forms || []).map(f => { const all = [...f.forms, ...(f.syn || [])], n = all.reduce((s, [, k]) => s + k, 0); return {set: new Set(all.map(([t]) => t)), w: Math.log(1 + D.length / (1 + n))}; });
  const sum = rows.reduce((s, r) => s + r.w, 0) || 1;
  return t => { const ts = tokenize(t); return rows.reduce((s, r) => s + (ts.some(x => r.set.has(x)) ? r.w : 0), 0) / sum; };
}
function sentencesOf(d) {
  const doc = D[d], ps = last.passages.get(d);
  const out = ps ? ps.flatMap(p => sentences(passage(ENG, SEM, p))) : sentences(doc.summary || (TEXT[doc.id] || "").slice(0, 900));
  return doc.summary && !doc.summary.endsWith("…") ? out.concat(sentences(doc.summary)) : out;
}
async function pickSentences(me, top, re) {
  // documents a person chose for this question: the sentence that speaks to it, as long as the filters leave the document in the list
  const byHand = last.quotes.length ? top.filter(d => last.guided.includes(d)).map(d => ({d, s: sentences(TEXT[D[d].id] || "").find(s => last.quotes.some(r => r.test(s)))})).filter(c => c.s) : [];
  if (byHand.length) return byHand.slice(0, 3);
  const cov = coverage(), n = new Map();
  let uniq = [...new Map(top.flatMap((d, i) => sentencesOf(d).map(s => [s, {d, s, cov: cov(s) - .03 * i}]))).values()].sort((a, b) => b.cov - a.cov);
  // every document keeps its three best sentences by words, and the rest compete for the places left
  uniq.forEach(c => { const k = n.get(c.d) || 0; c.first = k < 3; n.set(c.d, k + 1); });
  uniq = uniq.sort((a, b) => b.first - a.first || b.cov - a.cov).slice(0, 48);
  const byWords = () => { uniq.forEach(c => { c.hit = re ? (c.s.match(re) || []).length : 0; c.score = c.cov + .02 * Math.min(3, c.hit); }); if (re) uniq = uniq.filter(c => c.hit); };
  if (last.smart && SEM.state === "ready") try {
    const qv = await SEM.one(last.q, "query: ");
    for (const c of uniq) {
      const v = await SEM.one(c.s, "passage: "); if (me !== run) return null;
      let s = 0; for (let j = 0; j < qv.length; j++) s += qv[j] * v[j]; c.score = s + .05 * c.cov - .003 * top.indexOf(c.d);
    }
  } catch (e) { console.warn("quotes by words", e); SEM.stop(); modelLine(); byWords(); }
  else byWords();
  uniq.sort((a, b) => b.score - a.score);
  const picks = [], used = new Map();
  for (const c of uniq) { const k = used.get(c.d) || 0; if (k >= 2 || (k >= 1 && picks.length < 2)) continue; picks.push(c); used.set(c.d, k + 1); if (picks.length === 3) break; }
  return picks;
}
const docsN = n => n === 1 ? "מסמך אחד" : n.toLocaleString("he-IL") + " מסמכים";
async function renderTurn(me) {
  const box = $("#turn");
  if (!state.q) { box.innerHTML = ""; return; }
  const {list, smart, q} = last, re = hlRegex(last.hl), top = list.slice(0, 8), n = list.length;
  // A search by meaning always brings its closest documents, so their number says nothing about how many answer the question. It is said as what it is.
  const head = !n ? "לא נמצאו מסמכים מתאימים. נסו לנסח אחרת, או לנקות את הסינון."
    : smart ? "אלה המסמכים הקרובים ביותר לשאלה" : n === 1 ? "נמצא מסמך אחד" : `נמצאו ${docsN(n)}`;
  const exactLine = smart && last.exactHits !== null && tokenize(q).length <= 3
    ? `<div class="exact-line">${last.exactHits ? `המילים עצמן, או מילים קרובות להן, מופיעות ב־<b>${docsN(last.exactHits)}</b>. <button class="link" data-exactonly="1">הצגת המסמכים האלה בלבד</button>` : "המילים עצמן לא מופיעות באף מסמך. התוצאות קרובות במשמעות."}</div>` : "";
  const near = n > 1 ? `<div class="near"><b>${smart ? "המסמכים הקרובים ביותר:" : "המסמכים הראשונים:"}</b><ol>${list.slice(0, 5).map(d => `<li><a href="#doc=${encodeURIComponent(D[d].id)}" data-open="${esc(D[d].id)}">${esc(D[d].title)}</a> <small>${esc([D[d].src_label, D[d].year].filter(Boolean).join(" · "))}${last.guided?.includes(d) ? " · נבחר ידנית לנושא הזה" : ""}</small></li>`).join("")}</ol></div>` : "";
  const all = n ? `<button type="button" class="btn tolist" data-tolist="1">${n === 1 ? "למסמך ברשימה" : `לרשימה המלאה: ${docsN(n)}${smart ? ", מהקרוב לרחוק" : ""}`} <span aria-hidden="true">↓</span></button>` : "";
  box.innerHTML = `<div class="turn"><div class="bubble-user"><div>${esc(q)}</div></div>
    <div class="answer"><div class="answer-head"><span class="orb" aria-hidden="true">✦</span><b>${head}</b>
      <span class="tag">${!smart ? "חיפוש מילים" : SEM.state === "ready" ? "חיפוש לפי משמעות + מילים" : "חיפוש מילים"}</span></div>${exactLine}
    <div id="picks">${n ? `<div class="typing" aria-hidden="true"><span></span><span></span><span></span></div>` : ""}</div>${near}${all}<div id="offer" class="offer"></div>${formsLine()}</div></div>`;
  offerAnswers(me).catch(e => console.warn(e));
  if (!n) return;
  const picks = await pickSentences(me, top, re); if (!picks || me !== run) return;
  $("#picks").innerHTML = picks.length ? `<p class="picks-head">${smart ? "המשפטים הקרובים ביותר לשאלה, מתוך המסמכים:" : "המילים במסמכים:"}</p>
    <div class="extract">${picks.map(c => `<p>"${highlight(c.s, re)}"<button class="cite" data-open="${esc(D[c.d].id)}" title="${esc(D[c.d].title)}" aria-label="פתיחת תוצאה ${list.indexOf(c.d) + 1}: ${esc(D[c.d].title)}">${list.indexOf(c.d) + 1}</button></p>`).join("")}</div>
    <div class="extract-note">המשפטים מועתקים כלשונם מתוך המסמכים, ואין כאן ניסוח של מודל שפה. ייתכן שאף אחד מהם אינו עונה ישירות על השאלה, ולכן כדאי לפתוח את המסמכים. המספר מפנה לתוצאה ברשימה.</div>` : "";
}

/* which word forms the morphological search matched, per query word */
function formsLine() {
  const all = (last.hl?.forms || []).filter(f => !f.term.endsWith("*") && f.term.length >= 3), fs = tokenize(state.q).length <= 6 ? all : [];
  const link = w => `<button type="button" class="form" data-q="${esc(w)}">${esc(w)}</button>`;
  // words the visitor did not type are always shown, also for a long question
  const syn = all.filter(f => f.syn?.length || f.only).map(f => `<div><b>"${esc(f.term)}"</b> · חיפשנו גם מילים קרובות: ${(f.syn?.length ? f.syn : f.forms).filter(([t]) => t !== f.term).slice(0, 8).map(([t]) => link(t)).join("")}</div>`).join("")
    + (last.hl?.related?.length ? `<div>במסמכים משתמשים בעניין הזה גם במילים: ${last.hl.related.map(link).join("")}</div>` : "");
  if (!fs.length && !syn) return "";
  const morphOn = $("#opt-prefix").checked || $("#opt-suffix").checked || $("#opt-derive").checked;
  const rows = fs.map(f => {
    const others = f.forms.filter(([t]) => t !== f.term && t !== "=" + f.term);
    const self = f.forms.find(([t]) => t === f.term);
    const show = others.slice(0, 14);
    const chip = ([t, n]) => `<button type="button" class="form" data-q="=${esc(t)}" title="חיפוש הצורה הזאת בלבד">${esc(t)}<small>${n}</small></button>`;
    if (f.eq) return `<div><b>"${esc(f.term)}"</b> כצורה אחת בלבד (${self ? self[1] : 0} מסמכים). <button type="button" class="link" data-q="${esc(f.term)}">חיפוש עם כל הצורות</button></div>`;
    if (!others.length) return `<div><b>"${esc(f.term)}"</b>${morphOn ? " מופיע במאגר רק בצורה הזאת" : ""}${self ? ` (${self[1] === 1 ? "מסמך אחד" : self[1] + " מסמכים"})` : ""}.</div>`;
    return `<div><b>"${esc(f.term)}"</b> · חיפשנו גם את הצורות: ${(self ? [self] : []).concat(show).map(chip).join("")}${others.length > show.length ? `<span class="muted"> ועוד ${others.length - show.length}</span>` : ""}</div>`;
  });
  return `<div class="forms-line" role="note"><span class="fl-ic" aria-hidden="true">אב</span><div>${rows.join("")}${syn}<div class="muted small">${morphOn ? "חיפוש מורפולוגי: תחיליות, נטיות ונגזרות. לחיצה על צורה מחפשת אותה בלבד." : "החיפוש המורפולוגי כבוי: נמצאה רק הצורה שנכתבה."}</div></div></div>`;
}

/** the list may be drawn again while someone is on a result with the keyboard: the focus goes back to the same document */
const focusResult = id => $$("#list h3 a").find(a => a.dataset.open === id)?.focus({preventScroll: true});
function renderList() {
  const held = document.activeElement?.closest("#list h3")?.querySelector("a")?.dataset.open;
  drawList();
  if (held) focusResult(held);
}
function drawList() {
  const {list} = last, re = hlRegex(last.hl);
  if (!list.length) { $("#list").innerHTML = `<li class="empty">אין תוצאות להצגה.</li>`; $("#more").hidden = true; return; }
  $("#list").innerHTML = list.slice(0, state.shown).map((d, i) => {
    const doc = D[d], full = doc.title + "\n" + doc.summary + "\n" + (TEXT[doc.id] || "");
    const occ = re ? (full.match(re) || []).length : 0;
    const semOnly = last.sem.has(d) && re && !occ;
    return `<li class="item" style="animation-delay:${Math.min(i, 10) * 45}ms">
      <div class="meta"><span class="num">${i + 1}</span><span class="src s-${doc.source}">${esc(doc.src_label)}</span>${doc.date ? `<span>${fmtDate(doc.date)}</span>` : ""}${doc.court ? `<span>${esc(doc.court)}</span>` : ""}
        ${doc.outcome ? `<span class="badge ${outcomeClass(doc.outcome)}">${esc(doc.outcome)}</span>` : ""}${semOnly ? `<span class="sem">התאמה במשמעות</span>` : ""}
        <span>${esc(doc.commissioner)}</span>${doc.case ? `<span class="num">${esc(doc.case)}</span>` : ""}${occ ? `<span class="occ">${occ === 1 ? "הופעה אחת" : occ + " הופעות"}</span>` : ""}</div>
      ${doc.crumb ? `<div class="crumb">${esc(doc.crumb)}${doc.source === "book" ? ` · עמ' ${doc.page}` : ""}</div>` : ""}
      <h3><a href="#doc=${encodeURIComponent(doc.id)}" data-open="${esc(doc.id)}">${highlight(doc.title, re)}</a></h3>
      <div class="snip">${snippet(doc, d, re)}</div>
      <div class="chips">${doc.issues.slice(0, 3).map(x => `<button class="chip" data-add="issue" data-v="${esc(x)}">${esc(x)}</button>`).join("")}
        ${doc.topic == null ? "" : `<button class="chip" data-add="topic" data-v="${doc.topic}">◈ ${esc(shortLabel(TOPICS[doc.topic]?.label))}</button>`}</div>
      <div class="row-actions">
        <a href="#doc=${encodeURIComponent(doc.id)}" data-open="${esc(doc.id)}">פתיחה</a>
        ${doc.file ? `<a href="${esc(doc.file)}" target="_blank" rel="noopener">${doc.source === "book" ? `בספר, עמ' ${doc.page}` : doc.source === "reports" ? `בדוח, עמ' ${doc.page}` : `${doc.ext.toUpperCase()} · ${kb(doc.size)}`}</a>` : `<span class="muted">פורסם ללא קובץ</span>`}
        ${doc.gov ? `<a href="${esc(doc.gov)}" target="_blank" rel="noopener">המקור ב־gov.il</a>` : ""}
        <button data-open="${esc(doc.id)}" data-similar="1">מסמכים דומים</button>
      </div></li>`;
  }).join("");
  $("#more").hidden = list.length <= state.shown;
}
function snippet(doc, d, re) {
  if (last.passages.has(d)) {
    const t = SEM.passageText(last.passages.get(d)[0], D, TEXT).replace(/\s+/g, " ");
    return highlight(t.length > 320 ? t.slice(0, 320) + "…" : t, re);
  }
  const body = TEXT[doc.id] || "";
  if (re && body) {
    const pos = [];
    for (const m of body.matchAll(re)) { if (!pos.length || m.index - pos[pos.length - 1] > 240) pos.push(m.index); if (pos.length === 2) break; }
    if (pos.length) return pos.map(p => {
      const a = Math.max(0, body.lastIndexOf(" ", Math.max(0, p - 120))), b = body.indexOf(" ", Math.min(body.length, p + 160));
      return highlight(body.slice(a, b < 0 ? body.length : b).replace(/\s+/g, " ").trim(), re);
    }).join(' <span class="gap">…</span> ');
  }
  const s = doc.summary || body.slice(0, 300);
  return highlight(s.length > 320 ? s.slice(0, 320) + "…" : s, re);
}
function renderActive() {
  const chips = [];
  for (const [k, set] of Object.entries(state.f)) for (const v of set) chips.push(`<button data-rm="${k}" data-v="${esc(v)}">✕ ${esc(FACETS[k].label ? FACETS[k].label(v) : v)}</button>`);
  if (state.y1 || state.y2) chips.push(`<button data-rm="years">✕ ${state.y1 || "…"}–${state.y2 || "…"}</button>`);
  $("#active").innerHTML = chips.join("");
}
/* one tap for one kind of document. In a smart search the list is of the closest documents, so a number here would say little: numbers appear only when words are counted. */
const KINDS = {"תמצית החלטה": "תמציות", "החלטה מלאה שהותרה לפרסום": "החלטות מלאות", "חוות דעת": "חוות דעת", "עמדת נציב": "עמדות נציב", "ריכוז החלטות וחוות דעת": "ספר ריכוז ההחלטות", "דוח שנתי": "דוחות שנתיים"};
function renderQuick() {
  const on = state.f.src, n = {}; let all = 0;
  if (!last.smart) for (const d of last.base) { const doc = D[d]; if (passYears(doc) && passFacets(doc, "src")) { n[doc.src_label] = (n[doc.src_label] || 0) + 1; all++; } }
  const chip = (v, t, k) => `<button type="button" data-quick="${esc(v)}" aria-pressed="${v ? on.size === 1 && on.has(v) : !on.size}">${esc(t)}${last.smart ? "" : `<span class="num">${(k || 0).toLocaleString("he-IL")}</span>`}</button>`;
  $("#quick").innerHTML = chip("", "כל הסוגים", all) + Object.entries(KINDS).map(([v, t]) => chip(v, t, n[v])).join("");
}
/* Searches the visitor chose to keep: in this browser only, and only after a press on the button */
const KEEP = "judges-saved-searches";
const savedList = () => { try { const x = JSON.parse(localStorage.getItem(KEEP)); return Array.isArray(x) ? x.filter(s => typeof s?.h === "string" && typeof s?.t === "string") : []; } catch { return []; } };
const store = l => { try { localStorage.setItem(KEEP, JSON.stringify(l.slice(0, 30))); return true; } catch { return false; } };
const searchName = () => [state.q, ...Object.entries(state.f).flatMap(([k, s]) => [...s].map(v => k === "src" ? KINDS[v] || v : FACETS[k].label ? FACETS[k].label(v) : v)), state.y1 || state.y2 ? `${state.y1 || "…"}–${state.y2 || "…"}` : ""].filter(Boolean).join(" · ");
function renderSaved() {
  const l = savedList(), b = $("#save-search"), h = hashFor(""), on = l.some(s => s.h === h);
  b.hidden = !state.q && !nFilters(); b.setAttribute("aria-pressed", on);
  b.innerHTML = `<span aria-hidden="true">${on ? "★" : "☆"}</span> <span>${on ? "החיפוש שמור" : "שמירת החיפוש"}</span>`;
  $("#saved").hidden = !l.length;
  $("#saved").innerHTML = l.length ? `<span>חיפושים שמורים במכשיר הזה:</span>` + l.map((s, i) => `<span class="one"><button type="button" data-saved="${i}">${esc(s.t)}</button><button type="button" data-unsave="${i}" aria-label="מחיקת החיפוש השמור: ${esc(s.t)}">✕</button></span>`).join("") : "";
}
function toggleSaved() {
  const l = savedList(), h = hashFor(""), i = l.findIndex(s => s.h === h);
  if (i >= 0) l.splice(i, 1); else l.unshift({h, t: searchName()});
  toast(!store(l) ? "הדפדפן לא מאפשר לשמור" : i >= 0 ? "החיפוש הוסר מהרשימה" : "החיפוש נשמר במכשיר הזה"); renderSaved();
}
function renderHistory() {
  $("#history").hidden = history.length < 2;
  $("#history").innerHTML = `<span>שאלות קודמות:</span>` + history.slice(1).map(h => `<button data-hist="${esc(h)}">${esc(h)}</button>`).join("");
}

/* ================= document ================= */
function openDoc(id, push = true, focusSimilar = false) {
  id = MOVED[id] || id;                       // a report chapter that was joined to another one
  const doc = byId.get(id); if (!doc) return;
  const re = hlRegex(last.hl);
  $("#doc-title").innerHTML = highlight(doc.title, re);
  $("#doc-meta").innerHTML = `<span class="src s-${doc.source}">${esc(doc.src_label)}</span>${doc.date ? `<span>${fmtDate(doc.date)}</span>` : ""}${doc.court ? `<span>${esc(doc.court)}</span>` : ""}${doc.outcome ? `<span class="badge ${outcomeClass(doc.outcome)}">${esc(doc.outcome)}</span>` : ""}
    <span>${esc(doc.commissioner)}</span>${doc.case && doc.source !== "reports" ? `<span class="num">${({book: "פרק", opinions: "חוות דעת", commissioner: "עמדה"})[doc.source] || "תיק"} ${esc(doc.case)}</span>` : ""}${doc.source === "book" ? `<span>עמ' ${doc.page} בספר</span>` : doc.source === "reports" ? "" : `<span class="num muted">gov.il: ${esc(doc.id.replace(/^(auth|op|pos)-/, ""))}</span>`}${doc.pages ? `<span>${doc.pages} עמ'</span>` : ""}${doc.crumb ? `<span class="crumb">${esc(doc.crumb)}</span>` : ""}`;
  $("#doc-actions").innerHTML = (doc.file ? `<a href="${esc(doc.file)}" target="_blank" rel="noopener">פתיחת ${doc.ext.toUpperCase()}</a><a href="${esc(doc.file)}" download>הורדה</a>` : "")
    + (doc.gov ? `<a href="${esc(doc.gov)}" target="_blank" rel="noopener">המקור ב־gov.il</a>` : "")
    + `<button type="button" data-cite="${esc(doc.id)}">העתקת ציטוט</button><button type="button" data-copy="${esc(doc.id)}">העתקת קישור</button>`
    + (cmp.includes(doc.id) ? OPEN_CMP : `<button type="button" data-compare="${esc(doc.id)}">הוספה להשוואה</button>`);
  $("#doc-summary").innerHTML = doc.summary ? `<b>${doc.sk === "פתיחה" ? "פסקת הפתיחה" : "תקציר"}</b>${highlight(doc.summary, re)}` : "";
  const txt = texts.state === "ready" ? TEXT[doc.id] || "" : TEXT[doc.id];
  if (txt === undefined) ensureTexts();
  $("#doc-text").innerHTML = txt === undefined ? `<p class="muted">הטקסט המלא נטען…</p>` : txt
    ? `<div class="warn">הטקסט חולץ אוטומטית מהקובץ. במסמכים ישנים ספרות עלולות להשתבש בגלל הגופן בקובץ המקורי; הנוסח המחייב הוא המסמך המקורי.</div>${highlight(txt, re)}`
    : `<p class="muted">ההחלטה פורסמה באתר gov.il ללא קובץ מצורף.</p>`;
  $("#doc-pdf").innerHTML = doc.file && doc.ext === "pdf" ? `<iframe title="${esc(doc.title)}" data-src="${esc(doc.file)}"></iframe>` : doc.file ? `<p>קובץ Word: <a href="${esc(doc.file)}" download>הורדה</a></p>` : `<p class="muted">אין קובץ.</p>`;
  setDocTab("text");
  const tg = (label, k, vals, fmt) => vals.length ? `<div class="taggroup"><b>${label}</b><div class="chips">${vals.map(v => `<button class="chip" data-add="${k}" data-v="${esc(v)}">${esc(fmt ? fmt(v) : v)}</button>`).join("")}</div></div>` : "";
  $("#doc-tags").innerHTML = tg("נושא", "topic", doc.topic == null ? [] : [String(doc.topic)], v => shortLabel(TOPICS[+v]?.label)) + tg("סוגיות", "issue", doc.issues) + tg("חקיקה", "law", doc.laws)
    + (doc.kw.length ? `<div class="taggroup"><b>ביטויים מאפיינים</b><div class="chips">${doc.kw.map(k => `<button class="chip" data-q="${esc(k)}">${esc(k)}</button>`).join("")}</div></div>` : "");
  const LAB = ["קשורה", "דומה", "דומה מאוד"];
  $("#doc-similar").innerHTML = doc.similar.map(([o, l]) => { const od = byId.get(o); return od ? `<li><span><a href="#doc=${encodeURIComponent(o)}" data-open="${esc(o)}">${esc(od.title)}</a> <span class="simlab l${l}">${LAB[l]}</span><br><span class="muted small">${esc(od.src_label)}${od.date ? " · " + fmtDate(od.date) : od.year ? " · " + od.year : ""}${od.outcome ? " · " + esc(od.outcome) : ""}</span></span></li>` : ""; }).join("");
  $("#doc-prov").innerHTML = `<b>מקור השדות:</b> נציב: ${esc({signature: "חתימה במסמך", "term dates": "לפי תקופת הכהונה", letterhead: "נייר המכתבים של הלשכה"}[doc.comm_src] || doc.comm_src || "לא רלוונטי")}; תוצאה: ${esc({rule: "זיהוי אוטומטי", "manual review": "קריאה פרטנית של מודל שפה", "rule:title": "זיהוי מהכותרת", "no file": "אין קובץ", "not a complaint decision": "לא רלוונטי: אינו הכרעה בתלונה"}[doc.out_src] || doc.out_src)}.`
    + (doc.publisher ? ` התמצית פורסמה על נייר המכתבים של לשכת הנציב ${esc(doc.publisher)}.` : "") + (doc.aliases?.length ? ` פורסמה פעמיים ב־gov.il (גם כ־${esc(doc.aliases.join(", "))}).` : "");
  const dlg = $("#doc"), inside = dlg.open;
  if (!inside) dlg.showModal();
  $(".doc-main").scrollTop = 0;
  $("#find-in").value = "";
  docCur = {doc, marks: [], i: 0, waiting: txt === undefined};
  collectMarks(!focusSimilar);
  if (focusSimilar) setTimeout(() => $("#doc-similar").scrollIntoView({block: "nearest", behavior: "smooth"}), 120);
  if (push) pushDoc(id, inside);
}
/* ---- find inside the open document ---- */
let docCur = {doc: null, marks: [], i: 0};
function collectMarks(scroll = true) {
  docCur.marks = $$("#doc-text mark"); docCur.i = 0;
  showFind(scroll);
}
function showFind(scroll = true) {
  const n = docCur.marks.length;
  $("#find-count").textContent = n ? `${docCur.i + 1} / ${n}` : ($("#find-in").value ? "אין הופעות" : "");
  docCur.marks.forEach((m, j) => m.classList.toggle("cur", j === docCur.i));
  if (n && scroll) setTimeout(() => docCur.marks[docCur.i].scrollIntoView({block: "center", behavior: reduce ? "auto" : "smooth"}), 60);
}
function findInDoc(q, at) {
  const doc = docCur.doc; if (!doc) return;
  const txt = TEXT[doc.id] || "";
  const re = at || q ? at || new RegExp(reEsc(normalize(q).replace(/["']/g, "")), "giu") : hlRegex(last.hl);
  $("#doc-text").innerHTML = `<div class="warn">הטקסט חולץ אוטומטית מהקובץ. במסמכים ישנים ספרות עלולות להשתבש בגלל הגופן בקובץ המקורי; הנוסח המחייב הוא המסמך המקורי.</div>${highlight(txt, re)}`;
  setDocTab("text"); collectMarks();
}
function setDocTab(t) {
  $$(".doc-tabs button").forEach(b => { b.classList.toggle("on", b.dataset.dt === t); b.setAttribute("aria-selected", b.dataset.dt === t); });
  $("#doc-text").hidden = t !== "text"; $("#doc-pdf").hidden = t !== "pdf";
  const fr = $("#doc-pdf iframe"); if (t === "pdf" && fr && !fr.src) fr.src = fr.dataset.src;
}
let byCode = false;                  // the page closed the document itself, on its way to somewhere else
const dropFrame = () => { const f = $("#doc-pdf iframe"); if (f) f.removeAttribute("src"); };
function closeDoc() { const d = $("#doc"); if (d.open) { byCode = true; d.close(); } dropFrame(); }
function citation(doc) {
  const kind = doc.source === "book" ? "ריכוז החלטות וחוות דעת, פרק" : doc.source === "reports" ? (doc.case || "דוח שנתי") : doc.src_label + (doc.case ? " מס'" : "");
  const no = doc.case && doc.source !== "reports" ? " " + doc.case : "", when = doc.date ? fmtDate(doc.date) : doc.page ? "עמ' " + doc.page : "";
  return `נציבות תלונות הציבור על שופטים, ${kind}${no}, "${doc.title}"${when ? ` (${when})` : ""}. ${doc.gov || location.origin + location.pathname + "#doc=" + doc.id}`;
}

/* ================= prepared answers ================= */
/* Loaded only when needed. They are offered under the search results and never change them. */
let ANS = null, ansWait = null;
const picked = [];                   // the questionnaire: what was chosen, in the page only
async function ensureAnswers() {
  if (ANS) return ANS;
  return ansWait ??= (async () => {
    try {
      const [{Answers}, file] = await Promise.all([import("./answers.js?" + REL), data("answers")]);
      ANS = new Answers(file);
      fetch(`data/answers.i8?${REL}`).then(r => r.ok ? r.arrayBuffer() : null).then(b => { if (b) ANS.setVectors(b); }).catch(() => {});
      return ANS;
    } catch (e) { console.warn("the prepared answers did not load", e); ansWait = null; return null; }
  })();
}
async function offerAnswers(me) {
  const q = last.q, exact = last.exact && exactSyntax(q), A = !q || exact ? null : await ensureAnswers(); if (!A || me !== run) return;
  let qv = null; if (last.smart && SEM.state === "ready") try { qv = await SEM.one(q, "query: "); } catch { /* by words */ }
  const box = $("#offer"); if (me !== run || !box) return;
  const l = A.offer(q, qv);
  box.innerHTML = l.length ? `<b>שאלות עם תשובה מוכנה, בנושא קרוב:</b><ul>${l.map(a => `<li><a href="#view=answers&amp;a=${esc(a.id)}" data-answer="${esc(a.id)}">${esc(a.q)}</a></li>`).join("")}</ul><small>התשובות נכתבו מראש בסיוע מודל שפה, עם ציטוטים, ולא אושרו בידי הנציבות.</small>` : "";
}
const cited = c => { const d = byId.get(c.u); return d ? `<blockquote>"${esc(c.q)}"<a href="#doc=${encodeURIComponent(d.id)}" data-open="${esc(d.id)}" data-quote="${esc(c.q)}">${esc([d.src_label, d.source === "reports" ? d.crumb?.split(" · ")[0].replace(/^דין וחשבון שנתי /, "") : d.year].filter(Boolean).join(" "))}: ${esc(d.source === "reports" ? d.title.split(" · ")[0] : d.title)}</a></blockquote>` : ""; };
const answerBody = a => `<p class="qa-short">${esc(a.short)}</p><ul class="qa-steps">${a.answer.map(x => `<li><p>${esc(x.t)}</p>${x.c.map(cited).join("")}</li>`).join("")}</ul>
  ${a.caveat.length ? `<div class="qa-caveat"><b>כדאי לדעת</b>${a.caveat.map(x => `<p>${esc(x.t)}</p>${x.c.map(cited).join("")}`).join("")}</div>` : ""}
  ${a.see.length ? `<p class="qa-see"><b>לקריאה נוספת:</b> ${a.see.map(u => byId.get(u)).filter(Boolean).map(d => `<a href="#doc=${encodeURIComponent(d.id)}" data-open="${esc(d.id)}">${esc(d.title)}</a>`).join(" · ")}</p>` : ""}
  <div class="row-actions"><button type="button" data-ask="${esc(a.q)}">חיפוש השאלה במאגר</button><button type="button" data-copyanswer="${esc(a.id)}">העתקת קישור לתשובה</button></div>`;
async function renderAnswers() {
  const A = await ensureAnswers(), box = $("#qa-list");
  if (!A) { box.innerHTML = `<div class="notice">התשובות לא נטענו. <button type="button" class="link" data-view="answers">ניסיון נוסף</button></div>`; return; }
  const q = $("#qa-q").value.trim(), who = state.qaFor || "", found = q ? A.find(q) : A.qa, l = found.filter(a => !who || a.for === who);
  const n = k => found.filter(a => !k || a.for === k).length;
  $("#qa-for").innerHTML = [["", "כל השאלות"], ["public", "למי ששוקל להגיש תלונה"], ["staff", "כללים להתנהגות שופטים ולעבודת הנציבות"]].map(([k, t]) => `<button type="button" data-qafor="${k}" aria-pressed="${who === k}">${t} <span class="num">${n(k)}</span></button>`).join("");
  $("#qa-count").textContent = l.length ? (q ? `${l.length === 1 ? "שאלה אחת" : l.length + " שאלות"} לחיפוש "${q}"` : "") : "אין שאלה מוכנה בנושא הזה. אפשר לחפש אותו במסמכים, בלשונית החיפוש.";
  const item = a => `<details class="qa" id="qa-${esc(a.id)}" data-qa="${esc(a.id)}"${a.id === state.answer ? " open" : ""}><summary>${esc(a.q)}</summary><div>${a.id === state.answer ? answerBody(a) : ""}</div></details>`;
  box.innerHTML = q ? l.map(item).join("") : A.groups.map(([g, t]) => { const x = l.filter(a => a.g === g); return x.length ? `<h3>${esc(t)}</h3>${x.map(item).join("")}` : ""; }).join("");
  if (!$("#checkup-form").childElementCount) renderCheckup();
}
/** an answer has an address of its own */
async function openAnswer(id) {
  state.answer = id; state.qaFor = ""; $("#qa-q").value = "";
  if (state.view !== "answers") { closeDoc(); setView("answers"); } else writeHash();
  await renderAnswers(); showAnswer();
}
const measureBar = () => document.documentElement.style.setProperty("--bar", Math.round($("header").getBoundingClientRect().height) + "px");
measureBar(); addEventListener("resize", measureBar); document.fonts?.ready.then(measureBar);
function showAnswer() { const el = document.getElementById("qa-" + state.answer); if (el) setTimeout(() => { el.scrollIntoView({block: "start", behavior: "auto"}); $("summary", el).focus({preventScroll: true}); }, 80); }
/** the document of a quote, at the quote */
async function openQuote(id, quote) {
  openDoc(id); const {quoteRe} = await import("./answers.js?" + REL); await ensureTexts();
  if (!$("#doc").open || docCur.doc.id !== (MOVED[id] || id)) return;
  if (docCur.waiting) openDoc(id, false);
  const re = new RegExp(`(${quoteRe(quote).source})`, "giu");
  if (re.test(TEXT[docCur.doc.id] || "")) { re.lastIndex = 0; findInDoc("", re); }
}
function renderCheckup() {
  $("#checkup-form").innerHTML = ANS.check.map((s, i) => `<fieldset><legend>${i + 1}. ${esc(s.q)}</legend>${s.o.map((o, j) => `<label><input type="radio" name="ck${i}" value="${j}"${picked[i] === j ? " checked" : ""}> <span>${esc(o.t)}</span></label>`).join("")}</fieldset>`).join("");
}
async function checkupResult() {
  const {verdict} = await import("./answers.js?" + REL), S = ANS.check, sel = S.map((s, i) => s.o[picked[i]]), left = sel.filter(x => !x).length, box = $("#checkup-result");
  if (left) { box.innerHTML = `<p class="muted small">${left === 1 ? "נשארה שאלה אחת" : `נשארו ${left} שאלות`}</p>`; return; }
  const v = verdict(sel), show = sel.filter(o => o.v !== "ok"), rows = show.length ? show : sel;
  box.innerHTML = `<div class="ck ${v.k}"><h4>${v.t}</h4><ul>${rows.map(o => `<li><p>${esc(o.why)}</p>${cited(o.c)}</li>`).join("")}</ul>
    <p>זו הכוונה כללית לפי נוסח החוק כפי שהודפס בדוח לשנת 2022, והיא לא מחליפה את שיקול הדעת של הנציבות: רק היא מחליטה אם לברר תלונה, ואם התלונה מוצדקת.</p>
    <p><a class="btn" href="https://www.gov.il/he/service/complaint_against_judge" target="_blank" rel="noopener">לדף השירות הרשמי ב־gov.il ←</a> <button type="button" class="link" data-ckreset="1">התחלה מחדש</button></p></div>`;
}

/* ================= views ================= */
function setView(v, push = true) {
  state.view = v;
  $$(".nav button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  const show = () => {
    $$(".view").forEach(s => s.hidden = s.id !== "view-" + v);
    if (v === "insights") { drawPerspective(); if (!$("#official").childElementCount) renderOfficial($("#official"), REL).catch(e => console.error(e)); }
    if (v === "quality") renderQuality();
    if (v === "answers") renderAnswers().then(() => { if (state.answer) showAnswer(); });
    if (v === "research") renderResearch();
    if (v === "about") playLogo();
    observeReveal();
    window.scrollTo({top: 0, behavior: reduce ? "auto" : "smooth"});
  };
  if (document.startViewTransition && !reduce && !document.hidden) {
    const t = document.startViewTransition(show);
    [t.ready, t.finished, t.updateCallbackDone].forEach(p => p.catch(() => {}));
  } else show();
  if (push) writeHash();
}

async function drawPerspective() {
  if (!G) G = await fetch("data/graph.json?" + REL).then(r => r.json());
  $("#persp").innerHTML = PERSPECTIVES.map(p => `<button role="tab" aria-selected="${p.id === state.persp}" class="${p.id === state.persp ? "on" : ""}" data-persp="${p.id}">${p.name}<small>${p.sub}</small></button>`).join("");
  const filtered = state.q || nFilters();
  const ctx = {D, TOPICS, G, STATS, color, hits: filtered ? new Set(last.list.map(d => D[d].id)) : null,
    open: id => openDoc(id), filter: (k, v) => { state.f[k] = new Set([v]); setView("search", false); search(); },
    filter2: o => { for (const [k, v] of Object.entries(o)) state.f[k] = new Set([v]); setView("search", false); search(); },
    tools: list => { $("#viz-tools").innerHTML = list.map(([t, l], i) => `<button type="button" data-tool="${i}" aria-label="${l}">${t}</button>`).join(""); $$("#viz-tools button").forEach((b, i) => b.onclick = list[i][2]); },
    relegend: () => drawPerspective()};
  $("#viz-tools").innerHTML = "";
  const res = draw(state.persp, ctx, $("#viz-holder"), $("#tip"));
  $("#viz-insight").innerHTML = `<h4>תובנה${filtered ? " · לפי החיפוש הנוכחי" : ""}</h4>${res.insight}`;
  $("#viz-legend").innerHTML = res.legend;
  $$("#viz-legend [data-focus]").forEach(b => b.onclick = () => { const f = res.onLegend(b.dataset.focus); $$("#viz-legend [data-focus]").forEach(x => x.classList.toggle("on", String(f) === x.dataset.focus)); });
  $$("#viz-legend [data-outcome]").forEach(b => b.onclick = () => ctx.filter("outcome", b.dataset.outcome));
}

function renderTopics() {
  $("#topics").innerHTML = TOPICS.map((t, i) => {
    const total = t.outcomes.reduce((s, [, n]) => s + n, 0) || 1;
    const bar = t.outcomes.map(([o, n], j) => `<span title="${esc(o)}: ${n}" style="width:${100 * n / total}%;background:${o === "מוצדקת" ? "var(--ok)" : o === "לא מוצדקת" ? "var(--bad)" : /בחלקה|הערה/.test(o) ? "var(--part)" : "var(--neutral)"};animation-delay:${j * 80}ms"></span>`).join("");
    return `<article class="card reveal" style="--c:${color(t.id)};transition-delay:${(i % 3) * 80}ms">
      <h3>${esc(shortLabel(t.label))}</h3>
      ${t.blurb ? `<p class="blurb">${esc(t.blurb)}</p>` : ""}
      <div class="meta"><span class="num">${t.size} החלטות</span>${t.years ? `<span class="num">${t.years[0]}–${t.years[1]}</span>` : ""}<span>${esc(t.courts.slice(0, 3).map(([c, n]) => `${c} ${n}`).join(" · "))}</span></div>
      <div class="obar" aria-label="התפלגות תוצאות">${bar}</div>
      <ol>${t.representative.slice(0, 3).map(id => { const d = byId.get(id); return d ? `<li><a href="#doc=${encodeURIComponent(id)}" data-open="${esc(id)}">${esc(d.title)}</a></li>` : ""; }).join("")}</ol>
      <button class="btn" data-topic="${t.id}">כל ${t.size} המסמכים ←</button>
    </article>`;
  }).join("");
}

/* inline the animated SVG logo each time About opens, so its animation plays from the start */
let logoSvg = null;
async function playLogo() {
  const box = $("#an-logo"); if (!box) return;
  logoSvg ??= await fetch("media/ariel-nevo-logo.svg?" + REL).then(r => r.text()).catch(() => null);
  if (logoSvg) box.innerHTML = logoSvg;
}

let Q = null;
async function renderQuality() {
  if (!Q) Q = await fetch("data/quality.json?" + REL).then(r => r.json());
  const names = {"gov.il": "gov.il", "טקסט ההחלטה": "מתוך ההחלטה", "letterhead": "ראש המסמך", "gov.il id": "מזהה gov.il", signature: "חתימה", "term dates": "תקופת כהונה",
    "docket line": "שורת \"מספרנו\"", "manual review": "קריאה פרטנית של מודל שפה", "title/summary": "כותרת/תקציר", title: "כותרת", rule: "כללים", "rule:title": "כותרת", "no file": "ללא קובץ",
    "תקציר": "תקציר", "פתיחה": "פסקת פתיחה", "חסר": "חסר", "לא זוהה": "לא זוהה"};
  const cols = ["#1f8a5b", "#2b3cff", "#c5773f", "#7b5cff", "#f2a65a", "#9097ab"];
  const rows = Q.fields.map(f => {
    const ent = Object.entries(f.cov).sort((a, b) => b[1] - a[1]), tot = ent.reduce((s, [, n]) => s + n, 0);
    return `<tr><th scope="row">${esc(f.field)}</th><td>${esc(f.how)}</td><td><div class="covbar">${ent.map(([k, n], i) => `<i title="${esc(names[k] || k)}: ${n}" style="width:${100 * n / tot}%;background:${/חסר|לא זוהה/.test(k) ? "#d8d3c7" : cols[i]}"></i>`).join("")}</div>
      <span class="small">${ent.map(([k, n]) => `${esc(names[k] || k)} ${n}`).join(" · ")}</span></td></tr>`;
  }).join("");
  $("#quality").innerHTML = `
    <div class="pillars"><div><b class="num">${Q.unique}</b><span>מסמכים במאגר, מחמישה מקורות</span></div><div><b class="num">${Q.records_on_gov_il}</b><span>רשומות תמצית ב־gov.il, שהן ${Q.unique_essences} תמציות ייחודיות</span></div>
      <div><b class="num">${Q.with_file}</b><span>תמציות עם קובץ מקור (5 פורסמו בלי קובץ)</span></div><div><b class="num">${Q.publisher_mismatch}</b><span>פורסמו על נייר המכתבים של נציב אחר מזה שהכריע</span></div></div>
    <h3>מקורות</h3>
    <table class="q"><thead><tr><th>סוג מסמך</th><th>מסמכים</th><th>איך עובד</th></tr></thead><tbody>
      ${(Q.sources || []).map(s => `<tr><th scope="row"><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.label)}</a></th><td class="num">${s.n}</td><td>${esc(s.how)}</td></tr>`).join("")}
    </tbody></table>
    <h3>כיסוי לפי שדה (תמציות ההחלטה)</h3>
    <table class="q"><thead><tr><th>שדה</th><th>איך נקבע</th><th>כיסוי</th></tr></thead><tbody>${rows}
      <tr><th scope="row">סוגיות</th><td>כללי מילים על הכותרת, התקציר והטקסט</td><td>${Q.issues_coverage}% מההחלטות מתויגות בסוגיה אחת לפחות</td></tr>
      <tr><th scope="row">חקיקה מצוטטת</th><td>רשימה סגורה של חוקים, תקנות וכללים</td><td>${Q.laws_coverage}% מההחלטות מצטטות לפחות דבר חקיקה אחד מהרשימה</td></tr></tbody></table>
    <h3>מה כדאי לדעת</h3>
    <ul>
      <li><b>כפילויות:</b> ${Q.duplicates.map(([a, b]) => `${esc(a)} ו־${esc(b)}`).join("; ")} הן אותה החלטה שפורסמה פעמיים. הן אוחדו, והמזהה השני נשמר ככינוי.</li>
      <li><b>נציב:</b> נקבע לפי החתימה בסוף ההחלטה, ובהיעדרה לפי תקופת הכהונה ביום ההחלטה (ריבלין עד נובמבר 2018, שהם עד מאי 2024, ללא נציב עד מאי 2025, קולה מאז). נייר המכתבים לא משמש לכך: חלק מהתמציות של החלטות קודמות הודפסו על נייר המכתבים של הנציב הבא.</li>
      <li><b>תאריך:</b> "תאריך קבלת ההחלטה" כפי שפורסם ב־gov.il. בשלוש החלטות בלי תאריך באתר נלקח התאריך שבראש המסמך.</li>
      <li><b>מספר תיק:</b> מוצג בפורמט NNN/YY. כשהוא נקרא מהמסמך נבדק שהשנה בו תואמת את שנת ההחלטה; אחרת נגזר ממזהה gov.il, שיש בו כמה תבניות שונות.</li>
      <li><b>טקסט:</b> שוחזר לפי מיקום האותיות בעמוד, כדי לתקן ניקוד ומילים שבורות. בחלק מהקבצים הישנים הספרות מקודדות בגופן שגוי ולכן מספרים עלולים להשתבש; זה לא נפתר.</li>
      <li><b>שיעורים:</b> האחוזים במבטים ובכרטיסי "הידעת" מחושבים מההחלטות שפורסמו. הנציבות מפרסמת מבחר קטן של החלטות (כ־2% מההחלטות של 2004–2023), ולכן הם אינם מייצגים את כלל התלונות. לנתונים על כלל התלונות ראו <a href="#" data-view="insights">הנתונים הרשמיים מהדוחות השנתיים</a>.</li>
      <li><b>נתונים רשמיים:</b> המספרים נקראו מהדוחות השנתיים, עם עמוד וציטוט לכל מספר, וכל הציטוטים נבדקו שוב מול עמודי הדוחות. ההגדרות משתנות בין הדוחות (למשל "בוררו לגופן" כולל בחלק מהשנים תלונות שבירורן הופסק, ובדוח 2025 הסיווג שונה), ולכן מוצגות לכל שנה ההגדרות וההסתייגויות שלה.</li>
      <li><b>דוחות ישנים:</b> הדוחות של 2004–2013 נכתבו בגופן עברי ישן שהטקסט שלו נשמר כתווים לטיניים. הטקסט פוענח מחדש, אבל ייתכנו שיבושים נקודתיים, בעיקר בטבלאות.</li>
    </ul>
    <h3>יומן עדכונים</h3>
    <ul class="small"><li><b>דצמבר 2026 · גרסה 13:</b> נקראו במלואן גם 269 ההחלטות שלא סומנו "מוצדקת", ותוקנה התוצאה הרשומה ב־32 מהן. בתשע ההחלטות המלאות שהתוצאה שלהן הייתה "לא זוהה" היא רשומה עכשיו. לכל תיקון נשמר ציטוט מההחלטה, והנתונים הסטטיסטיים והסרטון עודכנו.</li>
    <li><b>דצמבר 2026 · גרסה 12:</b> תוקנה תקלה חמורה: הפריטים ברשימת התוצאות המלאה, וגם כרטיסי המקורות בעמוד הבית, נטענו אבל לא נראו, אלא אם הוגדרה במחשב הפחתת תנועה. כל 307 ההחלטות שסומנו "מוצדקת" או "מוצדקת בחלקה" נקראו מחדש, ובעקבות זאת תוקנה התוצאה הרשומה ב־43 מסמכים; הנתונים הסטטיסטיים והסרטון עודכנו בהתאם. נוספה תשובה מוכנה על תלונה על שופט שפרש בעניין אירוע מזמן הכהונה.</li>
    <li><b>דצמבר 2026 · גרסה 11:</b> תוקנה התוצאה הרשומה בתשע החלטות נוספות (512/26, 977/26, 600/26, 329/25, 592/23, 386/22, 926/20, 682/19, 516/15), אחרי קריאה מחדש של הטקסט. גם הן הסתיימו בהערה של הנציב, והן מסומנות עכשיו "מוצתה בהערה". הנתונים הסטטיסטיים והסרטון עודכנו בהתאם.</li>
    <li><b>דצמבר 2026 · גרסה 10:</b> תוקנה התוצאה הרשומה בחמש החלטות (1032/26, 1066/26, 750/26, 747/24, 305/25), אחרי קריאה מחדש של הטקסט. כולן הסתיימו בהערה של הנציב, והן מסומנות עכשיו "מוצתה בהערה". הנתונים הסטטיסטיים והסרטון עודכנו בהתאם.</li>
    <li><b>דצמבר 2026 · גרסה 9:</b> ההורדה הראשונה של החיפוש החכם קטנה יותר, ומי שכבר הוריד את הטקסטים ואת נתוני המשמעות לא יוריד אותם שוב בכל עדכון של האתר. מן המודל הוסרו חלקי מילים בכתבים כמו סינית ויוונית. ב־2,167 טקסטים שנבדקו המודל נתן בדיוק אותן תוצאות.</li>
      <li><b>דצמבר 2026 · גרסה 8:</b> לשונית "מחקר": עמוד לכל אחד מ־40 חוקים, תקנות וכללים, עם המסמכים שמזכירים אותו והסעיפים שהם מצטטים; השוואה בין שניים או שלושה מסמכים; וטבלה שבוחרים את שורותיה ועמודותיה ומורידים ל־Excel. הכלים אינם משנים את החיפוש.</li>
      <li><b>דצמבר 2026 · גרסה 7:</b> לשונית "שאלות ותשובות": 96 תשובות שנכתבו מראש, לכל משפט ציטוט שפותח את המסמך במקום המצוטט; שאלון קצר "האם הפנייה מתאימה לנציבות?". כשיש שאלה מוכנה בנושא קרוב לחיפוש, היא מוצעת מתחת למסמכים. התשובות אינן חלק מהחיפוש, וסדר התוצאות לא השתנה.</li>
      <li><b>דצמבר 2026 · גרסה 6:</b> כפתור "חזרה" סוגר מסמך פתוח ומחזיר לחיפוש הקודם; אפשר לשמור חיפושים במכשיר; סינון לפי סוג מסמך בלחיצה אחת, וסינון בחיפוש החכם מביא יותר מסמכים מהסוג שנבחר; תיקוני נגישות והצהרת נגישות; הגופנים נטענים מהאתר עצמו. סדר התוצאות לא השתנה.</li>
      <li><b>דצמבר 2026 · גרסה 5:</b> תיקונים בעקבות פניות. חיפוש שנשלח לפני שהעמוד סיים להיטען אינו הולך לאיבוד. רוב חוות הדעת ועמדות הנציב היו חסרות אותיות סופיות (ם, ן, ך, ף, ץ) בגלל גופן פגום בקבצים, והושלמו; דוח 2022 ושמות הפרקים שבשולי הדוחות נקראו מחדש; החיפוש מוצא גם מילים קרובות (סלולארי, נייד) ומילים עם קידומת; מתחת לתשובה יש קישורים למסמכים ולרשימה המלאה; ואם מודל השפה לא נטען, החיפוש ממשיך לפי מילים.</li><li><b>דצמבר 2026 · גרסה 4:</b> חיפוש מילים מוצא יחיד, רבים ונסמך גם כשסיומת המילה מתחלפת. למשל, "תלונה" ו"תלונות" מוצאות אותם מסמכים.</li><li><b>דצמבר 2026 · גרסה 3:</b> ארבעה מקורות נוספים (החלטות מלאות, חוות דעת, עמדות נציב, ספר ריכוז ההחלטות לפי פרקים); חיפוש מילים מדויקות עם צורות ונטיות ועם הופעות בתוך מילים; חיפוש בתוך מסמך פתוח; תיקון מילים שהודבקו בחילוץ מ־PDF.</li>
      <li><b>דצמבר 2026 · גרסה 2:</b> חיפוש חכם במודל שפה מקומי; שחזור טקסט משופר; איחוד כפילויות; תיקון שיוך נציבים; 71 תוצאות ו־52 ערכאות סווגו בקריאה פרטנית של מודל שפה; מפות ותובנות; דף זה.</li>
      <li><b>דצמבר 2026 · גרסה 1:</b> המאגר הראשון: 553 רשומות, חיפוש מילולי, נושאים ומפת קשרים.</li></ul>`;
}

/* ================= hero: animated network, typewriter, counters, did-you-know, video ================= */
function heroNet() {
  const cv = $("#net"); if (!cv || reduce) return;
  const g = cv.getContext("2d"); let W, H, pts;
  const init = () => { const dpr = devicePixelRatio || 1; W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    pts = Array.from({length: Math.round(W * H / 14000)}, () => ({x: Math.random() * W, y: Math.random() * H, vx: (Math.random() - .5) * .25, vy: (Math.random() - .5) * .25, c: ["#ff7a59", "#f2a65a", "#3ad1ff", "#a9e7cb", "#c79bff"][Math.random() * 5 | 0]})); };
  init(); addEventListener("resize", init);
  let mouse = {x: -999, y: -999}; cv.parentElement.addEventListener("pointermove", e => { const r = cv.getBoundingClientRect(); mouse = {x: e.clientX - r.left, y: e.clientY - r.top}; });
  (function tick() {
    if (!document.hidden && state.view === "search") {
      g.clearRect(0, 0, W, H);
      for (const p of pts) { p.x += p.vx; p.y += p.vy; if (p.x < 0 || p.x > W) p.vx *= -1; if (p.y < 0 || p.y > H) p.vy *= -1; }
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
        const a = pts[i], b = pts[j], d = (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
        if (d < 15000) { g.strokeStyle = `rgba(200,210,255,${.16 * (1 - d / 15000)})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke(); }
      }
      for (const p of pts) { const md = Math.hypot(p.x - mouse.x, p.y - mouse.y); g.fillStyle = p.c; g.globalAlpha = md < 120 ? 1 : .55; g.beginPath(); g.arc(p.x, p.y, md < 120 ? 2.6 : 1.7, 0, 7); g.fill(); }
      g.globalAlpha = 1;
    }
    requestAnimationFrame(tick);
  })();
}
function typewriter() {
  const ta = $("#q"); let i = 0, c = 0, del = false;
  const tick = () => {
    if (ta.value || document.activeElement === ta) { ta.placeholder = "שאלו כל שאלה על החלטות הנציבות…"; setTimeout(tick, 1200); return; }
    const w = EXAMPLES[i]; c += del ? -1 : 1; ta.placeholder = "לדוגמה: " + w.slice(0, c) + (del ? "" : "▍");
    if (!del && c >= w.length) { del = true; setTimeout(tick, 1800); return; }
    if (del && c <= 0) { del = false; i = (i + 1) % EXAMPLES.length; }
    setTimeout(tick, del ? 22 : 55);
  };
  if (reduce) ta.placeholder = "לדוגמה: " + EXAMPLES[0]; else tick();
}
const SRC_INFO = {
  "תמצית החלטה": {key: "essence", icon: "⚖️", sub: "תקציר של החלטה בתלונה"},
  "החלטה מלאה שהותרה לפרסום": {key: "authorized", icon: "🧾", sub: "נוסח ההחלטה המלא"},
  "חוות דעת": {key: "opinions", icon: "📚", sub: "עמדה עקרונית של הנציב"},
  "עמדת נציב": {key: "commissioner", icon: "🧭", sub: "עמדה בעקבות תלונה"},
  "ריכוז החלטות וחוות דעת": {key: "book", icon: "📖", sub: "פרקי הספר 2003–2019"},
  "דוח שנתי": {key: "reports", icon: "📊", sub: "פרקי 22 הדוחות השנתיים 2003–2025"},
};
function renderSources() {
  const order = Object.keys(SRC_INFO), cnt = Object.fromEntries(STATS.by_source || []);
  $("#sources").innerHTML = order.filter(l => cnt[l]).map((l, i) => `<button type="button" class="srcard s-${SRC_INFO[l].key}" data-srcf="${esc(l)}" style="animation-delay:${200 + i * 110}ms">
      <i aria-hidden="true">${SRC_INFO[l].icon}</i><b class="num" data-to="${cnt[l]}">0</b><span>${esc(l)}</span><small>${esc(SRC_INFO[l].sub)}</small></button>`).join("");
  $$("#sources b").forEach(b => countUp(b, +b.dataset.to, 1600));
}
function counters() {
  const yrs = D.map(d => d.year).filter(Boolean);
  const nComm = new Set(D.map(d => d.commissioner).filter(Boolean)).size;
  $("#counters").innerHTML = [[STATS.total_unique, "מסמכים"], [(STATS.by_source || []).length || 1, "סוגי מקורות"], [Math.max(...yrs) - Math.min(...yrs) + 1, "שנים"], [TOPICS.length, "נושאים"], [nComm, "נציבים"]]
    .map(([n, l]) => `<div><b data-to="${n}">0</b><span>${l}</span></div>`).join("");
  $$("#counters b").forEach(b => countUp(b, +b.dataset.to));
  renderSources();
  $("#suggest").innerHTML = EXAMPLES.slice(0, 5).map(e => `<button type="button" data-ask="${esc(e)}">${esc(e)}</button>`).join("");
}
let dykI = 0, dykTimer = null;
function dyk(step = 0) {
  const all = STATS.insights; dykI = (dykI + step + all.length) % all.length;
  const it = all[dykI];
  $("#dyk-body").innerHTML = `<div class="dyk-slide" style="display:flex;align-items:center;gap:18px;flex-wrap:wrap">
    <span class="dyk-big" aria-hidden="true">${esc(it.big)}</span>
    <div class="dyk-text">${esc(it.text)} ${it.f || it.doc || it.view ? `<button class="link" data-dyk="${dykI}">${it.view ? "לנתונים הרשמיים" : it.doc ? "לקריאת המסמך" : "למסמכים"} ←</button>` : ""}${it.note ? `<small>${esc(it.note)}</small>` : ""}</div></div>`;
  const p = $("#dyk-prog"); p.classList.remove("run"); void p.offsetWidth; if (!reduce) p.classList.add("run");
  clearTimeout(dykTimer); dykTimer = setTimeout(() => dyk(1), 9000);
}
function applyDyk(it) {
  if (it.view) { setView(it.view); setTimeout(() => $("#official")?.scrollIntoView({behavior: reduce ? "auto" : "smooth"}), 450); return; }
  if (it.doc) return openDoc(it.doc);
  Object.values(state.f).forEach(s => s.clear()); state.y1 = state.y2 = null;
  for (const [k, v] of Object.entries(it.f || {})) { if (k === "y") state.y1 = state.y2 = v; else state.f[k] = new Set(v); }
  $("#y-from").value = state.y1 || ""; $("#y-to").value = state.y2 || "";
  search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth"});
}
const transcript = async (vttUrl, box) => {
  try {
    const vtt = await fetch(vttUrl + "?" + REL).then(r => r.ok ? r.text() : "");
    box.innerHTML = vtt.split(/\n\n+/).filter(b => /-->/.test(b)).map(b => `<p>${esc(b.split("\n").filter(l => !/-->|^\d+$/.test(l)).join(" "))}</p>`).join("");
  } catch { /* no transcript */ }
};
/* the search tutorial: plays on request only (it has controls and is meant to be watched from the start) */
function howVideo() {
  const v = $("#how-video"), btn = $("#how-play");
  if (!v) return;
  transcript("media/search-guide.he.vtt", $("#how-transcript"));
  transcript("media/search-guide.he.vtt", $("#about-transcript"));
  // the same video sits in the search view and in "אודות": playing one pauses the other
  const both = [v, $("#about-video")].filter(Boolean);
  both.forEach(x => x.addEventListener("play", () => both.forEach(o => { if (o !== x && !o.paused) o.pause(); })));
  const sync = () => { btn.textContent = v.paused ? "▶ ניגון" : "❚❚ השהיה"; };
  v.addEventListener("play", sync); v.addEventListener("pause", sync); v.addEventListener("ended", sync);
  btn.onclick = () => (v.paused ? v.play() : v.pause());
  const open = () => {
    if ($("#guide").open) $("#guide").close();
    if (state.view !== "search") setView("search");
    $("#howsearch").scrollIntoView({behavior: reduce ? "auto" : "smooth", block: "center"});
    v.play().catch(() => {});
  };
  $("#howvid-btn").onclick = open;
  $$("[data-howvid]").forEach(b => b.onclick = open);
}
async function video() {
  const v = $("#story-video"), btn = $("#story-play");
  howVideo();
  await transcript("media/commission-story.he.vtt", $("#story-transcript"));
  btn.onclick = () => { if (v.paused) { v.play(); btn.textContent = "❚❚ השהיה"; } else { v.pause(); btn.textContent = "▶ ניגון"; } };
  if (!reduce && "IntersectionObserver" in window) new IntersectionObserver(([e]) => { if (e.isIntersecting) { v.play().then(() => btn.textContent = "❚❚ השהיה").catch(() => {}); } else v.pause(); }, {threshold: .5}).observe(v);
}
let revealObs = null;
function observeReveal() {
  if (reduce || !("IntersectionObserver" in window)) { $$(".reveal").forEach(e => e.classList.add("in")); return; }
  revealObs ??= new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { e.target.classList.add("in"); revealObs.unobserve(e.target); } }), {threshold: .12});
  $$(".reveal:not(.in)").forEach(e => revealObs.observe(e));
}

/* ================= URL state ================= */
/* A question, a view and an open document are places the Back button returns to; a filter or a sort order only changes the address.
   Each document's entry knows how many documents were opened since the list (n), so closing it goes back to the list itself. */
let shown = "", booted = false;      // shown: the address the page shows now
const place = h => { const p = new URLSearchParams(h.replace(/^#/, "")), doc = p.get("doc") || ""; p.delete("doc"); return {doc, base: p.toString()}; };
const address = h => h ? "#" + h : location.pathname;
function writeHash(docId = $("#doc").open ? docCur.doc.id : "") {
  const h = hashFor(docId), cur = new URLSearchParams(location.hash.slice(1)), was = window.history.state;
  const moved = booted && ((cur.get("q") || "") !== state.q || (cur.get("view") || "search") !== state.view);
  if (moved) window.history.pushState({n: 0}, "", address(h)); else window.history.replaceState(docId ? was : {n: 0}, "", address(h));
  shown = location.hash;
}
function pushDoc(id, inside) {
  const n = window.history.state?.n || 0, h = address(hashFor(id));
  if (place(location.hash).doc === id) window.history.replaceState(window.history.state, "", h); else window.history.pushState({n: inside && !n ? 0 : n + 1}, "", h);
  shown = location.hash;
}
/** the visitor closed the document */
function leaveDoc() { const n = window.history.state?.n || 0; if (n) window.history.go(-n); else writeHash(""); }
/** Back, Forward, a saved search, or an address typed by hand */
function follow() {
  if (location.hash === shown) return;
  if (location.hash && !location.hash.includes("=")) return;                      // a link to a place in the page
  const to = place(location.hash), same = to.base === hashFor(""), id = MOVED[to.doc] || to.doc; shown = location.hash;
  if (!same) { const {view} = readHash(); if (!to.doc) closeDoc(); search({fromHistory: true}); setView(view, false); }
  if (id && byId.has(id)) openDoc(id, false); else closeDoc();
}
function hashFor(docId) {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.mode !== "smart") p.set("mode", state.mode);
  for (const [k, s] of Object.entries(state.f)) if (s.size) p.set(k, [...s].join("|"));
  if (state.y1) p.set("y1", state.y1); if (state.y2) p.set("y2", state.y2);
  if (state.sort !== "rel") p.set("sort", state.sort);
  if (state.view !== "search") p.set("view", state.view);
  if (state.view === "insights" && state.persp !== "map") p.set("p", state.persp);
  if (state.view === "answers" && state.answer) p.set("a", state.answer);
  if (state.view === "research" && state.rs) p.set("r", state.rs);
  if (docId) p.set("doc", docId);
  return p.toString();
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  $("#q").value = p.get("q") || "";
  setMode(p.get("mode") || "smart", false);
  for (const k of Object.keys(state.f)) state.f[k] = new Set(p.get(k) ? p.get(k).split("|") : []);
  state.y1 = +p.get("y1") || null; state.y2 = +p.get("y2") || null;
  $("#y-from").value = state.y1 || ""; $("#y-to").value = state.y2 || "";
  $("#opt-sort").value = p.get("sort") || "rel";
  state.persp = PERSPECTIVES.some(x => x.id === p.get("p")) ? p.get("p") : "map";
  state.view = p.get("view") || "search"; if (!document.getElementById("view-" + state.view)) state.view = "search";
  state.answer = /^[a-z]-\d+$/.test(p.get("a") || "") ? p.get("a") : "";
  state.rs = p.get("r") || "";
  return {view: state.view, doc: p.get("doc")};
}
function setMode(m, run = true) {
  state.mode = m;
  $$(".modes button").forEach(b => { const on = b.dataset.mode === m; b.classList.toggle("on", on); b.setAttribute("aria-checked", on); });
  if (run && state.q) search();
}

/* ================= events ================= */
function bind() {
  const ta = $("#q");
  const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(160, ta.scrollHeight) + "px"; };
  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); search(); } });
  ta.addEventListener("focus", () => { if (state.mode === "smart" && SEM.state === "idle") ensureModel(); }, {once: true});
  if (document.activeElement === ta && state.mode === "smart") ensureModel();       // the box was entered before the page was ready
  $("#qform").addEventListener("submit", e => { e.preventDefault(); search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth", block: "start"}); });
  $$(".modes button").forEach(b => b.onclick = () => setMode(b.dataset.mode));
  ["#opt-prefix", "#opt-fuzzy", "#opt-field", "#opt-sort"].forEach(s => $(s).addEventListener("change", () => search()));
  $("#syntax-btn").onclick = () => $("#guide").showModal();
  $("#guide").addEventListener("click", e => {
    if (e.target.id === "guide" || e.target.closest("[data-close-guide]")) { $("#guide").close(); return; }
    const ex = e.target.closest("[data-gq]");
    if (ex) { $("#guide").close(); $("#q").value = ex.dataset.gq; if (ex.dataset.gm) setMode(ex.dataset.gm, false); setView("search", false); search(); }
  });
  const morphSync = () => { const on = $("#opt-prefix").checked || $("#opt-suffix").checked || $("#opt-derive").checked; $("#morph-btn").classList.toggle("on", on); $("#morph-btn").setAttribute("aria-pressed", on); };
  $("#morph-btn").onclick = () => { const on = $("#morph-btn").getAttribute("aria-pressed") !== "true"; ["#opt-prefix", "#opt-suffix", "#opt-derive", "#opt-substring"].forEach(x => $(x).checked = on); morphSync(); if (state.q) search(); };
  ["#opt-suffix", "#opt-derive", "#opt-substring", "#opt-syn"].forEach(x => $(x).addEventListener("change", () => search()));
  ["#opt-prefix", "#opt-suffix", "#opt-derive"].forEach(x => $(x).addEventListener("change", morphSync));
  $("#open-filters").onclick = () => { $("#drawer").hidden = false; $("#drawer aside").focus?.(); };
  $("#drawer").addEventListener("click", e => { if (e.target.closest("[data-close-drawer]")) $("#drawer").hidden = true; });
  $("#drawer").addEventListener("change", e => {
    const el = e.target;
    if (el.dataset.f) { el.checked ? state.f[el.dataset.f].add(el.value) : state.f[el.dataset.f].delete(el.value); search(); }
    if (el.id === "y-from") { state.y1 = +el.value || null; search(); }
    if (el.id === "y-to") { state.y2 = +el.value || null; search(); }
  });
  $("#year-hist").addEventListener("click", e => {
    const y = +e.target.dataset.y; if (!y) return;
    if (state.y1 === y && state.y2 === y) state.y1 = state.y2 = null; else state.y1 = state.y2 = y;
    $("#y-from").value = state.y1 || ""; $("#y-to").value = state.y2 || ""; search();
  });
  $("#clear").onclick = () => { Object.values(state.f).forEach(s => s.clear()); state.y1 = state.y2 = null; $("#y-from").value = $("#y-to").value = ""; search(); };
  $("#more").onclick = () => { state.shown += PAGE; renderList(); };
  $("#export").onclick = exportCsv;
  $("#dyk-prev").onclick = () => dyk(-1); $("#dyk-next").onclick = () => dyk(1);
  $(".dyk").addEventListener("pointerenter", () => clearTimeout(dykTimer));
  $(".dyk").addEventListener("pointerleave", () => { dykTimer = setTimeout(() => dyk(1), 5000); });
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-open],[data-add],[data-rm],[data-q],[data-topic],[data-copy],[data-cite],[data-view],[data-dt],[data-ask],[data-hist],[data-dyk],[data-persp],[data-suggest],[data-exactonly],[data-srcf],[data-tolist],[data-loadmodel],[data-quick],[data-saved],[data-unsave],[data-answer],[data-qafor],[data-copyanswer],[data-checkup],[data-ckreset],[data-compare],[data-opencompare]");
    if (!el) return;
    if (el.dataset.quote) { e.preventDefault(); openQuote(el.dataset.open, el.dataset.quote); }
    else if (el.dataset.open) { e.preventDefault(); openDoc(el.dataset.open, true, !!el.dataset.similar); }
    else if (el.dataset.answer) { e.preventDefault(); openAnswer(el.dataset.answer); }
    else if (el.dataset.qafor !== undefined) { state.qaFor = el.dataset.qafor; renderAnswers().then(() => $$("#qa-for button").find(b => b.dataset.qafor === state.qaFor)?.focus()); }
    else if (el.dataset.copyanswer) copy(location.origin + location.pathname + "#view=answers&a=" + el.dataset.copyanswer, "הקישור הועתק");
    else if (el.dataset.checkup) { state.answer = ""; setView("answers"); setTimeout(() => $("#checkup").scrollIntoView(), 350); }
    else if (el.dataset.ckreset) { picked.length = 0; renderCheckup(); $("#checkup-result").innerHTML = ""; $("#checkup-form input").focus(); }
    else if (el.dataset.quick !== undefined) { const v = el.dataset.quick; state.f.src = new Set(v ? [v] : []); search().then(() => { if (document.activeElement === document.body) $$("#quick button").find(b => b.dataset.quick === v)?.focus({preventScroll: true}); }); }
    else if (el.dataset.compare) { addToCompare(el.dataset.compare); el.outerHTML = OPEN_CMP; $("#doc-actions [data-opencompare]")?.focus(); }
    else if (el.dataset.opencompare) { closeDoc(); state.rs = new URLSearchParams({tool: "compare", ids: cmp.join(",")}).toString(); setView("research"); }
    else if (el.dataset.saved) { const s = savedList()[+el.dataset.saved]; if (s) location.hash = s.h; }
    else if (el.dataset.unsave) { const l = savedList(); l.splice(+el.dataset.unsave, 1); store(l); renderSaved(); }
    else if (el.dataset.add) { state.f[el.dataset.add] = new Set([...state.f[el.dataset.add], el.dataset.v]); closeDoc(); setView("search", false); search(); }
    else if (el.dataset.rm) { if (el.dataset.rm === "years") { state.y1 = state.y2 = null; $("#y-from").value = $("#y-to").value = ""; } else state.f[el.dataset.rm].delete(el.dataset.v); search(); }
    else if (el.dataset.q !== undefined && el.dataset.q !== "") { $("#q").value = el.dataset.q; closeDoc(); setView("search", false); search(); }
    else if (el.dataset.topic !== undefined && el.dataset.topic !== "") { state.f.topic = new Set([el.dataset.topic]); setView("search", false); search(); }
    else if (el.dataset.copy) { copy(location.origin + location.pathname + "#doc=" + encodeURIComponent(el.dataset.copy), "הקישור הועתק"); }
    else if (el.dataset.cite) { copy(citation(byId.get(el.dataset.cite)), "הציטוט הועתק"); }
    else if (el.dataset.view) { e.preventDefault(); closeDoc(); state.answer = ""; setView(el.dataset.view); }
    else if (el.dataset.dt) setDocTab(el.dataset.dt);
    else if (el.dataset.ask) { $("#q").value = el.dataset.ask; setMode("smart", false); if (state.view !== "search") setView("search", false); search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth"}); }
    else if (el.dataset.hist) { $("#q").value = el.dataset.hist; search({fromHistory: true}); }
    else if (el.dataset.dyk !== undefined) applyDyk(STATS.insights[+el.dataset.dyk]);
    else if (el.dataset.persp) { state.persp = el.dataset.persp; drawPerspective(); writeHash(); }
    else if (el.dataset.suggest) { $("#q").value = el.dataset.suggest; search(); }
    else if (el.dataset.exactonly) { setMode("exact"); }
    else if (el.dataset.tolist) { const t = $("#list"); t.scrollIntoView({behavior: reduce ? "auto" : "smooth", block: "start"}); t.focus({preventScroll: true}); }
    else if (el.dataset.loadmodel) { el.disabled = true; ensureModel().then(() => search({keepPage: true, fromHistory: true})); }
    else if (el.dataset.srcf) { state.f.src = state.f.src.has(el.dataset.srcf) && state.f.src.size === 1 ? new Set() : new Set([el.dataset.srcf]); search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth"}); }
  });
  $("#doc-close").onclick = () => $("#doc").close();
  $("#save-search").onclick = toggleSaved;
  let qt; $("#qa-q").addEventListener("input", () => { clearTimeout(qt); qt = setTimeout(() => { state.answer = ""; renderAnswers(); }, 200); });
  $("#qa-list").addEventListener("toggle", e => {
    const d = e.target, id = d.dataset?.qa; if (!id) return;
    const body = $("div", d); if (d.open && !body.childElementCount) body.innerHTML = answerBody(ANS.qa[ANS.by.get(id)]);
    if (state.view !== "answers") return;
    if (d.open && state.answer !== id) { state.answer = id; writeHash(); } else if (!d.open && state.answer === id) { state.answer = ""; writeHash(); }
  }, true);
  $("#checkup-form").addEventListener("change", e => { picked[+e.target.name.slice(2)] = +e.target.value; checkupResult(); });
  $("#checkup-form").addEventListener("submit", e => e.preventDefault());
  $(".skip").addEventListener("click", e => { e.preventDefault(); $("#main").focus(); $("#main").scrollIntoView(); });
  let ft; $("#find-in").addEventListener("input", e => { clearTimeout(ft); ft = setTimeout(() => findInDoc(e.target.value.trim()), 200); });
  $("#find-in").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); if (docCur.marks.length) { docCur.i = (docCur.i + (e.shiftKey ? -1 : 1) + docCur.marks.length) % docCur.marks.length; showFind(); } } });
  $("#find-next").onclick = () => { if (docCur.marks.length) { docCur.i = (docCur.i + 1) % docCur.marks.length; showFind(); } };
  $("#find-prev").onclick = () => { if (docCur.marks.length) { docCur.i = (docCur.i - 1 + docCur.marks.length) % docCur.marks.length; showFind(); } };
  $("#doc").addEventListener("close", () => { const f = document.activeElement; if (docCur.doc && (!f || f === document.body || $("#doc").contains(f))) focusResult(docCur.doc.id); if (byCode) { byCode = false; return; } dropFrame(); leaveDoc(); });
  $("#doc").addEventListener("click", e => { if (e.target.id === "doc") $("#doc").close(); });
  document.addEventListener("keydown", e => {
    if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); setView("search"); $("#q").focus(); }
    if (e.key === "Escape" && !$("#drawer").hidden) $("#drawer").hidden = true;
  });
  addEventListener("popstate", follow); addEventListener("hashchange", follow);
  addEventListener("resize", () => { if (state.view === "insights" && state.persp !== "map") drawPerspective(); });
}
function exportCsv() {
  const rows = [["מזהה", "מספר תיק", "תאריך", "כותרת", "ערכאה", "תוצאה", "נציב", "סוגיות", "נושא", "קישור"]];
  for (const d of last.list) { const x = D[d]; rows.push([x.id, x.case, x.date, x.title, x.court, x.outcome, x.commissioner, x.issues.join("; "), shortLabel(TOPICS[x.topic]?.label), x.gov]); }
  const csv = "﻿" + rows.map(r => r.map(v => `"${String(v ?? "").replace(/^(?=\s*[=+\-@])/, "'").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], {type: "text/csv"})); a.download = "decisions-search.csv"; a.click();
}

/* ---- tools for lawyers and researchers: a file of their own, loaded when the view is opened ---- */
let RS = null, cmp = [];             // cmp: up to three documents chosen for comparison, in the page only
const OPEN_CMP = `<button type="button" data-opencompare="1">פתיחת ההשוואה</button>`;
const idsIn = p => (new URLSearchParams(p).get("ids") || "").split(",").filter(Boolean);
function addToCompare(id) {
  cmp = [...new Set([...(cmp.length ? cmp : idsIn(state.rs)), id])].slice(-3);
  toast(cmp.length === 1 ? "נבחר מסמך אחד להשוואה. אפשר להוסיף עוד שניים" : `נבחרו ${cmp.length} מסמכים להשוואה`);
}
async function renderResearch() {
  RS ??= import("./research.js?" + REL).then(async m => {
    await m.start({data, D, byId, moved: MOVED, esc, fmtDate, copy, topic: d => d.topic == null ? "" : shortLabel(TOPICS[d.topic]?.label),
      found: () => ({q: state.q, ids: last.list.map(i => D[i].id)}), address: p => { state.rs = p; cmp = idsIn(p); writeHash(); }});
    return m;
  });
  try { (await RS).show(state.rs); }
  catch (e) { console.warn("the research tools did not load", e); RS = null; $("#research").innerHTML = `<p class="notice" role="alert">הכלים לא נטענו, כנראה בגלל תקלה זמנית ברשת. <button type="button" class="link" data-view="research">ניסיון נוסף</button></p>`; }
}

/* ================= boot ================= */
/* Someone who types and presses Enter before the data is in must not lose the question: it waits, and is asked when the site is ready. */
let asked = false;
const early = e => { e.preventDefault(); asked = true; $("#notice").innerHTML = `<div class="notice">המאגר נטען. החיפוש יתחיל מיד.</div>`; };
const earlyKey = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) early(e); };
$("#qform").addEventListener("submit", early); $("#q").addEventListener("keydown", earlyKey);
/** a data file, with three tries: the host sometimes answers with an error for a moment */
async function data(f) {
  for (let n = 0; ; n++) try {
    const r = await fetch(`data/${f}.json?${REL}`); if (!r.ok) throw new Error(f + " " + r.status); return await r.json();
  } catch (e) { if (n === 2) throw e; await new Promise(ok => setTimeout(ok, 1000 * (n + 1))); }
}

async function boot() {
  let SITE;
  try { [D, TOPICS, STATS, MOVED, SITE] = await Promise.all([data("decisions"), data("topics"), data("stats"), data("moved").catch(() => ({})), data("site").catch(() => ({}))]); }
  catch (e) { console.warn("the data did not load", e); $("#notice").innerHTML = `<div class="notice" role="alert">המאגר לא נטען, כנראה בגלל תקלה זמנית ברשת. <a href="${esc(location.href)}">טעינה מחדש</a></div>`; $("#notice a").onclick = e => { e.preventDefault(); location.reload(); }; return; }
  if (SITE.examples?.length) EXAMPLES = SITE.examples;
  D.forEach((d, i) => { byId.set(d.id, d); idx.set(d.id, i); (d.aliases || []).forEach(a => byId.set(a, d)); });
  ENG = new Engine(D);
  const ys = [...new Set(D.map(d => d.year).filter(Boolean))].sort();
  const o = `<option value="">—</option>` + ys.map(y => `<option>${y}</option>`).join("");
  $("#y-from").innerHTML = o; $("#y-to").innerHTML = o;
  renderTopics(); renderTerms(); counters(); heroNet(); typewriter(); bind(); dyk(0); video(); observeReveal();
  const typed = $("#q").value, {view, doc} = readHash();
  await search({fromHistory: true});
  $("#qform").removeEventListener("submit", early); $("#q").removeEventListener("keydown", earlyKey);
  if (typed && !$("#q").value) { $("#q").value = typed; if (asked) $("#qform").requestSubmit(); }
  setView(view, false);
  if (doc) { openDoc(doc, false); writeHash(); }
  booted = true;
  // full texts are fetched on the first sign that someone is about to use them (see ensureTexts)
  ["pointerdown", "keydown", "focusin"].forEach(ev => addEventListener(ev, () => ensureTexts(), {once: true, passive: true, capture: true}));
  $("#qform").addEventListener("pointerenter", () => ensureTexts(), {once: true});
}

/* The full texts are about 5MB compressed. Reading the home page does not need them, so they load on the first touch,
   key press or pointer over the search box, and at once for a shared link to a search or a document. Until they are in,
   search covers titles, summaries and tags, says so, and refreshes itself. */
const BIG = {"texts": "h=78e9b970", "texts-reports": "h=dd8208dc"};   // by content, not by release (scripts/bump_release.py)
const texts = {state: "idle", promise: null};
function ensureTexts() { return texts.promise ||= loadTexts(); }
async function loadTexts() {
  const get = f => fetch(`data/${f}.json?` + BIG[f]).then(r => { if (!r.ok) throw new Error(f + " " + r.status); return r.json(); });
  const refresh = async () => {
    if (state.q) await search({keepPage: true, fromHistory: true});
    if ($("#doc").open && docCur.doc && docCur.waiting && TEXT[docCur.doc.id] !== undefined) openDoc(docCur.doc.id, false);
  };
  texts.state = "loading";
  const rep = get("texts-reports"); rep.catch(() => {});
  try {
    TEXT = await get("texts");
    await ENG.setTextsAsync(TEXT);
    texts.state = "reports"; await refresh();
    Object.assign(TEXT, await rep);      // the annual reports arrive second, so decisions are searchable before them
    await ENG.setTextsAsync(TEXT);
    texts.state = "ready"; await refresh();
  } catch (e) {
    console.error(e); texts.state = "failed"; texts.promise = null;      // the next search tries again
    if (state.q) $("#notice").innerHTML = `<div class="notice">${TEXT_NOTE.failed}</div>`;
  }
}
const TEXT_NOTE = {loading: "הטקסט המלא של המסמכים נטען. בינתיים החיפוש הוא בכותרות, בתקצירים ובתגיות, והתוצאות יתעדכנו מעצמן.",
  reports: "הטקסט המלא של הדוחות השנתיים עדיין נטען, והתוצאות יתעדכנו מעצמן.",
  failed: "הטקסט המלא לא נטען, ולכן החיפוש הוא בכותרות, בתקצירים ובתגיות בלבד. חיפוש נוסף ינסה לטעון אותו שוב."};
boot();
