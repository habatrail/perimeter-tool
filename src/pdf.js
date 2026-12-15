// PDF import: walks pdf.js operator lists and emits line and bezier entities.
// pdfjsLib is injected (CDN build in the browser, pdfjs-dist/legacy in node tests).
//
// Supports the pdf.js v5/v6 constructPath format: args = [paintOp, [pathBuffer], minMax]
// where pathBuffer is a flat array of DrawOPS codes (0 moveTo, 1 lineTo, 2 curveTo,
// 3 quadraticCurveTo, 4 closePath) each followed by its coordinates, in user space.
// The paint operator (stroke/fill/endPath) is merged into the constructPath op.
//
// Output coords: PDF points (1/72 in), y-up with origin at the page's bottom-left
// (page rotation and crop box offsets honored via the viewport). No display scaling.
import { entityPoints } from './geometry.js';

const DRAW = { moveTo: 0, lineTo: 1, curveTo: 2, quadTo: 3, closePath: 4 };
const EPS = 1e-9;

const mul = (m, n) => [ // m after n
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

function boundsOf(entities) {
  if (!entities.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const e of entities) {
    for (const [x, y] of entityPoints(e)) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  return { minX, minY, maxX, maxY };
}

export async function importPdf(data, pdfjsLib, { page = 1 } = {}) {
  const OPS = pdfjsLib.OPS;
  const src = new Uint8Array(data); // copies; pdf.js may transfer the buffer
  const doc = await pdfjsLib.getDocument({ data: src, verbosity: 0 }).promise;
  const pageCount = doc.numPages;
  const pg = await doc.getPage(Math.min(Math.max(1, page), pageCount));
  const vp = pg.getViewport({ scale: 1 });
  // user space -> device (y-down) -> y-up from bottom-left
  const base = mul([1, 0, 0, -1, 0, vp.height], vp.transform);
  // Annotations (comments, markups, form widgets) are not part of the drawing;
  // their appearance streams would import at the wrong place and size.
  const ops = await pg.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE });

  const painted = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill,
    OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject,
    OPS.paintImageMaskXObject, OPS.paintImageXObjectRepeat, OPS.paintImageMaskXObjectRepeat,
    OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup, OPS.paintJpegXObject]
    .filter(v => v !== undefined));

  const entities = [];
  const skipped = {};
  let n = 0;
  let ctm = base;
  const stack = [];

  const addLine = (a, b) => {
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < EPS) return;
    entities.push({ type: 'line', id: String(++n), layer: '0', x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
  };
  const addBezier = (p0, p1, p2, p3) => {
    if ([p1, p2, p3].every(p => Math.hypot(p[0] - p0[0], p[1] - p0[1]) < EPS)) return;
    entities.push({ type: 'bezier', id: String(++n), layer: '0', p0, p1, p2, p3 });
  };

  const emitPath = (buf) => {
    let cur = null, start = null;
    const T = (x, y) => apply(ctm, x, y);
    for (let i = 0; i < buf.length;) {
      switch (buf[i]) {
        case DRAW.moveTo:
          cur = start = T(buf[i + 1], buf[i + 2]); i += 3; break;
        case DRAW.lineTo: {
          const p = T(buf[i + 1], buf[i + 2]);
          if (cur) addLine(cur, p); else start = p;
          cur = p; i += 3; break;
        }
        case DRAW.curveTo: {
          const p1 = T(buf[i + 1], buf[i + 2]), p2 = T(buf[i + 3], buf[i + 4]), p3 = T(buf[i + 5], buf[i + 6]);
          if (!cur) { cur = start = p1; }
          addBezier(cur, p1, p2, p3);
          cur = p3; i += 7; break;
        }
        case DRAW.quadTo: { // elevate quadratic to cubic
          const q = T(buf[i + 1], buf[i + 2]), p3 = T(buf[i + 3], buf[i + 4]);
          if (!cur) { cur = start = q; }
          const p1 = [cur[0] + 2 / 3 * (q[0] - cur[0]), cur[1] + 2 / 3 * (q[1] - cur[1])];
          const p2 = [p3[0] + 2 / 3 * (q[0] - p3[0]), p3[1] + 2 / 3 * (q[1] - p3[1])];
          addBezier(cur, p1, p2, p3);
          cur = p3; i += 5; break;
        }
        case DRAW.closePath:
          if (cur && start) { addLine(cur, start); cur = start; }
          i += 1; break;
        default: i = buf.length; // unknown code: stop rather than misread coordinates
      }
    }
  };

  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) { if (stack.length) ctm = stack.pop(); }
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (args && args[0]) ctm = mul(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) { if (stack.length) ctm = stack.pop(); }
    else if (fn === OPS.constructPath) {
      if (painted.has(args[0])) {
        const bufs = args[1];
        for (const b of bufs) if (b) emitPath(b);
      }
    } else if (imageOps.has(fn)) {
      // Group ops paint many images; count them all
      const count = (fn === OPS.paintInlineImageXObjectGroup || fn === OPS.paintImageMaskXObjectGroup)
        ? (args?.[1]?.length || 1) : 1;
      skipped.IMAGE = (skipped.IMAGE || 0) + count;
    }
  }

  return { entities, units: 'pt', bounds: boundsOf(entities), skipped, pageCount };
}
