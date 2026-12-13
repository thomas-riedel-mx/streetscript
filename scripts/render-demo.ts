// Renders the bundled demo city to out/demo-<theme>.svg (and .html for a screenshot).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { bboxAround } from '../src/core/geom';
import { parseOverpass } from '../src/core/overpass';
import { mapAspect, renderPoster, THEMES } from '../src/core/render';
import { loadFonts } from './node-fonts';

const fonts = loadFonts();
const data = parseOverpass(JSON.parse(readFileSync('public/demo/monaco.json', 'utf8')));
const widthM = Number(process.argv[2] ?? 2900);
const bbox = bboxAround(7.4245, 43.7385, widthM, mapAspect());
mkdirSync('out', { recursive: true });
for (const theme of THEMES) {
  const t0 = Date.now();
  const { svg, stats } = renderPoster(data, {
    bbox,
    title: 'Monaco',
    subtitle: '43.7385° N · 7.4245° E',
    seaLabel: 'Mer Méditerranée',
    theme,
    fonts,
  });
  writeFileSync(`out/demo-${theme.id}.svg`, svg);
  writeFileSync(`out/demo-${theme.id}.html`, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#888}svg{display:block}</style>${svg}`);
  console.log(theme.id, Date.now() - t0, 'ms', Math.round(svg.length / 1024), 'KB', JSON.stringify(stats));
}
