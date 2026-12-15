import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { importPdf } from '../src/pdf.js';
import { entityLength } from '../src/geometry.js';

// Build a minimal valid single-page PDF with correct xref offsets.
function makePdf(content, { w = 612, h = 792 } = {}) {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offs.forEach(o => { out += String(o).padStart(10, '0') + ' 00000 n \n'; });
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}
const total = r => r.entities.reduce((s, e) => s + entityLength(e), 0);
const run = c => importPdf(makePdf(c), pdfjsLib);

test('stroked 72x72 rectangle gives 4 lines totaling 288', async () => {
  const r = await run('100 100 72 72 re S');
  assert.equal(r.entities.length, 4);
  assert.ok(r.entities.every(e => e.type === 'line'));
  assert.ok(Math.abs(total(r) - 288) < 1e-6);
  assert.equal(r.units, 'pt');
  assert.equal(r.pageCount, 1);
  assert.deepEqual(r.bounds, { minX: 100, minY: 100, maxX: 172, maxY: 172 });
});

test('y is flipped to y-up from bottom-left', async () => {
  const r = await run('0 0 m 0 50 l S');
  const e = r.entities[0];
  assert.ok(Math.abs(Math.min(e.y1, e.y2)) < 1e-6);
  assert.ok(Math.abs(Math.max(e.y1, e.y2) - 50) < 1e-6);
});

test('cm scale of 2 doubles length', async () => {
  const r = await run('2 0 0 2 0 0 cm 100 100 72 72 re S');
  assert.ok(Math.abs(total(r) - 576) < 1e-6);
});

test('bezier quarter circle radius 72 is about 113.1', async () => {
  const k = 72 * 0.5522847498;
  const r = await run(`72 0 m 72 ${k} ${k} 72 0 72 c S`);
  assert.equal(r.entities.length, 1);
  assert.equal(r.entities[0].type, 'bezier');
  assert.ok(Math.abs(total(r) - 113.097) < 0.1);
});

test('v and y curve variants produce beziers', async () => {
  const r = await run('0 0 m 10 10 20 0 v 30 10 40 0 y S');
  assert.equal(r.entities.length, 2);
  assert.ok(r.entities.every(e => e.type === 'bezier'));
});

test('clipping path contributes nothing', async () => {
  const r = await run('0 0 200 200 re W n 10 10 m 60 10 l S');
  assert.equal(r.entities.length, 1);
  assert.ok(Math.abs(total(r) - 50) < 1e-6);
});

test('q/Q restores CTM', async () => {
  const r = await run('q 3 0 0 3 0 0 cm 0 0 m 10 0 l S Q 0 0 m 10 0 l S');
  assert.equal(r.entities.length, 2);
  const lens = r.entities.map(entityLength).sort((a, b) => a - b);
  assert.ok(Math.abs(lens[0] - 10) < 1e-6);
  assert.ok(Math.abs(lens[1] - 30) < 1e-6);
});

test('closePath adds closing line; fill paths count; zero-length dropped', async () => {
  const r = await run('0 0 m 30 0 l 30 40 l h f 5 5 m 5 5 l S');
  assert.equal(r.entities.length, 3);
  assert.ok(Math.abs(total(r) - 120) < 1e-6);
});

test('paths ended by n (no paint) are discarded', async () => {
  const r = await run('0 0 m 50 0 l n');
  assert.equal(r.entities.length, 0);
});

test('image-only page gives 0 entities and skipped.IMAGE 1', async () => {
  const r = await run('q 100 0 0 100 10 10 cm\nBI /W 1 /H 1 /CS /G /BPC 8 ID \x80 EI\nQ');
  assert.equal(r.entities.length, 0);
  assert.equal(r.skipped.IMAGE, 1);
  assert.equal(r.bounds, null);
});

// ---- final review fixes ----
// Page with content 0 0 m 100 0 l S and a Square annotation whose appearance
// stream draws a 10 pt line. Annotations are excluded from the import.
function makeAnnotPdf() {
  const content = '0 0 m 100 0 l S';
  const ap = '0 0 m 10 0 l S';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> /Annots [5 0 R] >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Annot /Subtype /Square /Rect [300 300 400 400] /AP << /N 6 0 R >> >>',
    `<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Length ${ap.length} >>\nstream\n${ap}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offs.forEach(o => { out += String(o).padStart(10, '0') + ' 00000 n \n'; });
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

test('annotation appearance streams contribute no entities; page content imports', async () => {
  const r = await importPdf(makeAnnotPdf(), pdfjsLib);
  assert.equal(r.entities.length, 1);
  assert.equal(total(r), 100);
});
