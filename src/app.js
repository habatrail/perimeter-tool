// Browser UI: canvas view, selection, totals and scale. Bundled by build.mjs.
import { entityLength, entityPoints } from './geometry.js';
import { importDxf } from './dxf.js';
import { importPdf } from './pdf.js';
import {
  computeTotal, connectedIds, connectTolerance, unitToInches, factorFromReal, factorForUnitChange,
} from './selection.js';
import { createTicket, describeSkipped, layerInfo, fitBounds } from './uiutil.js';

/* global __PDFJS_BASE__ */
const PDFJS_BASE = typeof __PDFJS_BASE__ !== 'undefined'
  ? __PDFJS_BASE__ : 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build';

const COLOR_LINE = '#1f2933';
const COLOR_SEL = '#d9480f';
const COLOR_ANN = '#8a96a3';
const $ = id => document.getElementById(id);

// ---------- state ----------
const S = {
  doc: null,          // {entities, units, bounds, skipped, pageCount, kind}
  pdfData: null, pdfPage: 1, pdfLoaded: null,
  geo: new Map(),     // id -> {e, pts, bbox, len}
  grid: null,
  layers: new Map(),  // name -> {count, visible}
  selected: new Set(),
  unit: 'in', factor: 1,
  calibrated: false,  // factor set by "Set from selected line"
  view: { s: 1, tx: 0, ty: 0 },
  ox: 0, oy: 0,       // path origin offset for float precision
  basePath: null, selPath: null,
  showAnn: true,      // Annotations checkbox
  ann: { stroke: null, fill: null, texts: [] }, // visible annotations, drawn under geometry
  boxMode: false, multiMode: false,
  box: null,          // {x0,y0,x1,y1} screen
};

let pdfjsPromise = null;
function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import(/* @vite-ignore */ `${PDFJS_BASE}/pdf.min.mjs`).then(lib => {
      lib.GlobalWorkerOptions.workerSrc = `${PDFJS_BASE}/pdf.worker.min.mjs`;
      return lib;
    }).catch(err => { pdfjsPromise = null; throw err; });
  }
  return pdfjsPromise;
}

// ---------- messages ----------
function setMessages(list) {
  const box = $('messages');
  box.textContent = '';
  for (const m of list) {
    const d = document.createElement('div');
    d.className = 'msg' + (m.kind ? ' ' + m.kind : '');
    d.textContent = m.text;
    box.appendChild(d);
  }
}

// ---------- geometry cache and spatial grid ----------
function buildGeometry(entities) {
  S.geo = new Map();
  for (const e of entities) {
    const pts = entityPoints(e);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [x, y] of pts) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    S.geo.set(e.id, { e, pts, bbox: [minX, minY, maxX, maxY], len: null });
  }
  const b = S.doc.bounds;
  S.ox = b ? b.minX : 0; S.oy = b ? b.minY : 0;
  S.grid = buildGrid(b);
}

function buildGrid(b) {
  if (!b) return null;
  const n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(S.geo.size / 2))));
  const w = Math.max(b.maxX - b.minX, 1e-9), h = Math.max(b.maxY - b.minY, 1e-9);
  const g = { minX: b.minX, minY: b.minY, cw: w / n, ch: h / n, n, cells: new Map() };
  for (const [id, gm] of S.geo) {
    const [x0, y0, x1, y1] = cellRange(g, gm.bbox[0], gm.bbox[1], gm.bbox[2], gm.bbox[3]);
    for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
      const k = i * 1024 + j;
      let c = g.cells.get(k);
      if (!c) g.cells.set(k, c = []);
      c.push(id);
    }
  }
  return g;
}
function cellRange(g, ax, ay, bx, by) {
  const cl = v => Math.max(0, Math.min(g.n - 1, v));
  return [cl(Math.floor((ax - g.minX) / g.cw)), cl(Math.floor((ay - g.minY) / g.ch)),
    cl(Math.floor((bx - g.minX) / g.cw)), cl(Math.floor((by - g.minY) / g.ch))];
}
function gridQuery(ax, ay, bx, by) {
  const out = new Set();
  const g = S.grid;
  if (!g) return out;
  const [x0, y0, x1, y1] = cellRange(g, ax, ay, bx, by);
  for (let i = x0; i <= x1; i++) for (let j = y0; j <= y1; j++) {
    const c = g.cells.get(i * 1024 + j);
    if (c) for (const id of c) out.add(id);
  }
  return out;
}

const isVisible = gm => S.layers.get(gm.e.layer)?.visible !== false;
const visibleEntities = () => S.doc ? S.doc.entities.filter(e => isVisible(S.geo.get(e.id))) : [];

// ---------- paths ----------
function pathFor(ids) {
  const p = new Path2D();
  for (const id of ids) {
    const gm = S.geo.get(id);
    if (!gm || !isVisible(gm)) continue;
    const e = gm.e;
    if (e.type === 'circle' || e.type === 'arc') { // native arcs: far fewer path calls
      const cx = e.cx - S.ox, cy = e.cy - S.oy, r = Math.abs(e.r);
      const a0 = e.type === 'circle' ? 0 : e.start;
      let a1 = e.type === 'circle' ? 2 * Math.PI : e.end;
      while (a1 < a0) a1 += 2 * Math.PI; // CCW sweep, as in geometry.js
      p.moveTo(cx + r * Math.cos(a0), cy + r * Math.sin(a0));
      p.arc(cx, cy, r, a0, a1, false);
      continue;
    }
    const pts = gm.pts;
    p.moveTo(pts[0][0] - S.ox, pts[0][1] - S.oy);
    for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0] - S.ox, pts[i][1] - S.oy);
  }
  return p;
}
function rebuildBase() { S.basePath = S.doc ? pathFor(S.geo.keys()) : null; }
function rebuildSel() { S.selPath = S.doc ? pathFor(S.selected) : null; }

// Annotations (DXF dimensions and text): display only, never in S.geo, the grid,
// selection, totals or bounds. Hidden with their layer, if it is in the list.
function rebuildAnn() {
  const stroke = new Path2D(), fill = new Path2D(), texts = [];
  for (const a of S.doc?.annotations || []) {
    if (!annVisible(a)) continue;
    if (a.kind === 'text') {
      const lines = a.text.split('\n');
      texts.push({ ...a, lines, maxLen: Math.max(...lines.map(l => l.length)) });
      continue;
    }
    const p = a.kind === 'fill' ? fill : stroke, pts = a.points;
    if (!pts.length) continue;
    p.moveTo(pts[0][0] - S.ox, pts[0][1] - S.oy);
    for (let i = 1; i < pts.length; i++) p.lineTo(pts[i][0] - S.ox, pts[i][1] - S.oy);
    if (a.kind === 'fill') p.closePath();
  }
  S.ann = { stroke, fill, texts };
}

// DXF text height is cap height; canvas sizes fonts by em.
const CAP = 0.72, LINE_SPACING = 5 / 3, MIN_TEXT_PX = 3;
function drawAnnTexts() {
  const v = S.view;
  ctx.fillStyle = COLOR_ANN;
  ctx.textBaseline = 'alphabetic';
  for (const t of S.ann.texts) {
    const h = t.height * v.s;
    if (!(h >= MIN_TEXT_PX)) continue;
    const [sx, sy] = toScreen(t.x, t.y);
    const n = t.lines.length, ls = h * LINE_SPACING, font = h / CAP;
    const reach = font * (0.7 * t.maxLen + 1) + ls * n;
    if (sx < -reach || sx > cssW + reach || sy < -reach || sy > cssH + reach) continue;
    // first baseline, screen px below the anchor in the text's frame
    const first = t.valign === 'top' ? h
      : t.valign === 'middle' ? h / 2 - (n - 1) * ls / 2
        : t.valign === 'bottom' ? -(n - 1) * ls - 0.25 * h
          : -(n - 1) * ls;
    ctx.setTransform(dpr, 0, 0, dpr, dpr * sx, dpr * sy);
    ctx.rotate(-t.rotation);
    ctx.font = `${font}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = t.halign;
    for (let i = 0; i < n; i++) ctx.fillText(t.lines[i], 0, first + i * ls);
  }
}

// ---------- view ----------
const canvas = $('view');
const ctx = canvas.getContext('2d');
let cssW = 0, cssH = 0, dpr = 1, drawQueued = false;

function resize() {
  const r = canvas.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  cssW = r.width; cssH = r.height;
  canvas.width = Math.max(1, Math.round(cssW * dpr));
  canvas.height = Math.max(1, Math.round(cssH * dpr));
  requestDraw();
}
new ResizeObserver(resize).observe($('canvasWrap'));

function requestDraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => { drawQueued = false; draw(); });
}

function toWorld(sx, sy) {
  const v = S.view;
  return [(sx - v.tx) / v.s, -(sy - v.ty) / v.s];
}
function toScreen(x, y) {
  const v = S.view;
  return [x * v.s + v.tx, -y * v.s + v.ty];
}

const annVisible = a => S.layers.get(a.layer)?.visible !== false;

// Frames geometry plus visible annotations when they are shown.
function fit() {
  const b = S.doc && fitBounds(S.doc.bounds, S.doc.annotations, S.showAnn, annVisible);
  if (!b || !cssW || !cssH) return;
  const pad = 24;
  const w = Math.max(b.maxX - b.minX, 1e-9), h = Math.max(b.maxY - b.minY, 1e-9);
  const s = Math.min((cssW - 2 * pad) / w, (cssH - 2 * pad) / h);
  S.view.s = s > 0 ? s : 1;
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  S.view.tx = cssW / 2 - cx * S.view.s;
  S.view.ty = cssH / 2 + cy * S.view.s;
  requestDraw();
}

function zoomAt(sx, sy, k) {
  const v = S.view;
  const [wx, wy] = toWorld(sx, sy);
  v.s = Math.min(1e9, Math.max(1e-9, v.s * k));
  v.tx = sx - wx * v.s;
  v.ty = sy + wy * v.s;
  requestDraw();
}

function draw() {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $('emptyHint').hidden = !!S.doc;
  if (!S.doc) return;
  const v = S.view;
  const world = () => ctx.setTransform(dpr * v.s, 0, 0, -dpr * v.s, dpr * (v.tx + S.ox * v.s), dpr * (v.ty - S.oy * v.s));
  world();
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  if (S.showAnn && S.doc.annotations?.length) {
    ctx.fillStyle = COLOR_ANN; ctx.fill(S.ann.fill);
    ctx.strokeStyle = COLOR_ANN; ctx.lineWidth = 0.75 / v.s;
    ctx.stroke(S.ann.stroke);
    drawAnnTexts();
    world();
  }
  if (S.basePath) {
    ctx.strokeStyle = COLOR_LINE; ctx.lineWidth = 1 / v.s;
    ctx.stroke(S.basePath);
  }
  if (S.selPath && S.selected.size) {
    ctx.strokeStyle = COLOR_SEL; ctx.lineWidth = 3 / v.s;
    ctx.stroke(S.selPath);
  }
  if (S.box) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const { x0, y0, x1, y1 } = S.box;
    ctx.fillStyle = 'rgba(217,72,15,0.08)'; ctx.strokeStyle = COLOR_SEL; ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.strokeRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
    ctx.setLineDash([]);
  }
}

// ---------- hit testing ----------
function segDist2(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  const qx = ax + t * dx - px, qy = ay + t * dy - py;
  return qx * qx + qy * qy;
}

function hitTest(sx, sy, tolPx) {
  const [wx, wy] = toWorld(sx, sy);
  const tol = tolPx / S.view.s, tol2 = tol * tol;
  let best = null, bestD = Infinity;
  for (const id of gridQuery(wx - tol, wy - tol, wx + tol, wy + tol)) {
    const gm = S.geo.get(id);
    if (!isVisible(gm)) continue;
    const [x0, y0, x1, y1] = gm.bbox;
    if (wx < x0 - tol || wx > x1 + tol || wy < y0 - tol || wy > y1 + tol) continue;
    const p = gm.pts;
    for (let i = 1; i < p.length; i++) {
      const d = segDist2(wx, wy, p[i - 1][0], p[i - 1][1], p[i][0], p[i][1]);
      if (d < bestD) { bestD = d; best = id; }
    }
    if (p.length === 1) {
      const d = (p[0][0] - wx) ** 2 + (p[0][1] - wy) ** 2;
      if (d < bestD) { bestD = d; best = id; }
    }
  }
  return bestD <= tol2 ? best : null;
}

function boxSelect(box, additive) {
  const [ax, ay] = toWorld(Math.min(box.x0, box.x1), Math.max(box.y0, box.y1));
  const [bx, by] = toWorld(Math.max(box.x0, box.x1), Math.min(box.y0, box.y1));
  if (!additive) S.selected.clear();
  for (const id of gridQuery(ax, ay, bx, by)) {
    const gm = S.geo.get(id);
    if (!isVisible(gm)) continue;
    const [x0, y0, x1, y1] = gm.bbox;
    if (x0 >= ax && x1 <= bx && y0 >= ay && y1 <= by) S.selected.add(id);
  }
  selectionChanged();
}

function clickSelect(sx, sy, pointerType, toggle) {
  const id = hitTest(sx, sy, pointerType === 'touch' || pointerType === 'pen' ? 12 : 6);
  if (toggle) {
    if (id) { if (S.selected.has(id)) S.selected.delete(id); else S.selected.add(id); }
  } else {
    S.selected.clear();
    if (id) S.selected.add(id);
  }
  selectionChanged();
}

// ---------- pointer input ----------
const pointers = new Map(); // id -> {x, y}
let gesture = null; // {kind:'tap'|'pan'|'box'|'pinch', ...}

function localXY(ev) {
  const r = canvas.getBoundingClientRect();
  return [ev.clientX - r.left, ev.clientY - r.top];
}

canvas.addEventListener('pointerdown', ev => {
  if (!S.doc) return;
  ev.preventDefault(); // no text selection or native drag from Shift-click or drag
  try { canvas.setPointerCapture(ev.pointerId); } catch { /* synthetic or already released */ }
  const [x, y] = localXY(ev);
  pointers.set(ev.pointerId, { x, y });
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    S.box = null;
    gesture = { kind: 'pinch', d: Math.hypot(b.x - a.x, b.y - a.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
    requestDraw();
  } else if (pointers.size === 1) {
    const box = S.boxMode || ev.altKey;
    gesture = { kind: 'tap', box, x0: x, y0: y, lx: x, ly: y, type: ev.pointerType, shift: ev.shiftKey };
  }
});

canvas.addEventListener('pointermove', ev => {
  if (!pointers.has(ev.pointerId)) return;
  const [x, y] = localXY(ev);
  pointers.set(ev.pointerId, { x, y });
  if (!gesture) return;
  if (gesture.kind === 'pinch' && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    S.view.tx += mx - gesture.mx; S.view.ty += my - gesture.my;
    if (gesture.d > 0 && d > 0) zoomAt(mx, my, d / gesture.d);
    gesture.d = d; gesture.mx = mx; gesture.my = my;
    requestDraw();
    return;
  }
  const slop = gesture.type === 'mouse' ? 3 : 8;
  if (gesture.kind === 'tap' && Math.hypot(x - gesture.x0, y - gesture.y0) > slop) {
    gesture.kind = gesture.box ? 'box' : 'pan';
  }
  if (gesture.kind === 'pan') {
    S.view.tx += x - gesture.lx; S.view.ty += y - gesture.ly;
    requestDraw();
  } else if (gesture.kind === 'box') {
    S.box = { x0: gesture.x0, y0: gesture.y0, x1: x, y1: y };
    requestDraw();
  }
  gesture.lx = x; gesture.ly = y;
});

function endPointer(ev) {
  if (!pointers.has(ev.pointerId)) return;
  pointers.delete(ev.pointerId);
  if (!gesture) return;
  if (gesture.kind === 'pinch') {
    if (pointers.size === 0) gesture = null;
    else { // continue as a pan with the remaining finger, never a tap
      const p = [...pointers.values()][0];
      gesture = { kind: 'pan', x0: p.x, y0: p.y, lx: p.x, ly: p.y, type: 'touch' };
    }
    return;
  }
  if (ev.type === 'pointerup') {
    if (gesture.kind === 'tap') {
      clickSelect(gesture.x0, gesture.y0, gesture.type, gesture.shift || S.multiMode);
    } else if (gesture.kind === 'box' && S.box) {
      boxSelect(S.box, gesture.shift || S.multiMode);
    }
  }
  S.box = null;
  gesture = null;
  requestDraw();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('dragstart', ev => ev.preventDefault());
canvas.addEventListener('selectstart', ev => ev.preventDefault());
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', ev => {
  if (!S.doc) return;
  ev.preventDefault();
  const [x, y] = localXY(ev);
  const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaY;
  zoomAt(x, y, Math.exp(-dy * 0.0015));
}, { passive: false });

// ---------- selection actions ----------
function selectionChanged() {
  rebuildSel();
  updatePanel();
  requestDraw();
}

$('btnAll').onclick = () => {
  if (!S.doc) return;
  S.selected = new Set(visibleEntities().map(e => e.id));
  selectionChanged();
};
$('btnClear').onclick = () => { S.selected.clear(); selectionChanged(); };
$('btnInvert').onclick = () => {
  if (!S.doc) return;
  const next = new Set();
  for (const e of visibleEntities()) if (!S.selected.has(e.id)) next.add(e.id);
  S.selected = next;
  selectionChanged();
};
$('btnConnected').onclick = () => {
  if (!S.doc || !S.selected.size) return;
  const vis = visibleEntities();
  const tol = connectTolerance(S.doc.bounds, inchesPerUnit());
  const out = new Set();
  for (const id of S.selected) {
    if (out.has(id)) continue;
    for (const c of connectedIds(vis, id, tol)) out.add(c);
  }
  S.selected = out;
  selectionChanged();
};
$('btnFit').onclick = fit;
$('btnOpen').onclick = () => $('fileInput').click();
$('btnBox').onclick = () => { S.boxMode = !S.boxMode; $('btnBox').classList.toggle('on', S.boxMode); };
$('btnMulti').onclick = () => { S.multiMode = !S.multiMode; $('btnMulti').classList.toggle('on', S.multiMode); };

// ---------- panel ----------
const inchesPerUnit = () => unitToInches(S.unit) * S.factor;
const fmt = (v, d) => (Number.isFinite(v) ? v : 0).toFixed(d);
let lastTotal = { count: 0, inches: 0, feet: 0, mm: 0 };

function updatePanel() {
  const t = S.doc ? computeTotal(S.doc.entities, S.selected, inchesPerUnit())
    : { count: 0, inches: 0, feet: 0, mm: 0 };
  lastTotal = t;
  $('totCount').textContent = String(t.count);
  $('totIn').textContent = fmt(t.inches, 3);
  $('totFt').textContent = fmt(t.feet, 4);
  $('totMm').textContent = fmt(t.mm, 3);
  $('btnSetFromLine').disabled = S.selected.size !== 1;
  $('btnConnected').disabled = !S.selected.size;
  const b = S.doc?.bounds;
  if (b) {
    const w = b.maxX - b.minX, h = b.maxY - b.minY;
    $('sizeUnits').textContent = `${fmt(w * S.factor, 3)} x ${fmt(h * S.factor, 3)} ${S.unit}`;
    const k = inchesPerUnit();
    $('sizeIn').textContent = `${fmt(w * k, 3)} x ${fmt(h * k, 3)} in`;
  } else {
    $('sizeUnits').textContent = 'none'; $('sizeIn').textContent = 'none';
  }
  $('factorInput').value = String(+S.factor.toPrecision(10));
}

$('unitSelect').onchange = () => {
  const next = $('unitSelect').value;
  const f = factorForUnitChange(S.factor, S.unit, next, S.calibrated);
  if (S.calibrated && next !== S.unit) {
    $('scaleStatus').textContent = `Scale kept from calibration, factor adjusted to ${+f.toPrecision(8)}.`;
  }
  S.factor = f;
  S.unit = next;
  updatePanel();
};
$('factorInput').onchange = () => {
  const v = parseFloat($('factorInput').value);
  if (v > 0 && Number.isFinite(v)) { S.factor = v; S.calibrated = false; $('scaleStatus').textContent = ''; }
  updatePanel();
};
$('btnResetScale').onclick = () => { S.factor = 1; S.calibrated = false; $('scaleStatus').textContent = 'Scale reset to 1.'; updatePanel(); };
$('btnSetFromLine').onclick = () => {
  if (S.selected.size !== 1) return;
  const gm = S.geo.get([...S.selected][0]);
  const real = parseFloat($('realLength').value);
  const len = gm.len ?? (gm.len = entityLength(gm.e));
  const f = factorFromReal(len, S.unit, real, $('realUnit').value);
  if (!Number.isFinite(f) || f <= 0) {
    $('scaleStatus').textContent = 'Enter a real length greater than zero.';
    return;
  }
  S.factor = f;
  S.calibrated = true;
  $('scaleStatus').textContent = `Scale factor set to ${+f.toPrecision(8)}.`;
  updatePanel();
};

$('btnCopy').onclick = async () => {
  const text = fmt(lastTotal.inches, 3);
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { /* fall back */ }
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  $('copyStatus').textContent = ok ? `Copied ${text}` : `Copy failed. Total: ${text}`;
  setTimeout(() => { $('copyStatus').textContent = ''; }, 2500);
};

$('annToggle').onchange = () => { S.showAnn = $('annToggle').checked; requestDraw(); };

$('sheetHandle').onclick = () => document.body.classList.toggle('sheet-collapsed');

function renderLayers() {
  const ul = $('layers');
  ul.textContent = '';
  for (const [name, info] of S.layers) {
    const li = document.createElement('li');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = info.visible; cb.title = 'Show layer';
    cb.setAttribute('aria-label', `Show layer ${name}`);
    cb.onchange = () => {
      info.visible = cb.checked;
      if (!info.visible) for (const id of [...S.selected]) if (S.geo.get(id).e.layer === name) S.selected.delete(id);
      rebuildBase(); rebuildAnn(); selectionChanged();
    };
    const span = document.createElement('span');
    span.className = 'name';
    if (!info.count) { // annotations only: visibility, nothing to select
      span.textContent = `${name} (${info.annCount} annotation${info.annCount === 1 ? '' : 's'})`;
      li.append(cb, span);
      ul.appendChild(li);
      continue;
    }
    span.textContent = `${name} (${info.count})`;
    const sel = document.createElement('button');
    sel.textContent = 'Select';
    sel.onclick = () => {
      if (!info.visible) return;
      for (const e of S.doc.entities) if (e.layer === name) S.selected.add(e.id);
      selectionChanged();
    };
    li.append(cb, span, sel);
    ul.appendChild(li);
  }
}

// ---------- loading ----------
// Every load takes a ticket; a load whose ticket is no longer current (another
// page or file was requested meanwhile) is discarded.
const loadTicket = createTicket();

function showDoc(doc, kind, { keepScale = false } = {}) {
  S.doc = { ...doc, kind };
  S.selected = new Set();
  S.layers = layerInfo(doc.entities, doc.annotations);
  buildGeometry(doc.entities);
  const unknown = doc.units === 'unknown';
  if (!keepScale) {
    S.unit = unknown ? 'in' : doc.units;
    S.factor = 1;
    S.calibrated = false;
    $('scaleStatus').textContent = '';
  }
  $('unitSelect').value = S.unit;
  $('detectedUnits').textContent = unknown ? 'unknown' : (doc.units === 'pt' ? 'pt (PDF points)' : doc.units);
  $('unitNote').textContent = unknown ? 'units unknown, assumed inches' : '';

  const msgs = describeSkipped(doc.skipped, kind);
  if (kind === 'pdf') {
    const imgs = doc.skipped?.IMAGE || 0;
    if (!doc.entities.length) {
      msgs.unshift({ kind: 'error', text: 'No vector lines found on this page.' +
        (imgs ? ` It contains ${imgs} image${imgs > 1 ? 's' : ''}, which may be a scanned or raster drawing. Only vector PDFs can be measured.` : '') });
    } else if (imgs) {
      msgs.push({ text: `Ignored ${imgs} image${imgs > 1 ? 's' : ''} on this page.` });
    }
  } else if (!doc.entities.length) {
    msgs.unshift({ kind: 'error', text: 'No supported geometry found in this DXF.' });
  }
  setMessages(msgs);
  renderLayers();
  rebuildBase(); rebuildSel(); rebuildAnn();
  const nAnn = doc.annotations?.length || 0;
  $('annText').textContent = nAnn ? `Annotations (${nAnn})` : 'Annotations';
  $('annToggle').disabled = !nAnn;
  updatePanel();
  fit();
  requestDraw();
}

async function loadPdfPage(page) {
  const ticket = loadTicket.next();
  const data = S.pdfData;
  setMessages([{ kind: 'ok', text: 'Loading PDF...' }]);
  let lib;
  try { lib = await loadPdfjs(); } catch {
    if (!loadTicket.isCurrent(ticket)) return;
    setMessages([{ kind: 'error', text: 'Could not load the PDF reader. Check your internet connection and try again.' }]);
    return;
  }
  if (!loadTicket.isCurrent(ticket)) return;
  let doc;
  try { doc = await importPdf(data, lib, { page }); } catch (err) {
    if (!loadTicket.isCurrent(ticket)) return;
    throw err;
  }
  if (!loadTicket.isCurrent(ticket)) return;
  S.pdfPage = page;
  const keep = S.doc?.kind === 'pdf' && S.pdfLoaded === S.pdfData;
  S.pdfLoaded = S.pdfData;
  showDoc(doc, 'pdf', { keepScale: keep });
  const sel = $('pageSelect');
  if (doc.pageCount > 1) {
    if (sel.options.length !== doc.pageCount) {
      sel.textContent = '';
      for (let i = 1; i <= doc.pageCount; i++) sel.add(new Option(`${i} of ${doc.pageCount}`, String(i)));
    }
    sel.value = String(page);
    $('pageRow').hidden = false;
  } else {
    $('pageRow').hidden = true;
  }
}

$('pageSelect').onchange = () => {
  loadPdfPage(parseInt($('pageSelect').value, 10)).catch(err => {
    setMessages([{ kind: 'error', text: `Could not read that page: ${err.message || err}` }]);
  });
};

async function openFile(file) {
  const name = file.name || 'file';
  const ext = (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
  $('fileName').textContent = name;
  if (ext !== 'dxf' && ext !== 'pdf') {
    const what = ext === 'dwg' ? 'DWG files are not supported.' : `.${ext || '?'} files are not supported.`;
    setMessages([{ kind: 'error', text: `${what} Open a .dxf or .pdf file. For DWG, export the drawing as DXF and open that instead.` }]);
    return;
  }
  const ticket = loadTicket.next(); // drops any file or PDF page still loading
  try {
    if (ext === 'dxf') {
      const text = await file.text();
      if (!loadTicket.isCurrent(ticket)) return;
      $('pageRow').hidden = true;
      S.pdfData = null; S.pdfLoaded = null;
      showDoc(importDxf(text), 'dxf');
    } else {
      const data = new Uint8Array(await file.arrayBuffer());
      if (!loadTicket.isCurrent(ticket)) return;
      S.pdfData = data;
      $('pageSelect').textContent = '';
      await loadPdfPage(1);
    }
  } catch (err) {
    setMessages([{ kind: 'error', text: `Could not read this file: ${err.message || err}` }]);
  }
}

$('fileInput').onchange = () => {
  const f = $('fileInput').files[0];
  if (f) openFile(f);
  $('fileInput').value = ''; // allow reopening the same file
};

let dragDepth = 0;
window.addEventListener('dragenter', ev => { ev.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
window.addEventListener('dragover', ev => { ev.preventDefault(); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('drop', ev => {
  ev.preventDefault();
  dragDepth = 0; document.body.classList.remove('dragging');
  const f = ev.dataTransfer?.files?.[0];
  if (f) openFile(f);
});

// Read-only hook for automated checks.
window.perimeterTool = {
  openFile, toScreen,
  get state() { return S; },
};

updatePanel();
resize();
