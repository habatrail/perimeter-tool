import test from 'node:test';
import assert from 'node:assert/strict';
import { createTicket, describeSkipped, layerInfo, fitBounds } from '../src/uiutil.js';

const deferred = () => { let resolve; const p = new Promise(r => { resolve = r; }); return { p, resolve }; };

test('createTicket: a slower earlier load is discarded when a later one finishes first', async () => {
  const ticket = createTicket();
  const shown = [];
  const load = async (page, gate) => {
    const t = ticket.next();
    const doc = await gate.p;
    if (!ticket.isCurrent(t)) return;
    shown.push(page);
    void doc;
  };
  const slow = deferred(), fast = deferred();
  const a = load(2, slow);
  const b = load(1, fast);
  fast.resolve('page 1'); await b;
  slow.resolve('page 2'); await a;
  assert.deepEqual(shown, [1]);
});

test('createTicket: next() invalidates earlier tokens (e.g. a DXF opened mid-load)', () => {
  const ticket = createTicket();
  const t1 = ticket.next();
  assert.ok(ticket.isCurrent(t1));
  ticket.next();
  assert.ok(!ticket.isCurrent(t1));
});

test('describeSkipped: readable warnings for new keys, generic list for the rest', () => {
  const msgs = describeSkipped({ TEXT: 2, POINT: 1, PAPER_SPACE: 3, SPLINE_WEIGHTS_UNKNOWN: 1, POLYLINE_MESH: 2 }, 'dxf')
    .map(m => m.text);
  assert.ok(msgs.includes('Skipped unsupported entities: TEXT (2), POINT (1).'), msgs.join(' | '));
  assert.ok(msgs.some(t => /3 paper space entities/.test(t) && /model space/.test(t)), msgs.join(' | '));
  assert.ok(msgs.some(t => /1 spline whose weights could not be read/.test(t) && /not in the total/.test(t)), msgs.join(' | '));
  assert.ok(msgs.some(t => /2 polyface or mesh polylines/.test(t)), msgs.join(' | '));
  for (const t of msgs) {
    assert.ok(!/[—–]/.test(t), 'no em or en dash: ' + t);
    assert.ok(!/_/.test(t), 'no raw key: ' + t);
  }
});

test('describeSkipped: PDF images are reported elsewhere; empty gives nothing', () => {
  assert.deepEqual(describeSkipped({ IMAGE: 2 }, 'pdf'), []);
  assert.deepEqual(describeSkipped({}, 'dxf'), []);
  assert.deepEqual(describeSkipped(undefined, 'dxf'), []);
});

const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test('layerInfo: geometry layers keep counts; annotation-only layers get their own rows', () => {
  const ents = [{ layer: 'CUT' }, { layer: 'CUT' }, { layer: 'DIM' }];
  const anns = [{ layer: 'DIM' }, { layer: 'NOTES' }, { layer: 'NOTES' }];
  const m = layerInfo(ents, anns);
  assert.deepEqual([...m.keys()], ['CUT', 'DIM', 'NOTES']);
  assert.deepEqual(m.get('CUT'), { count: 2, annCount: 0, visible: true });
  assert.deepEqual(m.get('DIM'), { count: 1, annCount: 1, visible: true });
  assert.deepEqual(m.get('NOTES'), { count: 0, annCount: 2, visible: true });
  assert.deepEqual([...layerInfo(ents).keys()], ['CUT', 'DIM']);
});

test('fitBounds: geometry only, or united with visible annotations', () => {
  const geo = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  const anns = [
    { kind: 'stroke', layer: 'DIM', points: [[0, -2], [10, -2]] },
    { kind: 'fill', layer: 'HID', points: [[50, 50], [51, 51], [50, 51]] },
    { kind: 'text', layer: 'N', x: 0, y: 12, height: 1, rotation: 0, text: 'AB', halign: 'left', valign: 'baseline' },
  ];
  const vis = a => a.layer !== 'HID';
  assert.deepEqual(fitBounds(geo, anns, false, vis), geo);
  const b = fitBounds(geo, anns, true, vis);
  near(b.minX, 0); near(b.minY, -2); near(b.maxX, 10);
  assert.ok(b.maxY >= 13 && b.maxY < 14, String(b.maxY)); // text cap top above baseline 12
  // no geometry: annotations alone; nothing at all: null
  const t = fitBounds(null, [anns[2]], true, vis);
  assert.ok(t.minX <= 0 && t.maxX > 1 && t.maxX < 3, JSON.stringify(t));
  assert.equal(fitBounds(null, anns, false, vis), null);
  // rotated, centered, multi-line text box
  const r = fitBounds(null, [{ kind: 'text', x: 5, y: 5, height: 1, rotation: Math.PI / 2, text: 'A\nB',
    halign: 'center', valign: 'middle' }], true, () => true);
  near((r.minY + r.maxY) / 2, 5, 1e-9); assert.ok(r.maxX - r.minX > 2 && r.maxX - r.minX < 4, JSON.stringify(r));
});
