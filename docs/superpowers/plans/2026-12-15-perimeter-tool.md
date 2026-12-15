# Perimeter Tool Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A browser page that opens DXF and vector PDF drawings, lets the user select geometry, and totals its true length with user-correctable scale.

**Architecture:** Pure ES modules: `geometry.js` (entities to polylines + exact lengths), `dxf.js` and `pdf.js` importers producing a common entity list, `app.js` canvas UI. `build.mjs` inlines everything into one self-contained `dist/index.html`.

**Tech Stack:** Vanilla JS, Canvas 2D, dxf-parser (CDN, vendored for tests via npm), pdf.js (CDN), node:test.

**Spec:** `docs/2026-12-15-perimeter-tool-design.md`

## Global Constraints
- No DWG support. No raster PDF support (show a message instead).
- Lengths: analytic for line, arc, circle, bulge polyline; numeric (>= 256 samples per segment) for ellipse, spline, bezier.
- Totals shown in in, ft, mm. "Copy total" button instead of calculator link.
- No em dashes in UI copy.

## Review Focus
1. DXF with no or wrong `$INSUNITS`: default to inches, show "units unknown".
2. Clockwise arcs (end angle < start angle) and negative bulges: length must stay positive and correct.
3. Blocks (INSERT) with scale and rotation: geometry and length transformed.
4. PDF with only images: message "No vector lines found".
5. Rescale then deselect/reselect: total uses current scale.

---

### Task 1: Geometry core
**Files:** Create `src/geometry.js`, Test `test/geometry.test.mjs`

**Interfaces (Produces):**
- Entity: `{id, type:'line'|'arc'|'circle'|'ellipse'|'poly'|'spline'|'bezier', ...params, layer}`
- `entityLength(e): number` (drawing units)
- `entityPoints(e): [x,y][]` for drawing and hit tests
- `bulgeArcLength(p1,p2,bulge): number`

- [ ] Tests: line 3-4-5 = 5; circle r=1 = 2pi; arc 0 to 90 deg r=2 = pi; arc 270 to 0 deg r=1 = pi/2; bulge 1 between (0,0),(2,0) = pi; ellipse a=b=1 = 2pi within 1e-4; cubic bezier straight (0,0)-(3,0) = 3.
- [ ] Run `node --test test/` and see fail, implement, rerun pass, commit.

### Task 2: DXF import
**Files:** Create `src/dxf.js`, Test `test/dxf.test.mjs` with fixture `test/fixtures/square-arc.dxf`
**Interfaces:** Consumes Task 1 Entity. Produces `importDxf(text): {entities, units: 'in'|'mm'|'cm'|'ft'|'unknown', bounds}`.
- [ ] Tests: fixture with 10x10 square of LINEs plus one half-circle ARC r=5, `$INSUNITS=1` gives units 'in', total 40+5pi; INSERT scaled 2 doubles lengths; missing INSUNITS gives 'unknown'.
- [ ] Handle LINE, ARC, CIRCLE, ELLIPSE, LWPOLYLINE/POLYLINE (bulges, closed), SPLINE (de Boor eval), INSERT (recursive transform).
- [ ] Red, green, commit.

### Task 3: PDF import
**Files:** Create `src/pdf.js`
**Interfaces:** Produces `importPdf(arrayBuffer, pdfjsLib): Promise<{entities, units:'pt', bounds}>` per page 1 (page picker later).
- [ ] Use `page.getOperatorList()`, walk `constructPath` ops, apply CTM, emit line and bezier entities. 1 pt = 1/72 in.
- [ ] Manual check with a CAD-exported PDF in the browser. Commit.

### Task 4: UI and scale
**Files:** Create `src/app.js`, `src/index.html`, `build.mjs`
- [ ] Canvas pan (drag), zoom (wheel/pinch), click select, shift add, box select, "Select connected" (endpoint match within 1e-6 of bounds diagonal), "Select all", "Clear".
- [ ] Panel: count, total in in/ft/mm, detected units, imported size W x H.
- [ ] Scale: unit dropdown override; "Set from selected line" with real length input; manual factor input.
- [ ] `node build.mjs` produces `dist/index.html`; open, load fixture, verify total 40+5pi in. Commit.
