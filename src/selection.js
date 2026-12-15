// Selection math: totals, unit conversion, endpoint connectivity. Pure ES module.
import { entityLength, entityPoints } from './geometry.js';

const UNIT_IN = { in: 1, ft: 12, mm: 1 / 25.4, cm: 1 / 2.54, m: 1 / 0.0254, pt: 1 / 72, unknown: 1 };

export function unitToInches(unit) {
  return UNIT_IN[unit] ?? 1;
}

// Lengths in drawing units are cached per entity object.
const lenCache = new WeakMap();
function lengthOf(e) {
  let v = lenCache.get(e);
  if (v === undefined) { v = entityLength(e); lenCache.set(e, v); }
  return v;
}

export function computeTotal(entities, selectedIds, inchesPerUnit) {
  let count = 0, units = 0;
  for (const e of entities) {
    if (!selectedIds.has(e.id)) continue;
    count++;
    units += lengthOf(e);
  }
  const inches = units * inchesPerUnit;
  return { count, inches, feet: inches / 12, mm: inches * 25.4 };
}

// Endpoint match tolerance in drawing units: 0.001 in (so DXFs written to 3-4
// decimals still connect), at least 1e-6 of the bounds diagonal, and never
// more than 1e-3 of it. inchesPerUnit is the effective scale (unit x factor).
export function connectTolerance(bounds, inchesPerUnit) {
  if (!bounds) return 1e-9;
  const d = Math.hypot(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
  if (!(d > 0)) return 1e-9;
  const floor = inchesPerUnit > 0 && Number.isFinite(inchesPerUnit) ? 1e-3 / inchesPerUnit : 0;
  return Math.min(Math.max(1e-6 * d, floor), 1e-3 * d);
}

export function entityEndpoints(e) {
  const pts = entityPoints(e);
  return [pts[0], pts[pts.length - 1]];
}

function isClosed(e, tol) {
  if (e.type === 'circle') return true;
  if (e.type === 'poly' && e.closed) return true;
  if (e.type === 'ellipse' && (e.start === undefined || e.end === undefined)) return true;
  const [a, b] = entityEndpoints(e);
  return Math.hypot(b[0] - a[0], b[1] - a[1]) <= tol;
}

// Entities reachable from startId through shared endpoints (within tol).
// Closed loops (circles, closed polylines, any shape whose ends meet) connect
// only to themselves and are never pulled in from another entity.
export function connectedIds(entities, startId, tol) {
  const start = entities.find(e => e.id === startId);
  if (!start) return new Set();
  const t = tol > 0 ? tol : 1e-9;
  if (isClosed(start, t)) return new Set([startId]);

  const cell = t * 2;
  const key = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  const grid = new Map();
  const ends = new Map(); // id -> [[x,y],[x,y]]
  for (const e of entities) {
    if (isClosed(e, t)) continue;
    const ep = entityEndpoints(e);
    ends.set(e.id, ep);
    for (const p of ep) {
      const k = key(p[0], p[1]);
      let b = grid.get(k);
      if (!b) grid.set(k, b = []);
      b.push([e.id, p]);
    }
  }

  const out = new Set([startId]);
  const queue = [startId];
  while (queue.length) {
    const id = queue.pop();
    for (const p of ends.get(id)) {
      const cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const b = grid.get(`${cx + dx},${cy + dy}`);
        if (!b) continue;
        for (const [oid, q] of b) {
          if (out.has(oid)) continue;
          if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= t) { out.add(oid); queue.push(oid); }
        }
      }
    }
  }
  return out;
}

// userFactor so that an entity of lengthUnits drawing units (in baseUnit)
// measures realLength in realUnit. NaN when inputs are not positive.
export function factorFromReal(lengthUnits, baseUnit, realLength, realUnit) {
  if (!(lengthUnits > 0) || !(realLength > 0)) return NaN;
  return (realLength * unitToInches(realUnit)) / (lengthUnits * unitToInches(baseUnit));
}

// New userFactor after the drawing unit changes. A calibrated factor (set from
// a measured line, whatever its value, even 1) is adjusted so the effective
// inches per unit, and so every total, is kept. An uncalibrated factor (default
// or typed by hand) is kept, so the new unit applies as-is.
export function factorForUnitChange(factor, oldUnit, newUnit, calibrated) {
  if (!calibrated || oldUnit === newUnit) return factor;
  return factor * unitToInches(oldUnit) / unitToInches(newUnit);
}
