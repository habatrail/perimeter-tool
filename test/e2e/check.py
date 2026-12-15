"""Headless browser check for dist/index.html.

Run from the repo root:
  node build.mjs --pdfjs-base http://127.0.0.1:8765/node_modules/pdfjs-dist/build
  python3 -I test/e2e/check.py
Then rebuild with the default CDN base before committing.
"""
import http.server
import math
import os
import sys
import threading
from functools import partial

from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
PORT = 8765
OUT = os.path.join(ROOT, '.superpowers', 'e2e')
FIX = os.path.join(ROOT, 'test', 'fixtures')
os.makedirs(OUT, exist_ok=True)

failures = []


def check(name, cond, detail=''):
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{detail}]' if detail else ''))
    if not cond:
        failures.append(name)


def make_pdf(pages):
    """pages: list of (content_bytes, resources_str). 612x792 pt pages."""
    objs = ['<< /Type /Catalog /Pages 2 0 R >>', None]
    kids = []
    for content, res in pages:
        pid = len(objs) + 1
        cid = pid + 1
        kids.append(f'{pid} 0 R')
        objs.append(f'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents {cid} 0 R /Resources {res} >>')
        objs.append(content)
    objs[1] = f'<< /Type /Pages /Kids [{" ".join(kids)}] /Count {len(kids)} >>'
    out = bytearray(b'%PDF-1.4\n')
    offs = []
    for i, o in enumerate(objs):
        offs.append(len(out))
        out += f'{i + 1} 0 obj\n'.encode('latin1')
        if isinstance(o, bytes):
            out += f'<< /Length {len(o)} >>\nstream\n'.encode('latin1') + o + b'\nendstream'
        else:
            out += o.encode('latin1')
        out += b'\nendobj\n'
    xref = len(out)
    out += f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode('latin1')
    for o in offs:
        out += f'{o:010d} 00000 n \n'.encode('latin1')
    out += f'trailer\n<< /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n'.encode('latin1')
    return bytes(out)


# Page 1: 144x72 pt rectangle (432 pt = 6 in) plus a bezier circle r=36 pt.
k = 36 * 0.5522847498
circle = (f'336 400 m 336 {400 + k} {300 + k} 436 300 436 c '
          f'{300 - k} 436 264 {400 + k} 264 400 c '
          f'264 {400 - k} {300 - k} 364 300 364 c '
          f'{300 + k} 364 336 {400 - k} 336 400 c S')
page1 = f'100 100 144 72 re S {circle}'.encode('latin1')
# Page 2: only an inline image, no vector paths.
page2 = b'q 100 0 0 100 100 100 cm BI /W 2 /H 2 /CS /G /BPC 8 ID \x00\xff\xff\x00 EI Q'
# Page 3: many short strokes, slow to import (used for the page-change race).
page3 = ''.join(f'{i % 500 + 50} {i // 500 + 50} m {i % 500 + 51} {i // 500 + 50} l S\n' for i in range(60000)).encode('latin1')
PDF = make_pdf([(page1, '<< >>'), (page2, '<< >>'), (page3, '<< >>')])
PDF_PATH = os.path.join(OUT, 'two-page.pdf')
with open(PDF_PATH, 'wb') as f:
    f.write(PDF)


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def guess_type(self, path):
        if str(path).endswith('.mjs'):
            return 'text/javascript'
        return super().guess_type(path)


srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}/dist/index.html'


def text(page, id_):
    return page.locator('#' + id_).inner_text().strip()


def canvas_point(page, wx, wy):
    sx, sy = page.evaluate(f'perimeterTool.toScreen({wx}, {wy})')
    box = page.locator('#view').bounding_box()
    return box['x'] + sx, box['y'] + sy


with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', headless=True)

    # ---------------- desktop ----------------
    ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=f'http://127.0.0.1:{PORT}')
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.goto(URL)

    page.set_input_files('#fileInput', os.path.join(FIX, 'square-arc.dxf'))
    page.wait_for_function('perimeterTool.state.doc && perimeterTool.state.doc.entities.length === 5')
    check('detected units in', text(page, 'detectedUnits') == 'in', text(page, 'detectedUnits'))
    check('imported size', text(page, 'sizeIn') == '10.000 x 15.000 in', text(page, 'sizeIn'))

    page.click('#btnAll')
    expect = 40 + 5 * math.pi
    check('select all total 55.708 in', text(page, 'totIn') == f'{expect:.3f}', text(page, 'totIn'))
    check('feet 4 decimals', text(page, 'totFt') == f'{expect / 12:.4f}', text(page, 'totFt'))
    check('mm 3 decimals', text(page, 'totMm') == f'{expect * 25.4:.3f}', text(page, 'totMm'))
    check('count 5', text(page, 'totCount') == '5')

    page.click('#btnCopy')
    page.wait_for_timeout(200)
    clip = page.evaluate('navigator.clipboard.readText()')
    check('copy total copies inches', clip == f'{expect:.3f}', clip)

    # click selects one entity: bottom edge (0,0)-(10,0)
    x, y = canvas_point(page, 5, 0)
    page.mouse.click(x, y + 4)  # within 6 px tolerance
    check('click selects one', text(page, 'totCount') == '1' and text(page, 'totIn') == '10.000',
          text(page, 'totCount') + ' ' + text(page, 'totIn'))
    # shift-click adds the right edge
    x2, y2 = canvas_point(page, 10, 5)
    page.keyboard.down('Shift'); page.mouse.click(x2, y2); page.keyboard.up('Shift')
    check('shift-click adds', text(page, 'totCount') == '2' and text(page, 'totIn') == '20.000', text(page, 'totIn'))
    page.keyboard.down('Shift'); page.mouse.click(x2, y2); page.keyboard.up('Shift')
    check('shift-click toggles off', text(page, 'totCount') == '1')
    # click empty space clears
    cx, cy = canvas_point(page, 5, 5)
    page.mouse.click(cx, cy)
    check('click empty clears', text(page, 'totCount') == '0')

    # select connected from one line pulls in the whole closed chain
    page.mouse.click(x, y)
    page.click('#btnConnected')
    check('select connected gets all 5', text(page, 'totCount') == '5', text(page, 'totCount'))

    # box select (Alt-drag) around the whole drawing
    page.click('#btnClear')
    vb = page.locator('#view').bounding_box()
    page.mouse.move(vb['x'] + vb['width'] / 2, vb['y'] + vb['height'] / 2)
    page.mouse.wheel(0, 500)  # zoom out so the box corners stay on screen
    page.wait_for_timeout(100)
    ax, ay = canvas_point(page, -2, 17)
    bx, by = canvas_point(page, 12, -2)
    page.keyboard.down('Alt')
    page.mouse.move(ax, ay); page.mouse.down(); page.mouse.move(bx, by, steps=5); page.mouse.up()
    page.keyboard.up('Alt')
    check('alt box selects all', text(page, 'totCount') == '5', text(page, 'totCount'))
    # Box mode, box around the bottom edge only
    page.click('#btnBox')
    page.click('#btnClear')
    ax, ay = canvas_point(page, -1, 1)
    bx, by = canvas_point(page, 11, -1)
    page.mouse.move(ax, ay); page.mouse.down(); page.mouse.move(bx, by, steps=5); page.mouse.up()
    check('box mode selects fully-inside only', text(page, 'totCount') == '1', text(page, 'totCount'))
    page.click('#btnBox')

    # invert
    page.click('#btnInvert')
    check('invert', text(page, 'totCount') == '4')

    # pan and zoom
    s0 = page.evaluate('perimeterTool.state.view.s')
    page.mouse.move(640, 400); page.mouse.wheel(0, -300)
    page.wait_for_timeout(100)
    s1 = page.evaluate('perimeterTool.state.view.s')
    check('wheel zooms in', s1 > s0, f'{s0} -> {s1}')
    tx0 = page.evaluate('perimeterTool.state.view.tx')
    page.mouse.move(300, 300); page.mouse.down(); page.mouse.move(360, 300, steps=4); page.mouse.up()
    tx1 = page.evaluate('perimeterTool.state.view.tx')
    check('drag pans', abs((tx1 - tx0) - 60) < 1, f'{tx1 - tx0}')
    check('pan did not change selection', text(page, 'totCount') == '4')
    page.click('#btnFit')

    # set from selected line: bottom edge (10 in drawing) is really 5 ft -> factor 6
    page.click('#btnClear')
    x, y = canvas_point(page, 5, 0)
    page.mouse.click(x, y)
    check('set-from-line enabled with one selected', page.is_enabled('#btnSetFromLine'))
    page.fill('#realLength', '5')
    page.select_option('#realUnit', 'ft')
    page.click('#btnSetFromLine')
    check('factor 6', page.input_value('#factorInput') == '6', page.input_value('#factorInput'))
    check('selected line now 60 in', text(page, 'totIn') == '60.000', text(page, 'totIn'))
    page.click('#btnClear')
    page.click('#btnAll')
    check('rescaled select-all uses new scale', text(page, 'totIn') == f'{expect * 6:.3f}', text(page, 'totIn'))
    check('size rescaled', text(page, 'sizeIn') == '60.000 x 90.000 in', text(page, 'sizeIn'))
    # unit change after calibration keeps the calibrated total (factor adjusted)
    page.select_option('#unitSelect', 'mm')
    check('calibrate then change unit keeps total', text(page, 'totIn') == f'{expect * 6:.3f}', text(page, 'totIn'))
    check('factor adjusted to 152.4', page.input_value('#factorInput') == '152.4', page.input_value('#factorInput'))
    check('factor adjusted status', text(page, 'scaleStatus') == 'Scale kept from calibration, factor adjusted to 152.4.',
          text(page, 'scaleStatus'))
    page.select_option('#unitSelect', 'in')
    check('unit back to in keeps total and factor 6', text(page, 'totIn') == f'{expect * 6:.3f}'
          and page.input_value('#factorInput') == '6', text(page, 'totIn'))
    # uncalibrated (factor 1): unit override applies as-is
    page.click('#btnResetScale')
    page.select_option('#unitSelect', 'mm')
    check('uncalibrated unit override mm', text(page, 'totIn') == f'{expect / 25.4:.3f}'
          and page.input_value('#factorInput') == '1', text(page, 'totIn'))
    page.select_option('#unitSelect', 'in')
    page.fill('#factorInput', '2'); page.press('#factorInput', 'Enter')
    check('manual factor 2', text(page, 'totIn') == f'{expect * 2:.3f}', text(page, 'totIn'))
    # a typed factor is not a calibration: unit change keeps it, total follows the unit
    page.select_option('#unitSelect', 'mm')
    check('manual factor kept on unit change', page.input_value('#factorInput') == '2'
          and text(page, 'totIn') == f'{expect * 2 / 25.4:.3f}', page.input_value('#factorInput') + ' ' + text(page, 'totIn'))
    page.select_option('#unitSelect', 'in')
    page.click('#btnResetScale')
    check('reset factor', text(page, 'totIn') == f'{expect:.3f}', text(page, 'totIn'))
    # calibration that comes out at exactly 1 is still kept on unit change
    page.click('#btnClear')
    x, y = canvas_point(page, 5, 0)
    page.mouse.click(x, y)
    page.fill('#realLength', '10')
    page.select_option('#realUnit', 'in')
    page.click('#btnSetFromLine')
    check('calibrated factor exactly 1', page.input_value('#factorInput') == '1'
          and page.evaluate('perimeterTool.state.calibrated') is True, page.input_value('#factorInput'))
    page.click('#btnAll')
    page.select_option('#unitSelect', 'mm')
    check('calibrated factor 1 kept on unit change', text(page, 'totIn') == f'{expect:.3f}'
          and page.input_value('#factorInput') == '25.4', page.input_value('#factorInput') + ' ' + text(page, 'totIn'))
    page.select_option('#unitSelect', 'in')
    check('calibrated factor 1 back to in', page.input_value('#factorInput') == '1', page.input_value('#factorInput'))
    page.screenshot(path=os.path.join(OUT, 'desktop-dxf.png'))

    # annotations: dimensions and text are shown but never measured or selected
    page.set_input_files('#fileInput', os.path.join(FIX, 'annotated.dxf'))
    page.wait_for_function('perimeterTool.state.doc && perimeterTool.state.doc.entities.length === 4')
    n_ann = page.evaluate('perimeterTool.state.doc.annotations.length')
    check('annotations imported', n_ann == 13, str(n_ann))
    check('annotations: size from geometry only', text(page, 'sizeIn') == '10.000 x 10.000 in', text(page, 'sizeIn'))
    check('annotations: no skipped warnings', text(page, 'messages') == '', text(page, 'messages'))
    page.click('#btnAll')
    check('annotations: select all total unchanged', text(page, 'totIn') == '40.000' and text(page, 'totCount') == '4',
          text(page, 'totCount') + ' ' + text(page, 'totIn'))
    check('annotations toggle exists, on by default', page.locator('#annToggle').count() == 1 and page.is_checked('#annToggle'))
    check('annotations toggle label', 'Annotations (13)' in text(page, 'annLabel'), text(page, 'annLabel'))
    page.click('#btnClear')
    rows = page.locator('#layers li')
    names = [rows.nth(i).locator('.name').inner_text() for i in range(rows.count())]
    check('layer rows: geometry then annotation-only', names == ['CUT (4)', 'NOTES (1 annotation)', 'DIM (12 annotations)'], str(names))
    check('annotation-only rows have a checkbox and no Select', all(
        rows.nth(i).locator('input[type=checkbox]').count() == 1 and rows.nth(i).locator('button').count() == 0 for i in (1, 2))
        and rows.nth(0).locator('button').count() == 1)
    # Fit frames geometry plus visible annotations: the far corners are on screen
    vb = page.locator('#view').bounding_box()
    fx0, fy0 = page.evaluate('perimeterTool.toScreen(0, -1.7)')
    fx1, fy1 = page.evaluate('perimeterTool.toScreen(11.7, 10.85)')
    check('fit frames annotations', 0 <= fx0 and fx1 <= vb['width'] and 0 <= fy1 and fy0 <= vb['height'],
          f'{fx0:.0f},{fy0:.0f} {fx1:.0f},{fy1:.0f} in {vb["width"]:.0f}x{vb["height"]:.0f}')
    s_on = page.evaluate('perimeterTool.state.view.s')

    def ink(wx0, wy0, wx1, wy1):
        """Non-white canvas pixels inside a world-space box."""
        return page.evaluate(f"""(async () => {{
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const c = document.getElementById('view'), k = c.width / c.clientWidth;
            const [ax, ay] = perimeterTool.toScreen({wx0}, {wy1}), [bx, by] = perimeterTool.toScreen({wx1}, {wy0});
            const d = c.getContext('2d').getImageData(Math.round(ax * k), Math.round(ay * k),
              Math.max(1, Math.round((bx - ax) * k)), Math.max(1, Math.round((by - ay) * k))).data;
            let n = 0;
            for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] + d[i + 1] + d[i + 2] < 720) n++;
            return n; }})()""")
    below = (1, -1.9, 9, -0.6)   # dimension line, arrows and the "10" under the square
    beside = (10.6, 1, 11.9, 9)  # vertical dimension right of the square
    on_below, on_beside = ink(*below), ink(*beside)
    check('annotations drawn below and beside the square', on_below > 50 and on_beside > 50, f'{on_below} {on_beside}')
    # a click on the dimension text selects nothing
    tx, ty = canvas_point(page, 5, -1.15)
    page.mouse.click(tx, ty)
    check('annotations are not selectable', text(page, 'totCount') == '0', text(page, 'totCount'))
    page.screenshot(path=os.path.join(OUT, 'annotations.png'))
    # per-layer: hiding DIM hides the dimensions but keeps the NOTES text
    note = (0, 10.4, 8, 10.9)
    on_note = ink(*note)
    rows.nth(2).locator('input[type=checkbox]').uncheck()
    check('hiding DIM layer hides dimensions only', ink(*below) == 0 and ink(*beside) == 0 and ink(*note) == on_note > 50,
          f'{ink(*below)} {ink(*beside)} {ink(*note)}')
    rows.nth(2).locator('input[type=checkbox]').check()
    check('showing DIM layer again', ink(*below) == on_below, str(ink(*below)))
    page.uncheck('#annToggle')
    off_below, off_beside = ink(*below), ink(*beside)
    check('annotations toggle hides them', off_below == 0 and off_beside == 0, f'{off_below} {off_beside}')
    page.click('#btnAll')
    check('annotations hidden: total unchanged', text(page, 'totIn') == '40.000', text(page, 'totIn'))
    page.screenshot(path=os.path.join(OUT, 'annotations-off.png'))
    page.click('#btnFit')
    s_off = page.evaluate('perimeterTool.state.view.s')
    gx0, gy0 = page.evaluate('perimeterTool.toScreen(0, 0)')
    gx1, gy1 = page.evaluate('perimeterTool.toScreen(10, 10)')
    # geometry fills the view to the 24 px fit padding on its tighter axis
    margin = min(gx0, vb['width'] - gx1, gy1, vb['height'] - gy0)
    check('fit with annotations off frames geometry only', s_off > s_on * 1.1 and abs(margin - 24) < 1,
          f'scale {s_on:.2f} -> {s_off:.2f}, margin {margin:.1f}')
    check('size and total still geometry only', text(page, 'sizeIn') == '10.000 x 10.000 in' and text(page, 'totIn') == '40.000')
    page.check('#annToggle')
    page.click('#btnFit')
    check('fit with annotations back on', abs(page.evaluate('perimeterTool.state.view.s') - s_on) < 1e-9)
    check('annotations toggle shows them again', ink(*below) == on_below, str(ink(*below)))
    page.click('#btnClear')

    # performance: several thousand entities
    big = os.path.join(OUT, 'big.dxf')
    parts = ['0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n']
    n = 0
    for i in range(60):
        for j in range(60):
            x, y = i * 10, j * 10
            parts.append(f'0\nLINE\n8\nL{i % 4}\n10\n{x}\n20\n{y}\n11\n{x + 8}\n21\n{y}\n')
            parts.append(f'0\nARC\n8\nL{i % 4}\n10\n{x + 4}\n20\n{y}\n40\n4\n50\n0\n51\n180\n')
            n += 2
    parts.append('0\nENDSEC\n0\nEOF\n')
    with open(big, 'w') as f:
        f.write(''.join(parts))
    t0 = page.evaluate('performance.now()')
    page.set_input_files('#fileInput', big)
    page.wait_for_function(f'perimeterTool.state.doc && perimeterTool.state.doc.entities.length === {n}', timeout=30000)
    t_load = page.evaluate('performance.now()') - t0
    check('new file clears calibration', page.evaluate('perimeterTool.state.calibrated') is False
          and page.input_value('#factorInput') == '1')
    t_all = page.evaluate("""(async () => { const t = performance.now(); document.getElementById('btnAll').click();
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return performance.now() - t; })()""")
    expect_big = 3600 * (8 + 4 * math.pi)
    check(f'big file ({n} entities) select all total', abs(float(text(page, 'totIn')) - expect_big) < 0.01, text(page, 'totIn'))
    t_frames = page.evaluate("""(async () => { const S = perimeterTool.state; const t = performance.now();
        for (let i = 0; i < 20; i++) { S.view.tx += 3; document.getElementById('btnFit'); 
          await new Promise(r => requestAnimationFrame(r)); window.dispatchEvent(new Event('x')); }
        return (performance.now() - t) / 20; })()""")
    page.click('#btnClear')
    x, y = canvas_point(page, 304, 300)
    t_click = page.evaluate(f"""(() => {{ const c = document.getElementById('view'); const r = c.getBoundingClientRect();
        const t = performance.now();
        for (const type of ['pointerdown', 'pointerup']) c.dispatchEvent(new PointerEvent(type, {{ pointerId: 9, pointerType: 'mouse',
          clientX: {x}, clientY: {y}, bubbles: true }}));
        return performance.now() - t; }})()""")
    check('big file click hit test selects one line', text(page, 'totCount') == '1' and text(page, 'totIn') == '8.000', text(page, 'totIn'))
    check('big file responsive (load < 3 s, select all < 300 ms, click < 50 ms)',
          t_load < 3000 and t_all < 300 and t_click < 50,
          f'load {t_load:.0f} ms, select all {t_all:.0f} ms, click {t_click:.1f} ms, frame {t_frames:.1f} ms')
    page.locator('#layers input[type=checkbox]').first.uncheck()
    page.click('#btnAll')
    check('hidden layer excluded from select all', text(page, 'totCount') == str(n * 3 // 4), text(page, 'totCount'))
    page.screenshot(path=os.path.join(OUT, 'desktop-big.png'))

    # unknown units DXF
    nounits = os.path.join(OUT, 'nounits.dxf')
    with open(os.path.join(FIX, 'square-arc.dxf')) as f:
        src = f.read()
    with open(nounits, 'w') as f:
        f.write(src.replace('$INSUNITS\n70\n1\n', '$INSUNITS\n70\n0\n'))
    page.set_input_files('#fileInput', nounits)
    page.wait_for_function("document.getElementById('unitNote').textContent.length > 0")
    check('unknown units note', text(page, 'unitNote') == 'units unknown, assumed inches', text(page, 'unitNote'))
    check('unknown units dropdown in', page.input_value('#unitSelect') == 'in')

    # skipped-entity warnings: paper space, polyface mesh, handle-less weighted spline
    warn = os.path.join(OUT, 'warnings.dxf')
    g = lambda *kv: ''.join(f'{c}\n{v}\n' for c, v in zip(kv[::2], kv[1::2]))
    w = 0.7071067811865476
    with open(warn, 'w') as f:
        f.write(g(0, 'SECTION', 2, 'ENTITIES')
                + g(0, 'LINE', 8, '0', 10, 0, 20, 0, 11, 4, 21, 0)
                + g(0, 'LINE', 8, '0', 67, 1, 10, 0, 20, 0, 11, 9, 21, 0)
                + g(0, 'POLYLINE', 8, '0', 66, 1, 10, 0, 20, 0, 70, 64)
                + g(0, 'VERTEX', 8, '0', 10, 0, 20, 0, 70, 192) + g(0, 'VERTEX', 8, '0', 10, 1, 20, 0, 70, 192)
                + g(0, 'SEQEND', 8, '0')
                + g(0, 'SPLINE', 8, '0', 70, 12, 71, 2, 72, 6, 73, 3, 40, 0, 40, 0, 40, 0, 40, 1, 40, 1, 40, 1,
                    10, 1, 20, 0, 41, 1, 10, 1, 20, 1, 41, w, 10, 0, 20, 1, 41, 1)
                + g(0, 'POINT', 8, '0', 10, 0, 20, 0)
                + g(0, 'ENDSEC', 0, 'EOF'))
    page.set_input_files('#fileInput', warn)
    page.wait_for_function('perimeterTool.state.doc && perimeterTool.state.doc.entities.length === 1')
    msg = text(page, 'messages')
    check('warning: unsupported list', 'Skipped unsupported entities: POINT (1).' in msg, msg)
    check('warning: paper space', 'Skipped 1 paper space entity. Only model space geometry is measured.' in msg, msg)
    check('warning: mesh polyline', 'Skipped 1 polyface or mesh polyline' in msg, msg)
    check('warning: spline weights', 'Skipped 1 spline whose weights could not be read' in msg, msg)
    check('warning: no raw keys or em dashes', '_' not in msg and '\u2014' not in msg, msg)
    page.click('#btnAll')
    check('warnings file total only the model space line', text(page, 'totIn') == '4.000', text(page, 'totIn'))

    # DWG rejected
    page.set_input_files('#fileInput', files=[{'name': 'part.dwg', 'mimeType': 'application/octet-stream', 'buffer': b'AC1032'}])
    page.wait_for_timeout(100)
    msg = text(page, 'messages')
    check('dwg message', 'DWG files are not supported' in msg and 'DXF' in msg, msg)

    # PDF (pdf.js loaded lazily from the local base)
    loaded_before = page.evaluate("[...performance.getEntriesByType('resource')].some(r => r.name.includes('pdf.min.mjs'))")
    check('pdf.js not loaded before a PDF is opened', not loaded_before)
    page.set_input_files('#fileInput', PDF_PATH)
    page.wait_for_function("perimeterTool.state.doc && perimeterTool.state.doc.kind === 'pdf'", timeout=15000)
    check('pdf units pt', page.input_value('#unitSelect') == 'pt')
    check('page picker shown', page.is_visible('#pageSelect'))
    page.click('#btnAll')
    circ_in = 2 * math.pi * 36 / 72
    got = float(text(page, 'totIn'))
    check('pdf total rect 6 in + circle', abs(got - (6 + circ_in)) < 0.01, f'{got} vs {6 + circ_in:.3f}')
    page.screenshot(path=os.path.join(OUT, 'desktop-pdf.png'))
    page.select_option('#pageSelect', '2')
    page.wait_for_function("perimeterTool.state.pdfPage === 2", timeout=15000)
    msg = text(page, 'messages')
    check('image-only page: No vector lines found + image', 'No vector lines found' in msg and 'image' in msg, msg)
    page.screenshot(path=os.path.join(OUT, 'desktop-pdf-page2.png'))
    # page-change race: ask for page 3 (slow, 60000 strokes) then page 2 in the same
    # tick; the last request must win even though page 3 finishes later
    page.evaluate("""(() => { const s = document.getElementById('pageSelect');
        s.value = '3'; s.dispatchEvent(new Event('change'));
        s.value = '2'; s.dispatchEvent(new Event('change')); })()""")
    page.wait_for_timeout(5000)
    check('page race: last requested page wins', page.evaluate('perimeterTool.state.pdfPage') == 2
          and page.input_value('#pageSelect') == '2' and 'No vector lines found' in text(page, 'messages'),
          f"page {page.evaluate('perimeterTool.state.pdfPage')}, select {page.input_value('#pageSelect')}")

    # UI copy has no em dashes
    body = page.evaluate('document.body.innerText')
    check('no em dash in UI', '\u2014' not in body)
    check('no page errors', not errors, '; '.join(errors))
    ctx.close()

    # ---------------- mobile ----------------
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=3,
                              is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(URL)
    page.set_input_files('#fileInput', os.path.join(FIX, 'square-arc.dxf'))
    page.wait_for_function('perimeterTool.state.doc && perimeterTool.state.doc.entities.length === 5')
    x, y = canvas_point(page, 5, 0)
    page.touchscreen.tap(x, y - 9)  # within 12 px touch tolerance, outside 6 px
    check('touch tap selects with 12px tolerance', text(page, 'totCount') == '1', text(page, 'totCount'))
    page.click('#btnMulti')
    x2, y2 = canvas_point(page, 10, 5)
    page.touchscreen.tap(x2, y2)
    check('multi mode tap adds', text(page, 'totCount') == '2', text(page, 'totCount'))
    page.click('#btnMulti')
    panel = page.locator('#panel').bounding_box()
    check('bottom sheet layout', panel['y'] > 400 and panel['width'] >= 389, str(panel))
    page.screenshot(path=os.path.join(OUT, 'mobile-dxf.png'))
    # two-finger pinch (CDP touch events) zooms in around the pinch point
    s0 = page.evaluate('perimeterTool.state.view.s')
    cdp = ctx.new_cdp_session(page)
    vb = page.locator('#view').bounding_box()
    mx, my = vb['x'] + vb['width'] / 2, vb['y'] + vb['height'] / 2
    w0 = page.evaluate(f'(() => {{ const v = perimeterTool.state.view; return [({mx - vb["x"]} - v.tx) / v.s, -({my - vb["y"]} - v.ty) / v.s]; }})()')
    def touch(kind, d):
        pts = [] if kind == 'touchEnd' else [{'x': mx - d, 'y': my, 'id': 1}, {'x': mx + d, 'y': my, 'id': 2}]
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': pts})
    touch('touchStart', 40)
    for d in range(45, 125, 5):
        touch('touchMove', d)
    touch('touchEnd', 0)
    page.wait_for_timeout(100)
    s1 = page.evaluate('perimeterTool.state.view.s')
    check('pinch zooms in about 3x', 2.5 < s1 / s0 < 3.5, f'{s1 / s0:.2f}')
    w1 = page.evaluate(f'(() => {{ const v = perimeterTool.state.view; return [({mx - vb["x"]} - v.tx) / v.s, -({my - vb["y"]} - v.ty) / v.s]; }})()')
    check('pinch keeps the pinch point fixed', abs(w1[0] - w0[0]) < 0.05 and abs(w1[1] - w0[1]) < 0.05, f'{w0} {w1}')
    check('pinch does not change selection', text(page, 'totCount') == '2')
    page.click('#btnFit')
    check('mobile no page errors', not errors, '; '.join(errors))
    ctx.close()
    browser.close()

srv.shutdown()
print(f'\n{"ALL PASSED" if not failures else str(len(failures)) + " FAILED: " + ", ".join(failures)}')
sys.exit(1 if failures else 0)
