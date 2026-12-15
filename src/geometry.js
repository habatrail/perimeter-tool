// Geometry core: entities to polylines and lengths. Pure ES module.
const TWO_PI = Math.PI * 2;
const SAMPLES = 256; // per segment, numeric entities

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// CCW sweep from start to end, in [0, 2pi]. A sweep within 1e-9 of 2pi or
// above it (e.g. 30 to 390 deg, or 1 ulp over 2pi from rounding) is a full
// turn; larger sweeps are reduced mod 2pi. Non-finite angles give 0 instead of
// looping forever.
function sweep(start, end) {
  let s = end - start;
  if (!Number.isFinite(s)) return 0;
  if (s < 0) { s %= TWO_PI; if (s < 0) s += TWO_PI; }
  else if (s > TWO_PI - 1e-9) return TWO_PI;
  return s + 0; // no -0
}

function polylineLength(pts) {
  let t = 0;
  for (let i = 1; i < pts.length; i++) t += dist(pts[i - 1], pts[i]);
  return t;
}

export function bulgeArcLength(p1, p2, bulge) {
  const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (!bulge) return chord;
  const theta = 4 * Math.atan(Math.abs(bulge));
  const r = chord / (2 * Math.sin(theta / 2));
  return r * theta;
}

// Points along a bulge segment, excluding the start point, including the end.
function bulgePoints(p1, p2, bulge, n) {
  const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
  if (!bulge || !chord) return [[p2.x, p2.y]];
  const theta = 4 * Math.atan(bulge); // signed, negative = clockwise
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
  const d = r * Math.cos(Math.abs(theta) / 2) * (bulge > 0 ? 1 : -1);
  // center lies on the left of the chord direction for positive bulge, offset d
  const ux = (p2.x - p1.x) / chord, uy = (p2.y - p1.y) / chord;
  const cx = mx - uy * d, cy = my + ux * d;
  const a0 = Math.atan2(p1.y - cy, p1.x - cx);
  const out = [];
  for (let i = 1; i <= n; i++) {
    if (i === n) { out.push([p2.x, p2.y]); break; }
    const a = a0 + theta * (i / n);
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
}

function polySegments(e) {
  const pts = e.points;
  const segs = [];
  for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], pts[i + 1]]);
  if (e.closed && pts.length > 1) segs.push([pts[pts.length - 1], pts[0]]);
  return segs;
}

function arcPoints(cx, cy, r, start, sw, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const a = start + sw * (i / n);
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function ellipsePoints(e, n) {
  const a = Math.hypot(e.mx, e.my);
  const b = a * e.ratio;
  const rot = Math.atan2(e.my, e.mx);
  const cr = Math.cos(rot), sr = Math.sin(rot);
  const full = e.start === undefined || e.end === undefined;
  const start = full ? 0 : e.start;
  const sw = full ? TWO_PI : (sweep(start, e.end) || TWO_PI);
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = start + sw * (i / n);
    const x = a * Math.cos(t), y = b * Math.sin(t);
    pts.push([e.cx + x * cr - y * sr, e.cy + x * sr + y * cr]);
  }
  return pts;
}

function findSpan(knots, n, p, u) {
  // n = number of control points - 1
  if (u >= knots[n + 1]) return n;
  if (u <= knots[p]) return p;
  let lo = p, hi = n + 1, mid = (lo + hi) >> 1;
  while (u < knots[mid] || u >= knots[mid + 1]) {
    if (u < knots[mid]) hi = mid; else lo = mid;
    mid = (lo + hi) >> 1;
  }
  return mid;
}

// de Boor; rational when weights given (homogeneous coordinates).
export function evalSpline(e, u) {
  const p = e.degree, cps = e.controlPoints, knots = e.knots, w = e.weights;
  const k = findSpan(knots, cps.length - 1, p, u);
  const d = [];
  for (let j = 0; j <= p; j++) {
    const idx = j + k - p;
    const wt = w ? w[idx] : 1;
    d.push([cps[idx][0] * wt, cps[idx][1] * wt, wt]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const den = knots[j + 1 + k - r] - knots[j + k - p];
      const al = den === 0 ? 0 : (u - knots[j + k - p]) / den;
      for (let c = 0; c < 3; c++) d[j][c] = (1 - al) * d[j - 1][c] + al * d[j][c];
    }
  }
  const h = d[p];
  return [h[0] / h[2], h[1] / h[2]];
}

function splinePoints(e, nPerSeg) {
  const p = e.degree, knots = e.knots;
  const u0 = knots[p], u1 = knots[e.controlPoints.length];
  // one sample group per non-empty knot span
  const breaks = [];
  for (let i = p; i <= e.controlPoints.length; i++) {
    if (breaks.length === 0 || knots[i] > breaks[breaks.length - 1]) breaks.push(knots[i]);
  }
  if (breaks.length < 2) return [evalSpline(e, u0)];
  const pts = [];
  for (let s = 0; s < breaks.length - 1; s++) {
    const a = breaks[s], b = breaks[s + 1];
    for (let i = s === 0 ? 0 : 1; i <= nPerSeg; i++) {
      pts.push(evalSpline(e, i === nPerSeg ? b : a + (b - a) * (i / nPerSeg)));
    }
  }
  return pts;
}

function bezierPoints(e, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, m = 1 - t;
    const c0 = m * m * m, c1 = 3 * m * m * t, c2 = 3 * m * t * t, c3 = t * t * t;
    pts.push([
      c0 * e.p0[0] + c1 * e.p1[0] + c2 * e.p2[0] + c3 * e.p3[0],
      c0 * e.p0[1] + c1 * e.p1[1] + c2 * e.p2[1] + c3 * e.p3[1],
    ]);
  }
  return pts;
}

export function entityLength(e) {
  switch (e.type) {
    case 'line': return Math.hypot(e.x2 - e.x1, e.y2 - e.y1);
    case 'circle': return TWO_PI * Math.abs(e.r);
    case 'arc': return Math.abs(e.r) * sweep(e.start, e.end);
    case 'poly': {
      let t = 0;
      for (const [a, b] of polySegments(e)) t += bulgeArcLength(a, b, a.bulge || 0);
      return t;
    }
    case 'ellipse': return polylineLength(ellipsePoints(e, 4096));
    case 'spline': return polylineLength(splinePoints(e, SAMPLES * 4));
    case 'bezier': return polylineLength(bezierPoints(e, 4096));
    default: throw new Error(`Unknown entity type: ${e.type}`);
  }
}

export function entityPoints(e) {
  switch (e.type) {
    case 'line': return [[e.x1, e.y1], [e.x2, e.y2]];
    case 'circle': return arcPoints(e.cx, e.cy, e.r, 0, TWO_PI, 128);
    case 'arc': {
      const sw = sweep(e.start, e.end);
      return arcPoints(e.cx, e.cy, e.r, e.start, sw, Math.max(8, Math.ceil(sw / TWO_PI * 128)));
    }
    case 'poly': {
      const segs = polySegments(e);
      if (!segs.length) return e.points.map(p => [p.x, p.y]);
      const out = [[segs[0][0].x, segs[0][0].y]];
      for (const [a, b] of segs) out.push(...bulgePoints(a, b, a.bulge || 0, 32));
      return out;
    }
    case 'ellipse': return ellipsePoints(e, 128);
    case 'spline': return splinePoints(e, 32);
    case 'bezier': return bezierPoints(e, 64);
    default: throw new Error(`Unknown entity type: ${e.type}`);
  }
}
