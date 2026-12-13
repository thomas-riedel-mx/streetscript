// Loads the bundled font for Node (tests and demo renders).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFontSet, FontFile, FontSet } from '../src/core/text';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '@fontsource', 'barlow-condensed');

export function loadFonts(): FontSet {
  const files: FontFile[] = [];
  let css = '';
  for (const weight of [500, 600]) {
    for (const subset of ['latin', 'latin-ext']) {
      const base = `barlow-condensed-${subset}-${weight}-normal`;
      const woff = readFileSync(join(root, 'files', base + '.woff'));
      files.push({ weight, data: woff.buffer.slice(woff.byteOffset, woff.byteOffset + woff.byteLength) as ArrayBuffer });
    }
    const sheet = readFileSync(join(root, `${weight}.css`), 'utf8');
    for (const block of sheet.split('@font-face').slice(1)) {
      const m = /url\(\.\/files\/([^)]+\.woff2)\)/.exec(block);
      const range = /unicode-range:\s*([^;]+);/.exec(block);
      if (!m || !/latin/.test(m[1])) continue;
      const b64 = readFileSync(join(root, 'files', m[1])).toString('base64');
      css += `@font-face{font-family:'Barlow Condensed';font-style:normal;font-weight:${weight};src:url(data:font/woff2;base64,${b64}) format('woff2');unicode-range:${range ? range[1] : 'U+0-10FFFF'}}`;
    }
  }
  return buildFontSet('Barlow Condensed', files, css);
}
