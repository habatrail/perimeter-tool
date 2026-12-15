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
