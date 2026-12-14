/* שאלו את הנציבות · UI. Search runs in the browser: BM25 (engine.js) + a small local semantic model (semantic.js). */
import {Engine, tokenize, hlRegex, LETTER, reEsc, normalize} from "./engine.js?v=12";
import {Semantic, sentences} from "./semantic.js?v=12";
import {PERSPECTIVES, draw, JUST, TERM_COLORS} from "./charts.js?v=12";
import {renderOfficial} from "./official.js?v=12";
const REL = "v=12";   // bump on each release (also in index.html, semantic.js and the import URLs)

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

let D = [], TOPICS = [], STATS = null, G = null, TEXT = {}, byId = new Map(), idx = new Map(), ENG = null;
const SEM = new Semantic();
const state = {q: "", mode: "smart", f: {src: new Set(), court: new Set(), outcome: new Set(), issue: new Set(), topic: new Set(), law: new Set(), comm: new Set()},
  y1: null, y2: null, sort: "rel", shown: PAGE, view: "search", persp: "map"};
let last = {list: [], hl: null, sem: new Map(), passages: new Map(), base: []};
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
  fuzzy: $("#opt-fuzzy").checked, field: $("#opt-field").value});

async function search({keepPage = false, fromHistory = false} = {}) {
  const q = $("#q").value.trim();
  state.q = q; state.sort = $("#opt-sort").value;
  if (!keepPage) state.shown = PAGE;
  const m = q.match(/^#(\S+)$/);
  if (m && byId.has(m[1])) { openDoc(m[1]); return; }
  if (q && !fromHistory && history[0] !== q) { history.unshift(q); history.splice(6); renderHistory(); }
  const exact = state.mode === "exact" || exactSyntax(q);
  if (q) ensureTexts();
  let notice = "", scores, hl, empty, semDocs = new Map(), passages = new Map(), exactHits = null;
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
      notice = "מודל השפה נטען בדפדפן (פעם אחת, כ־35MB). בינתיים מוצגות תוצאות לפי מילים, והן יתעדכנו לפי משמעות בעוד רגע.";
      if (!search.pending) { search.pending = true; ensureModel().then(() => { search.pending = false; if (state.q === q) search({keepPage: true, fromHistory: true}); }); }
    }
    // Forms with another ending (תלונה, תלונות) do not change the order or the quotes of a question, where meaning already covers them:
    // the documents that only they bring join a short search at the end of the list, and are counted.
    const o = {...opts(), swap: false}, wide = tokenize(q).length <= 3;
    const strict = ENG.run(q, {...o, substring: true}), loose = ENG.runLoose(q, o), more = wide ? ENG.run(q, {...opts(), substring: true}) : strict;
    hl = wide ? ENG.runLoose(q, opts()).hl : loose.hl; empty = false;
    (strict.hl.subs || []).forEach(x => hl.subs.push(x));
    const shortQ = tokenize(q).length <= 2;          // one or two words: the user is looking for where they appear
    exactHits = more.scores.size;
    const lexRank = [...loose.scores.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
    const fused = new Map();
    lexRank.forEach((d, r) => fused.set(d, (fused.get(d) || 0) + 1 / (60 + r)));
    for (const [d, sc] of strict.scores) fused.set(d, (fused.get(d) || 0) + (shortQ ? (sc > .2 ? .06 : .03) : .01));
    let keep = new Set([...strict.scores.keys(), ...lexRank.slice(0, 25)]);
    if (SEM.state === "ready") {
      const [qv] = await SEM.embed([q], "query: ");
      const hitsP = SEM.search(qv, 400), seen = new Map();
      for (const {p, s} of hitsP) { const di = SEM.P.meta[p][0]; if (!seen.has(di)) seen.set(di, {p, s}); }
      [...seen.entries()].forEach(([di, v], r) => { fused.set(di, (fused.get(di) || 0) + 1.2 / (60 + r)); semDocs.set(di, v.s); passages.set(di, v.p); });
      const top = [...seen.keys()].slice(0, 40);
      top.forEach(d => keep.add(d));
    } else if (SEM.state === "failed") notice = "המודל הסמנטי לא נטען בדפדפן הזה, ולכן החיפוש מבוסס מילים בלבד.";
    for (const [d, sc] of more.scores) if (!keep.has(d)) { keep.add(d); fused.set(d, sc * 1e-5); }
    scores = new Map([...fused.entries()].filter(([d]) => keep.has(d)));
  }
  if (q && TEXT_NOTE[texts.state]) notice = (notice ? notice + " " : "") + TEXT_NOTE[texts.state];
  const base = [...scores.keys()];
  let list = base.filter(d => passYears(D[d]) && passFacets(D[d]));
  const byDate = (a, b) => (D[b].date || "").localeCompare(D[a].date || "");
  if (state.sort === "new" || (state.sort === "rel" && empty)) list.sort(byDate);
  else if (state.sort === "old") list.sort((a, b) => -byDate(a, b));
  else list.sort((a, b) => scores.get(b) - scores.get(a) || byDate(a, b));
  last = {list, hl: empty ? null : hl, sem: semDocs, passages, base, exact, q, exactHits};
  renderFacets(base);
  $("#notice").innerHTML = notice ? `<div class="notice">${notice}</div>` : "";
  renderActive();
  await renderTurn();
  renderList();
  writeHash();
  if (state.view === "insights") drawPerspective();
}

async function ensureModel() {
  const ms = $("#model-state"), bar = $(".bar-mini", ms);
  if (SEM.state === "ready") return;
  ms.className = "model-state loading"; $("span", ms).textContent = "טוען את מודל השפה המקומי…"; bar.hidden = false;
  await SEM.load(p => { $("i", bar).style.width = Math.round(p * 100) + "%"; });
  bar.hidden = true;
  if (SEM.state === "ready") { ms.className = "model-state ready"; $("span", ms).textContent = "מודל השפה פעיל בדפדפן"; }
  else { ms.className = "model-state"; $("span", ms).textContent = "חיפוש מילולי (המודל לא נטען)"; }
}

/* ---- the "assistant" turn: extracted sentences with citations ---- */
async function renderTurn() {
  const box = $("#turn");
  if (!state.q) { box.innerHTML = ""; return; }
  const {list} = last;
  box.innerHTML = `<div class="turn"><div class="bubble-user"><div>${esc(state.q)}</div></div>
    <div class="answer"><div class="answer-head"><span class="orb" aria-hidden="true">✦</span><b>מחפש במאגר…</b></div><div class="typing" aria-hidden="true"><span></span><span></span><span></span></div></div></div>`;
  const re = hlRegex(last.hl);
  const top = list.slice(0, 6);
  let picks = [];
  if (top.length) {
    const cands = [];
    for (const d of top) {
      const doc = D[d], src = last.passages.has(d) ? SEM.passageText(last.passages.get(d), D, TEXT) : (doc.summary || (TEXT[doc.id] || "").slice(0, 900));
      for (const s of sentences(src)) cands.push({d, s});
      if (doc.summary) for (const s of sentences(doc.summary)) cands.push({d, s});
    }
    const uniq = [...new Map(cands.map(c => [c.s, c])).values()].slice(0, 60);
    if (!last.exact && SEM.state === "ready" && uniq.length) {
      const [qv] = await SEM.embed([state.q], "query: ");
      const vs = await SEM.embed(uniq.map(c => c.s), "passage: ");
      uniq.forEach((c, i) => { let s = 0; for (let j = 0; j < qv.length; j++) s += qv[j] * vs[i][j]; c.score = s - .012 * top.indexOf(c.d); });
    } else {
      const qt = new Set(tokenize(state.q));
      uniq.forEach(c => { const ts = tokenize(c.s); c.score = ts.filter(t => qt.has(t) || [...qt].some(q => q.length > 3 && t.endsWith(q))).length / Math.sqrt(ts.length + 4) + (re && re.test(c.s) ? .2 : 0); if (re) re.lastIndex = 0; });
    }
    uniq.sort((a, b) => b.score - a.score);
    const usedDocs = new Map();
    for (const c of uniq) { if ((usedDocs.get(c.d) || 0) >= 1 && picks.length < 2) continue; if ((usedDocs.get(c.d) || 0) >= 2) continue; picks.push(c); usedDocs.set(c.d, (usedDocs.get(c.d) || 0) + 1); if (picks.length === 3) break; }
  }
  if (!reduce) await new Promise(r => setTimeout(r, 380));
  const rank = d => list.indexOf(d) + 1;
  const head = list.length ? `מצאתי ${list.length === 1 ? "מסמך אחד" : list.length.toLocaleString("he-IL") + " מסמכים"}${last.exact || list.length === 1 ? "" : " רלוונטיים"}. ${picks.length ? "אלה המשפטים שעונים הכי טוב על השאלה:" : ""}`
    : "לא מצאתי מסמכים מתאימים. נסו לנסח אחרת, או לנקות את הסינון.";
  const exactLine = !last.exact && last.exactHits !== null && tokenize(state.q).length <= 3
    ? `<div class="exact-line">${last.exactHits ? `המילים עצמן מופיעות ב־<b>${last.exactHits}</b> ${last.exactHits === 1 ? "מסמך" : "מסמכים"} (כולל צורות ונטיות). <button class="link" data-exactonly="1">הצגת המסמכים האלה בלבד</button>` : "המילים עצמן לא מופיעות באף מסמך; התוצאות קרובות במשמעות."}</div>` : "";
  $(".answer", box).innerHTML = `<div class="answer-head"><span class="orb" aria-hidden="true">✦</span><b>${head}</b>
      <span class="tag">${last.exact ? "חיפוש מילים" : SEM.state === "ready" ? "חיפוש לפי משמעות + מילים" : "חיפוש מילים"}</span></div>${exactLine}${formsLine()}
    ${picks.length ? `<div class="extract">${picks.map(c => `<p>"${highlight(c.s, re)}"<button class="cite" data-open="${esc(D[c.d].id)}" title="${esc(D[c.d].title)}">${rank(c.d)}</button></p>`).join("")}</div>
    <div class="extract-note">המשפטים מועתקים כלשונם מתוך המסמכים. אין כאן ניסוח של מודל שפה. המספר מפנה לתוצאה ברשימה.</div>` : ""}`;
}

/* which word forms the morphological search matched, per query word */
function formsLine() {
  const fs = (last.hl?.forms || []).filter(f => !f.term.endsWith("*") && f.term.length >= 3 && tokenize(state.q).length <= 6);
  if (!fs.length) return "";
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
  return `<div class="forms-line" role="note"><span class="fl-ic" aria-hidden="true">אב</span><div>${rows.join("")}<div class="muted small">${morphOn ? "חיפוש מורפולוגי: תחיליות, נטיות ונגזרות. לחיצה על צורה מחפשת אותה בלבד." : "החיפוש המורפולוגי כבוי: נמצאה רק הצורה שנכתבה."}</div></div></div>`;
}

function renderList() {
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
    const t = SEM.passageText(last.passages.get(d), D, TEXT).replace(/\s+/g, " ");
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
function renderHistory() {
  $("#history").hidden = history.length < 2;
  $("#history").innerHTML = `<span>שאלות קודמות:</span>` + history.slice(1).map(h => `<button data-hist="${esc(h)}">${esc(h)}</button>`).join("");
}

/* ================= document ================= */
function openDoc(id, push = true, focusSimilar = false) {
  const doc = byId.get(id); if (!doc) return;
  const re = hlRegex(last.hl);
  $("#doc-title").innerHTML = highlight(doc.title, re);
  $("#doc-meta").innerHTML = `<span class="src s-${doc.source}">${esc(doc.src_label)}</span>${doc.date ? `<span>${fmtDate(doc.date)}</span>` : ""}${doc.court ? `<span>${esc(doc.court)}</span>` : ""}${doc.outcome ? `<span class="badge ${outcomeClass(doc.outcome)}">${esc(doc.outcome)}</span>` : ""}
    <span>${esc(doc.commissioner)}</span>${doc.case && doc.source !== "reports" ? `<span class="num">${({book: "פרק", opinions: "חוות דעת", commissioner: "עמדה"})[doc.source] || "תיק"} ${esc(doc.case)}</span>` : ""}${doc.source === "book" ? `<span>עמ' ${doc.page} בספר</span>` : doc.source === "reports" ? "" : `<span class="num muted">gov.il: ${esc(doc.id.replace(/^(auth|op|pos)-/, ""))}</span>`}${doc.pages ? `<span>${doc.pages} עמ'</span>` : ""}${doc.crumb ? `<span class="crumb">${esc(doc.crumb)}</span>` : ""}`;
  $("#doc-actions").innerHTML = (doc.file ? `<a href="${esc(doc.file)}" target="_blank" rel="noopener">פתיחת ${doc.ext.toUpperCase()}</a><a href="${esc(doc.file)}" download>הורדה</a>` : "")
    + (doc.gov ? `<a href="${esc(doc.gov)}" target="_blank" rel="noopener">המקור ב־gov.il</a>` : "")
    + `<button type="button" data-cite="${esc(doc.id)}">העתקת ציטוט</button><button type="button" data-copy="${esc(doc.id)}">העתקת קישור</button>`;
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
  const dlg = $("#doc");
  if (!dlg.open) dlg.showModal();
  $(".doc-main").scrollTop = 0;
  $("#find-in").value = "";
  docCur = {doc, marks: [], i: 0, waiting: txt === undefined};
  collectMarks(!focusSimilar);
  if (focusSimilar) setTimeout(() => $("#doc-similar").scrollIntoView({block: "nearest", behavior: "smooth"}), 120);
  if (push) writeHash(id);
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
function findInDoc(q) {
  const doc = docCur.doc; if (!doc) return;
  const txt = TEXT[doc.id] || "";
  const re = q ? new RegExp(reEsc(normalize(q).replace(/["']/g, "")), "giu") : hlRegex(last.hl);
  $("#doc-text").innerHTML = `<div class="warn">הטקסט חולץ אוטומטית מהקובץ. במסמכים ישנים ספרות עלולות להשתבש בגלל הגופן בקובץ המקורי; הנוסח המחייב הוא המסמך המקורי.</div>${highlight(txt, re)}`;
  setDocTab("text"); collectMarks();
}
function setDocTab(t) {
  $$(".doc-tabs button").forEach(b => b.classList.toggle("on", b.dataset.dt === t));
  $("#doc-text").hidden = t !== "text"; $("#doc-pdf").hidden = t !== "pdf";
  const fr = $("#doc-pdf iframe"); if (t === "pdf" && fr && !fr.src) fr.src = fr.dataset.src;
}
function closeDoc() { const d = $("#doc"); if (d.open) d.close(); const f = $("#doc-pdf iframe"); if (f) f.removeAttribute("src"); }
function citation(doc) {
  return `נציבות תלונות הציבור על שופטים, תמצית החלטה${doc.case ? ` מס' ${doc.case}` : ""}, "${doc.title}" (${fmtDate(doc.date)}). ${doc.gov || location.origin + location.pathname + "#doc=" + doc.id}`;
}

/* ================= views ================= */
function setView(v, push = true) {
  state.view = v;
  $$(".nav button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  const show = () => {
    $$(".view").forEach(s => s.hidden = s.id !== "view-" + v);
    if (v === "insights") { drawPerspective(); if (!$("#official").childElementCount) renderOfficial($("#official"), REL).catch(e => console.error(e)); }
    if (v === "quality") renderQuality();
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
    open: id => openDoc(id), filter: (k, v) => { state.f[k] = new Set([v]); setView("search"); search(); },
    filter2: o => { for (const [k, v] of Object.entries(o)) state.f[k] = new Set([v]); setView("search"); search(); },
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
    <ul class="small"><li><b>דצמבר 2026 · גרסה 4:</b> חיפוש מילים מוצא יחיד, רבים ונסמך גם כשסיומת המילה מתחלפת. למשל, "תלונה" ו"תלונות" מוצאות אותם מסמכים.</li><li><b>דצמבר 2026 · גרסה 3:</b> ארבעה מקורות נוספים (החלטות מלאות, חוות דעת, עמדות נציב, ספר ריכוז ההחלטות לפי פרקים); חיפוש מילים מדויקות עם צורות ונטיות ועם הופעות בתוך מילים; חיפוש בתוך מסמך פתוח; תיקון מילים שהודבקו בחילוץ מ־PDF.</li>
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
function writeHash(docId) {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  if (state.mode !== "smart") p.set("mode", state.mode);
  for (const [k, s] of Object.entries(state.f)) if (s.size) p.set(k, [...s].join("|"));
  if (state.y1) p.set("y1", state.y1); if (state.y2) p.set("y2", state.y2);
  if (state.sort !== "rel") p.set("sort", state.sort);
  if (state.view !== "search") p.set("view", state.view);
  if (state.view === "insights" && state.persp !== "map") p.set("p", state.persp);
  if (docId) p.set("doc", docId);
  const h = p.toString();
  history.length; window.history.replaceState(null, "", h ? "#" + h : location.pathname);
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  $("#q").value = p.get("q") || "";
  setMode(p.get("mode") || "smart", false);
  for (const k of Object.keys(state.f)) state.f[k] = new Set(p.get(k) ? p.get(k).split("|") : []);
  state.y1 = +p.get("y1") || null; state.y2 = +p.get("y2") || null;
  $("#y-from").value = state.y1 || ""; $("#y-to").value = state.y2 || "";
  $("#opt-sort").value = p.get("sort") || "rel";
  state.persp = p.get("p") || "map";
  return {view: p.get("view") || "search", doc: p.get("doc")};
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
  $("#qform").addEventListener("submit", e => { e.preventDefault(); search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth", block: "start"}); });
  $$(".modes button").forEach(b => b.onclick = () => setMode(b.dataset.mode));
  ["#opt-prefix", "#opt-fuzzy", "#opt-field", "#opt-sort"].forEach(s => $(s).addEventListener("change", () => search()));
  $("#syntax-btn").onclick = () => $("#guide").showModal();
  $("#guide").addEventListener("click", e => {
    if (e.target.id === "guide" || e.target.closest("[data-close-guide]")) { $("#guide").close(); return; }
    const ex = e.target.closest("[data-gq]");
    if (ex) { $("#guide").close(); $("#q").value = ex.dataset.gq; if (ex.dataset.gm) setMode(ex.dataset.gm); setView("search"); search(); }
  });
  const morphSync = () => { const on = $("#opt-prefix").checked || $("#opt-suffix").checked || $("#opt-derive").checked; $("#morph-btn").classList.toggle("on", on); $("#morph-btn").setAttribute("aria-pressed", on); };
  $("#morph-btn").onclick = () => { const on = $("#morph-btn").getAttribute("aria-pressed") !== "true"; ["#opt-prefix", "#opt-suffix", "#opt-derive", "#opt-substring"].forEach(x => $(x).checked = on); morphSync(); if (state.q) search(); };
  ["#opt-suffix", "#opt-derive", "#opt-substring"].forEach(x => $(x).addEventListener("change", () => search()));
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
    const el = e.target.closest("[data-open],[data-add],[data-rm],[data-q],[data-topic],[data-copy],[data-cite],[data-view],[data-dt],[data-ask],[data-hist],[data-dyk],[data-persp],[data-suggest],[data-exactonly],[data-srcf]");
    if (!el) return;
    if (el.dataset.open) { e.preventDefault(); openDoc(el.dataset.open, true, !!el.dataset.similar); }
    else if (el.dataset.add) { state.f[el.dataset.add] = new Set([...state.f[el.dataset.add], el.dataset.v]); closeDoc(); setView("search"); search(); }
    else if (el.dataset.rm) { if (el.dataset.rm === "years") { state.y1 = state.y2 = null; $("#y-from").value = $("#y-to").value = ""; } else state.f[el.dataset.rm].delete(el.dataset.v); search(); }
    else if (el.dataset.q !== undefined && el.dataset.q !== "") { $("#q").value = el.dataset.q; closeDoc(); setView("search"); search(); }
    else if (el.dataset.topic !== undefined && el.dataset.topic !== "") { state.f.topic = new Set([el.dataset.topic]); setView("search"); search(); }
    else if (el.dataset.copy) { navigator.clipboard?.writeText(location.origin + location.pathname + "#doc=" + encodeURIComponent(el.dataset.copy)); toast("הקישור הועתק"); }
    else if (el.dataset.cite) { navigator.clipboard?.writeText(citation(byId.get(el.dataset.cite))); toast("הציטוט הועתק"); }
    else if (el.dataset.view) { e.preventDefault(); closeDoc(); setView(el.dataset.view); }
    else if (el.dataset.dt) setDocTab(el.dataset.dt);
    else if (el.dataset.ask) { $("#q").value = el.dataset.ask; setMode("smart", false); search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth"}); }
    else if (el.dataset.hist) { $("#q").value = el.dataset.hist; search({fromHistory: true}); }
    else if (el.dataset.dyk !== undefined) applyDyk(STATS.insights[+el.dataset.dyk]);
    else if (el.dataset.persp) { state.persp = el.dataset.persp; drawPerspective(); writeHash(); }
    else if (el.dataset.suggest) { $("#q").value = el.dataset.suggest; search(); }
    else if (el.dataset.exactonly) { setMode("exact"); }
    else if (el.dataset.srcf) { state.f.src = state.f.src.has(el.dataset.srcf) && state.f.src.size === 1 ? new Set() : new Set([el.dataset.srcf]); search(); $(".convo").scrollIntoView({behavior: reduce ? "auto" : "smooth"}); }
  });
  $("#doc-close").onclick = closeDoc;
  let ft; $("#find-in").addEventListener("input", e => { clearTimeout(ft); ft = setTimeout(() => findInDoc(e.target.value.trim()), 200); });
  $("#find-in").addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); if (docCur.marks.length) { docCur.i = (docCur.i + (e.shiftKey ? -1 : 1) + docCur.marks.length) % docCur.marks.length; showFind(); } } });
  $("#find-next").onclick = () => { if (docCur.marks.length) { docCur.i = (docCur.i + 1) % docCur.marks.length; showFind(); } };
  $("#find-prev").onclick = () => { if (docCur.marks.length) { docCur.i = (docCur.i - 1 + docCur.marks.length) % docCur.marks.length; showFind(); } };
  $("#doc").addEventListener("close", () => writeHash());
  $("#doc").addEventListener("click", e => { if (e.target.id === "doc") closeDoc(); });
  document.addEventListener("keydown", e => {
    if (e.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); setView("search"); $("#q").focus(); }
    if (e.key === "Escape" && !$("#drawer").hidden) $("#drawer").hidden = true;
  });
  window.addEventListener("hashchange", () => { const {view, doc} = readHash(); search(); setView(view, false); if (doc && byId.has(doc)) openDoc(doc, false); else closeDoc(); });
  addEventListener("resize", () => { if (state.view === "insights" && state.persp !== "map") drawPerspective(); });
}
function exportCsv() {
  const rows = [["מזהה", "מספר תיק", "תאריך", "כותרת", "ערכאה", "תוצאה", "נציב", "סוגיות", "נושא", "קישור"]];
  for (const d of last.list) { const x = D[d]; rows.push([x.id, x.case, x.date, x.title, x.court, x.outcome, x.commissioner, x.issues.join("; "), shortLabel(TOPICS[x.topic]?.label), x.gov]); }
  const csv = "﻿" + rows.map(r => r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], {type: "text/csv"})); a.download = "decisions-search.csv"; a.click();
}

/* ================= boot ================= */
async function boot() {
  [D, TOPICS, STATS] = await Promise.all(["decisions", "topics", "stats"].map(f => fetch(`data/${f}.json?${REL}`).then(r => r.json())));
  const SITE = await fetch("data/site.json?" + REL).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  if (SITE.examples?.length) EXAMPLES = SITE.examples;
  D.forEach((d, i) => { byId.set(d.id, d); idx.set(d.id, i); (d.aliases || []).forEach(a => byId.set(a, d)); });
  ENG = new Engine(D);
  const ys = [...new Set(D.map(d => d.year).filter(Boolean))].sort();
  const o = `<option value="">—</option>` + ys.map(y => `<option>${y}</option>`).join("");
  $("#y-from").innerHTML = o; $("#y-to").innerHTML = o;
  renderTopics(); renderTerms(); counters(); heroNet(); typewriter(); bind(); dyk(0); video(); observeReveal();
  const {view, doc} = readHash();
  await search({fromHistory: true});
  setView(view, false);
  if (doc) openDoc(doc, false);
  // full texts are fetched on the first sign that someone is about to use them (see ensureTexts)
  ["pointerdown", "keydown", "focusin"].forEach(ev => addEventListener(ev, () => ensureTexts(), {once: true, passive: true, capture: true}));
  $("#qform").addEventListener("pointerenter", () => ensureTexts(), {once: true});
}

/* The full texts are about 5MB compressed. Reading the home page does not need them, so they load on the first touch,
   key press or pointer over the search box, and at once for a shared link to a search or a document. Until they are in,
   search covers titles, summaries and tags, says so, and refreshes itself. */
const texts = {state: "idle", promise: null};
function ensureTexts() { return texts.promise ||= loadTexts(); }
async function loadTexts() {
  const get = f => fetch(`data/${f}.json?` + REL).then(r => { if (!r.ok) throw new Error(f + " " + r.status); return r.json(); });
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
