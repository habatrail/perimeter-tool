import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { importDxf, importDxfFromParsed, plainText } from '../src/dxf.js';
import { entityLength, entityPoints } from '../src/geometry.js';

const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const fixture = (n) => fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8');
const total = (r) => r.entities.reduce((s, e) => s + entityLength(e), 0);

// Tiny DXF builder: ents is an array of entities, each an array of [code, value].
const P = (a) => a.map(([c, v]) => `${c}\n${v}`).join('\n') + '\n';
const dxf = (ents, { units, blocks = [] } = {}) =>
  (units === undefined ? '' : P([[0, 'SECTION'], [2, 'HEADER'], [9, '$INSUNITS'], [70, units], [0, 'ENDSEC']])) +
  P([[0, 'SECTION'], [2, 'BLOCKS']]) + blocks.map(P).join('') + P([[0, 'ENDSEC']]) +
  P([[0, 'SECTION'], [2, 'ENTITIES']]) + ents.map(P).join('') + P([[0, 'ENDSEC'], [0, 'EOF']]);
const block = (name, ents) => [[0, 'BLOCK'], [8, '0'], [2, name], [70, 0], [10, 0], [20, 0], [30, 0], [3, name],
  ...ents.flat(), [0, 'ENDBLK'], [8, '0']];
const LINE = (x1, y1, x2, y2) => [[0, 'LINE'], [8, '0'], [10, x1], [20, y1], [11, x2], [21, y2]];
const INSERT = (name, x, y, sx, sy, rot) => [[0, 'INSERT'], [8, '0'], [2, name], [10, x], [20, y], [41, sx], [42, sy], [50, rot]];

test('square + half circle fixture, units in', () => {
  const r = importDxf(fixture('square-arc.dxf'));
  assert.equal(r.units, 'in');
  assert.equal(r.entities.length, 5);
  near(total(r), 40 + 5 * Math.PI);
  assert.deepEqual(r.bounds, { minX: 0, minY: 0, maxX: 10, maxY: 15 });
  for (const e of r.entities) { assert.equal(typeof e.id, 'string'); assert.equal(e.layer, '0'); }
  assert.equal(new Set(r.entities.map(e => e.id)).size, 5);
});

test('arc is CCW start to end in radians', () => {
  const a = importDxf(fixture('square-arc.dxf')).entities.find(e => e.type === 'arc');
  near(a.start, 0); near(a.end, Math.PI); near(a.r, 5);
});

test('INSERT scaled x2 doubles lengths, missing INSUNITS is unknown', () => {
  const r = importDxf(fixture('insert-scaled.dxf'));
  assert.equal(r.units, 'unknown');
  assert.equal(r.entities.length, 4);
  near(total(r), 80);
});

test('units map: 2 ft, 4 mm, 5 cm, 6 m, other unknown', () => {
  const u = (n) => importDxf(dxf([LINE(0, 0, 1, 0)], { units: n })).units;
  assert.equal(u(2), 'ft'); assert.equal(u(4), 'mm'); assert.equal(u(5), 'cm');
  assert.equal(u(1), 'in'); assert.equal(u(3), 'unknown'); assert.equal(u(0), 'unknown');
});

test('INSERT translation, rotation, base point', () => {
  const t = dxf([INSERT('B', 100, 50, 1, 1, 90)], {
    blocks: [[[0, 'BLOCK'], [8, '0'], [2, 'B'], [70, 0], [10, 1], [20, 1], [3, 'B'], ...LINE(1, 1, 4, 1), [0, 'ENDBLK']]],
  });
  const r = importDxf(t);
  const l = r.entities[0];
  // base (1,1) -> insert (100,50); local (3,0) rotated 90 -> (0,3)
  near(l.x1, 100); near(l.y1, 50); near(l.x2, 100); near(l.y2, 53);
});

test('nested INSERT multiplies scales', () => {
  const t = dxf([INSERT('OUTER', 0, 0, 2, 2, 0)], {
    blocks: [block('INNER', [LINE(0, 0, 1, 0)]), block('OUTER', [INSERT('INNER', 5, 0, 3, 3, 0)])],
  });
  const r = importDxf(t);
  assert.equal(r.entities.length, 1);
  near(total(r), 6);
  near(r.entities[0].x1, 10);
});

test('mirrored INSERT flips arc direction, length unchanged', () => {
  const arc = [[0, 'ARC'], [8, '0'], [10, 0], [20, 0], [40, 1], [50, 0], [51, 90]];
  const r = importDxf(dxf([INSERT('A', 0, 0, -1, 1, 0)], { blocks: [block('A', [arc])] }));
  const a = r.entities[0];
  assert.equal(a.type, 'arc');
  near(entityLength(a), Math.PI / 2);
  // mirrored in x: arc from 90 deg to 180 deg CCW
  near(a.start, Math.PI / 2); near(a.end, Math.PI);
});

test('non-uniform scale on circle becomes ellipse with right length', () => {
  const circ = [[0, 'CIRCLE'], [8, '0'], [10, 0], [20, 0], [40, 1]];
  const r = importDxf(dxf([INSERT('C', 0, 0, 3, 1, 0)], { blocks: [block('C', [circ])] }));
  const e = r.entities[0];
  assert.equal(e.type, 'ellipse');
  near(Math.hypot(e.mx, e.my), 3); near(e.ratio, 1 / 3);
  // perimeter of ellipse a=3 b=1 (Ramanujan II)
  const h = ((3 - 1) / (3 + 1)) ** 2;
  near(entityLength(e), Math.PI * 4 * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h))), 1e-3);
});

test('non-uniform scale with rotation on arc keeps true length', () => {
  const arc = [[0, 'ARC'], [8, '0'], [10, 0], [20, 0], [40, 2], [50, 20], [51, 200]];
  const mk = (sx, sy, rot) => importDxf(dxf([INSERT('A', 7, 3, sx, sy, rot)], { blocks: [block('A', [arc])] }));
  const r = mk(2, 0.5, 35), e = r.entities[0];
  assert.equal(e.type, 'ellipse');
  // reference: sample the transformed arc densely
  let ref = 0, prev = null;
  const c = Math.cos(35 * Math.PI / 180), s = Math.sin(35 * Math.PI / 180);
  for (let i = 0; i <= 20000; i++) {
    const t = (20 + 180 * i / 20000) * Math.PI / 180;
    const x = 2 * Math.cos(t) * 2, y = 2 * Math.sin(t) * 0.5;
    const p = [x * c - y * s + 7, x * s + y * c + 3];
    if (prev) ref += Math.hypot(p[0] - prev[0], p[1] - prev[1]);
    prev = p;
  }
  near(entityLength(e), ref, 1e-3);
  // mirrored non-uniform too
  const m = mk(-2, 0.5, 35).entities[0];
  near(entityLength(m), ref, 1e-3);
});

test('LWPOLYLINE with bulge, closed', () => {
  const t = dxf([[[0, 'LWPOLYLINE'], [8, 'L'], [90, 3], [70, 1], [10, 0], [20, 0], [42, 1], [10, 4], [20, 0], [10, 4], [20, 4]]]);
  const e = importDxf(t).entities[0];
  assert.equal(e.type, 'poly'); assert.equal(e.closed, true); assert.equal(e.layer, 'L');
  assert.equal(e.points[0].bulge, 1);
  // semicircle r=2 (2pi) + 4 + hypot(4,4)
  near(entityLength(e), 2 * Math.PI + 4 + Math.hypot(4, 4));
});

test('POLYLINE with negative bulge stays positive length', () => {
  const t = dxf([[[0, 'POLYLINE'], [8, '0'], [66, 1], [70, 1],
    [0, 'VERTEX'], [8, '0'], [10, 0], [20, 0], [42, -1],
    [0, 'VERTEX'], [8, '0'], [10, 2], [20, 0],
    [0, 'VERTEX'], [8, '0'], [10, 2], [20, 2], [0, 'SEQEND']]]);
  const e = importDxf(t).entities[0];
  assert.equal(e.closed, true);
  near(entityLength(e), Math.PI + 2 + Math.hypot(2, 2));
});

test('mirrored INSERT negates polyline bulge', () => {
  const pl = [[0, 'LWPOLYLINE'], [8, '0'], [90, 2], [70, 0], [10, 0], [20, 0], [42, 1], [10, 2], [20, 0]];
  const e = importDxf(dxf([INSERT('P', 0, 0, -1, 1, 0)], { blocks: [block('P', [pl])] })).entities[0];
  assert.equal(e.type, 'poly');
  assert.equal(e.points[0].bulge, -1);
  near(entityLength(e), Math.PI);
});

test('non-uniform scale samples bulge polys', () => {
  const pl = [[0, 'LWPOLYLINE'], [8, '0'], [90, 2], [70, 0], [10, 0], [20, 0], [42, 1], [10, 2], [20, 0]];
  const e = importDxf(dxf([INSERT('P', 0, 0, 2, 1, 0)], { blocks: [block('P', [pl])] })).entities[0];
  assert.equal(e.type, 'poly');
  assert.ok(e.points.every(p => !p.bulge));
  // half ellipse a=2,b=1 about 4.8442
  near(entityLength(e), Math.PI * 3 * (1 + 3 * (1 / 9) / (10 + Math.sqrt(4 - 3 / 9))) / 2, 1e-3);
});

test('ELLIPSE entity (partial and full)', () => {
  const part = [[0, 'ELLIPSE'], [8, '0'], [10, 1], [20, 2], [30, 0], [11, 4], [21, 0], [31, 0], [40, 0.5], [41, 0], [42, Math.PI]];
  const full = [[0, 'ELLIPSE'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 4], [21, 0], [31, 0], [40, 0.5], [41, 0], [42, 2 * Math.PI]];
  const r = importDxf(dxf([part, full]));
  const [a, b] = r.entities;
  assert.equal(a.type, 'ellipse');
  near(a.cx, 1); near(a.mx, 4); near(a.ratio, 0.5); near(a.end, Math.PI);
  const h = ((4 - 2) / (4 + 2)) ** 2;
  const per = Math.PI * 6 * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h)));
  near(entityLength(a), per / 2, 1e-3);
  near(entityLength(b), per, 1e-3);
});

test('SPLINE quadratic bezier-like', () => {
  const sp = [[0, 'SPLINE'], [8, '0'], [70, 8], [71, 2], [72, 6], [73, 3],
    [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1],
    [10, 0], [20, 0], [10, 1], [20, 2], [10, 2], [20, 0]];
  const e = importDxf(dxf([sp])).entities[0];
  assert.equal(e.type, 'spline'); assert.equal(e.degree, 2);
  assert.deepEqual(e.controlPoints, [[0, 0], [1, 2], [2, 0]]);
  assert.deepEqual(e.knots, [0, 0, 0, 1, 1, 1]);
  // parabola y = x(2-x), numeric reference
  let ref = 0, px = 0, py = 0;
  for (let i = 1; i <= 100000; i++) {
    const x = 2 * i / 100000, y = x * (2 - x);
    ref += Math.hypot(x - px, y - py); px = x; py = y;
  }
  near(entityLength(e), ref, 1e-3);
});

test('CIRCLE imports; unsupported types are counted in skipped, TEXT is an annotation', () => {
  const r = importDxf(dxf([
    [[0, 'CIRCLE'], [8, '0'], [10, 0], [20, 0], [40, 1]],
    [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [40, 1], [1, 'hi']],
    [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [40, 1], [1, 'yo']],
    [[0, 'POINT'], [8, '0'], [10, 0], [20, 0]],
  ]));
  assert.equal(r.entities.length, 1);
  assert.equal(r.entities[0].type, 'circle');
  assert.deepEqual(r.skipped, { POINT: 1 });
  assert.equal(r.annotations.length, 2);
});

test('skipped entities inside blocks are counted; missing block ignored', () => {
  const t = dxf([INSERT('S', 0, 0, 1, 1, 0), INSERT('NOPE', 0, 0, 1, 1, 0)], {
    blocks: [block('S', [LINE(0, 0, 1, 0), [[0, 'POINT'], [8, '0'], [10, 0], [20, 0]]])],
  });
  const r = importDxf(t);
  assert.equal(r.entities.length, 1);
  assert.equal(r.skipped.POINT, 1);
});

test('empty drawing has null-safe bounds', () => {
  const r = importDxf(dxf([]));
  assert.deepEqual(r.entities, []);
  assert.equal(r.bounds, null);
});

test('importDxf accepts an injected parser class; importDxfFromParsed is pure', () => {
  class Fake { parseSync() { return { header: { $INSUNITS: 4 }, blocks: {}, entities: [{ type: 'LINE', layer: 'Q', vertices: [{ x: 0, y: 0 }, { x: 3, y: 4 }] }] }; } }
  const r = importDxf('ignored', Fake);
  assert.equal(r.units, 'mm'); near(total(r), 5);
  const r2 = importDxfFromParsed({ header: {}, blocks: {}, entities: [] });
  assert.equal(r2.units, 'unknown');
});

// ---- review fixes: OCS and MINSERT arrays ----
test('ARC with extrusion Z=-1 is mirrored to center (-5,0), 90 to 180 deg', () => {
  const arc = [[0, 'ARC'], [8, '0'], [10, 5], [20, 0], [40, 2], [50, 0], [51, 90], [210, 0], [220, 0], [230, -1]];
  const a = importDxf(dxf([arc])).entities[0];
  assert.equal(a.type, 'arc');
  near(a.cx, -5); near(a.cy, 0); near(a.r, 2);
  near(a.start, Math.PI / 2); near(a.end, Math.PI);
  near(entityLength(a), Math.PI);
});

test('LWPOLYLINE with extrusion Z=-1 mirrors points and bulge', () => {
  const pl = [[0, 'LWPOLYLINE'], [8, '0'], [90, 2], [70, 0], [10, 1], [20, 0], [42, 1], [10, 3], [20, 0], [210, 0], [220, 0], [230, -1]];
  const e = importDxf(dxf([pl])).entities[0];
  near(e.points[0].x, -1); near(e.points[1].x, -3);
  assert.equal(e.points[0].bulge, -1);
  near(entityLength(e), Math.PI);
});

test('POLYLINE with extrusion Z=-1 mirrors x', () => {
  const t = dxf([[[0, 'POLYLINE'], [8, '0'], [66, 1], [70, 0], [210, 0], [220, 0], [230, -1],
    [0, 'VERTEX'], [8, '0'], [10, 2], [20, 0], [0, 'VERTEX'], [8, '0'], [10, 5], [20, 0], [0, 'SEQEND']]]);
  const e = importDxf(t).entities[0];
  near(e.points[0].x, -2); near(e.points[1].x, -5);
});

test('CIRCLE with handle and extrusion Z=-1 lands at (-cx, cy)', () => {
  const c = [[0, 'CIRCLE'], [5, 'A1'], [8, '0'], [10, 4], [20, 3], [40, 1], [210, 0], [220, 0], [230, -1]];
  const plain = [[0, 'CIRCLE'], [5, 'A2'], [8, '0'], [10, 4], [20, 3], [40, 1]];
  const r = importDxf(dxf([c, plain]));
  near(r.entities[0].cx, -4); near(r.entities[0].cy, 3);
  near(r.entities[1].cx, 4);
});

test('CIRCLE without handle and extrusion stays unflipped, same length', () => {
  const c = [[0, 'CIRCLE'], [8, '0'], [10, 4], [20, 3], [40, 1], [230, -1]];
  const e = importDxf(dxf([c])).entities[0];
  near(e.cx, 4); near(entityLength(e), 2 * Math.PI);
});

test('ELLIPSE with handle and extrusion Z=-1 runs clockwise', () => {
  const el = [[0, 'ELLIPSE'], [5, 'B1'], [8, '0'], [10, 0], [20, 0], [30, 0], [11, 4], [21, 0], [31, 0], [40, 0.5],
    [210, 0], [220, 0], [230, -1], [41, 0], [42, Math.PI / 2]];
  const e = importDxf(dxf([el])).entities[0];
  // same arc as (4cos t, -2 sin t), t in [0, pi/2]; stored CCW from (0,-2) to (4,0)
  const pts = entityPoints(e);
  near(pts[0][0], 0, 1e-6); near(pts[0][1], -2, 1e-6);
  const last = pts[pts.length - 1];
  near(last[0], 4, 1e-6); near(last[1], 0, 1e-6);
});

test('MINSERT 2x3 of a 1x1 square totals 24', () => {
  const sq = [LINE(0, 0, 1, 0), LINE(1, 0, 1, 1), LINE(1, 1, 0, 1), LINE(0, 1, 0, 0)];
  const ins = [...INSERT('SQ', 0, 0, 1, 1, 0), [70, 3], [71, 2], [44, 5], [45, 7]];
  const r = importDxf(dxf([ins], { blocks: [block('SQ', sq)] }));
  assert.equal(r.entities.length, 24);
  near(total(r), 24);
  assert.deepEqual(r.bounds, { minX: 0, minY: 0, maxX: 11, maxY: 8 });
});

test('MINSERT offsets follow the rotated frame, unscaled', () => {
  const ins = [...INSERT('L', 0, 0, 2, 2, 90), [70, 2], [71, 1], [44, 10], [45, 0]];
  const r = importDxf(dxf([ins], { blocks: [block('L', [LINE(0, 0, 1, 0)])] }));
  // rotated 90: column offset (10,0) maps to (0,10); line scaled x2 along +y
  assert.equal(r.entities.length, 2);
  near(r.entities[1].x1, 0); near(r.entities[1].y1, 10);
  near(r.entities[1].y2, 12);
});

// ---- final review fixes ----
const VERTEX = (x, y, fl) => [[0, 'VERTEX'], [8, '0'], [10, x], [20, y], [70, fl]];
const polyline = (flags, verts) => [[0, 'POLYLINE'], [8, '0'], [66, 1], [10, 0], [20, 0], [70, flags],
  ...verts.flat(), [0, 'SEQEND']];

test('spline-fit POLYLINE (flag 4) measures fit vertices only, not the control frame', () => {
  const fit = [[0, 0], [2.5, 2.5], [5, 3.3], [7.5, 2.5], [10, 0]];
  const verts = [VERTEX(0, 0, 16), VERTEX(5, 5, 16), VERTEX(10, 0, 16), ...fit.map(([x, y]) => VERTEX(x, y, 8))];
  const r = importDxf(dxf([polyline(4, verts)]));
  assert.equal(r.entities.length, 1);
  assert.equal(r.entities[0].points.length, 5);
  let ref = 0;
  for (let i = 1; i < fit.length; i++) ref += Math.hypot(fit[i][0] - fit[i - 1][0], fit[i][1] - fit[i - 1][1]);
  near(total(r), ref);
  assert.deepEqual(r.skipped, {});
});

test('polyface and polygon-mesh POLYLINEs are skipped as POLYLINE_MESH', () => {
  const pface = polyline(64, [VERTEX(0, 0, 192), VERTEX(1, 0, 192), VERTEX(1, 1, 192),
    [[0, 'VERTEX'], [8, '0'], [10, 0], [20, 0], [70, 128], [71, 1], [72, 2], [73, 3]]]);
  const mesh = polyline(16, [VERTEX(0, 0, 64), VERTEX(1, 0, 64), VERTEX(0, 1, 64), VERTEX(1, 1, 64)]);
  const r = importDxf(dxf([pface, mesh, LINE(0, 0, 2, 0)]));
  assert.equal(r.entities.length, 1);
  near(total(r), 2);
  assert.deepEqual(r.skipped, { POLYLINE_MESH: 2 });
});

const W = Math.SQRT1_2;
const quarterNurbs = (handle) => [[0, 'SPLINE'], ...(handle ? [[5, handle]] : []), [8, '0'], [70, 12], [71, 2], [72, 6], [73, 3],
  [40, 0], [40, 0], [40, 0], [40, 1], [40, 1], [40, 1],
  [10, 1], [20, 0], [30, 0], [41, 1], [10, 1], [20, 1], [30, 0], [41, W], [10, 0], [20, 1], [30, 0], [41, 1]];

test('rational SPLINE weights are recovered by handle: quarter circle r=1 is pi/2', () => {
  const r = importDxf(dxf([quarterNurbs('2A')]));
  assert.equal(r.entities.length, 1);
  assert.deepEqual(r.entities[0].weights, [1, W, 1]);
  near(total(r), Math.PI / 2, 1e-4);
  assert.deepEqual(r.skipped, {});
});

test('rational SPLINE inside an inserted block keeps its weights', () => {
  const t = dxf([INSERT('Q', 0, 0, 2, 2, 0), INSERT('Q', 10, 0, 1, 1, 0)], { blocks: [block('Q', [quarterNurbs('3B')])] });
  const r = importDxf(t);
  assert.equal(r.entities.length, 2);
  near(total(r), 3 * Math.PI / 2, 1e-4);
});

test('SPLINE with non-unit weights but no handle is skipped as SPLINE_WEIGHTS_UNKNOWN', () => {
  const r = importDxf(dxf([quarterNurbs(null), LINE(0, 0, 1, 0)]));
  assert.equal(r.entities.length, 1);
  assert.equal(r.entities[0].type, 'line');
  assert.deepEqual(r.skipped, { SPLINE_WEIGHTS_UNKNOWN: 1 });
});

test('SPLINE with unit weights and no handle imports as non-rational', () => {
  const sp = quarterNurbs(null).map(([c, v]) => (c === 41 ? [41, 1] : [c, v]));
  const r = importDxf(dxf([sp]));
  assert.equal(r.entities.length, 1);
  assert.deepEqual(r.skipped, {});
});

test('paper space entities (group 67 = 1) are skipped as PAPER_SPACE', () => {
  const r = importDxf(dxf([
    LINE(0, 0, 3, 0),
    [...LINE(0, 0, 10, 0), [67, 1]],
    [...INSERT('S', 0, 0, 1, 1, 0), [67, 1]],
  ], { blocks: [block('S', [LINE(0, 0, 1, 0)])] }));
  assert.equal(r.entities.length, 1);
  near(total(r), 3);
  assert.deepEqual(r.skipped, { PAPER_SPACE: 2 });
});

test('$INSUNITS 6 is meters', () => {
  assert.equal(importDxf(dxf([LINE(0, 0, 1, 0)], { units: 6 })).units, 'm');
});

// ---- annotations: dimensions and text ----
const SQUARE = [LINE(0, 0, 10, 0), LINE(10, 0, 10, 10), LINE(10, 10, 0, 10), LINE(0, 10, 0, 0)];
const TEXT = (x, y, h, s, rot = 0, layer = 'NOTES') => [[0, 'TEXT'], [8, layer], [10, x], [20, y], [40, h], [1, s], [50, rot]];
// Linear dimension of the bottom edge, drawn below the square. Block base point is
// deliberately not the origin: dimension blocks are already in WCS.
const DIMBLOCK = [[0, 'BLOCK'], [8, '0'], [2, '*D1'], [70, 1], [10, 50], [20, 60], [30, 0], [3, '*D1'],
  ...LINE(0, -2, 10, -2), ...LINE(0, 0, 0, -2.5),
  [0, 'SOLID'], [8, '0'], [10, 0], [20, -2], [11, 1], [21, -1.8], [12, 1], [22, -2.2], [13, 1], [23, -2.2],
  [0, 'MTEXT'], [8, '0'], [10, 5], [20, -1.5], [40, 0.5], [71, 8], [1, '<>'],
  [0, 'POINT'], [8, 'Defpoints'], [10, 0], [20, 0],
  [0, 'ENDBLK'], [8, '0']];
const DIM = (block = '*D1', text = '', extra = []) => [[0, 'DIMENSION'], [8, 'DIM'], [2, block], [10, 10], [20, -2],
  [11, 5], [21, -1.5], [70, 32], [1, text], [42, 10], ...extra];
const texts = (r) => r.annotations.filter(a => a.kind === 'text');

test('annotated square: annotations never touch geometry, bounds or skipped', () => {
  const r = importDxf(dxf([...SQUARE, TEXT(0, 12, 0.5, 'PART A'), DIM()], { units: 1, blocks: [DIMBLOCK] }));
  assert.equal(r.entities.length, 4);
  near(total(r), 40);
  assert.deepEqual(r.bounds, { minX: 0, minY: 0, maxX: 10, maxY: 10 });
  const t = texts(r);
  const ten = t.find(a => a.text === '10');
  assert.ok(ten, JSON.stringify(t));
  near(ten.x, 5); near(ten.y, -1.5); near(ten.height, 0.5);
  assert.equal(ten.halign, 'center'); assert.equal(ten.valign, 'bottom');
  assert.equal(ten.layer, 'DIM'); // block contents on layer 0 take the DIMENSION's layer
  assert.ok(t.some(a => a.text === 'PART A' && a.layer === 'NOTES'));
  assert.equal(r.annotations.filter(a => a.kind === 'stroke').length, 2);
  const fill = r.annotations.find(a => a.kind === 'fill');
  // SOLID corners in drawing order 0,1,3,2
  assert.deepEqual(fill.points.map(p => p.map(v => +v.toFixed(6))), [[0, -2], [1, -1.8], [1, -2.2], [1, -2.2]]);
  for (const k of ['TEXT', 'MTEXT', 'DIMENSION', 'SOLID']) assert.equal(r.skipped[k], undefined, k);
  assert.deepEqual(r.skipped, {});
});

test('DIMENSION with a missing block falls back to its text at middleOfText', () => {
  const r = importDxf(dxf([DIM('*NOPE'), DIM('*NOPE', '<> TYP')]));
  assert.deepEqual(texts(r).map(a => a.text), ['10', '10 TYP']);
  near(texts(r)[0].x, 5); near(texts(r)[0].y, -1.5);
  assert.deepEqual(r.skipped, {});
});

test('DIMENSION inside an INSERT gets the INSERT transform', () => {
  const blocks = [DIMBLOCK, block('PART', [DIM()])];
  const r = importDxf(dxf([INSERT('PART', 100, 0, 2, 2, 0)], { blocks }));
  const ten = texts(r).find(a => a.text === '10');
  near(ten.x, 110); near(ten.y, -3); near(ten.height, 1);
  const line = r.annotations.find(a => a.kind === 'stroke');
  near(line.points[0][0], 100); near(line.points[0][1], -4);
  assert.equal(r.entities.length, 0);
});

test('SOLID and TEXT outside dimensions are annotations; ATTDEF is still skipped', () => {
  const solid = [[0, 'SOLID'], [8, 'S'], [10, 0], [20, 0], [11, 1], [21, 0], [12, 0], [22, 1], [13, 1], [23, 1]];
  const attdef = [[0, 'ATTDEF'], [8, '0'], [10, 0], [20, 0], [40, 1], [1, 'x'], [2, 'TAG'], [3, 'Prompt']];
  const r = importDxf(dxf([solid, TEXT(1, 1, 1, 'hi'), attdef]));
  const fill = r.annotations.find(a => a.kind === 'fill');
  assert.equal(fill.layer, 'S');
  assert.deepEqual(fill.points, [[0, 0], [1, 0], [1, 1], [0, 1]]);
  assert.equal(texts(r).length, 1);
  assert.deepEqual(r.skipped, { ATTDEF: 1 });
});

test('MTEXT formatting codes are stripped to plain text', () => {
  assert.equal(plainText('{\\fArial|b0|i0|c0|p34;Hello}\\PWorld', { mtext: true }), 'Hello\nWorld');
  assert.equal(plainText('\\H2.5x;\\C1;\\LBig\\l \\A1;one', { mtext: true }), 'Big one');
  assert.equal(plainText('%%c10 %%d %%p0.1 100%%%', { mtext: true }), '\u00d810 \u00b0 \u00b10.1 100%');
  assert.equal(plainText('\\S1/2; \\S3^4;', { mtext: true }), '1/2 3/4');
  assert.equal(plainText('\\{a\\}\\\\b\\~c', { mtext: true }), '{a}\\b c');
  assert.equal(plainText('\\U+00B0', { mtext: true }), '\u00b0');
  assert.equal(plainText('<>', { mtext: true, measured: 10.25 }), '10.25');
  assert.equal(plainText('{\\fArial;<>}\\X2X', { mtext: true, measured: 2.50049 }), '2.5\n2X');
  assert.equal(plainText('R<>', { measured: 12.3456 }), 'R12.346');
  assert.equal(plainText('<>', { measured: 3 }), '3');
  // TEXT gets %% codes but keeps backslashes and braces
  assert.equal(plainText('%%c5 {a}\\P'), '\u00d85 {a}\\P');
  // no measured value: <> is kept
  assert.equal(plainText('<>', { mtext: true }), '<>');
});

test('TEXT in a rotated, scaled INSERT: transformed point, rotation added, height scaled', () => {
  const r = importDxf(dxf([INSERT('T', 100, 50, 2, 2, 30)], { blocks: [block('T', [TEXT(1, 0, 0.5, 'X', 15)])] }));
  const [t] = texts(r);
  const a = 30 * Math.PI / 180;
  near(t.x, 100 + 2 * Math.cos(a)); near(t.y, 50 + 2 * Math.sin(a));
  near(t.rotation, 45 * Math.PI / 180);
  near(t.height, 1);
  assert.equal(t.halign, 'left'); assert.equal(t.valign, 'baseline');
});

test('TEXT under mirror and non-uniform scale stays readable; height from the baseline', () => {
  const blk = [block('T', [TEXT(1, 0, 1, 'H', 0), TEXT(0, 0, 1, 'V', 90)])];
  // mirrored in x: reads left to right, box mirrored by swapping alignment
  const m = texts(importDxf(dxf([INSERT('T', 0, 0, -1, 1, 0)], { blocks: blk })));
  near(m[0].x, -1); near(m[0].rotation, 0); near(m[0].height, 1);
  assert.equal(m[0].halign, 'right');
  near(m[1].rotation, Math.PI / 2); // vertical text keeps reading upward
  // mirrored in y: baseline kept, text above flips below
  const my = texts(importDxf(dxf([INSERT('T', 0, 0, 1, -1, 0)], { blocks: blk })));
  near(my[0].rotation, 0); assert.equal(my[0].valign, 'top'); assert.equal(my[0].halign, 'left');
  // non-uniform x3: horizontal text height 1, vertical text height 3
  const n = texts(importDxf(dxf([INSERT('T', 0, 0, 3, 1, 0)], { blocks: blk })));
  near(n[0].height, 1); near(n[0].rotation, 0);
  near(n[1].height, 3); near(n[1].rotation, Math.PI / 2);
});

test('TEXT alignment and MTEXT attachment and direction', () => {
  const centered = [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [11, 4], [21, 2], [40, 1], [1, 'C'], [72, 1], [73, 2]];
  const mt = [[0, 'MTEXT'], [8, '0'], [10, 3], [20, 3], [40, 2], [71, 1], [11, 0], [21, 1], [1, 'a\\Pb']];
  const [c, m] = texts(importDxf(dxf([centered, mt])));
  near(c.x, 4); near(c.y, 2); assert.equal(c.halign, 'center'); assert.equal(c.valign, 'middle');
  assert.equal(m.text, 'a\nb'); near(m.rotation, Math.PI / 2);
  assert.equal(m.halign, 'left'); assert.equal(m.valign, 'top');
});
