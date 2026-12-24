# Perimeter Tool

Open a DXF or vector PDF drawing, select lines, arcs and curves, and get the total cut length in inches, feet and mm. Built for laser and router quoting.

**[Open the Perimeter Tool](https://habatrail.github.io/perimeter-tool/)**

## Use
- Open or drop a `.dxf` or `.pdf`. DWG is not supported; export DXF instead.
- Click or tap to select, Shift or Multi to add, Alt-drag or Box to box select. Select connected grabs a whole shape.
- Units and scale: check the detected units, then use "Set from selected line" with a known real length, or type a scale factor.
- Copy total copies the inch total.
- DXF dimensions and text are drawn for reference (Annotations checkbox under Layers). They are never selected or measured.

## Develop
```
npm install
npm test          # unit tests
node build.mjs    # writes dist/index.html (single self-contained file)
```
Pushing to `main` runs the tests, builds, and deploys `dist/` to GitHub Pages.

## Limits
- Box select picks shapes fully inside the box.
- Some unusual splines are skipped with a warning.
- PDF markup annotations and DXF paper space are ignored.
