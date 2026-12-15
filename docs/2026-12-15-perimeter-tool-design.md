# Perimeter tool design (2026-12-15)

## Intent
Get accurate cut lengths from customer drawings for shop quoting (cutting priced per linear ft).

## Goals
- Open DXF and vector PDF files in a browser page.
- Select geometry (click, shift-click, box, select connected) and total its length.
- True lengths for arcs, circles, ellipses, bulged polylines, splines, PDF beziers.
- Scale: show detected units and imported size, then rescale by "this line is really X" or a typed factor.

## Non-goals
- DWG (dropped by user to avoid conversion errors).
- Scanned or raster PDFs.

## Approaches
1. Single self-contained HTML page, parsing in the browser (dxf-parser, pdf.js from CDN). Chosen: matches the existing GitHub Pages calculator, no install.
2. Desktop Python app (ezdxf + PyMuPDF). Stronger parsing, but needs install and does not fit the web calculator.
3. Local server + web UI. More moving parts for no gain at this scope.

## Builder calls
- Units: inches and feet shown; mm also shown.
- "Send to calculator" becomes "Copy total" until the calculator URL/params are known.
- Curves sampled finely for display; lengths computed analytically where possible (lines, arcs, circles, bulges) and by fine numeric integration otherwise (ellipses, splines, beziers).
