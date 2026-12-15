import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  computeTotal, connectedIds, unitToInches, entityEndpoints, connectTolerance, factorFromReal,
} from '../src/selection.js';
import { importDxf } from '../src/dxf.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const L = (id, x1, y1, x2, y2, layer = '0') => ({ id, layer, type: 'line', x1, y1, x2, y2 });

test('unitToInches table', () => {
  assert.equal(unitToInches('in'), 1);
  assert.equal(unitToInches('ft'), 12);
  near(unitToInches('mm'), 1 / 25.4);
  near(unitToInches('cm'), 1 / 2.54);
  near(unitToInches('pt'), 1 / 72);
  near(unitToInches('m'), 1 / 0.0254);
  assert.equal(unitToInches('unknown'), 1);
});

test('computeTotal sums selected only, in/ft/mm', () => {
  const ents = [L('a', 0, 0, 10, 0), L('b', 0, 0, 0, 2), L('c', 0, 0, 5, 0)];
  const t = computeTotal(ents, new Set(['a', 'b']), 1);
  assert.equal(t.count, 2);
  near(t.inches, 12);
  near(t.feet, 1);
  near(t.mm, 12 * 25.4);
});

test('computeTotal empty selection is zero', () => {
  const t = computeTotal([L('a', 0, 0, 1, 0)], new Set(), 1);
  assert.deepEqual(t, { count: 0, inches: 0, feet: 0, mm: 0 });
});

test('computeTotal ignores ids not present', () => {
  const t = computeTotal([L('a', 0, 0, 1, 0)], new Set(['a', 'zzz']), 1);
  assert.equal(t.count, 1);
  near(t.inches, 1);
});

test('computeTotal applies inchesPerUnit (mm drawing)', () => {
  const t = computeTotal([L('a', 0, 0, 254, 0)], new Set(['a']), unitToInches('mm'));
  near(t.inches, 10);
  near(t.mm, 254);
});

test('Review Focus 5: rescale then deselect/reselect uses current scale', () => {
  const ents = [L('a', 0, 0, 10, 0), L('b', 0, 0, 0, 10)];
  const sel = new Set(['a', 'b']);
  near(computeTotal(ents, sel, 1).inches, 20);
  // user sets line a to really be 5 ft: factor = 60 / 10 = 6
  const ipu = unitToInches('in') * 6;
  near(computeTotal(ents, sel, ipu).inches, 120);
  sel.delete('b');
  near(computeTotal(ents, sel, ipu).inches, 60);
  sel.add('b');
  const t = computeTotal(ents, sel, ipu);
  near(t.inches, 120);
  near(t.feet, 10);
});

test('square-arc fixture select all = 40 + 5pi in', () => {
  const r = importDxf(readFileSync(new URL('./fixtures/square-arc.dxf', import.meta.url), 'utf8'));
  const all = new Set(r.entities.map(e => e.id));
  near(computeTotal(r.entities, all, unitToInches(r.units)).inches, 40 + 5 * Math.PI, 1e-6);
});

test('entityEndpoints: line and arc', () => {
  assert.deepEqual(entityEndpoints(L('a', 1, 2, 3, 4)), [[1, 2], [3, 4]]);
  const arc = { id: 'r', layer: '0', type: 'arc', cx: 0, cy: 0, r: 1, start: 0, end: Math.PI };
  const [s, e] = entityEndpoints(arc);
  near(s[0], 1); near(s[1], 0); near(e[0], -1); near(e[1], 0, 1e-12);
});

test('connectTolerance = min(max(1e-6 diag, 0.001 in in drawing units), 1e-3 diag)', () => {
  const b = (w, h) => ({ minX: 0, minY: 0, maxX: w, maxY: h });
  // 5 in diagonal: 0.001 in floor wins over 5e-6
  near(connectTolerance(b(3, 4), 1), 1e-3);
  // mm drawing: 0.001 in = 0.0254 mm
  near(connectTolerance(b(300, 400), 1 / 25.4), 0.0254);
  // huge drawing: 1e-6 diag wins
  near(connectTolerance(b(3e4, 4e4), 1), 5e-2);
  // tiny drawing: capped at 1e-3 diag
  near(connectTolerance(b(0.3, 0.4), 1), 5e-4);
  // calibrated scale counts: factor 10 on inches, 0.001 in = 1e-4 units
  near(connectTolerance(b(30, 40), 10), 1e-4);
  assert.ok(connectTolerance(null, 1) > 0);
});

// Reviewer repro: arc (6-decimal angles) joined by two lines to a base line,
// coordinates written to 3 or 4 decimals.
function roundedDxf(dec, size) {
  const f = v => v.toFixed(dec);
  const r = size / 4, cx = size / 2, cy = size / 2, rad = Math.PI / 180;
  const p1 = [cx + r * Math.cos(30 * rad), cy + r * Math.sin(30 * rad)];
  const p2 = [cx + r * Math.cos(150 * rad), cy + r * Math.sin(150 * rad)];
  const body = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '1', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'ARC', '8', '0', '10', f(cx), '20', f(cy), '40', f(r), '50', (30).toFixed(6), '51', (150).toFixed(6),
    '0', 'LINE', '8', '0', '10', f(p1[0]), '20', f(p1[1]), '11', f(size), '21', '0',
    '0', 'LINE', '8', '0', '10', f(p2[0]), '20', f(p2[1]), '11', '0', '21', '0',
    '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', f(size), '21', '0',
    '0', 'ENDSEC', '0', 'EOF'];
  return body.join('\n');
}
for (const size of [2, 24]) {
  for (const dec of [3, 4]) {
    test(`connect: ${size} in drawing at ${dec} decimals connects all 4 entities`, () => {
      const d = importDxf(roundedDxf(dec, size));
      const tol = connectTolerance(d.bounds, unitToInches(d.units));
      assert.equal(connectedIds(d.entities, '2', tol).size, 4);
    });
  }
}

test('connectedIds walks endpoint chains, not crossing gaps', () => {
  const ents = [
    L('a', 0, 0, 10, 0), L('b', 10, 0, 10, 10), L('c', 10, 10, 0, 10), // chain
    L('d', 20, 0, 30, 0), // separate
    L('e', 10, 10 + 1e-3, 15, 15), // gap of 1e-3, beyond tol
  ];
  const tol = 1e-6 * Math.hypot(30, 15);
  assert.deepEqual([...connectedIds(ents, 'b', tol)].sort(), ['a', 'b', 'c']);
  assert.deepEqual([...connectedIds(ents, 'd', tol)], ['d']);
});

test('connectedIds matches within tolerance and reversed directions', () => {
  const ents = [L('a', 0, 0, 10, 0), L('b', 10 + 1e-7, 1e-7, 10, 10), L('c', 0, 10, 10, 10)];
  assert.deepEqual([...connectedIds(ents, 'a', 1e-5)].sort(), ['a', 'b', 'c']);
});

test('circles and closed loops connect only to themselves', () => {
  const circle = { id: 'c', layer: '0', type: 'circle', cx: 10, cy: 0, r: 10 }; // passes (0,0) and (20,0)
  const sq = { id: 'p', layer: '0', type: 'poly', closed: true,
    points: [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 5 }, { x: 0, y: 5 }] };
  const ents = [circle, sq, L('a', 0, 0, -5, 0), L('b', 20, 0, 25, 0)];
  assert.deepEqual([...connectedIds(ents, 'c', 1e-6)], ['c']);
  assert.deepEqual([...connectedIds(ents, 'p', 1e-6)], ['p']);
  // and the line touching the closed loop's start point does not pull it in
  assert.deepEqual([...connectedIds(ents, 'a', 1e-6)], ['a']);
});

test('connectedIds unknown start id returns empty set', () => {
  assert.equal(connectedIds([L('a', 0, 0, 1, 0)], 'nope', 1e-6).size, 0);
});

test('connectedIds handles thousands of entities quickly', () => {
  const ents = [];
  for (let i = 0; i < 5000; i++) ents.push(L(String(i), i, 0, i + 1, 0));
  const t0 = performance.now();
  const s = connectedIds(ents, '0', 1e-6 * 5000);
  assert.equal(s.size, 5000);
  assert.ok(performance.now() - t0 < 1000);
});

test('factorFromReal: 10-unit line in "in" that is really 5 ft gives factor 6', async () => {
  const { factorFromReal } = await import('../src/selection.js');
  near(factorFromReal(10, 'in', 5, 'ft'), 6);
  // mm drawing, 100 mm line that is really 200 mm: factor 2
  near(factorFromReal(100, 'mm', 200, 'mm'), 2);
  // after applying, total matches the typed real length
  const ents = [L('a', 0, 0, 100, 0)];
  const ipu = unitToInches('mm') * factorFromReal(100, 'mm', 8, 'in');
  near(computeTotal(ents, new Set(['a']), ipu).inches, 8);
  assert.ok(Number.isNaN(factorFromReal(0, 'in', 5, 'in')));
  assert.ok(Number.isNaN(factorFromReal(10, 'in', -1, 'in')));
});

test('factorForUnitChange: calibrated keeps inchesPerUnit (also for factor 1)', async () => {
  const { factorForUnitChange } = await import('../src/selection.js');
  const ents = [L('a', 0, 0, 10, 0)];
  const sel = new Set(['a']);
  // calibrate 10-unit line (in) to 5 ft: factor 6, total 60 in
  const f = factorFromReal(10, 'in', 5, 'ft');
  near(computeTotal(ents, sel, unitToInches('in') * f).inches, 60);
  const f2 = factorForUnitChange(f, 'in', 'mm', true);
  near(f2, 6 * 25.4);
  near(computeTotal(ents, sel, unitToInches('mm') * f2).inches, 60);
  // calibration that came out exactly 1 is still a calibration
  near(factorForUnitChange(1, 'in', 'mm', true), 25.4);
  // same unit is a no-op
  assert.equal(factorForUnitChange(6, 'ft', 'ft', true), 6);
});

test('factorForUnitChange: not calibrated keeps the typed factor', async () => {
  const { factorForUnitChange } = await import('../src/selection.js');
  assert.equal(factorForUnitChange(1, 'in', 'mm', false), 1);
  // a manually typed factor stays, so the total follows the new unit
  assert.equal(factorForUnitChange(2, 'in', 'mm', false), 2);
  const ents = [L('a', 0, 0, 10, 0)];
  near(computeTotal(ents, new Set(['a']), unitToInches('mm') * 2).inches, 20 / 25.4);
});
