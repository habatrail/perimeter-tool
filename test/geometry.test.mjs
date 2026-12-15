import test from 'node:test';
import assert from 'node:assert/strict';
import { entityLength, entityPoints, bulgeArcLength } from '../src/geometry.js';

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const base = { id: 1, layer: '0' };

test('line 3-4-5', () => {
  near(entityLength({ ...base, type: 'line', x1: 0, y1: 0, x2: 3, y2: 4 }), 5);
});
test('circle r=1', () => {
  near(entityLength({ ...base, type: 'circle', cx: 0, cy: 0, r: 1 }), 2 * Math.PI);
});
test('arc 0 to 90deg r=2', () => {
  near(entityLength({ ...base, type: 'arc', cx: 0, cy: 0, r: 2, start: 0, end: Math.PI / 2 }), Math.PI);
});
test('arc 270 to 0 deg r=1 wraps CCW', () => {
  near(entityLength({ ...base, type: 'arc', cx: 0, cy: 0, r: 1, start: 3 * Math.PI / 2, end: 0 }), Math.PI / 2);
});
test('bulge 1 between (0,0),(2,0)', () => {
  near(bulgeArcLength({ x: 0, y: 0 }, { x: 2, y: 0 }, 1), Math.PI);
});
test('negative bulge gives positive length', () => {
  near(bulgeArcLength({ x: 0, y: 0 }, { x: 2, y: 0 }, -1), Math.PI);
  const e = { ...base, type: 'poly', closed: false, points: [{ x: 0, y: 0, bulge: -1 }, { x: 2, y: 0, bulge: 0 }] };
  near(entityLength(e), Math.PI);
});
test('ellipse a=b=1', () => {
  const e = { ...base, type: 'ellipse', cx: 0, cy: 0, mx: 1, my: 0, ratio: 1, start: 0, end: 2 * Math.PI };
  near(entityLength(e), 2 * Math.PI, 1e-4);
});
test('straight cubic bezier = 3', () => {
  const e = { ...base, type: 'bezier', p0: [0, 0], p1: [1, 0], p2: [2, 0], p3: [3, 0] };
  near(entityLength(e), 3, 1e-9);
});
test('degree-1 spline (0,0)-(3,4) = 5', () => {
  const e = { ...base, type: 'spline', degree: 1, controlPoints: [[0, 0], [3, 4]], knots: [0, 0, 1, 1] };
  near(entityLength(e), 5, 1e-9);
});
test('closed poly square 10x10 = 40', () => {
  const p = [[0, 0], [10, 0], [10, 10], [0, 10]].map(([x, y]) => ({ x, y, bulge: 0 }));
  near(entityLength({ ...base, type: 'poly', closed: true, points: p }), 40);
});
test('entityPoints returns [x,y] pairs, circle closed', () => {
  const pts = entityPoints({ ...base, type: 'circle', cx: 0, cy: 0, r: 1 });
  assert.ok(pts.length > 8);
  near(pts[0][0], pts[pts.length - 1][0], 1e-9);
  near(pts[0][1], pts[pts.length - 1][1], 1e-9);
});
test('rational quadratic spline quarter circle approx', () => {
  const w = Math.SQRT1_2;
  const e = { ...base, type: 'spline', degree: 2, controlPoints: [[1, 0], [1, 1], [0, 1]], knots: [0, 0, 0, 1, 1, 1], weights: [1, w, 1] };
  near(entityLength(e), Math.PI / 2, 1e-4);
});

// ---- final review fixes ----
const poly = (pts) => ({ ...base, type: 'poly', closed: false, points: pts });
test('bulge +1 on (0,0)->(2,0) passes (1,-1); bulge -1 passes (1,1)', () => {
  for (const [b, my] of [[1, -1], [-1, 1]]) {
    const pts = entityPoints(poly([{ x: 0, y: 0, bulge: b }, { x: 2, y: 0, bulge: 0 }]));
    const mid = pts[(pts.length - 1) / 2];
    near(mid[0], 1, 1e-12); near(mid[1], my, 1e-12);
  }
});
test('zero-chord bulge segment gives finite points', () => {
  const pts = entityPoints(poly([{ x: 1, y: 1, bulge: 0.5 }, { x: 1, y: 1, bulge: 0 }, { x: 3, y: 1, bulge: 0 }]));
  assert.ok(pts.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)), JSON.stringify(pts));
});
test('non-finite arc angles do not hang', async () => {
  const { spawnSync } = await import('node:child_process');
  const url = new URL('../src/geometry.js', import.meta.url).href;
  const code = `import { entityLength, entityPoints } from ${JSON.stringify(url)};
    for (const [s, e] of [[NaN, 1], [0, Infinity], [-1e300, 0]]) {
      const a = { id: 'a', layer: '0', type: 'arc', cx: 0, cy: 0, r: 1, start: s, end: e };
      entityLength(a); entityPoints(a);
    }
    console.log('done');`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { timeout: 5000, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'done', `timed out or failed: ${r.signal || r.stderr}`);
});
test('sweep 1 ulp above 2pi is a full turn (ellipse and arc)', () => {
  // th = -1.736 and 2 to 362 deg give end - start exactly 1 ulp above 2pi;
  // th = -1.7357 and 30 to 390 deg (reviewer cases) land on 2pi here, kept as guards
  for (const th of [-1.7357, -1.736]) {
    const el = { ...base, type: 'ellipse', cx: 0, cy: 0, mx: 1, my: 0, ratio: 1, start: -th, end: 2 * Math.PI - th };
    near(entityLength(el), 2 * Math.PI, 1e-6);
  }
  const d = Math.PI / 180;
  assert.ok(362 * d - 2 * d > 2 * Math.PI);
  near(entityLength({ ...base, type: 'arc', cx: 0, cy: 0, r: 1, start: 2 * d, end: 362 * d }), 2 * Math.PI, 1e-12);
  near(entityLength({ ...base, type: 'arc', cx: 0, cy: 0, r: 1, start: 30 * d, end: 390 * d }), 2 * Math.PI, 1e-12);
  near(entityLength({ ...base, type: 'arc', cx: 0, cy: 0, r: 1, start: 0, end: 2 * Math.PI }), 2 * Math.PI, 1e-12);
});
