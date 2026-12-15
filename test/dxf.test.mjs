import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { importDxf, importDxfFromParsed } from '../src/dxf.js';
import { entityLength } from '../src/geometry.js';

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

test('units map: 2 ft, 4 mm, 5 cm, other unknown', () => {
  const u = (n) => importDxf(dxf([LINE(0, 0, 1, 0)], { units: n })).units;
  assert.equal(u(2), 'ft'); assert.equal(u(4), 'mm'); assert.equal(u(5), 'cm');
  assert.equal(u(1), 'in'); assert.equal(u(6), 'unknown'); assert.equal(u(0), 'unknown');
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

test('CIRCLE and unsupported types are counted in skipped', () => {
  const r = importDxf(dxf([
    [[0, 'CIRCLE'], [8, '0'], [10, 0], [20, 0], [40, 1]],
    [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [40, 1], [1, 'hi']],
    [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [40, 1], [1, 'yo']],
    [[0, 'POINT'], [8, '0'], [10, 0], [20, 0]],
  ]));
  assert.equal(r.entities.length, 1);
  assert.equal(r.entities[0].type, 'circle');
  assert.deepEqual(r.skipped, { TEXT: 2, POINT: 1 });
});

test('skipped entities inside blocks are counted; missing block ignored', () => {
  const t = dxf([INSERT('S', 0, 0, 1, 1, 0), INSERT('NOPE', 0, 0, 1, 1, 0)], {
    blocks: [block('S', [LINE(0, 0, 1, 0), [[0, 'TEXT'], [8, '0'], [10, 0], [20, 0], [40, 1], [1, 'x']]])],
  });
  const r = importDxf(t);
  assert.equal(r.entities.length, 1);
  assert.equal(r.skipped.TEXT, 1);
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
