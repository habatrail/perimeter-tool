// DXF import: dxf-parser output to the common entity list. Pure ES module.
//
// Browser use: call importDxfFromParsed(parsed[, ocsFlips]) with the result of the
// browser-loaded parser; importDxf(text, ParserClass) accepts any parser class.
//
// INSERT handling: block geometry is transformed by an affine matrix.
//  - line, spline: points transform exactly.
//  - arc/circle/ellipse: similarity (uniform scale, any rotation, mirror) stays
//    arc/circle (mirror swaps start/end); anything else becomes an exact ellipse.
//  - bulge polys: similarity keeps bulges (negated on mirror); non-uniform
//    transforms sample each bulge segment into 256 chords (bulge 0 poly).
//  - MINSERT arrays (rowCount/columnCount) are expanded; spacing is applied in the
//    insert's rotated frame, unscaled, as AutoCAD does.
//
// OCS: ARC, LWPOLYLINE and 2D POLYLINE with extrusion Z < 0 are mirrored in x
// (arbitrary axis algorithm for normal (0,0,-1)). dxf-parser drops 210/220/230 on
// CIRCLE and ELLIPSE, so importDxf pre-scans the raw text and records extrusion Z
// per entity handle (code 5); importDxfFromParsed takes that as an optional map
// {HANDLE: z}. Entities without a handle are left unflipped (a circle's length is
// unaffected; its position and an ellipse's direction then may be wrong). Only
// normals of +/-Z are handled; INSERT extrusion is ignored.
//
// SPLINE weights: dxf-parser drops group 41, so importDxf recovers them from the
// raw text per SPLINE handle (scanRaw). A SPLINE with non-unit weights but no
// handle is skipped and counted as SPLINE_WEIGHTS_UNKNOWN. Fit-point-only
// splines are skipped.
import DxfParser from 'dxf-parser';
import { entityPoints } from './geometry.js';

const TWO_PI = Math.PI * 2;
const UNITS = { 1: 'in', 2: 'ft', 4: 'mm', 5: 'cm', 6: 'm' };
const EPS = 1e-9;
const BULGE_SAMPLES = 256;

// Affine matrix [a, b, c, d, e, f]: x' = a x + c y + e, y' = b x + d y + f
const IDENT = [1, 0, 0, 1, 0, 0];
const mul = (m, n) => [ // m after n
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const applyVec = (m, x, y) => [m[0] * x + m[2] * y, m[1] * x + m[3] * y];
const det = (m) => m[0] * m[3] - m[1] * m[2];
// Similarity = uniform scale (possibly mirrored) + rotation.
const isSimilarity = (m) => {
  const s1 = Math.hypot(m[0], m[1]), s2 = Math.hypot(m[2], m[3]);
  const dot = m[0] * m[2] + m[1] * m[3];
  return Math.abs(s1 - s2) <= EPS * Math.max(1, s1) && Math.abs(dot) <= EPS * Math.max(1, s1 * s2);
};
const scaleOf = (m) => Math.sqrt(Math.abs(det(m)));

function insertMatrix(ins, base, ox = 0, oy = 0) {
  const rad = (ins.rotation || 0) * Math.PI / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  const sx = ins.xScale ?? 1, sy = ins.yScale ?? 1;
  const p = ins.position || { x: 0, y: 0 };
  // translate * rotate * array offset (rotated frame, unscaled) * scale
  const R = [c * sx, s * sx, -s * sy, c * sy, p.x + c * ox - s * oy, p.y + s * ox + c * oy];
  return mul(R, [1, 0, 0, 1, -(base?.x || 0), -(base?.y || 0)]);
}

// Ellipse (cx,cy, u axis, v axis lengths via vectors A,B): P(t)=C + A cos t + B sin t.
function ellipseFromAxes(C, A, B, t0, t1, full, base) {
  const ab = A[0] * B[0] + A[1] * B[1];
  const aa = A[0] * A[0] + A[1] * A[1], bb = B[0] * B[0] + B[1] * B[1];
  let th = 0.5 * Math.atan2(2 * ab, aa - bb);
  const axes = (th) => {
    const c = Math.cos(th), s = Math.sin(th);
    return [[A[0] * c + B[0] * s, A[1] * c + B[1] * s], [-A[0] * s + B[0] * c, -A[1] * s + B[1] * c]];
  };
  let [m, n] = axes(th);
  if (Math.hypot(...n) > Math.hypot(...m)) { th += Math.PI / 2; [m, n] = axes(th); }
  const lm = Math.hypot(...m), ln = Math.hypot(...n);
  const out = { ...base, type: 'ellipse', cx: C[0], cy: C[1], mx: m[0], my: m[1], ratio: lm ? ln / lm : 0 };
  if (full) return out;
  // curve parameter s = t - th along m, n; n may run clockwise from m
  let s0 = t0 - th, s1 = t1 - th;
  if (m[0] * n[1] - m[1] * n[0] < 0) [s0, s1] = [-s1, -s0];
  out.start = s0; out.end = s1;
  return out;
}

function transformEllipseLike(M, cx, cy, ux, uy, vx, vy, a, b, t0, t1, full, base) {
  const C = apply(M, cx, cy);
  const A = applyVec(M, ux * a, uy * a), B = applyVec(M, vx * b, vy * b);
  return ellipseFromAxes(C, A, B, t0, t1, full, base);
}

function sampleBulgePoly(points, closed) {
  const out = [];
  const n = points.length;
  const segs = closed ? n : n - 1;
  for (let i = 0; i < n; i++) {
    const p = points[i];
    out.push({ x: p.x, y: p.y, bulge: 0 });
    if (i >= segs || !p.bulge) continue;
    const q = points[(i + 1) % n];
    const theta = 4 * Math.atan(p.bulge);
    const chord = Math.hypot(q.x - p.x, q.y - p.y);
    if (!chord) continue;
    const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const d = r * Math.cos(Math.abs(theta) / 2) * (p.bulge > 0 ? 1 : -1);
    const ux = (q.x - p.x) / chord, uy = (q.y - p.y) / chord;
    const cx = (p.x + q.x) / 2 - uy * d, cy = (p.y + q.y) / 2 + ux * d;
    const a0 = Math.atan2(p.y - cy, p.x - cx);
    for (let k = 1; k < BULGE_SAMPLES; k++) {
      const a = a0 + theta * (k / BULGE_SAMPLES);
      out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a), bulge: 0 });
    }
  }
  return out;
}

// Convert one parsed DXF entity (already local to its block) into zero or one
// common entities, transformed by M. Returns null if unsupported.
const FLIP_X = [-1, 0, 0, 1, 0, 0];

// extrusion Z < 0 for this entity? (OCS x axis is negated)
function ocsFlipped(e, ocs) {
  if (e.type === 'ARC' || e.type === 'LWPOLYLINE') return e.extrusionDirectionZ < 0;
  if (e.type === 'POLYLINE') return !e.is3dPolyline && e.extrusionDirection?.z < 0;
  if (e.type === 'CIRCLE' || e.type === 'ELLIPSE') return typeof e.handle === 'string' && ocs[e.handle.toUpperCase()] < 0;
  return false;
}

// Returned by convert for a rational SPLINE whose weights could not be recovered.
const SKIP_WEIGHTS = 'SPLINE_WEIGHTS_UNKNOWN';
const splineKey = (cps) => cps.map(p => `${p.x},${p.y}`).join(';');

function convert(e, M0, base, ocs, splines) {
  const flip = ocsFlipped(e, ocs);
  // ELLIPSE geometry is already WCS; its normal only reverses the minor axis.
  const M = flip && e.type !== 'ELLIPSE' ? mul(M0, FLIP_X) : M0;
  const sim = isSimilarity(M);
  const mirrored = det(M) < 0;
  switch (e.type) {
    case 'LINE': {
      const v = e.vertices;
      if (!v || v.length < 2) return null;
      const [x1, y1] = apply(M, v[0].x, v[0].y), [x2, y2] = apply(M, v[1].x, v[1].y);
      return { ...base, type: 'line', x1, y1, x2, y2 };
    }
    case 'ARC':
    case 'CIRCLE': {
      const isArc = e.type === 'ARC';
      const c = e.center, r = e.radius;
      if (sim) {
        const [cx, cy] = apply(M, c.x, c.y);
        const rr = r * scaleOf(M);
        if (!isArc) return { ...base, type: 'circle', cx, cy, r: rr };
        const ang = (t) => { const [dx, dy] = applyVec(M, Math.cos(t), Math.sin(t)); return Math.atan2(dy, dx); };
        let start = ang(e.startAngle), end = ang(e.endAngle);
        if (mirrored) [start, end] = [end, start];
        // keep a degenerate-but-intended full arc (start==end mod 2pi) as is
        return { ...base, type: 'arc', cx, cy, r: rr, start, end };
      }
      return transformEllipseLike(M, c.x, c.y, 1, 0, 0, 1, r, r,
        isArc ? e.startAngle : 0, isArc ? e.endAngle : 0, !isArc, base);
    }
    case 'ELLIPSE': {
      const mj = e.majorAxisEndPoint, a = Math.hypot(mj.x, mj.y);
      if (!a) return null;
      const ux = mj.x / a, uy = mj.y / a;
      const hasRange = e.startAngle !== undefined && e.endAngle !== undefined;
      const full = !hasRange || Math.abs(Math.abs(e.endAngle - e.startAngle) - TWO_PI) < 1e-9 || e.startAngle === e.endAngle;
      const w = flip ? -1 : 1; // normal -Z: minor axis is rotated -90 from major
      return transformEllipseLike(M, e.center.x, e.center.y, ux, uy, -uy * w, ux * w, a, a * e.axisRatio,
        full ? 0 : e.startAngle, full ? 0 : e.endAngle, full, base);
    }
    case 'LWPOLYLINE':
    case 'POLYLINE': {
      // Spline-fit POLYLINEs carry their control frame as extra vertices
      // (flag 16); only the fit vertices are the drawn curve.
      const verts = (e.vertices || []).filter(v => !v.splineControlPoint);
      if (verts.length < 2) return null;
      const closed = !!e.shape;
      let pts = verts.map(v => ({ x: v.x, y: v.y, bulge: v.bulge || 0 }));
      if (!sim && pts.some(p => p.bulge)) pts = sampleBulgePoly(pts, closed);
      pts = pts.map(p => {
        const [x, y] = apply(M, p.x, p.y);
        return { x, y, bulge: mirrored ? -p.bulge : p.bulge };
      });
      return { ...base, type: 'poly', points: pts, closed };
    }
    case 'SPLINE': {
      const cps = e.controlPoints;
      if (!cps || cps.length < 2 || !e.knotValues) return null;
      const h = typeof e.handle === 'string' ? e.handle.toUpperCase() : null;
      const w = h ? splines.weights?.[h] : undefined;
      if ((w && w.length !== cps.length) || (!h && splines.unknown?.has(splineKey(cps)))) {
        return SKIP_WEIGHTS;
      }
      const out = {
        ...base, type: 'spline', degree: e.degreeOfSplineCurve,
        controlPoints: cps.map(p => apply(M, p.x, p.y)), knots: e.knotValues.slice(),
      };
      if (w) out.weights = w.slice();
      return out;
    }
    default: return null;
  }
}

function boundsOf(entities) {
  if (!entities.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of entities) {
    for (const [x, y] of entityPoints(e)) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

// splines: {weights: {HANDLE: [w...]}, unknown: Set of control-point keys of
// handle-less SPLINEs with non-unit weights}, as returned by scanRaw.
export function importDxfFromParsed(parsed, ocs = {}, splines = {}) {
  const blocks = parsed.blocks || {};
  const entities = [];
  const skipped = {};
  let nextId = 1;
  const skip = (t) => { skipped[t] = (skipped[t] || 0) + 1; };

  const walk = (list, M, depth, stack) => {
    for (const e of list || []) {
      if (e.inPaperSpace) { skip('PAPER_SPACE'); continue; } // layout sheet, not model geometry
      if (e.type === 'INSERT') {
        const blk = blocks[e.name];
        if (!blk || depth > 16 || stack.includes(e.name)) { skip('INSERT'); continue; }
        const cols = Math.max(1, e.columnCount || 1), rows = Math.max(1, e.rowCount || 1);
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const IM = insertMatrix(e, blk.position, c * (e.columnSpacing || 0), r * (e.rowSpacing || 0));
            walk(blk.entities, mul(M, IM), depth + 1, [...stack, e.name]);
          }
        }
        continue;
      }
      if (e.type === 'POLYLINE' && (e.isPolyfaceMesh || e.is3dPolygonMesh)) { skip('POLYLINE_MESH'); continue; }
      const out = convert(e, M, { id: String(nextId), layer: e.layer ?? '0' }, ocs, splines);
      if (out === SKIP_WEIGHTS) skip(SKIP_WEIGHTS);
      else if (out) { entities.push(out); nextId++; } else skip(e.type);
    }
  };
  walk(parsed.entities, IDENT, 0, []);

  const units = UNITS[parsed.header?.$INSUNITS] || 'unknown';
  return { entities, units, bounds: boundsOf(entities), skipped };
}

// Raw-text pre-scan for data dxf-parser drops:
//  ocs: {HANDLE: extrusionZ} for entities with a handle (code 5) and a nonzero
//       Z extrusion (code 230).
//  splines.weights: {HANDLE: [w...]} for SPLINEs whose weights (code 41) are not
//       all 1.
//  splines.unknown: control-point keys of handle-less SPLINEs with non-unit
//       weights; those cannot be matched reliably and are skipped.
export function scanRaw(text) {
  const lines = text.split(/\r?\n/);
  const ocs = {};
  const splines = { weights: {}, unknown: new Set() };
  let type = null, handle = null, z = null, weights = [], cps = [], x = null;
  const flush = () => {
    if (handle && z !== null && z !== 0) ocs[handle] = z;
    if (type === 'SPLINE' && weights.some(w => w !== 1)) {
      if (handle) splines.weights[handle] = weights;
      else splines.unknown.add(splineKey(cps));
    }
    handle = null; z = null; weights = []; cps = []; x = null;
  };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10), val = lines[i + 1].trim();
    if (code === 0) { flush(); type = val; }
    else if (code === 5 && handle === null) handle = val.toUpperCase();
    else if (code === 230) z = parseFloat(val);
    else if (type === 'SPLINE') {
      if (code === 41) weights.push(parseFloat(val));
      else if (code === 10) x = parseFloat(val);
      else if (code === 20 && x !== null) { cps.push({ x, y: parseFloat(val) }); x = null; }
    }
  }
  flush();
  return { ocs, splines };
}

export function scanExtrusions(text) {
  return scanRaw(text).ocs;
}

export function importDxf(text, ParserClass = DxfParser) {
  const { ocs, splines } = scanRaw(text);
  return importDxfFromParsed(new ParserClass().parseSync(text), ocs, splines);
}
