/* Five visual perspectives on the decisions. Each returns {insight, legend} HTML and draws into #viz-holder.
   ctx: {D, TOPICS, G (graph.json), STATS, hits:Set(id)|null, sel:Set(id), open(id), filter(kind, value), color(topic)} */
const NS = "http://www.w3.org/2000/svg";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"}[c]));
const pct = (a, b) => b ? Math.round(100 * a / b) : 0;
export const JUST = new Set(["מוצדקת", "מוצדקת בחלקה"]);
export const OUTCOMES = ["מוצדקת", "מוצדקת בחלקה", "מוצתה בהערה", "לא מוצדקת", "בירור לא נפתח / הופסק", "המלצה מערכתית / אחר"];
export const OUT_COLOR = {"מוצדקת": "#1f8a5b", "מוצדקת בחלקה": "#b7791f", "מוצתה בהערה": "#f2a65a", "לא מוצדקת": "#c2452d",
  "בירור לא נפתח / הופסק": "#7b5cff", "המלצה מערכתית / אחר": "#3ad1ff", "לא זוהה": "#9097ab", "ללא קובץ": "#9097ab"};
const shortLabel = l => (l || "").split(" – ")[0];
const dark = () => matchMedia("(prefers-color-scheme: dark)").matches;
const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export const TERM_COLORS = ["#8e5b3e", "#7b5cff", "#c5773f", "#2b3cff", "#9097ab", "#0e6b63"];
export const PERSPECTIVES = [
  {id: "map", name: "מפת נושאים", sub: "דמיון בתוכן"},
  {id: "issues", name: "רשת סוגיות", sub: "מה מופיע יחד"},
  {id: "time", name: "ציר זמן", sub: "נציבים ונושאים"},
  {id: "heat", name: "ערכאה × תוצאה", sub: "שיעורים"},
  {id: "flow", name: "זרימה", sub: "נציב → ערכאה → תוצאה"},
];

function svg(w, h) {
  const s = document.createElementNS(NS, "svg");
  s.setAttribute("viewBox", `0 0 ${w} ${h}`); s.setAttribute("role", "group");
  return s;
}
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
function tipAt(tip, html, x, y, box) {
  tip.hidden = false; tip.innerHTML = html;
  const r = box.getBoundingClientRect();
  tip.style.left = Math.min(Math.max(8, x - r.left + 14), r.width - 350) + "px";
  tip.style.top = Math.min(y - r.top + 14, r.height - 80) + "px";
}

/* ---------------- 1. semantic map (canvas, zoom/pan) ---------------- */
let mapState = null;
function drawMap(ctx, holder, tip) {
  const {D, TOPICS, G, hits, color} = ctx;
  holder.innerHTML = `<canvas id="viz-canvas" aria-label="מפת נושאים: כל נקודה היא החלטה"></canvas>`;
  const cv = holder.firstChild, box = cv.parentElement.parentElement;
  const st = mapState = {k: 1, x: 0, y: 0, focus: ctx.focusTopic ?? null, t0: performance.now()};
  const nodes = D.filter(d => G.pos[d.id]).map(d => ({d, px: G.pos[d.id][0], py: G.pos[d.id][1]}));
  function frame(now) {
    if (mapState !== st) return;
    const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (cv.width !== W * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
    const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, W, H);
    const intro = reduce() ? 1 : Math.min(1, (now - st.t0) / 1100), e = 1 - Math.pow(1 - intro, 3);
    const pad = 40, sx = v => (pad + v * (W - 2 * pad) - W / 2) * st.k + W / 2 + st.x, sy = v => (pad + v * (H - 2 * pad) - H / 2) * st.k + H / 2 + st.y;
    for (const n of nodes) { n.sx = W / 2 + (sx(n.px) - W / 2) * e; n.sy = H / 2 + (sy(n.py) - H / 2) * e; }
    const pos = new Map(nodes.map(n => [n.d.id, n]));
    g.lineWidth = .7; g.strokeStyle = dark() ? "rgba(210,220,255,.09)" : "rgba(20,30,60,.08)";
    g.beginPath();
    for (const [a, b] of G.edges) { const A = pos.get(a), B = pos.get(b); if (A && B) { g.moveTo(A.sx, A.sy); g.lineTo(B.sx, B.sy); } }
    g.stroke();
    const pulse = .5 + .5 * Math.sin(now / 420);
    for (const n of nodes) {
      const on = (!hits || hits.has(n.d.id)) && (st.focus === null || n.d.topic === st.focus);
      g.globalAlpha = on ? .95 : .12;
      g.fillStyle = color(n.d.topic);
      const r = (hits && on ? 5.5 : 4.2) * Math.min(1.6, Math.sqrt(st.k));
      if (hits && on) { g.shadowColor = color(n.d.topic); g.shadowBlur = 8 + 6 * pulse; }
      g.beginPath(); g.arc(n.sx, n.sy, r, 0, 7); g.fill(); g.shadowBlur = 0;
      if (st.hover === n) { g.lineWidth = 2.5; g.strokeStyle = dark() ? "#fff" : "#14161a"; g.stroke(); }
    }
    g.globalAlpha = 1;
    // topic labels at centroids
    g.font = "600 12px Heebo, sans-serif"; g.textAlign = "center"; g.direction = "rtl";
    for (const t of TOPICS) {
      const c = G.centroids[t.id]; if (!c) continue;
      if (st.focus !== null && st.focus !== t.id) continue;
      const x = sx(c[0]), y = sy(c[1]) - 14, lab = shortLabel(t.label);
      const w = g.measureText(lab).width + 14;
      g.globalAlpha = .9 * e; g.fillStyle = dark() ? "rgba(15,18,32,.85)" : "rgba(255,255,255,.85)";
      g.beginPath(); g.roundRect(x - w / 2, y - 11, w, 20, 8); g.fill();
      g.fillStyle = color(t.id); g.fillText(lab, x, y + 4);
    }
    g.globalAlpha = 1;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  const near = ev => {
    const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
    let best = null, bd = 100;
    for (const n of nodes) { const d = (n.sx - x) ** 2 + (n.sy - y) ** 2; if (d < bd) { bd = d; best = n; } }
    return best;
  };
  let drag = null;
  cv.addEventListener("pointerdown", e => { drag = {x: e.clientX, y: e.clientY, ox: st.x, oy: st.y, moved: false}; cv.setPointerCapture(e.pointerId); });
  cv.addEventListener("pointermove", e => {
    if (drag) { st.x = drag.ox + e.clientX - drag.x; st.y = drag.oy + e.clientY - drag.y; if (Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y) > 4) drag.moved = true; return; }
    const n = near(e); st.hover = n;
    if (!n) { tip.hidden = true; cv.style.cursor = "grab"; return; }
    cv.style.cursor = "pointer";
    tipAt(tip, `<b>${esc(n.d.title)}</b><br>${esc(n.d.date || "")} · ${esc(shortLabel(TOPICS[n.d.topic]?.label))}`, e.clientX, e.clientY, box);
  });
  cv.addEventListener("pointerup", e => { const was = drag; drag = null; if (was && !was.moved) { const n = near(e); if (n) ctx.open(n.d.id); } });
  cv.addEventListener("pointerleave", () => { tip.hidden = true; st.hover = null; });
  cv.addEventListener("wheel", e => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15); }, {passive: false});
  function zoom(f) { st.k = Math.min(6, Math.max(.7, st.k * f)); }
  ctx.tools([["+", "התקרבות", () => zoom(1.3)], ["−", "התרחקות", () => zoom(1 / 1.3)], ["⟲", "איפוס", () => { st.k = 1; st.x = st.y = 0; st.focus = null; ctx.relegend(); }]]);

  const counts = {}; D.forEach(d => counts[d.topic] = (counts[d.topic] || 0) + 1);
  const hitTopics = hits ? new Set(D.filter(d => hits.has(d.id)).map(d => d.topic)) : null;
  const big = [...TOPICS].sort((a, b) => b.size - a.size)[0];
  const insight = hits
    ? `<p>${hits.size} ההחלטות של החיפוש הנוכחי מתפזרות על <b>${hitTopics.size}</b> מתוך ${TOPICS.length} הנושאים.</p><p>נקודות קרובות = החלטות דומות בתוכן, גם כשהן מנוסחות במילים שונות.</p>`
    : `<p>הנושא הגדול ביותר: <b>${esc(shortLabel(big.label))}</b> (${big.size} החלטות).</p><p>נקודות קרובות = החלטות דומות בתוכן. גלגלת מגדילה, גרירה מזיזה, לחיצה פותחת החלטה.</p>`;
  const legend = `<h4>נושאים (לחיצה ממקדת)</h4>` + TOPICS.map(t => `<button data-focus="${t.id}" class="${st.focus === t.id ? "on" : ""}"><i style="background:${color(t.id)}"></i>${esc(shortLabel(t.label))}<span class="n">${counts[t.id] || 0}</span></button>`).join("");
  return {insight, legend, onLegend: id => { st.focus = st.focus === +id ? null : +id; return st.focus; }};
}

/* ---------------- 2. issue co-occurrence network (SVG) ---------------- */
function drawIssues(ctx, holder, tip) {
  const {G, D, hits} = ctx, net = G.issues, W = 900, H = 600, pad = 90;
  const sub = hits ? D.filter(d => hits.has(d.id)) : D;
  const cnt = {}; sub.forEach(d => d.issues.forEach(i => cnt[i] = (cnt[i] || 0) + 1));
  const s = svg(W, H); s.setAttribute("aria-label", "רשת סוגיות: עיגול לכל סוגיה, קו בין סוגיות שמופיעות באותן החלטות");
  const defs = el("defs", {}, s);
  const gl = el("filter", {id: "glow"}, defs); el("feGaussianBlur", {stdDeviation: "4", result: "b"}, gl);
  const m = el("feMerge", {}, gl); el("feMergeNode", {in: "b"}, m); el("feMergeNode", {in: "SourceGraphic"}, m);
  const X = n => pad + n.x * (W - 2 * pad), Y = n => pad * .7 + n.y * (H - 1.4 * pad);
  const byId = Object.fromEntries(net.nodes.map(n => [n.id, n]));
  const maxw = Math.max(...net.edges.map(e => e[2]));
  const gE = el("g", {}, s), gN = el("g", {}, s);
  const edges = net.edges.map(([a, b, w], i) => {
    const A = byId[a], B = byId[b], mx = (X(A) + X(B)) / 2, my = (Y(A) + Y(B)) / 2 - 30;
    const p = el("path", {d: `M${X(A)},${Y(A)} Q${mx},${my} ${X(B)},${Y(B)}`, fill: "none", stroke: dark() ? "#8fa0ff" : "#2b3cff",
      "stroke-opacity": .14 + .5 * w / maxw, "stroke-width": 1 + 7 * w / maxw, "stroke-linecap": "round"}, gE);
    const L = 400; p.style.strokeDasharray = L; p.style.strokeDashoffset = reduce() ? 0 : L;
    p.style.transition = `stroke-dashoffset 1.2s ${.02 * i}s cubic-bezier(.2,.8,.2,1)`;
    requestAnimationFrame(() => requestAnimationFrame(() => p.style.strokeDashoffset = 0));
    p.dataset.a = a; p.dataset.b = b; p.dataset.w = w;
    return p;
  });
  const heat = r => { const t = Math.min(1, Math.max(0, (r - 30) / 50)); return `hsl(${210 - 200 * t} ${70}% ${dark() ? 62 : 50}%)`; };
  net.nodes.forEach((n, i) => {
    const r = 8 + 2.6 * Math.sqrt(cnt[n.id] || 0.5);
    const g = el("g", {transform: `translate(${X(n)},${Y(n)})`, tabindex: 0, role: "button", "aria-label": `${n.id}: ${cnt[n.id] || 0} החלטות, ${n.just}% מוצדקות`}, gN);
    g.style.cursor = "pointer";
    const c = el("circle", {r, fill: heat(n.just), "fill-opacity": hits && !cnt[n.id] ? .15 : .92, stroke: dark() ? "#0f1220" : "#fff", "stroke-width": 3, filter: "url(#glow)"}, g);
    c.style.transformOrigin = "center"; c.style.transform = reduce() ? "" : "scale(0)";
    c.style.transition = `transform .8s ${.05 * i}s cubic-bezier(.34,1.56,.64,1)`;
    requestAnimationFrame(() => requestAnimationFrame(() => c.style.transform = "scale(1)"));
    const t = el("text", {x: X(n), y: Y(n) + r + 15, "aria-hidden": "true", "text-anchor": "middle", "font-size": 12.5, "font-weight": 600, fill: dark() ? "#e6e8f2" : "#14161a", "paint-order": "stroke", stroke: dark() ? "#181d31" : "#fff", "stroke-width": 4}, s);
    t.style.cursor = "pointer"; t.addEventListener("click", () => ctx.filter("issue", n.id));
    t.textContent = n.id.length > 26 ? n.id.slice(0, 25) + "…" : n.id;
    const enter = ev => {
      edges.forEach(p => { const on = p.dataset.a === n.id || p.dataset.b === n.id; p.style.opacity = on ? 1 : .08; });
      tipAt(tip, `<b>${esc(n.id)}</b><br>${cnt[n.id] || 0} החלטות · ${n.just}% מוצדקות (מלא/חלקי)`, ev.clientX, ev.clientY, holder.parentElement);
    };
    g.addEventListener("pointerenter", enter); g.addEventListener("focus", e => enter({clientX: X(n), clientY: Y(n)}));
    g.addEventListener("pointerleave", () => { edges.forEach(p => p.style.opacity = 1); tip.hidden = true; });
    g.addEventListener("click", () => ctx.filter("issue", n.id));
    g.addEventListener("keydown", e => { if (e.key === "Enter") ctx.filter("issue", n.id); });
  });
  holder.innerHTML = ""; holder.appendChild(s); s.style.height = "600px";
  const strongest = [...net.edges].sort((a, b) => b[2] - a[2])[0];
  const rated = net.nodes.filter(n => n.n >= 15).sort((a, b) => b.just - a.just);
  const insight = `<p>הצמד השכיח ביותר: <b>${esc(strongest[0])}</b> עם <b>${esc(strongest[1])}</b> (${strongest[2]} החלטות משותפות).</p>
    <p>שיעור ההחלטות המוצדקות הגבוה ביותר: <b>${esc(rated[0].id)}</b> (${rated[0].just}%); הנמוך ביותר: <b>${esc(rated[rated.length - 1].id)}</b> (${rated[rated.length - 1].just}%).</p>`;
  const legend = `<h4>קריאת הרשת</h4><p class="small">גודל העיגול: מספר ההחלטות${hits ? " בתוצאות הנוכחיות" : ""}. צבע: שיעור ההחלטות המוצדקות, מכחול (נמוך) לאדום (גבוה). עובי הקו: כמה החלטות עוסקות בשתי הסוגיות יחד. לחיצה על סוגיה מסננת את החיפוש.</p>
    <div style="height:10px;border-radius:5px;background:linear-gradient(to left,${heat(80)},${heat(55)},${heat(30)})"></div><div class="hist-axis"><span>30% ומטה</span><span>80% ומעלה</span></div>`;
  return {insight, legend};
}

/* ---------------- 3. timeline (SVG) ---------------- */
function drawTime(ctx, holder, tip) {
  const {D, TOPICS, STATS, hits, color} = ctx;
  const dated = D.filter(d => d.date);
  const t = s => new Date(s).getTime();
  const Y0 = Math.min(...dated.map(d => d.year)), Y9 = Math.max(...dated.map(d => d.year));
  const t0 = t(`${Y0}-01-01`), t1 = t(`${Y9 + 1}-01-01`);
  const rows = [...TOPICS].sort((a, b) => b.size - a.size);
  const W = 1000, rowH = 30, top = 64, left = 16, right = 190, H = top + rows.length * rowH + 40;
  const X = s => (W - right) - (t(s) - t0) / (t1 - t0) * (W - right - left);   // RTL: time flows right → left, labels on the right
  const s = svg(W, H); s.setAttribute("aria-label", "ציר זמן של ההחלטות לפי נושא, עם תקופות הכהונה של הנציבים");
  const terms = STATS.terms, tc = TERM_COLORS;
  terms.forEach((tr, i) => {
    const a = X(tr.from && tr.from > `${Y0}` ? tr.from : `${Y0}-01-01`), b = X(tr.to || `${Y9 + 1}-01-01`);
    el("rect", {x: b, y: 8, width: a - b, height: 22, rx: 6, fill: tc[i], "fill-opacity": /ללא נציב/.test(tr.name) ? .25 : .85}, s);
    el("rect", {x: b, y: top - 6, width: a - b, height: rows.length * rowH + 6, fill: tc[i], "fill-opacity": .045}, s);
    const tx = el("text", {x: (a + b) / 2, y: 24, "text-anchor": "middle", "font-size": 12, "font-weight": 700, fill: /ללא נציב/.test(tr.name) ? (dark() ? "#ddd" : "#333") : "#fff"}, s);
    tx.textContent = a - b > 70 ? tr.name : a - b > 34 ? tr.name.split(" ").slice(-1)[0] : "";
  });
  for (let y = Y0; y <= Y9; y++) {
    const x = X(`${y}-07-01`);
    if ((Y9 - Y0) > 16 && y % 2) continue;
    const tx = el("text", {x, y: H - 14, "text-anchor": "middle", "font-size": 11, fill: "#888", "font-family": "IBM Plex Mono, monospace"}, s); tx.textContent = y;
    el("line", {x1: X(`${y}-01-01`), x2: X(`${y}-01-01`), y1: top - 6, y2: H - 30, stroke: "#888", "stroke-opacity": .15}, s);
  }
  rows.forEach((tp, ri) => {
    const y = top + ri * rowH + rowH / 2;
    const lab = el("text", {x: W - 8, y: y + 4, "text-anchor": "start", "font-size": 12, fill: color(tp.id), "font-weight": 600, direction: "rtl"}, s);
    const l = shortLabel(tp.label); lab.textContent = l.length > 24 ? l.slice(0, 23) + "…" : l;
    el("line", {x1: left, x2: W - right + 4, y1: y, y2: y, stroke: "#888", "stroke-opacity": .12}, s);
  });
  const rowOf = Object.fromEntries(rows.map((r, i) => [r.id, i]));
  dated.forEach((d, i) => {
    const y = top + rowOf[d.topic] * rowH + rowH / 2 + ((d.id.charCodeAt(0) + d.id.length * 7) % 9 - 4) * 1.6;
    const on = !hits || hits.has(d.id);
    const c = el("circle", {cx: X(d.date), cy: y, r: on && hits ? 5 : 3.8, fill: OUT_COLOR[d.outcome] || "#999", "fill-opacity": on ? .9 : .1}, s);
    c.style.cursor = "pointer";
    if (!reduce()) { c.style.opacity = 0; c.style.transition = `opacity .4s ${Math.min(1.5, i * .003)}s`; requestAnimationFrame(() => requestAnimationFrame(() => c.style.opacity = 1)); }
    c.addEventListener("pointerenter", ev => tipAt(tip, `<b>${esc(d.title)}</b><br>${esc(d.date)} · ${esc(d.outcome)}`, ev.clientX, ev.clientY, holder.parentElement));
    c.addEventListener("pointerleave", () => tip.hidden = true);
    c.addEventListener("click", () => ctx.open(d.id));
  });
  holder.innerHTML = ""; holder.appendChild(s); s.style.height = Math.max(560, H * 0.9) + "px";
  // insights: which topic grew most in 2025-26 vs 2014-2023
  const share = (from, to) => { const ds = dated.filter(d => d.year >= from && d.year <= to), c = {}; ds.forEach(d => c[d.topic] = (c[d.topic] || 0) + 1); return [c, ds.length]; };
  const [a, na] = share(2014, 2023), [b, nb] = share(2025, 2026);
  const grow = TOPICS.map(tp => ({tp, d: (b[tp.id] || 0) / nb - (a[tp.id] || 0) / na})).sort((x, y) => y.d - x.d)[0];
  const yc = {}; dated.forEach(d => yc[d.year] = (yc[d.year] || 0) + 1);
  const insight = `<p>בתקופת הנציב אשר קולה (2025–2026) גדל במיוחד חלקו של הנושא <b>${esc(shortLabel(grow.tp.label))}</b>: מ־${pct(a[grow.tp.id] || 0, na)}% ל־${pct(b[grow.tp.id] || 0, nb)}% מההחלטות.</p>
    <p>ב־2024 פורסמו ${yc[2024] || 0} תמציות בלבד: כהונת הנציב אורי שהם הסתיימה במאי 2024, ועד מאי 2025 לא כיהן נציב (הרצועה האפורה).</p>`;
  const legend = `<h4>צבע הנקודה: תוצאה</h4>` + OUTCOMES.map(o => `<button data-outcome="${esc(o)}"><i style="background:${OUT_COLOR[o]}"></i>${esc(o)}</button>`).join("") + `<p class="small muted">הזמן זורם מימין לשמאל. לחיצה על נקודה פותחת את ההחלטה.</p>`;
  return {insight, legend};
}

/* ---------------- 4. court × outcome heatmap ---------------- */
function drawHeat(ctx, holder) {
  const {D, hits} = ctx;
  const sub = (hits ? D.filter(d => hits.has(d.id)) : D).filter(d => OUTCOMES.includes(d.outcome));
  const courts = Object.entries(sub.reduce((m, d) => (m[d.court || "לא זוהה"] = (m[d.court || "לא זוהה"] || 0) + 1, m), {}))
    .filter(([c, n]) => n >= (hits ? 1 : 4)).sort((a, b) => b[1] - a[1]).map(x => x[0]);
  const cols = OUTCOMES;
  const W = 1000, left = 150, top = 92, cw = (W - left - 20) / cols.length, ch = 42, H = top + courts.length * ch + 20;
  const s = svg(W, H); s.setAttribute("aria-label", "מפת חום: שיעור כל תוצאה בכל ערכאה");
  cols.forEach((c, j) => {
    const x = W - left - (j + .5) * cw;
    const t = el("text", {x, y: top - 34, "text-anchor": "middle", "font-size": 12.5, "font-weight": 700, fill: OUT_COLOR[c]}, s);
    t.textContent = c.length > 16 ? c.split(" / ")[0] : c;
  });
  const rows = [];
  courts.forEach((c, i) => {
    const ds = sub.filter(d => (d.court || "לא זוהה") === c), y = top + i * ch;
    const lab = el("text", {x: W - 8, y: y + ch / 2 + 5, "font-size": 13, "font-weight": 600, fill: dark() ? "#e6e8f2" : "#14161a", direction: "rtl", "text-anchor": "start"}, s);
    lab.textContent = `${c} (${ds.length})`;
    rows.push({c, n: ds.length, just: pct(ds.filter(d => JUST.has(d.outcome)).length, ds.length)});
    cols.forEach((o, j) => {
      const n = ds.filter(d => d.outcome === o).length, p = n / ds.length, x = W - left - (j + 1) * cw;
      const g = el("g", {}, s); g.style.cursor = n ? "pointer" : "default";
      const r = el("rect", {x: x + 3, y: y + 3, width: cw - 6, height: ch - 6, rx: 8, fill: OUT_COLOR[o], "fill-opacity": .06 + .9 * p}, g);
      if (!reduce()) { r.style.opacity = 0; r.style.transition = `opacity .5s ${.03 * (i + j)}s`; requestAnimationFrame(() => requestAnimationFrame(() => r.style.opacity = 1)); }
      const t = el("text", {x: x + cw / 2, y: y + ch / 2 + 5, "text-anchor": "middle", direction: "ltr", "unicode-bidi": "plaintext", "font-size": 12.5, "font-family": "IBM Plex Mono, monospace", fill: p > .45 ? "#fff" : (dark() ? "#e6e8f2" : "#14161a")}, g);
      t.textContent = n ? `${Math.round(p * 100)}% · ${n}` : "–";
      if (n) g.addEventListener("click", () => ctx.filter2({court: c, outcome: o}));
    });
  });
  holder.innerHTML = ""; holder.appendChild(s); s.style.height = Math.max(420, H) + "px";
  const rated = rows.filter(r => r.n >= (hits ? 5 : 20) && r.c !== "לא זוהה").sort((a, b) => b.just - a.just);
  const insight = rated.length ? `<p>שיעור ההחלטות המוצדקות (מלא או חלקי) הגבוה ביותר: <b>${esc(rated[0].c)}</b> (${rated[0].just}%). הנמוך ביותר: <b>${esc(rated[rated.length - 1].c)}</b> (${rated[rated.length - 1].just}%).</p><p class="small">השיעורים מחושבים מהתמציות שפורסמו, ולא מכלל התלונות.${hits ? " החישוב כאן על התוצאות הנוכחיות בלבד." : ""}</p>` : "<p>אין מספיק החלטות לחישוב.</p>";
  return {insight, legend: `<h4>קריאת המפה</h4><p class="small">כל שורה היא ערכאה, וכל תא מציג איזה חלק מההחלטות באותה ערכאה הסתיים בכל תוצאה. לחיצה על תא מציגה את ההחלטות.</p>`};
}

/* ---------------- 5. Sankey: commissioner → court → outcome ---------------- */
function drawFlow(ctx, holder, tip) {
  const {D, hits} = ctx;
  const sub = (hits ? D.filter(d => hits.has(d.id)) : D).filter(d => OUTCOMES.includes(d.outcome) && d.commissioner);
  const topCourts = Object.entries(sub.reduce((m, d) => (m[d.court || "לא זוהה"] = (m[d.court || "לא זוהה"] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]).slice(0, 7).map(x => x[0]);
  const C = d => topCourts.includes(d.court || "לא זוהה") ? (d.court || "לא זוהה") : "אחר";
  const cols = [[...new Set(sub.map(d => d.commissioner))], [...topCourts, ...(sub.some(d => C(d) === "אחר") ? ["אחר"] : [])], OUTCOMES.filter(o => sub.some(d => d.outcome === o))];
  const key = [d => d.commissioner, C, d => d.outcome];
  const W = 1000, H = 560, nodeW = 16, gap = 10, colX = [W - 150, W / 2, 150];
  const total = sub.length, scale = (H - 40 - gap * 8) / Math.max(1, total);
  const nodes = cols.map((list, ci) => {
    let y = 20;
    return list.map(name => { const n = sub.filter(d => key[ci](d) === name).length, h = Math.max(2, n * scale); const o = {name, n, y, h, ci, out: y, inn: y}; y += h + gap; return o; });
  });
  const find = (ci, name) => nodes[ci].find(n => n.name === name);
  const s = svg(W, H); s.setAttribute("aria-label", "תרשים זרימה מנציב לערכאה ולתוצאה");
  const palette = {"אליעזר ריבלין": "#c5773f", "אורי שהם": "#2b3cff", "אשר קולה": "#0e6b63"};
  const gL = el("g", {}, s);
  for (const ci of [0, 1]) {
    const pairs = {};
    sub.forEach(d => { const k = key[ci](d) + "|" + key[ci + 1](d); pairs[k] = (pairs[k] || 0) + 1; });
    Object.entries(pairs).sort((a, b) => b[1] - a[1]).forEach(([k, n], i) => {
      const [a, b] = k.split("|"), A = find(ci, a), B = find(ci + 1, b), h = n * scale;
      const x0 = colX[ci] - nodeW, x1 = colX[ci + 1], y0 = A.out + h / 2, y1 = B.inn + h / 2;
      A.out += h; B.inn += h;
      const col = ci === 0 ? (palette[a] || "#888") : (OUT_COLOR[b] || "#888");
      const p = el("path", {d: `M${x0},${y0} C${(x0 + x1) / 2},${y0} ${(x0 + x1) / 2},${y1} ${x1},${y1}`, fill: "none", stroke: col, "stroke-width": Math.max(1, h), "stroke-opacity": .28}, gL);
      if (!reduce()) { p.style.strokeDasharray = 1400; p.style.strokeDashoffset = 1400; p.style.transition = `stroke-dashoffset 1.4s ${ci * .5 + i * .015}s cubic-bezier(.2,.8,.2,1)`; requestAnimationFrame(() => requestAnimationFrame(() => p.style.strokeDashoffset = 0)); }
      p.addEventListener("pointerenter", ev => { p.setAttribute("stroke-opacity", .6); tipAt(tip, `${esc(a)} → ${esc(b)}: <b>${n}</b> החלטות`, ev.clientX, ev.clientY, holder.parentElement); });
      p.addEventListener("pointerleave", () => { p.setAttribute("stroke-opacity", .28); tip.hidden = true; });
    });
  }
  nodes.forEach((list, ci) => list.forEach(n => {
    const x = colX[ci] - (ci === 0 ? nodeW : 0);
    const fill = ci === 0 ? (palette[n.name] || "#888") : ci === 2 ? OUT_COLOR[n.name] : (dark() ? "#c9cddb" : "#3b3f4a");
    el("rect", {x: ci === 0 ? colX[0] - nodeW : ci === 1 ? colX[1] - nodeW / 2 : colX[2], y: n.y, width: nodeW, height: n.h, rx: 4, fill}, s);
    const tx = el("text", {x: ci === 0 ? colX[0] + 8 : ci === 1 ? colX[1] + 14 : colX[2] - 8, y: n.y + n.h / 2 + 4, "font-size": 12.5, "font-weight": 600,
      "text-anchor": ci === 2 ? "end" : "start", direction: "rtl", fill: dark() ? "#e6e8f2" : "#14161a"}, s);
    tx.textContent = n.h >= 11 ? `${n.name} · ${n.n}` : "";
    const ti = el("title", {}, tx.parentNode === s ? s.lastChild : s); ti.textContent = `${n.name}: ${n.n}`;
  }));
  holder.innerHTML = ""; holder.appendChild(s); s.style.height = "560px";
  const rates = cols[0].map(c => { const ds = sub.filter(d => d.commissioner === c); return {c, n: ds.length, j: pct(ds.filter(d => JUST.has(d.outcome)).length, ds.length), top: Object.entries(ds.reduce((m, d) => (m[C(d)] = (m[C(d)] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1])[0]}; });
  const insight = rates.map(r => `<p><b>${esc(r.c)}</b>: ${r.n} החלטות, ${r.j}% מוצדקות (מלא או חלקי); הערכאה השכיחה: ${esc(r.top?.[0] || "")}.</p>`).join("") + `<p class="small">השוואה בין תקופות מושפעת ממה שנבחר לפרסום בכל תקופה.</p>`;
  return {insight, legend: `<h4>קריאת הזרימה</h4><p class="small">מימין הנציב, באמצע הערכאה, משמאל התוצאה. עובי הפס הוא מספר ההחלטות. ריחוף מציג את המספר המדויק.</p>`};
}

export function draw(id, ctx, holder, tip) {
  tip.hidden = true;
  mapState = null;
  // the perspectives describe published decisions, opinions and positions; annual-report sections are searched, not charted
  ctx = {...ctx, D: ctx.D.filter(d => d.source !== "reports")};
  return ({map: drawMap, issues: drawIssues, time: drawTime, heat: drawHeat, flow: drawFlow})[id](ctx, holder, tip);
}
