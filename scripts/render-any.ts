// Renders any Overpass-style JSON file: tsx scripts/render-any.ts <json> <lon> <lat> <widthM> <title> [sea] [theme] [out]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { bboxAround } from '../src/core/geom';
import { parseOverpass } from '../src/core/overpass';
import { mapAspect, renderPoster, THEMES } from '../src/core/render';
import { loadFonts } from './node-fonts';

const [file, lon, lat, widthM, title, sea = '', themeId = 'paper', out = 'any'] = process.argv.slice(2);
const data = parseOverpass(JSON.parse(readFileSync(file, 'utf8')));
const theme = THEMES.find((t) => t.id === themeId) ?? THEMES[0];
const { svg, stats } = renderPoster(data, {
  bbox: bboxAround(Number(lon), Number(lat), Number(widthM), mapAspect()),
  title,
  subtitle: `${Number(lat).toFixed(4)}° N · ${Number(lon).toFixed(4)}° E`,
  seaLabel: sea,
  theme,
  fonts: loadFonts(),
});
mkdirSync('out', { recursive: true });
writeFileSync(`out/${out}.html`, `<!doctype html><meta charset="utf-8"><style>html,body{margin:0}svg{display:block}</style>${svg}`);
console.log(out, Math.round(svg.length / 1024) + ' KB', JSON.stringify(stats));
