# DXF annotations (dimensions and text) design

## Intent
Customer DXFs carry dimensions and notes that help the quoter read the part. Show them, but never let them touch measurement.

## Requirements
- Import from DXF (model space only, through INSERT transforms like geometry):
  - DIMENSION: render its anonymous block (entity.block, e.g. "*D12") contents as annotation: lines, arcs, polylines, SOLID arrowheads (filled), TEXT/MTEXT. If the block is missing, fall back to drawing text from entity.text / actualMeasurement at middleOfText.
  - TEXT, MTEXT, ATTDEF-free (skip ATTDEF), SOLID outside dimensions as annotation too.
  - MTEXT formatting codes stripped to plain text (\P newline, {\f...;}, \H, \C, \L, %%c diameter, %%d degree, %%p plus-minus, "<>" in dimension text replaced by measured value formatted to 3 decimals trimmed).
- Annotations are a separate output: importDxf returns `annotations: [...]` alongside entities. Annotation items: {kind:'stroke', points:[[x,y]...], layer} for lines/arcs/polys (sampled), {kind:'fill', points, layer} for SOLID, {kind:'text', x, y, height, rotation (radians), text, halign, valign, layer}.
- Annotations never appear in: entities, computeTotal, selection, hit-testing, Select all/connected/invert, bounds (imported size), connect tolerance, scale calibration.
- They are no longer counted in `skipped` (TEXT, MTEXT, DIMENSION, SOLID) since they are now shown.
- UI: an "Annotations" checkbox (default on) in the Layers section shows or hides all annotations; per-layer visibility also hides annotations on hidden layers. Annotations draw in a muted color, thin, under the geometry, text scaled with zoom, hidden when text would be under ~3 px tall. Fit uses geometry bounds only.
- PDF: unchanged (PDF text is not imported).
- No em dashes or emojis in UI copy.
