/* Official statistics from the annual reports (docs/data/official.json, built by scripts/05a_official_stats.py).
   Every number links to the page of the report it was read from. One measure per chart (no dual axes);
   time flows right to left, as everywhere else on the site. */
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const fmt = n => n == null ? "—" : Number(n).toLocaleString("he-IL");
const NS = "http://www.w3.org/2000/svg";
const dark = () => matchMedia("(prefers-color-scheme: dark)").matches;
// validated with the dataviz palette checker (light on #ffffff, dark on #181d31)
const CAT = () => dark() ? ["#6f7dff", "#e76624", "#00a888", "#9b6be8"] : ["#3a4cff", "#e0702a", "#00a888", "#7b3fbf"];
const PARTIAL = {2003: "אוקטובר 2003 – מרץ 2004 בלבד", 2024: "בעיקר המחצית הראשונה של 2024", 2025: "החלטות מיולי 2025, בסיווג חדש"};

const MEASURES = [
  {k: "complaints_received", label: "תלונות שהתקבלו", unit: ""},
  {k: "complaints_decided", label: "החלטות שניתנו", unit: ""},
  {k: "justified", label: "תלונות מוצדקות", unit: ""},
  {k: "justified_pct_of_merits", label: "שיעור המוצדקות מתוך שבוררו לגופן", unit: "%"},
  {k: "avg_days_to_resolve", label: "זמן בירור ממוצע", unit: " ימים"},
];

let O = null, sel = null, measure = "complaints_received", tipEl = null;

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}
function tip(html, ev) {
  if (!tipEl) return;
  if (!html) { tipEl.hidden = true; return; }
  tipEl.innerHTML = html; tipEl.hidden = false;
  const r = tipEl.parentElement.getBoundingClientRect();
  const x = Math.min(Math.max(ev.clientX - r.left + 14, 8), r.width - tipEl.offsetWidth - 8);
  tipEl.style.left = x + "px"; tipEl.style.top = (ev.clientY - r.top + 16) + "px";
}
const ev = (y, field) => y.evidence.find(e => e.field === field);
const srcLine = (y, field) => { const e = ev(y, field); return e ? `<div class="o-q">"${esc(e.quote)}"<br><span>דוח ${esc(y.period)}, עמ' ${e.page}</span></div>` : ""; };

/* bars over years, one measure; right-to-left */
function yearBars(holder, rows, key, unit, color, onPick) {
  const W = holder.clientWidth || 760, H = 250, pl = 46, pr = 14, pt = 18, pb = 34;
  const vals = rows.map(r => r[key]).filter(v => v != null);
  const max = Math.max(...vals) * 1.08 || 1;
  const step = (W - pl - pr) / rows.length, bw = Math.min(26, step - 6);
  const s = el("svg", {viewBox: `0 0 ${W} ${H}`, width: "100%", role: "img", "aria-label": "גרף עמודות לפי שנה"});
  const y = v => pt + (H - pt - pb) * (1 - v / max);
  for (let i = 0; i <= 4; i++) {
    const v = max / 4 * i, yy = y(v);
    el("line", {x1: pl, x2: W - pr, y1: yy, y2: yy, class: "o-grid"}, s);
    const t = el("text", {x: pl - 6, y: yy + 4, class: "o-ax", "text-anchor": "end"}, s); t.textContent = Math.round(v).toLocaleString("he-IL");
  }
  const defs = el("defs", {}, s), pat = el("pattern", {id: "o-hatch-" + key, width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)"}, defs);
  el("rect", {width: 6, height: 6, fill: color, opacity: .35}, pat); el("line", {x1: 0, y1: 0, x2: 0, y2: 6, stroke: color, "stroke-width": 3}, pat);
  rows.forEach((r, i) => {
    const cx = W - pr - (i + .5) * step, v = r[key];
    const g = el("g", {class: "o-bar" + (sel === r.year ? " on" : ""), tabindex: 0, role: "button",
      "aria-label": `${r.year}: ${v == null ? "לא פורסם" : fmt(v) + unit}`}, s);
    el("rect", {x: cx - step / 2, y: pt, width: step, height: H - pt - pb, fill: "transparent"}, g);     // generous hit target
    if (v == null) {
      const t = el("text", {x: cx, y: H - pb - 6, class: "o-na", "text-anchor": "middle"}, g); t.textContent = "—";
    } else {
      const top = y(v), h = H - pb - top;
      el("path", {d: `M${cx - bw / 2},${H - pb} V${top + 4} q0,-4 4,-4 h${bw - 8} q4,0 4,4 V${H - pb} Z`,
        fill: PARTIAL[r.year] ? `url(#o-hatch-${key})` : color, class: "o-mark", style: `animation-delay:${i * 28}ms`}, g);
      if (sel === r.year || i === rows.length - 1 || v === Math.max(...vals)) {
        const t = el("text", {x: cx, y: top - 5, class: "o-val", "text-anchor": "middle"}, g); t.textContent = fmt(v) + (unit === "%" ? "%" : "");
      }
    }
    if (i % (rows.length > 16 ? 2 : 1) === 0 || sel === r.year) { const t = el("text", {x: cx, y: H - pb + 16, class: "o-ax", "text-anchor": "middle"}, g); t.textContent = r.year; }
    const html = () => `<b>${r.year}</b>${PARTIAL[r.year] ? ` <span class="o-pt">${PARTIAL[r.year]}</span>` : ""}<br>${MEASURES.find(m => m.k === key)?.label || ""}: <b>${v == null ? "לא פורסם בדוח" : fmt(v) + unit}</b>${srcLine(r, key)}`;
    g.addEventListener("mousemove", e => tip(html(), e));
    g.addEventListener("mouseleave", () => tip(null));
    g.addEventListener("click", () => onPick(r.year));
    g.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(r.year); } });
  });
  el("line", {x1: pl, x2: W - pr, y1: H - pb, y2: H - pb, class: "o-base"}, s);
  holder.replaceChildren(s);
}

/* decided vs published, same unit, two series */
function publishedBars(holder, rows) {
  const W = holder.clientWidth || 760, H = 200, pl = 46, pr = 14, pt = 14, pb = 30;
  const max = Math.max(...rows.map(r => r.complaints_decided || 0)) * 1.05;
  const step = (W - pl - pr) / rows.length, bw = Math.min(26, step - 6);
  const [c1, c2] = CAT();
  const s = el("svg", {viewBox: `0 0 ${W} ${H}`, width: "100%", role: "img", "aria-label": "החלטות שניתנו לעומת החלטות שפורסמו, לפי שנה"});
  const y = v => pt + (H - pt - pb) * (1 - v / max);
  [0, .5, 1].forEach(f => { const yy = y(max * f); el("line", {x1: pl, x2: W - pr, y1: yy, y2: yy, class: "o-grid"}, s); const t = el("text", {x: pl - 6, y: yy + 4, class: "o-ax", "text-anchor": "end"}, s); t.textContent = Math.round(max * f).toLocaleString("he-IL"); });
  rows.forEach((r, i) => {
    const cx = W - pr - (i + .5) * step, d = r.complaints_decided, p = r.published;
    const g = el("g", {class: "o-bar"}, s);
    el("rect", {x: cx - step / 2, y: pt, width: step, height: H - pt - pb, fill: "transparent"}, g);
    if (d) el("rect", {x: cx - bw / 2, y: y(d), width: bw, height: H - pb - y(d), rx: 4, fill: c1, opacity: .28, class: "o-mark"}, g);
    if (p) el("rect", {x: cx - bw / 2 + 2, y: y(p) - 2, width: bw - 4, height: Math.max(2, H - pb - y(p)), rx: 3, fill: c2, class: "o-mark", stroke: "var(--card)", "stroke-width": 2}, g);
    if (d && p >= 10) { const t = el("text", {x: cx, y: y(d) - 5, class: "o-val", "text-anchor": "middle"}, g); t.textContent = Math.round(100 * p / d) + "%"; }
    if (i % 2 === 0) { const t = el("text", {x: cx, y: H - pb + 15, class: "o-ax", "text-anchor": "middle"}, g); t.textContent = r.year; }
    g.addEventListener("mousemove", e => tip(`<b>${r.year}</b><br>החלטות שניתנו: <b>${fmt(d)}</b><br>פורסמו במאגר (תמציות והחלטות מלאות): <b>${fmt(p)}</b>${d ? `<br>שיעור הפרסום: <b>${(100 * p / d).toFixed(1)}%</b>` : ""}`, e));
    g.addEventListener("mouseleave", () => tip(null));
  });
  el("line", {x1: pl, x2: W - pr, y1: H - pb, y2: H - pb, class: "o-base"}, s);
  holder.replaceChildren(s);
}

/* grounds of justified complaints: 100% stacked bars, legend + direct labels on the newest bar */
function groundsBars(holder, rows, groups) {
  const W = holder.clientWidth || 760, H = 230, pl = 44, pr = 14, pt = 10, pb = 30;
  const cols = CAT(), use = rows.filter(r => Object.keys(r.topics || {}).length);
  const step = (W - pl - pr) / use.length, bw = Math.min(28, step - 6);
  const s = el("svg", {viewBox: `0 0 ${W} ${H}`, width: "100%", role: "img", "aria-label": "התפלגות העילות של התלונות המוצדקות לפי שנה"});
  use.forEach((r, i) => {
    const cx = W - pr - (i + .5) * step, tot = groups.reduce((a, gname) => a + (r.topics[gname] || 0), 0) || 1;
    let acc = 0;
    const g = el("g", {class: "o-bar"}, s);
    el("rect", {x: cx - step / 2, y: pt, width: step, height: H - pt - pb, fill: "transparent"}, g);
    groups.forEach((gname, gi) => {
      const v = r.topics[gname] || 0; if (!v) return;
      const h = (H - pt - pb) * v / tot, yy = H - pb - acc - h;
      el("rect", {x: cx - bw / 2, y: yy + 1, width: bw, height: Math.max(0, h - 2), rx: 3, fill: cols[gi], class: "o-mark"}, g);   // 2px surface gap
      if (i === use.length - 1 && h > 14) { const t = el("text", {x: cx - bw / 2 - 6, y: yy + h / 2 + 4, class: "o-lab", "text-anchor": "end"}, s); t.textContent = `${Math.round(100 * v / tot)}%`; }
      acc += h;
    });
    if (i % (use.length > 14 ? 2 : 1) === 0) { const t = el("text", {x: cx, y: H - pb + 15, class: "o-ax", "text-anchor": "middle"}, g); t.textContent = r.year; }
    g.addEventListener("mousemove", e => tip(`<b>${r.year}</b> · ${fmt(r.justified)} תלונות מוצדקות<br>${groups.map((gname, gi) => r.topics[gname] ? `<span class="o-sw" style="background:${cols[gi]}"></span>${esc(gname)}: <b>${r.topics[gname]}</b> (${Math.round(100 * r.topics[gname] / tot)}%)` : "").filter(Boolean).join("<br>")}`, e));
    g.addEventListener("mouseleave", () => tip(null));
  });
  holder.replaceChildren(s);
}

function detail(box, y) {
  const r = O.years.find(x => x.year === y); if (!r) { box.innerHTML = ""; return; }
  const courts = Object.entries(r.courts).sort((a, b) => b[1] - a[1]), cmax = Math.max(1, ...courts.map(c => c[1]));
  const basis = /החלטות לפי ערכאה|מספר ההחלטות לפי ערכאה/.test(r.notes) ? "החלטות לפי ערכאה" : "תלונות לפי ערכאה";
  const kpi = (k, label, unit = "") => `<div class="o-kpi"><b class="num">${fmt(r[k])}${r[k] != null ? unit : ""}</b><span>${label}</span>${ev(r, k) ? `<a href="${esc(ev(r, k).local)}" target="_blank" rel="noopener" title="${esc(ev(r, k).quote)}">עמ' ${ev(r, k).page}</a>` : ""}</div>`;
  box.innerHTML = `<div class="o-dhead"><h4>${r.year}${PARTIAL[r.year] ? ` <small>${PARTIAL[r.year]}</small>` : ""}</h4>
      <a class="btn sm" href="${esc(r.url)}" target="_blank" rel="noopener">הדוח המלא (${esc(r.period)})</a></div>
    <div class="o-kpis">${kpi("complaints_received", "התקבלו")}${kpi("complaints_decided", "הוכרעו")}${kpi("rejected_outright", "אין לבררן")}${kpi("decided_on_merits", "בוררו לגופן")}${kpi("justified", "מוצדקות")}${kpi("justified_pct_of_merits", "מתוך שבוררו", "%")}${kpi("avg_days_to_resolve", "ימי בירור בממוצע")}</div>
    ${courts.length ? `<h5>${basis}</h5><div class="o-courts">${courts.map(([c, n]) => `<div class="o-crow"><span>${esc(c)}</span><i style="--w:${(100 * n / cmax).toFixed(1)}%"></i><b class="num">${fmt(n)}</b>${r.courts_justified[c] ? `<em title="תלונות מוצדקות">${r.courts_justified[c]} מוצדקות</em>` : ""}</div>`).join("")}</div>` : ""}
    ${Object.keys(r.topics_raw).length ? `<h5>עילות התלונות המוצדקות, כלשון הדוח</h5><ul class="o-topics">${Object.entries(r.topics_raw).map(([t, n]) => `<li>${esc(t)} <b class="num">${n}</b></li>`).join("")}</ul>` : ""}
    <details class="o-notes"><summary>הגדרות והסתייגויות לשנה זו</summary><p>${esc(r.notes)}</p></details>`;
}

export async function renderOfficial(root, REL) {
  if (!O) O = await fetch("data/official.json?" + REL).then(r => r.json());
  const S = O.summary, rows = O.years;
  if (sel === null) sel = rows.filter(r => r.complaints_received && !PARTIAL[r.year]).at(-1)?.year;
  root.innerHTML = `
    <div class="o-head reveal in">
      <span class="kicker">התמונה המלאה</span>
      <h3>הנתונים הרשמיים מ־${S.n_reports} הדוחות השנתיים של הנציבות</h3>
      <p>הפילוחים במבטים שלמטה מבוססים על המסמכים שפורסמו. אבל הנציבות מפרסמת רק חלק קטן מההחלטות שהיא נותנת. הנתונים כאן נקראו מהדוחות השנתיים (2003–2025), וכל מספר מקושר לעמוד בדוח שממנו נלקח.</p>
    </div>
    <div class="o-tiles">
      <div class="o-tile"><b class="num" data-to="${S.received_total}">${fmt(S.received_total)}</b><span>תלונות התקבלו בנציבות, ${S.years[0]}–${S.years[1]}</span></div>
      <div class="o-tile"><b class="num" data-to="${S.decided_2004_2023}">${fmt(S.decided_2004_2023)}</b><span>החלטות ניתנו בשנים 2004–2023</span></div>
      <div class="o-tile"><b class="num" data-to="${S.justified_total}">${fmt(S.justified_total)}</b><span>תלונות נמצאו מוצדקות</span></div>
      <div class="o-tile hot"><b class="num">${S.published_share_pct}%</b><span>מההחלטות של 2004–2023 פורסמו כתמצית או כהחלטה מלאה (${fmt(S.published_2004_2023)})</span></div>
    </div>
    <div class="o-grid2">
      <div class="o-card o-main">
        <div class="o-tools" role="tablist" aria-label="מדד">${MEASURES.map(m => `<button role="tab" aria-selected="${m.k === measure}" class="${m.k === measure ? "on" : ""}" data-om="${m.k}">${m.label}</button>`).join("")}</div>
        <div class="o-chart" id="o-years"></div>
        <p class="o-foot">לחיצה על שנה מציגה את הפירוט שלה. עמודה מקווקוות: תקופה חלקית. מקף: הנתון לא פורסם בדוח של אותה שנה.</p>
      </div>
      <div class="o-card o-detail" id="o-detail" aria-live="polite"></div>
    </div>
    <div class="o-grid2 even">
      <div class="o-card"><h4>כמה מההחלטות מתפרסמות?</h4>
        <div class="o-legend"><span><i style="background:${CAT()[0]};opacity:.4"></i>החלטות שניתנו (לפי הדוח)</span><span><i style="background:${CAT()[1]}"></i>פורסמו במאגר</span></div>
        <div class="o-chart" id="o-pub"></div>
        <p class="o-foot">ההחלטות שפורסמו נספרו לפי שנת ההחלטה. רוב התמציות פורסמו משנת 2017 ואילך, ולכן שיעורי ההצלחה וההתפלגויות שבמבטים האחרים מתארים את המסמכים שפורסמו ולא את כלל התלונות.</p></div>
      <div class="o-card"><h4>על מה נמצאו התלונות מוצדקות?</h4>
        <div class="o-legend">${O.topic_groups.map((g, i) => `<span><i style="background:${CAT()[i]}"></i>${esc(g)}</span>`).join("")}</div>
        <div class="o-chart" id="o-grounds"></div>
        <p class="o-foot">שמות העילות השתנו בין הדוחות; הם קובצו לארבע קבוצות. בדוח 2025 עיכובים נכללים בניהול משפט. האחוזים מסומנים ליד השנה האחרונה.</p></div>
    </div>
    <details class="o-table"><summary>טבלת הנתונים המלאה</summary>
      <div class="tbl-wrap"><table class="q"><thead><tr><th scope="col">שנה</th>${MEASURES.map(m => `<th scope="col">${m.label}</th>`).join("")}<th scope="col">אין לבררן</th><th scope="col">בירור הופסק</th><th scope="col">פורסמו במאגר</th></tr></thead>
      <tbody>${rows.map(r => `<tr><th scope="row">${r.year}${PARTIAL[r.year] ? "*" : ""}</th>${MEASURES.map(m => `<td class="num">${r[m.k] == null ? "—" : `<a href="${esc(ev(r, m.k)?.local || r.url)}" target="_blank" rel="noopener">${fmt(r[m.k])}${m.unit === "%" ? "%" : ""}</a>`}</td>`).join("")}<td class="num">${fmt(r.rejected_outright)}</td><td class="num">${fmt(r.discontinued)}</td><td class="num">${fmt(r.published)}</td></tr>`).join("")}</tbody></table></div>
      <p class="o-foot">* תקופה חלקית: ${Object.entries(PARTIAL).map(([y, t]) => `${y} – ${t}`).join("; ")}. "בוררו לגופן" כולל בדוחות גם תלונות שבירורן הופסק; ההגדרות לכל שנה מופיעות בפירוט השנתי. כל ${fmt(S.checked_quotes)} הציטוטים שמאחורי המספרים נבדקו מול עמודי הדוחות.</p>
    </details>`;
  tipEl = document.createElement("div"); tipEl.className = "tip o-tip"; tipEl.hidden = true; root.appendChild(tipEl);
  const pick = y => { sel = y; draw(); };
  const draw = () => {
    const m = MEASURES.find(x => x.k === measure);
    yearBars(root.querySelector("#o-years"), rows, m.k, m.unit, CAT()[0], pick);
    detail(root.querySelector("#o-detail"), sel);
  };
  root.querySelectorAll("[data-om]").forEach(b => b.onclick = () => {
    measure = b.dataset.om;
    root.querySelectorAll("[data-om]").forEach(x => { x.classList.toggle("on", x === b); x.setAttribute("aria-selected", x === b); });
    draw();
  });
  draw();
  publishedBars(root.querySelector("#o-pub"), rows.filter(r => r.year >= 2004 && r.year <= 2025));
  groundsBars(root.querySelector("#o-grounds"), rows, O.topic_groups);
}
