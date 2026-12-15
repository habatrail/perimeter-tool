import test from 'node:test';
import assert from 'node:assert/strict';
import { createTicket, describeSkipped } from '../src/uiutil.js';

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
