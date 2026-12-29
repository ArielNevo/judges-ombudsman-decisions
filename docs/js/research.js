/* Tools for lawyers and researchers: a page for every law the documents name, up to three documents side by side, and a table to export.
   Loaded only when the view is opened. Everything is counted in the browser from the site's own data; the search does not know this file. */
let C, D, L, at, lawsOf, st;
const DEF = {tool: "laws", law: "", sec: "", kind: "", n: "15", ids: "", src: "", y0: "", y1: "", court: "", outcome: "", issue: "", tlaw: "", comm: "", from: "", cols: "date,kind,no,title,outcome", sort: "new"};
const TOOLS = {
  laws: ["עמוד לכל חוק", "חוק, תקנות או כללי אתיקה, והמסמכים במאגר שמזכירים אותם: באילו סעיפים הם עוסקים, ואילו חוקים מופיעים לצידם."],
  compare: ["השוואה בין מסמכים", "שניים או שלושה מסמכים זה ליד זה: הפרטים, הסוגיות והחוקים, ומה משותף להם."],
  table: ["טבלת מחקר", "בוחרים אילו מסמכים ואילו עמודות, ומורידים קובץ שנפתח ב־Excel. לכל שורה מצורף קישור למסמך."],
};
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k), $ = s => document.querySelector(s), nf = n => n.toLocaleString("he-IL"), many = (n, one, more) => n === 1 ? one : `${nf(n)} ${more}`;
const year = d => d.year ? String(d.year) : "", clean = (l, v) => l.includes(v) ? v : "";
const uniq = f => { const m = new Map(); D.forEach(d => [].concat(f(d) || []).filter(Boolean).forEach(v => m.set(v, (m.get(v) || 0) + 1))); return [...m].sort((a, b) => b[1] - a[1]); };
const lawName = x => x.n + (x.y ? `, ${x.y}` : "");
const secName = n => /^תקנות/.test(n) ? "תקנה" : /^כללי/.test(n) ? "כלל" : "סעיף", secNames = n => ({"תקנה": "תקנות", "כלל": "כללים", "סעיף": "סעיפים"})[secName(n)];
const FILTERS = [["src", "סוג המסמך", d => d.src_label], ["court", "ערכאה", d => d.court], ["outcome", "תוצאה", d => d.outcome], ["issue", "סוגיה", d => d.issues], ["tlaw", "חוק", d => (lawsOf.get(d.id) || []).map(x => L[x[0]].n)], ["comm", "נציב", d => d.commissioner]];

export async function start(ctx) {
  C = ctx; D = C.D; const box = $("#research");
  L = await C.data("statutes"); at = new Map(L.map((x, i) => [x.n, i])); lawsOf = new Map();
  L.forEach((x, i) => x.d.forEach(([id, n, s]) => { if (!lawsOf.has(id)) lawsOf.set(id, []); lawsOf.get(id).push([i, n, s]); }));
  box.addEventListener("click", click); box.addEventListener("change", change);
  box.addEventListener("submit", e => { e.preventDefault(); addDoc(); });
}
/** the address decides what is shown; whatever it says that does not exist is dropped */
export function show(p) {
  const q = new URLSearchParams(p || ""); st = {}; for (const k in DEF) st[k] = q.get(k) ?? DEF[k];
  if (!own(TOOLS, st.tool)) st.tool = "laws";
  if (!at.has(st.law)) { st.law = L[0].n; st.sec = st.kind = ""; }
  if (!L[at.get(st.law)].d.some(x => x[2].some(s => s[0] === st.sec))) st.sec = "";
  st.n = String(Math.max(15, Math.min(2000, +st.n || 15)));
  st.ids = [...new Set(st.ids.split(",").map(x => C.moved[x] || x))].filter(x => C.byId.has(x)).slice(0, 3).join(",");
  for (const [k, , f] of FILTERS) st[k] = clean(uniq(f).map(x => x[0]), st[k]);
  for (const k of ["y0", "y1"]) st[k] = /^\d{4}$/.test(st[k]) ? st[k] : "";
  st.cols = st.cols.split(",").filter(k => own(COL, k)).join(",") || DEF.cols; if (!own(SORTS, st.sort) || (st.sort === "found" && !st.from)) st.sort = "new";
  draw();
}
function chosen() { return (st?.ids || "").split(",").filter(Boolean); }
/** the search results changed while the table shows them */
export const refresh = () => { if (st?.tool === "table") draw(); };
const keep = () => { const p = new URLSearchParams(); for (const k in DEF) if (st[k] !== DEF[k] && !(k === "law" && st.law === L[0].n)) p.set(k, st[k]); return p.toString(); };
const set = o => { Object.assign(st, o); if (!st.from && st.sort === "found") st.sort = "new"; C.address(keep()); draw(); };
const opts = (list, cur, first) => `<option value="">${first}</option>` + list.map(([v, t]) => `<option value="${C.esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${C.esc(t)}</option>`).join("");
const link = d => `<a href="#doc=${encodeURIComponent(d.id)}" data-open="${C.esc(d.id)}">${C.esc(d.title)}</a>`;

function draw() {
  const focus = document.activeElement?.id, e = C.esc;
  $("#rs-title").textContent = TOOLS[st.tool][0]; $("#rs-lede").textContent = TOOLS[st.tool][1];
  $("#research").innerHTML = `<div class="quick" role="group" aria-label="כלי מחקר">${Object.entries(TOOLS).map(([k, [t]]) => `<button type="button" id="rs-t-${k}" data-tool="${k}" aria-pressed="${k === st.tool}">${e(t)}</button>`).join("")}</div>${({laws, compare, table})[st.tool]()}`;
  if (focus) document.getElementById(focus)?.focus({preventScroll: true});
}

/* ---------- a page for every law ---------- */
function laws() {
  const e = C.esc, me = at.get(st.law), x = L[me], groups = [...new Set(L.map(y => y.g))], kinds = new Map();
  const secs = new Map(); x.d.forEach(([, , s]) => s.forEach(([k]) => secs.set(k, (secs.get(k) || 0) + 1)));
  const top = [...secs].sort((a, b) => b[1] - a[1] || parseInt(a[0]) - parseInt(b[0])).slice(0, 12), inSec = x.d.filter(r => !st.sec || r[2].some(s => s[0] === st.sec));
  inSec.forEach(([id]) => { const k = C.byId.get(id).src_label; kinds.set(k, (kinds.get(k) || 0) + 1); }); if (!kinds.has(st.kind)) st.kind = "";
  const list = inSec.filter(([id]) => !st.kind || C.byId.get(id).src_label === st.kind).sort((a, b) => order(a) - order(b) || b[1] - a[1] || C.byId.get(b[0]).year - C.byId.get(a[0]).year);
  const near = new Map(); x.d.forEach(([id]) => lawsOf.get(id).forEach(([i]) => { if (i !== me) near.set(i, (near.get(i) || 0) + 1); }));
  const one = secName(x.n);
  return `<div class="rs-bar"><label>החוק<select id="rs-law" data-st="law">${groups.map(g => `<optgroup label="${e(g)}">${L.filter(y => y.g === g).map(y => `<option value="${e(y.n)}"${y.n === x.n ? " selected" : ""}>${e(lawName(y))} (${nf(y.d.length)})</option>`).join("")}</optgroup>`).join("")}</select></label></div>
  <section class="rs-card"><h3>${e(lawName(x))}</h3><p>${many(x.d.length, "מסמך אחד מזכיר", "מסמכים מזכירים")} אותו.</p>
    ${top.length ? `<h4>${secNames(x.n)} שהמסמכים מצטטים</h4><ul class="rs-secs">${top.map(([k, n]) => `<li><button type="button" id="rs-s-${e(k)}" data-sec="${e(k)}" aria-pressed="${k === st.sec}"><span>${one} ${e(k)}</span><i style="width:${Math.max(3, 100 * n / top[0][1])}%"></i><b class="num">${nf(n)}</b></button></li>`).join("")}</ul>` : `<p class="muted small">לא זוהו הפניות לסעיפים מסוימים.</p>`}
    <p class="muted small">סעיף נספר רק כששם החוק כתוב מיד אחריו. הפניה כמו "סעיף 17 לחוק", בלי שם, לא נספרה. הזיהוי נעשה בכללי מילים וייתכנו החמצות.</p></section>
  <section class="rs-card"><h3 id="rs-lh">המסמכים${st.sec ? `, ${one} ${e(st.sec)}` : ""}</h3>
    <div class="quick" role="group" aria-label="סוג המסמך">${[["", "כל הסוגים", inSec.length], ...[...kinds].sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, k, n])].map(([k, t, n], i) => `<button type="button" id="rs-k-${i}" data-kind="${e(k)}" aria-pressed="${k === st.kind}">${e(t)} <span class="num">${nf(n)}</span></button>`).join("")}</div>
    <ol class="rs-docs">${list.slice(0, +st.n).map(([id, n, s]) => { const d = C.byId.get(id); return `<li>${link(d)}<small>${e([d.src_label, year(d), d.outcome, many(n, "אזכור אחד", "אזכורים"), s.length && `${s.length === 1 ? one : secNames(x.n)} ${s.slice(0, 6).map(y => y[0]).join(", ")}`].filter(Boolean).join(" · "))}</small></li>`; }).join("")}</ol>
    <div class="row-actions">${list.length > +st.n ? `<button type="button" id="rs-more" data-act="more">עוד מסמכים (${nf(list.length - st.n)})</button>` : ""}<button type="button" data-act="totable">לטבלת מחקר</button><button type="button" data-act="link">העתקת קישור לעמוד</button></div></section>
  <section class="rs-card"><h3>חוקים שמופיעים באותם מסמכים</h3><ul class="rs-near">${[...near].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([i, n]) => `<li><button type="button" class="link" data-law="${e(L[i].n)}">${e(L[i].n)}</button> <small>${many(n, "מסמך משותף אחד", "מסמכים משותפים")}</small></li>`).join("") || "<li class=\"muted small\">אין.</li>"}</ul></section>`;
}
/** decisions and opinions before the long annual reports, which name every law */
const order = r => C.byId.get(r[0]).source === "reports" ? 1 : 0;

/* ---------- documents side by side ---------- */
function compare() {
  const e = C.esc, X = chosen().map(id => C.byId.get(id)), law = d => (lawsOf.get(d.id) || []).map(([i, , s]) => [L[i].n, s.map(y => y[0])]);
  const shared = f => { const c = new Map(); X.forEach(d => new Set(f(d)).forEach(v => c.set(v, (c.get(v) || 0) + 1))); return v => X.length > 1 && c.get(v) === X.length; };
  const chips = f => { const all = shared(f); return d => f(d).length ? `<ul class="rs-chips">${f(d).map(v => `<li${all(v) ? ` class="all"` : ""}>${e(v)}${all(v) ? `<span class="sr"> (משותף)</span>` : ""}</li>`).join("")}</ul>` : `<span class="muted">–</span>`; };
  const plain = f => d => e(f(d)) || `<span class="muted">–</span>`, both = shared(d => law(d).map(y => y[0]));
  const rows = [["סוג המסמך", plain(d => d.src_label)], ["תאריך", plain(d => d.date ? C.fmtDate(d.date) : year(d))], ["מספר", plain(d => d.case)], ["ערכאה", plain(d => d.court)], ["נציב", plain(d => d.commissioner)], ["תוצאה", plain(d => d.outcome)],
    ["סוגיות", chips(d => d.issues || [])], ["חוקים וסעיפים", d => law(d).length ? `<ul class="rs-chips">${law(d).map(([n, s]) => `<li${both(n) ? ` class="all"` : ""}>${e(n)}${s.length ? `, ${s.length === 1 ? secName(n) : secNames(n)} ${e(s.slice(0, 8).join(", "))}` : ""}${both(n) ? `<span class="sr"> (משותף)</span>` : ""}</li>`).join("")}</ul>` : `<span class="muted">–</span>`],
    ["תקציר", plain(d => d.summary)], ["אורך", plain(d => d.pages ? many(d.pages, "עמוד אחד", "עמודים") : "")]];
  return `<form class="rs-bar"><label>הוספת מסמך<input id="rs-add" list="rs-list" autocomplete="off" placeholder="מספר תיק, או מילים מהכותרת"${X.length === 3 ? " disabled" : ""}></label><button type="submit" class="btn"${X.length === 3 ? " disabled" : ""}>הוספה</button><p id="rs-msg" class="muted small" role="status">${X.length === 3 ? "אפשר להשוות עד שלושה מסמכים. כדי להוסיף אחר, מסירים אחד." : "אפשר להוסיף גם מתוך מסמך פתוח, בכפתור \"הוספה להשוואה\"."}</p></form><div id="rs-found"></div>
  ${X.length ? `<div class="tscroll" tabindex="0" role="region" aria-label="השוואת המסמכים"><table class="q rs-cmp"><thead><tr><th scope="col">פרט</th>${X.map(d => `<th scope="col">${link(d)}<button type="button" class="link" data-out="${e(d.id)}" aria-label="הסרה מההשוואה: ${e(d.title)}">הסרה</button></th>`).join("")}</tr></thead><tbody>${rows.map(([h, f]) => `<tr><th scope="row">${h}</th>${X.map(d => `<td>${f(d)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    <p class="muted small">${X.length > 1 ? "רקע צבעוני מסמן ערך שמופיע בכל המסמכים שנבחרו. " : ""}הסוגיות והחוקים זוהו בכללי מילים.</p><div class="row-actions"><button type="button" data-act="cmpcsv">הורדה ל־Excel</button><button type="button" data-act="link">העתקת קישור להשוואה</button></div>` : `<p class="notice">עדיין לא נבחרו מסמכים.</p>`}`;
}
function findDocs(v) {
  const t = v.trim(); if (!t) return [];
  const num = t.replace(/\s/g, ""), no = D.filter(d => d.id === t || (d.case || "").replace(/\s/g, "") === num || (d.aliases || []).includes(t)); if (no.length) return no;
  const w = t.replace(/["״']/g, "").split(/\s+/); return D.filter(d => { const s = `${d.title} ${d.case || ""}`.replace(/["״']/g, ""); return w.every(y => s.includes(y)); });
}
function addDoc() {
  const r = findDocs($("#rs-add").value).filter(d => !chosen().includes(d.id));
  if (r.length === 1) return put(r[0].id);
  $("#rs-msg").textContent = r.length ? `נמצאו ${nf(r.length)} מסמכים${r.length > 12 ? ", ואלה 12 הראשונים" : ""}. בחרו אחד:` : "לא נמצא מסמך כזה. אפשר לנסות מילה אחת מהכותרת.";
  $("#rs-found").innerHTML = `<ul class="rs-pick">${r.slice(0, 12).map(d => `<li><button type="button" data-put="${C.esc(d.id)}">${C.esc(d.title)} <small>${C.esc([d.src_label, year(d)].filter(Boolean).join(" · "))}</small></button></li>`).join("")}</ul>`;
}
const put = id => { set({ids: [...chosen(), id].slice(0, 3).join(",")}); $("#rs-add").disabled ? $("#rs-t-compare").focus() : $("#rs-add").focus(); };

/* ---------- the research table ---------- */
const lawCell = d => (lawsOf.get(d.id) || []).map(([i, , s]) => L[i].n + (s.length ? ` (${s.map(y => y[0]).join(", ")})` : "")).join("; ");
const COL = {date: ["תאריך", d => d.date ? C.fmtDate(d.date) : year(d)], year: ["שנה", year], kind: ["סוג", d => d.src_label], no: ["מספר", d => d.case], title: ["כותרת", d => d.title], outcome: ["תוצאה", d => d.outcome], court: ["ערכאה", d => d.court], comm: ["נציב", d => d.commissioner],
  issues: ["סוגיות", d => (d.issues || []).join("; ")], laws: ["חוקים וסעיפים", lawCell], topic: ["נושא", d => C.topic(d)], summary: ["תקציר", d => d.summary], pages: ["עמודים", d => d.pages], gov: ["קישור ב־gov.il", d => d.gov]};
const when = d => d.date || year(d), SORTS = {new: ["מהחדש לישן", (a, b) => when(b).localeCompare(when(a))], old: ["מהישן לחדש", (a, b) => (when(a) || "9").localeCompare(when(b) || "9")], title: ["לפי הכותרת", (a, b) => a.title.localeCompare(b.title, "he")], found: ["לפי סדר החיפוש", () => 0]};
function rows() {
  const base = st.from === "search" && C.found().ids.length ? C.found().ids.map(id => C.byId.get(id)) : D;
  const l = base.filter(d => FILTERS.every(([k, , f]) => !st[k] || [].concat(f(d) || []).includes(st[k])) && (!st.y0 || +d.year >= +st.y0) && (!st.y1 || (d.year && +d.year <= +st.y1)));
  return st.sort === "found" ? l : [...l].sort(SORTS[st.sort][1]);
}
function table() {
  const e = C.esc, R = rows(), cs = st.cols.split(","), ys = [...new Set(D.map(year))].filter(Boolean).sort((a, b) => b - a).map(y => [y, y]), F = C.found(), on = [...FILTERS.map(f => f[0]), "y0", "y1", "from"].some(k => st[k]);
  return `<div class="rs-bar" role="group" aria-label="אילו מסמכים"><label>מתוך<select id="rs-from" data-st="from"><option value="">כל המאגר (${nf(D.length)})</option>${F.ids.length && F.q ? `<option value="search"${st.from === "search" ? " selected" : ""}>החיפוש "${e(F.q.slice(0, 40))}" (${nf(F.ids.length)})</option>` : ""}</select></label>
    ${FILTERS.map(([k, t, f]) => `<label>${t}<select id="rs-f-${k}" data-st="${k}">${opts(uniq(f).map(([v, n]) => [v, `${v} (${nf(n)})`]), st[k], "הכול")}</select></label>`).join("")}
    <label>משנת<select id="rs-y0" data-st="y0">${opts(ys, st.y0, "ההתחלה")}</select></label><label>עד<select id="rs-y1" data-st="y1">${opts(ys, st.y1, "היום")}</select></label>${on ? `<button type="button" class="link" id="rs-clear" data-act="clear">ניקוי</button>` : ""}</div>
  <fieldset class="rs-cols"><legend>עמודות</legend>${Object.entries(COL).map(([k, [t]]) => `<label><input type="checkbox" id="rs-c-${k}" data-col="${k}"${cs.includes(k) ? " checked" : ""}> ${t}</label>`).join("")}</fieldset>
  <div class="rs-bar"><b id="rs-count" role="status">${many(R.length, "מסמך אחד", "מסמכים")}</b><label>סדר<select id="rs-sort" data-st="sort">${Object.entries(SORTS).filter(([k]) => k !== "found" || st.from).map(([k, [t]]) => `<option value="${k}"${k === st.sort ? " selected" : ""}>${t}</option>`).join("")}</select></label>
    <button type="button" class="btn dark" data-act="csv"${R.length ? "" : " disabled"}>הורדת הטבלה ל־Excel</button><button type="button" class="link" data-act="link">העתקת קישור לטבלה</button></div>
  ${R.length ? `<div class="tscroll" tabindex="0" role="region" aria-label="תצוגה מקדימה של הטבלה"><table class="q rs-t"><thead><tr>${cs.map(k => `<th scope="col">${COL[k][0]}</th>`).join("")}</tr></thead><tbody>${R.slice(0, 25).map(d => `<tr>${cs.map(k => { const v = String(COL[k][1](d) ?? ""); return `<td class="c-${k}">${k === "title" ? link(d) : k === "gov" && /^https:\/\/www\.gov\.il\//.test(v) ? `<a href="${e(v)}" target="_blank" rel="noopener">לדף<span class="sr"> של ${e(d.title)} ב־gov.il</span></a>` : e(v.length > 160 ? v.slice(0, 160) + "…" : v)}</td>`; }).join("")}</tr>`).join("")}</tbody></table></div>
  <p class="muted small">${R.length > 25 ? "כאן מוצגות 25 השורות הראשונות. הקובץ כולל את כולן. " : ""}תוצאה, ערכאה ונציב קיימים רק במסמכים שהם החלטות.</p>` : `<p class="notice">אין מסמכים שמתאימים לכל הבחירות.</p>`}`;
}

/** a value that begins like a formula is kept as text by the spreadsheet */
export const csvText = r => "\ufeff" + r.map(x => x.map(v => { const s = String(v ?? "").replace(/\s+/g, " "); return `"${(/^[=+\-@]/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`; }).join(",")).join("\r\n");
const url = d => location.origin + location.pathname + "#doc=" + encodeURIComponent(d.id);
function save(name, r) { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csvText(r)], {type: "text/csv"})); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000); }

function click(ev) {
  const b = ev.target.closest("button"); if (!b) return; const x = b.dataset;
  if (x.tool) set({tool: x.tool}); else if (x.sec !== undefined) set({sec: st.sec === x.sec ? "" : x.sec, n: "15"}); else if (x.kind !== undefined) set({kind: x.kind, n: "15"});
  else if (x.law !== undefined) { set({law: x.law, sec: "", kind: "", n: "15"}); $("#rs-law").focus(); } else if (x.put) put(x.put); else if (x.out) { set({ids: chosen().filter(i => i !== x.out).join(",")}); $("#rs-add").focus(); }
  else if (x.act === "more") { const n = +st.n; set({n: String(n + 30)}); document.querySelectorAll(".rs-docs a")[n]?.focus(); } else if (x.act === "totable") set({tool: "table", tlaw: st.law, src: st.kind, from: ""});
  else if (x.act === "link") C.copy(location.href, "הקישור הועתק"); else if (x.act === "clear") { set(Object.fromEntries([...FILTERS.map(f => f[0]), "y0", "y1", "from"].map(k => [k, ""]))); $("#rs-from").focus(); }
  else if (x.act === "csv") { const cs = st.cols.split(","); save("טבלת-מחקר.csv", [[...cs.map(k => COL[k][0]), "קישור"], ...rows().map(d => [...cs.map(k => COL[k][1](d)), url(d)])]); }
  else if (x.act === "cmpcsv") { const X = chosen().map(id => C.byId.get(id)), ks = ["title", "kind", "date", "no", "court", "comm", "outcome", "issues", "laws", "summary", "pages"]; save("השוואת-מסמכים.csv", [...ks.map(k => [COL[k][0], ...X.map(COL[k][1])]), ["קישור", ...X.map(url)]]); }
}
function change(ev) {
  const t = ev.target, x = t.dataset;
  if (x.st) { const o = {[x.st]: t.value}; if (x.st === "law") Object.assign(o, {sec: "", kind: "", n: "15"}); if (x.st === "from") o.sort = t.value ? "found" : "new"; if ((x.st === "y0" || x.st === "y1") && t.value) { const a = x.st === "y0" ? t.value : st.y0, b = x.st === "y1" ? t.value : st.y1; if (a && b && +a > +b) { o.y0 = b; o.y1 = a; } } set(o); }
  else if (x.col) { const on = new Set(st.cols.split(",")); t.checked ? on.add(x.col) : on.delete(x.col); if (!on.size) on.add("title"); set({cols: Object.keys(COL).filter(k => on.has(k)).join(",")}); }
}
