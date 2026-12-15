// Bundle src/app.js (with dxf-parser) into a single self-contained dist/index.html.
// Usage: node build.mjs [--pdfjs-base <url>]
import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';

const DEFAULT_PDFJS_BASE = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build';
const i = process.argv.indexOf('--pdfjs-base');
const pdfjsBase = (i > 0 && process.argv[i + 1] ? process.argv[i + 1] : DEFAULT_PDFJS_BASE).replace(/\/+$/, '');

const result = await build({
  entryPoints: ['src/app.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  write: false,
  legalComments: 'inline',
  define: { __PDFJS_BASE__: JSON.stringify(pdfjsBase) },
  logLevel: 'warning',
});
// Keep the inline script from closing early.
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = (await readFile('src/index.html', 'utf8'))
  .replace('<!--APP_SCRIPT-->', () => `<script type="module">\n${js}</script>`);
await mkdir('dist', { recursive: true });
await writeFile('dist/index.html', html);
console.log(`dist/index.html written (${(html.length / 1024).toFixed(1)} KiB), pdf.js base ${pdfjsBase}`);
