// Small pure UI helpers: load tickets and skipped-entity messages.

// Latest-only guard for async loads: take a token with next() before awaiting,
// and apply the result only if isCurrent(token) still holds afterwards.
export function createTicket() {
  let n = 0;
  return { next: () => ++n, isCurrent: (t) => t === n };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Keys with their own explanation; anything else is listed as unsupported.
const SPECIAL = {
  PAPER_SPACE: n => `Skipped ${plural(n, 'paper space entity', 'paper space entities')}. Only model space geometry is measured.`,
  SPLINE_WEIGHTS_UNKNOWN: n => `Skipped ${plural(n, 'spline whose weights could not be read', 'splines whose weights could not be read')}, so ${n === 1 ? 'its length is' : 'their lengths are'} not in the total. Re-save the DXF with entity handles to include ${n === 1 ? 'it' : 'them'}.`,
  POLYLINE_MESH: n => `Skipped ${plural(n, 'polyface or mesh polyline', 'polyface or mesh polylines')} (3D surfaces, not cut paths).`,
};

export function describeSkipped(skipped, kind) {
  const msgs = [];
  const entries = Object.entries(skipped || {}).filter(([k]) => !(kind === 'pdf' && k === 'IMAGE'));
  const generic = entries.filter(([k]) => !SPECIAL[k]);
  if (generic.length) {
    msgs.push({ text: 'Skipped unsupported entities: ' + generic.map(([k, n]) => `${k} (${n})`).join(', ') + '.' });
  }
  for (const [k, n] of entries) if (SPECIAL[k]) msgs.push({ text: SPECIAL[k](n) });
  return msgs;
}

// Layer rows: geometry layers in entity order (count = entities), then layers
// that hold only annotations (count 0). annCount = annotations on the layer.
export function layerInfo(entities, annotations = []) {
  const m = new Map();
  const row = (name) => {
    let r = m.get(name);
    if (!r) m.set(name, r = { count: 0, annCount: 0, visible: true });
    return r;
  };
  for (const e of entities) row(e.layer).count++;
  for (const a of annotations) row(a.layer).annCount++;
  return m;
}

// Text box estimate, matching app.js drawing: cap height h, average glyph
// 0.83 h wide, line spacing 5/3 h, 0.25 h descender.
const GLYPH_W = 0.83, LINE_SPACING = 5 / 3, DESC = 0.25;
function textCorners(t) {
  const h = t.height, lines = String(t.text).split('\n'), n = lines.length;
  const w = Math.max(...lines.map(l => l.length)) * GLYPH_W * h;
  const ls = h * LINE_SPACING;
  const x0 = t.halign === 'center' ? -w / 2 : t.halign === 'right' ? -w : 0;
  const first = t.valign === 'top' ? -h // first baseline, up positive
    : t.valign === 'middle' ? (n - 1) * ls / 2 - h / 2
      : t.valign === 'bottom' ? (n - 1) * ls + DESC * h
        : (n - 1) * ls;
  const y0 = first - (n - 1) * ls - DESC * h, y1 = first + h;
  const c = Math.cos(t.rotation || 0), s = Math.sin(t.rotation || 0);
  return [[x0, y0], [x0 + w, y0], [x0 + w, y1], [x0, y1]]
    .map(([u, v]) => [t.x + u * c - v * s, t.y + u * s + v * c]);
}

// Bounds to frame on Fit: geometry bounds, united with visible annotations
// when they are shown. Imported size and connect tolerance use geometry only.
export function fitBounds(geo, annotations, showAnn, isVisible) {
  let b = geo ? { ...geo } : null;
  if (!showAnn) return b;
  const add = ([x, y]) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (!b) { b = { minX: x, minY: y, maxX: x, maxY: y }; return; }
    if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
    if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
  };
  for (const a of annotations || []) {
    if (!isVisible(a)) continue;
    if (a.kind === 'text') textCorners(a).forEach(add);
    else a.points.forEach(add);
  }
  return b;
}
