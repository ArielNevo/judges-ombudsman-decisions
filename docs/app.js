/* מאגר תמציות החלטות – client-side search. No server, no language model.
   Index: inverted index over title / summary+tags / body with BM25 scoring.
   Hebrew: optional prefix matching (ו/ה/ב/ל/מ/ש/כ clusters), exact phrases, OR / NOT, wildcard, fuzzy. */
(() => {
"use strict";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;"}[c]));
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const PREFIXES = ["וכש","וש","וה","וב","ול","ומ","וכ","שה","שב","של","שמ","מה","בה","לה","כש","כה","ו","ה","ב","ל","מ","ש","כ"];
const STOP = new Set("של על את עם אל אם כי לא גם או אך רק זה זו זאת הוא היא הם הן כל כמו בין לפי אשר היה היתה יש אין כך כן עוד".split(" "));
const TOKEN_RE = /[א-תa-z0-9]+(?:["'][א-ת]+)?/g;
const LETTER = "[\\u05D0-\\u05EAa-zA-Z0-9]";
const FIELD_W = [3.0, 1.6, 1.0];          // title, head (summary+tags), body
const PAGE = 25;
const PALETTE = ["#2f6fdf","#e0662b","#1f9e74","#c7398b","#7d5fd3","#c99a06","#1aa3b8","#b5452f","#5c8a1e","#8e5b3e",
                 "#d9578f","#3b8bc2","#7f7f2a","#9b59b6","#16a085","#d35400","#2c3e50","#c0392b","#27ae60","#8e44ad"];

const normalize = s => String(s || "").replace(/[֑-ׇ]/g, "").replace(/״/g, '"').replace(/׳/g, "'")
  .replace(/[־–]/g, " ").toLowerCase();
const tokenize = s => (normalize(s).match(TOKEN_RE) || []).map(t => t.replace(/["']/g, ""));

let D = [], TOPICS = [], TEXT = {}, byId = new Map(), G = null;
let IDX = null;            // {post: Map(token -> Map(doc -> [t,h,b])), len: [[t,h,b]...], avg:[..], bases: Map(base -> Set(token))}
let state = {q: "", f: {court: new Set(), outcome: new Set(), issue: new Set(), topic: new Set(), law: new Set(), comm: new Set()}, y1: null, y2: null, sort: "rel", shown: PAGE};
let lastRes = {list: [], hl: null};

/* ---------------- index ---------------- */
function buildIndex(withBody) {
  const post = new Map(), len = [];
  const add = (tok, d, field) => {
    let m = post.get(tok);
    if (!m) post.set(tok, m = new Map());
    let a = m.get(d);
    if (!a) m.set(d, a = [0, 0, 0]);
    a[field]++;
  };
  D.forEach((doc, d) => {
    const fields = [doc.title, [doc.summary, doc.kw.join(" "), doc.issues.join(" "), doc.laws.join(" ")].join(" "), withBody ? (TEXT[doc.id] || "") : ""];
    const l = [0, 0, 0];
    fields.forEach((txt, fi) => { const ts = tokenize(txt); l[fi] = ts.length; ts.forEach(t => add(t, d, fi)); });
    len.push(l);
  });
  const avg = [0, 1, 2].map(i => len.reduce((s, l) => s + l[i], 0) / Math.max(1, len.length) || 1);
  const bases = new Map();
  const addBase = (b, t) => { let s = bases.get(b); if (!s) bases.set(b, s = new Set()); s.add(t); };
  for (const t of post.keys()) {
    addBase(t, t);
    if (/^[א-ת]/.test(t)) for (const p of PREFIXES) if (t.length - p.length >= 2 && t.startsWith(p)) addBase(t.slice(p.length), t);
  }
  IDX = {post, len, avg, bases, withBody};
}

function lev1(a, b, max) {           // bounded Levenshtein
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

function expand(term, opt) {
  const out = new Set();
  if (term.endsWith("*")) {
    const p = term.slice(0, -1);
    if (p.length < 2) return out;
    if (opt.prefix) { for (const [b, ts] of IDX.bases) if (b.startsWith(p)) ts.forEach(t => out.add(t)); }
    else for (const t of IDX.post.keys()) if (t.startsWith(p)) out.add(t);
    return out;
  }
  if (IDX.post.has(term)) out.add(term);
  if (opt.prefix && IDX.bases.has(term)) IDX.bases.get(term).forEach(t => out.add(t));
  if (opt.fuzzy && term.length >= 4) {
    const max = term.length >= 8 ? 2 : 1;
    const src = opt.prefix ? IDX.bases : null;
    if (src) { for (const [b, ts] of src) if (Math.abs(b.length - term.length) <= max && lev1(term, b, max) <= max) ts.forEach(t => out.add(t)); }
    else for (const t of IDX.post.keys()) if (Math.abs(t.length - term.length) <= max && lev1(term, t, max) <= max) out.add(t);
  }
  return out;
}

/* ---------------- query parsing ---------------- */
function parse(q) {
  const groups = [], neg = [];
  const re = /(-|NOT\s+)?(?:(כותרת|title|תקציר|head):)?("([^"]+)"|\S+)/gi;
  let m, pendingOr = false;
  while ((m = re.exec(q))) {
    const raw = m[3];
    if (/^(OR|\||או)$/i.test(raw) && !m[1]) { pendingOr = true; continue; }
    const isNeg = !!m[1];
    const field = m[2] ? (/^(כותרת|title)$/i.test(m[2]) ? 0 : 1) : null;
    let atom;
    if (m[4] !== undefined) {
      const toks = tokenize(m[4]);
      if (!toks.length) continue;
      atom = toks.length === 1 ? {type: "term", v: toks[0], field} : {type: "phrase", v: toks, field};
    } else {
      const star = raw.endsWith("*");
      const toks = tokenize(raw);
      if (!toks.length) continue;
      if (toks.length > 1) atom = {type: "phrase", v: toks, field};
      else atom = {type: "term", v: toks[0] + (star ? "*" : ""), field};
    }
    if (isNeg) { neg.push(atom); pendingOr = false; continue; }
    if (pendingOr && groups.length) groups[groups.length - 1].push(atom);
    else groups.push([atom]);
    pendingOr = false;
  }
  // drop function words unless they are the whole query or inside a phrase
  const kept = groups.filter(g => !(g.length === 1 && g[0].type === "term" && STOP.has(g[0].v)));
  return {groups: kept.length ? kept : groups, neg};
}

function fieldsFor(atom) {
  const glob = $("#opt-field").value;
  if (atom.field === 0 || glob === "title") return [0];
  if (atom.field === 1 || glob === "head") return [0, 1];
  return [0, 1, 2];
}

function scoreTokens(tokens, fields) {
  const per = new Map();           // doc -> [tf per field]
  for (const t of tokens) {
    const m = IDX.post.get(t); if (!m) continue;
    for (const [d, a] of m) {
      let s = per.get(d); if (!s) per.set(d, s = [0, 0, 0]);
      s[0] += a[0]; s[1] += a[1]; s[2] += a[2];
    }
  }
  const N = D.length, out = new Map();
  let df = 0;
  for (const [, s] of per) if (fields.some(f => s[f] > 0)) df++;
  const idf = Math.log(1 + (N - df + .5) / (df + .5));
  for (const [d, s] of per) {
    let sc = 0;
    for (const f of fields) {
      if (!s[f]) continue;
      const k1 = 1.2, b = .75, L = IDX.len[d][f] / IDX.avg[f];
      sc += FIELD_W[f] * idf * s[f] * (k1 + 1) / (s[f] + k1 * (1 - b + b * L));
    }
    if (sc > 0) out.set(d, sc);
  }
  return out;
}

function docText(d, fields) {
  const doc = D[d], parts = [];
  if (fields.includes(0)) parts.push(doc.title);
  if (fields.includes(1)) parts.push(doc.summary, doc.kw.join(" "), doc.issues.join(" "), doc.laws.join(" "));
  if (fields.includes(2)) parts.push(TEXT[doc.id] || "");
  return normalize(parts.join("\n")).replace(/["']/g, "");
}

function phraseRe(toks, opt) {
  const first = opt.prefix ? `(?:${PREFIXES.map(reEsc).join("|")})?` : "";
  return new RegExp(`(?<!${LETTER})${first}${toks.map(reEsc).join("[\\s\\p{P}]+")}(?!${LETTER})`, "gu");
}

function evalAtom(atom, opt, hl) {
  const fields = fieldsFor(atom);
  if (atom.type === "term") {
    const toks = expand(atom.v, opt);
    toks.forEach(t => hl.tokens.add(t));
    return scoreTokens(toks, fields);
  }
  // phrase: candidates contain every word, then verify order with a regex
  let cand = null;
  atom.v.forEach((w, i) => {
    const toks = i === 0 ? expand(w, opt) : new Set([w]);
    const s = new Set();
    toks.forEach(t => { const m = IDX.post.get(t); if (m) m.forEach((_, d) => s.add(d)); });
    cand = cand ? new Set([...cand].filter(d => s.has(d))) : s;
  });
  const re = phraseRe(atom.v, opt);
  hl.phrases.push(re);
  const out = new Map();
  for (const d of cand || []) {
    const n = (docText(d, fields).match(re) || []).length;
    if (n) out.set(d, (2 + Math.log(1 + n)) * (fields.length === 1 ? 2 : 1));
  }
  return out;
}

function runQuery(q) {
  const opt = {prefix: $("#opt-prefix").checked, fuzzy: $("#opt-fuzzy").checked};
  const hl = {tokens: new Set(), phrases: []};
  const {groups, neg} = parse(q);
  let scores = null;
  if (!groups.length) {
    scores = new Map(D.map((_, d) => [d, 0]));
  } else {
    for (const g of groups) {
      const gs = new Map();
      for (const atom of g) for (const [d, s] of evalAtom(atom, opt, hl)) gs.set(d, (gs.get(d) || 0) + s);
      if (scores === null) scores = gs;
      else { const nx = new Map(); for (const [d, s] of scores) if (gs.has(d)) nx.set(d, s + gs.get(d)); scores = nx; }
    }
  }
  for (const atom of neg) for (const d of evalAtom(atom, opt, {tokens: new Set(), phrases: []}).keys()) scores.delete(d);
  return {scores, hl, empty: !groups.length};
}

/* ---------------- filters / facets ---------------- */
const FACETS = {
  court: {el: "#f-court", get: d => [d.court || "לא זוהה"]},
  outcome: {el: "#f-outcome", get: d => [d.outcome || "ללא קובץ"]},
  issue: {el: "#f-issue", get: d => d.issues},
  topic: {el: "#f-topic", get: d => [String(d.topic)], label: v => TOPICS[+v] ? TOPICS[+v].label : v},
  law: {el: "#f-law", get: d => d.laws},
  comm: {el: "#f-comm", get: d => [d.commissioner || "—"]},
};
function passFacets(doc, except) {
  for (const [k, fc] of Object.entries(FACETS)) {
    if (k === except) continue;
    const sel = state.f[k];
    if (sel.size && !fc.get(doc).some(v => sel.has(v))) return false;
  }
  return true;
}
function passYears(doc) {
  if (state.y1 && (!doc.year || doc.year < state.y1)) return false;
  if (state.y2 && (!doc.year || doc.year > state.y2)) return false;
  return true;
}

function renderFacets(base) {
  for (const [k, fc] of Object.entries(FACETS)) {
    const counts = new Map();
    for (const d of base) {
      const doc = D[d];
      if (!passYears(doc) || !passFacets(doc, k)) continue;
      for (const v of fc.get(doc)) counts.set(v, (counts.get(v) || 0) + 1);
    }
    const all = new Map();
    D.forEach(doc => fc.get(doc).forEach(v => all.set(v, (all.get(v) || 0) + 1)));
    const vals = [...all.keys()].sort((a, b) => (counts.get(b) || 0) - (counts.get(a) || 0) || all.get(b) - all.get(a));
    $(fc.el).innerHTML = vals.map(v => {
      const n = counts.get(v) || 0, on = state.f[k].has(v);
      return `<label class="${n || on ? "" : "zero"}"><input type="checkbox" data-f="${k}" value="${esc(v)}" ${on ? "checked" : ""}>
        <span>${esc(fc.label ? fc.label(v) : v)}</span><span class="n">${n}</span></label>`;
    }).join("");
  }
  // year histogram
  const ys = D.map(d => d.year).filter(Boolean), y0 = Math.min(...ys), y9 = Math.max(...ys);
  const cnt = {};
  for (const d of base) { const doc = D[d]; if (doc.year && passFacets(doc)) cnt[doc.year] = (cnt[doc.year] || 0) + 1; }
  const mx = Math.max(1, ...Object.values(cnt));
  let h = "";
  for (let y = y0; y <= y9; y++) {
    const n = cnt[y] || 0, inr = (!state.y1 || y >= state.y1) && (!state.y2 || y <= state.y2);
    h += `<div class="${inr ? "in" : ""}" data-y="${y}" title="${y}: ${n}" style="height:${Math.max(2, 46 * n / mx)}px"></div>`;
  }
  $("#year-hist").innerHTML = h;
}

/* ---------------- search + render ---------------- */
function search(keepPage) {
  const q = $("#q").value.trim();
  state.q = q;
  state.sort = $("#opt-sort").value;
  if (!keepPage) state.shown = PAGE;
  const m = q.match(/^#(\S+)$/);
  if (m && byId.has(m[1])) { openDoc(m[1]); return; }
  const {scores, hl, empty} = runQuery(q);
  const base = [...scores.keys()];
  let list = base.filter(d => passYears(D[d]) && passFacets(D[d]));
  const byDate = (a, b) => (D[b].date || "").localeCompare(D[a].date || "");
  if (state.sort === "new" || (state.sort === "rel" && empty)) list.sort(byDate);
  else if (state.sort === "old") list.sort((a, b) => -byDate(a, b));
  else list.sort((a, b) => scores.get(b) - scores.get(a) || byDate(a, b));
  lastRes = {list, hl: empty ? null : hl};
  renderFacets(base);
  renderList();
  renderActive();
  writeHash();
  if (!$("#view-graph").hidden) drawGraph();
}

function hlRegex(hl) {
  if (!hl) return null;
  const toks = [...hl.tokens].sort((a, b) => b.length - a.length).slice(0, 400);
  const parts = toks.map(reEsc);
  hl.phrases.forEach(re => parts.unshift(re.source.replace(/^\(\?<!.*?\)/, "").replace(/\(\?!.*?\)$/, "")));
  if (!parts.length) return null;
  return new RegExp(`(?<!${LETTER})(${parts.join("|")})(?!${LETTER})`, "giu");
}
function highlight(text, re) {
  if (!re) return esc(text);
  let out = "", last = 0;
  const src = String(text);
  const norm = src.replace(/[֑-ׇ]/g, "");
  if (norm.length !== src.length) return esc(src);
  for (const m of src.matchAll(re)) {
    out += esc(src.slice(last, m.index)) + "<mark>" + esc(m[0]) + "</mark>";
    last = m.index + m[0].length;
  }
  return out + esc(src.slice(last));
}
function snippet(doc, re) {
  const body = TEXT[doc.id] || "";
  if (re && body) {
    const pos = [];
    for (const m of body.matchAll(re)) { if (!pos.length || m.index - pos[pos.length - 1] > 240) pos.push(m.index); if (pos.length === 3) break; }
    if (pos.length) {
      return pos.map(p => {
        const a = Math.max(0, body.lastIndexOf(" ", Math.max(0, p - 110)));
        const b = body.indexOf(" ", Math.min(body.length, p + 150));
        return highlight(body.slice(a, b < 0 ? body.length : b).replace(/\s+/g, " ").trim(), re);
      }).join(' <span class="gap">…</span> ');
    }
  }
  const s = doc.summary || body.slice(0, 300);
  return highlight(s.length > 330 ? s.slice(0, 330) + "…" : s, re);
}
const outcomeClass = o => o === "מוצדקת" ? "o-ok" : o === "לא מוצדקת" ? "o-bad" : /בחלקה|הערה/.test(o) ? "o-part" : "o-neutral";
const fmtDate = s => s ? s.split("-").reverse().join(".") : "ללא תאריך";
const kb = n => n > 1e6 ? (n / 1048576).toFixed(1) + "MB" : Math.round(n / 1024) + "KB";

function renderList() {
  const {list} = lastRes;
  const re = hlRegex(lastRes.hl);
  $("#rcount").textContent = `${list.length.toLocaleString("he-IL")} החלטות` + (state.q ? ` עבור "${state.q}"` : "");
  if (!list.length) {
    $("#list").innerHTML = `<li class="empty">לא נמצאו החלטות. נסו מילים אחרות, הפעילו "סבילות לשגיאות הקלדה", או נקו את הסינון.</li>`;
    $("#more").hidden = true; return;
  }
  $("#list").innerHTML = list.slice(0, state.shown).map(d => {
    const doc = D[d];
    return `<li class="item">
      <div class="meta"><span>${fmtDate(doc.date)}</span>${doc.court ? `<span>${esc(doc.court)}</span>` : ""}
        ${doc.outcome ? `<span class="badge ${outcomeClass(doc.outcome)}">${esc(doc.outcome)}</span>` : ""}
        <span>${esc(doc.commissioner)}</span><span class="muted">#${esc(doc.id)}</span></div>
      <h3><a href="#doc=${encodeURIComponent(doc.id)}" data-open="${esc(doc.id)}">${highlight(doc.title, re)}</a></h3>
      <div class="snip">${snippet(doc, re)}</div>
      <div class="chips">${doc.issues.slice(0, 4).map(i => `<button class="chip" data-add="issue" data-v="${esc(i)}">${esc(i)}</button>`).join("")}
        <button class="chip" data-add="topic" data-v="${doc.topic}">◈ ${esc(TOPICS[doc.topic]?.label || "")}</button></div>
      <div class="row-actions">
        <a href="#doc=${encodeURIComponent(doc.id)}" data-open="${esc(doc.id)}">פתיחה</a>
        ${doc.file ? `<a href="${esc(doc.file)}" target="_blank" rel="noopener">${doc.ext.toUpperCase()} (${kb(doc.size)})</a>` : `<span class="muted">פורסם ללא קובץ</span>`}
        ${doc.gov ? `<a href="${esc(doc.gov)}" target="_blank" rel="noopener">המקור ב־gov.il</a>` : ""}
        <button class="link" data-sim="${esc(doc.id)}">החלטות דומות</button>
      </div></li>`;
  }).join("");
  $("#more").hidden = list.length <= state.shown;
}

function renderActive() {
  const chips = [];
  for (const [k, set] of Object.entries(state.f)) for (const v of set)
    chips.push(`<button data-rm="${k}" data-v="${esc(v)}">✕ ${esc(FACETS[k].label ? FACETS[k].label(v) : v)}</button>`);
  if (state.y1 || state.y2) chips.push(`<button data-rm="years">✕ ${state.y1 || "…"}–${state.y2 || "…"}</button>`);
  $("#active").innerHTML = chips.join("");
}

/* ---------------- document dialog ---------------- */
function openDoc(id, push = true) {
  const doc = byId.get(id); if (!doc) return;
  const re = hlRegex(lastRes.hl);
  $("#doc-title").innerHTML = highlight(doc.title, re);
  $("#doc-meta").innerHTML = `<span>${fmtDate(doc.date)}</span>${doc.court ? `<span>${esc(doc.court)}</span>` : ""}
    ${doc.outcome ? `<span class="badge ${outcomeClass(doc.outcome)}">${esc(doc.outcome)}</span>` : ""}<span>${esc(doc.commissioner)}</span><span>#${esc(doc.id)}</span>
    ${doc.pages ? `<span>${doc.pages} עמ'</span>` : ""}`;
  $("#doc-actions").innerHTML = (doc.file ? `<a href="${esc(doc.file)}" target="_blank" rel="noopener">פתיחת ${doc.ext.toUpperCase()}</a><a href="${esc(doc.file)}" download>הורדה</a>` : "")
    + (doc.gov ? `<a href="${esc(doc.gov)}" target="_blank" rel="noopener">המקור ב־gov.il</a>` : "")
    + `<button type="button" data-copy="${esc(doc.id)}">העתקת קישור</button>`;
  $("#doc-summary").innerHTML = doc.summary ? `<b>${doc.sk === "פתיחה" ? "פסקת הפתיחה" : "תקציר"}</b>${highlight(doc.summary, re)}` : "";
  const txt = TEXT[doc.id];
  $("#doc-text").innerHTML = (txt === undefined ? `<p class="muted">הטקסט המלא עדיין נטען…</p>` :
    txt ? `<div class="warn">הטקסט חולץ אוטומטית מהקובץ ועלול לכלול שיבושים (בעיקר בספרות ובסוגריים). הנוסח המחייב הוא המסמך המקורי.</div>${highlight(txt, re)}`
        : `<p class="muted">ההחלטה פורסמה באתר gov.il ללא קובץ מצורף.</p>`);
  $("#doc-pdf").innerHTML = doc.file && doc.ext === "pdf" ? `<iframe title="${esc(doc.title)}" loading="lazy" data-src="${esc(doc.file)}"></iframe>` :
    doc.file ? `<p>קובץ Word – <a href="${esc(doc.file)}" download>הורדה</a></p>` : `<p class="muted">אין קובץ.</p>`;
  setDocTab("text");
  const tg = (label, k, vals, fmt) => vals.length ? `<div class="taggroup"><b>${label}</b><div class="chips">${vals.map(v =>
    `<button class="chip" data-add="${k}" data-v="${esc(v)}">${esc(fmt ? fmt(v) : v)}</button>`).join("")}</div></div>` : "";
  $("#doc-tags").innerHTML = tg("נושא", "topic", [String(doc.topic)], v => TOPICS[+v]?.label) + tg("סוגיות", "issue", doc.issues)
    + tg("חקיקה", "law", doc.laws) + (doc.kw.length ? `<div class="taggroup"><b>מילות מפתח</b><div class="chips">${doc.kw.map(k =>
      `<button class="chip" data-q="${esc(k)}">${esc(k)}</button>`).join("")}</div></div>` : "");
  $("#doc-similar").innerHTML = doc.similar.map(([o, s]) => {
    const od = byId.get(o); if (!od) return "";
    return `<li><a href="#doc=${encodeURIComponent(o)}" data-open="${esc(o)}">${esc(od.title)}</a> <span class="muted small">${fmtDate(od.date)} · ${Math.round(s * 100)}%</span></li>`;
  }).join("");
  const dlg = $("#doc");
  if (!dlg.open) dlg.showModal();
  $(".doc-main").scrollTop = 0;
  const mk = $("#doc-text mark");
  if (mk) setTimeout(() => mk.scrollIntoView({block: "center"}), 30);
  if (push) writeHash(id);
}
function setDocTab(t) {
  $$(".doc-tabs button").forEach(b => b.classList.toggle("on", b.dataset.dt === t));
  $("#doc-text").hidden = t !== "text"; $("#doc-pdf").hidden = t !== "pdf";
  const fr = $("#doc-pdf iframe");
  if (t === "pdf" && fr && !fr.src) fr.src = fr.dataset.src;
}

/* ---------------- topics ---------------- */
function renderTopics() {
  $("#topics").innerHTML = TOPICS.map(t => {
    const total = t.outcomes.reduce((s, [, n]) => s + n, 0) || 1;
    const bar = t.outcomes.map(([o, n]) => `<span title="${esc(o)}: ${n}" style="width:${100 * n / total}%;background:${
      o === "מוצדקת" ? "var(--ok)" : o === "לא מוצדקת" ? "var(--bad)" : /בחלקה|הערה/.test(o) ? "var(--part)" : "var(--neutral)"}"></span>`).join("");
    return `<article class="card" style="--c:${PALETTE[t.id % PALETTE.length]}">
      <h3>${esc(t.label)}</h3>
      <div class="meta"><span>${t.size} החלטות</span>${t.years ? `<span>${t.years[0]}–${t.years[1]}</span>` : ""}
        <span>${esc(t.courts.slice(0, 3).map(([c, n]) => `${c} ${n}`).join(" · "))}</span></div>
      <div class="bar" aria-label="התפלגות תוצאות">${bar}</div>
      <div class="chips">${t.keywords.slice(0, 8).map(k => `<button class="chip" data-q="${esc(k)}">${esc(k)}</button>`).join("")}</div>
      <ol>${t.representative.slice(0, 3).map(id => { const d = byId.get(id); return d ? `<li><a href="#doc=${encodeURIComponent(id)}" data-open="${esc(id)}">${esc(d.title)}</a></li>` : ""; }).join("")}</ol>
      <button class="btn" data-topic="${t.id}">כל ${t.size} ההחלטות בנושא</button>
    </article>`;
  }).join("");
}

/* ---------------- graph ---------------- */
let gView = null;
async function drawGraph() {
  if (!G) {
    G = await fetch("data/graph.json").then(r => r.json());
    $("#glegend").innerHTML = TOPICS.map(t => `<span data-topic="${t.id}"><i style="background:${PALETTE[t.id % PALETTE.length]}"></i>${esc(t.label)} (${t.size})</span>`).join("");
  }
  const cv = $("#graph"), box = cv.parentElement, dpr = window.devicePixelRatio || 1;
  const W = box.clientWidth, H = box.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const ctx = cv.getContext("2d"); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pad = 24, P = {};
  for (const [id, [x, y]] of Object.entries(G.pos)) P[id] = [pad + x * (W - 2 * pad), pad + y * (H - 2 * pad)];
  const hits = lastRes.hl || [...Object.values(state.f)].some(s => s.size) || state.y1 || state.y2 ? new Set(lastRes.list.map(d => D[d].id)) : null;
  const dark = matchMedia("(prefers-color-scheme: dark)").matches;
  ctx.clearRect(0, 0, W, H);
  ctx.lineWidth = .6; ctx.strokeStyle = dark ? "rgba(200,210,230,.10)" : "rgba(30,40,60,.10)";
  ctx.beginPath();
  for (const [a, b] of G.edges) { if (!P[a] || !P[b]) continue; ctx.moveTo(...P[a]); ctx.lineTo(...P[b]); }
  ctx.stroke();
  const nodes = [];
  for (const doc of D) {
    const p = P[doc.id]; if (!p) continue;
    const on = !hits || hits.has(doc.id);
    ctx.globalAlpha = on ? .95 : .15;
    ctx.fillStyle = PALETTE[doc.topic % PALETTE.length];
    ctx.beginPath(); ctx.arc(p[0], p[1], hits && on ? 5.5 : 4, 0, Math.PI * 2); ctx.fill();
    if (hits && on) { ctx.lineWidth = 1.2; ctx.strokeStyle = dark ? "#fff" : "#111"; ctx.stroke(); }
    nodes.push([p[0], p[1], doc.id]);
  }
  ctx.globalAlpha = 1;
  gView = nodes;
}
function nearest(ev) {
  if (!gView) return null;
  const r = $("#graph").getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
  let best = null, bd = 81;
  for (const n of gView) { const d = (n[0] - x) ** 2 + (n[1] - y) ** 2; if (d < bd) { bd = d; best = n; } }
  return best && {n: best, x, y};
}

/* ---------------- state <-> URL ---------------- */
function writeHash(docId) {
  const p = new URLSearchParams();
  if (state.q) p.set("q", state.q);
  for (const [k, s] of Object.entries(state.f)) if (s.size) p.set(k, [...s].join("|"));
  if (state.y1) p.set("y1", state.y1); if (state.y2) p.set("y2", state.y2);
  if (state.sort !== "rel") p.set("sort", state.sort);
  const view = $$(".tabs button").find(b => b.classList.contains("on"))?.dataset.view;
  if (view && view !== "search") p.set("view", view);
  if (docId) p.set("doc", docId);
  const h = p.toString();
  history.replaceState(null, "", h ? "#" + h : location.pathname);
}
function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  $("#q").value = p.get("q") || "";
  for (const k of Object.keys(state.f)) state.f[k] = new Set(p.get(k) ? p.get(k).split("|") : []);
  state.y1 = +p.get("y1") || null; state.y2 = +p.get("y2") || null;
  $("#y-from").value = state.y1 || ""; $("#y-to").value = state.y2 || "";
  $("#opt-sort").value = p.get("sort") || "rel";
  return {view: p.get("view"), doc: p.get("doc")};
}

function setView(v) {
  $$(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === v));
  $$(".view").forEach(s => s.hidden = s.id !== "view-" + v);
  if (v === "graph") drawGraph();
  writeHash();
}

/* ---------------- events ---------------- */
function bind() {
  $("#qform").addEventListener("submit", e => { e.preventDefault(); search(); });
  let t; $("#q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(search, 250); });
  ["#opt-prefix", "#opt-fuzzy", "#opt-field", "#opt-sort"].forEach(s => $(s).addEventListener("change", () => search()));
  $("#syntax-btn").onclick = () => $("#syntax").hidden = !$("#syntax").hidden;
  $(".filters").addEventListener("change", e => {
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
  document.addEventListener("click", e => {
    const el = e.target.closest("[data-open],[data-add],[data-rm],[data-q],[data-topic],[data-sim],[data-copy],[data-view],[data-dt]");
    if (!el) return;
    if (el.dataset.open) { e.preventDefault(); openDoc(el.dataset.open); }
    else if (el.dataset.add) { state.f[el.dataset.add].add(el.dataset.v); closeDoc(); setView("search"); search(); }
    else if (el.dataset.rm) { if (el.dataset.rm === "years") { state.y1 = state.y2 = null; $("#y-from").value = $("#y-to").value = ""; } else state.f[el.dataset.rm].delete(el.dataset.v); search(); }
    else if (el.dataset.q) { $("#q").value = el.dataset.q.includes(" ") ? `"${el.dataset.q}"` : el.dataset.q; closeDoc(); setView("search"); search(); }
    else if (el.dataset.topic !== undefined && el.dataset.topic !== "") { state.f.topic = new Set([el.dataset.topic]); setView("search"); search(); window.scrollTo(0, 0); }
    else if (el.dataset.sim) openDoc(el.dataset.sim) || setTimeout(() => $("#doc-similar").scrollIntoView({block: "nearest"}), 50);
    else if (el.dataset.copy) { navigator.clipboard?.writeText(location.origin + location.pathname + "#doc=" + encodeURIComponent(el.dataset.copy)); el.textContent = "הקישור הועתק"; }
    else if (el.dataset.view) setView(el.dataset.view);
    else if (el.dataset.dt) setDocTab(el.dataset.dt);
  });
  $("#doc-close").onclick = closeDoc;
  $("#doc").addEventListener("close", () => writeHash());
  $("#doc").addEventListener("click", e => { if (e.target.id === "doc") closeDoc(); });
  document.addEventListener("keydown", e => {
    if (e.key === "/" && document.activeElement.tagName !== "INPUT") { e.preventDefault(); setView("search"); $("#q").focus(); }
  });
  const cv = $("#graph");
  cv.addEventListener("mousemove", e => {
    const h = nearest(e), tip = $("#gtip");
    if (!h) { tip.hidden = true; cv.style.cursor = "crosshair"; return; }
    const d = byId.get(h.n[2]);
    tip.hidden = false; tip.innerHTML = `<b>${esc(d.title)}</b><br>${fmtDate(d.date)} · ${esc(TOPICS[d.topic]?.label || "")}`;
    tip.style.left = Math.min(h.x + 12, cv.clientWidth - 370) + "px"; tip.style.top = (h.y + 12) + "px"; cv.style.cursor = "pointer";
  });
  cv.addEventListener("mouseleave", () => $("#gtip").hidden = true);
  cv.addEventListener("click", e => { const h = nearest(e); if (h) openDoc(h.n[2]); });
  window.addEventListener("resize", () => { if (!$("#view-graph").hidden) drawGraph(); });
  window.addEventListener("hashchange", () => {
    const {view, doc} = readHash();
    search(); setView(view || "search");
    if (doc && byId.has(doc)) openDoc(doc, false); else closeDoc();
  });
}
function closeDoc() { const d = $("#doc"); if (d.open) d.close(); const f = $("#doc-pdf iframe"); if (f) f.removeAttribute("src"); }

function exportCsv() {
  const rows = [["מזהה", "תאריך", "כותרת", "ערכאה", "תוצאה", "נציב", "סוגיות", "נושא", "קישור"]];
  for (const d of lastRes.list) { const x = D[d]; rows.push([x.id, x.date, x.title, x.court, x.outcome, x.commissioner, x.issues.join("; "), TOPICS[x.topic]?.label, x.gov]); }
  const csv = "﻿" + rows.map(r => r.map(v => `"${String(v ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], {type: "text/csv"})); a.download = "decisions-search.csv"; a.click();
}

/* ---------------- boot ---------------- */
async function boot() {
  [D, TOPICS] = await Promise.all([fetch("data/decisions.json").then(r => r.json()), fetch("data/topics.json").then(r => r.json())]);
  D.forEach(d => byId.set(d.id, d));
  $("#count-all").textContent = D.length;
  const ys = [...new Set(D.map(d => d.year).filter(Boolean))].sort();
  const opts = `<option value="">—</option>` + ys.map(y => `<option>${y}</option>`).join("");
  $("#y-from").innerHTML = opts; $("#y-to").innerHTML = opts;
  $("#fetched").textContent = "דצמבר 2026";
  buildIndex(false);
  renderTopics();
  bind();
  const {view, doc} = readHash();
  search();
  if (view) setView(view);
  if (doc) openDoc(doc, false);
  try {
    TEXT = await fetch("data/texts.json").then(r => r.json());
    buildIndex(true);
    $("#index-status").textContent = "חיפוש בטקסט המלא פעיל";
    search(true);
    if ($("#doc").open && doc) openDoc(doc, false);
  } catch (e) { $("#index-status").textContent = "לא ניתן לטעון את הטקסט המלא; החיפוש פועל על כותרות ותקצירים"; }
}
boot();
})();
