// Checks the drawing core against the bundled demo city. Run with: npm test
import { readFileSync } from 'node:fs';
import { bboxAround, clipPolyline, readableParts, roundedPath, seaPolygons, signedArea, stitchLines, P } from '../src/core/geom';
import { parseOverpass } from '../src/core/overpass';
import { mapAspect, mapRect, renderPoster, THEMES } from '../src/core/render';
import { loadFonts } from './node-fonts';

let failed = 0;
const check = (name: string, ok: boolean, info = '') => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  (' + info + ')' : ''));
  if (!ok) failed++;
};

// --- geometry ------------------------------------------------------------------------------------
const rect = { x0: 0, y0: 0, x1: 100, y1: 100 };
const crossing = clipPolyline([[-10, 50], [50, 50], [50, 150], [80, 150], [80, 20]], rect);
check('a line that leaves and re-enters the frame gives two pieces', crossing.length === 2, 'pieces ' + crossing.length);
check('clipped pieces stay inside the frame', crossing.flat().every((p) => p[0] >= 0 && p[0] <= 100 && p[1] >= 0 && p[1] <= 100));

// A coast running left to right across the middle: OpenStreetMap keeps the water on the right-hand
// side of the drawing direction, so the sea must be the lower half.
const sea = seaPolygons([[[-10, 50], [110, 50]]], rect);
check('sea lies on the right-hand side of the coastline', sea.length === 1 && Math.abs(Math.abs(signedArea(sea[0])) - 5000) < 1 && sea[0].some((p) => p[1] === 100));
const seaUp = seaPolygons([[[110, 50], [-10, 50]]], rect);
check('reversing the coastline flips the sea to the other half', seaUp.length === 1 && seaUp[0].some((p) => p[1] === 0) && !seaUp[0].some((p) => p[1] === 100));

const joined = stitchLines([[[0, 0], [1, 0]], [[1, 0], [2, 0]], [[5, 5], [6, 5]]], false);
check('touching lines are joined, others stay apart', joined.length === 2 && joined[0].length === 3);

const leftward: P[] = [[100, 0], [50, 0], [0, 0]];
const parts = readableParts(leftward);
check('a street drawn right-to-left is turned so its name reads left-to-right', parts.length === 1 && parts[0][0][0] === 0);
const up = readableParts([[0, 0], [0, 100]]);
check('a vertical street reads from bottom to top', up.length === 1 && up[0][0][1] === 100);
const corner = roundedPath([[0, 0], [100, 0], [100, 100]], 10);
check('rounded corner is shorter than the sharp one', corner.length < 200 && corner.length > 190, corner.length.toFixed(2));

// --- the demo poster -----------------------------------------------------------------------------
const fonts = loadFonts();
check('font metrics: wider text measures wider', fonts.measure('AVENUE', 500, 10) > fonts.measure('RUE', 500, 10));
check('font metrics: accented capitals are in the font', Math.abs(fonts.measure('É', 500, 10) - fonts.measure('E', 500, 10)) < 0.01);
const data = parseOverpass(JSON.parse(readFileSync('public/demo/monaco.json', 'utf8')));
check('demo data has streets, coast and districts', data.roads.length > 2000 && data.coast.length > 10 && data.places.length > 10);
for (const theme of THEMES) {
  const { svg, stats } = renderPoster(data, {
    bbox: bboxAround(7.4245, 43.7385, 2900, mapAspect()),
    title: 'Monaco',
    subtitle: 'test',
    seaLabel: 'Mer Méditerranée',
    theme,
    fonts,
  });
  check(`[${theme.id}] more than 150 street names drawn`, stats.streetNames > 150, String(stats.streetNames));
  check(`[${theme.id}] sea found`, stats.seaPolygons >= 1);
  check(`[${theme.id}] no broken numbers in the drawing`, !/NaN|Infinity|undefined/.test(svg));
  const lengths = [...svg.matchAll(/textLength="([\d.]+)"/g)].map((m) => Number(m[1]));
  check(`[${theme.id}] every text run has a positive length`, lengths.length === stats.streetRuns + [...svg.matchAll(/id="w/g)].length && lengths.every((l) => l > 0));
  const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  check(`[${theme.id}] element ids are unique`, new Set(ids).size === ids.length);
  const refs = [...svg.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  check(`[${theme.id}] every reference points to an existing path`, refs.every((r) => ids.includes(r)));
}
// sea share of the Monaco frame, measured on the polygons themselves
{
  const r = mapRect();
  const { makeProjection } = await import('../src/core/geom');
  const proj = makeProjection(bboxAround(7.4245, 43.7385, 2900, mapAspect()), r);
  const polys = seaPolygons(stitchLines(data.coast, false).map((c) => c.map(proj.f)), r);
  const share = polys.reduce((a, p) => a + Math.abs(signedArea(p)), 0) / ((r.x1 - r.x0) * (r.y1 - r.y0));
  check('sea covers a plausible share of the Monaco frame (30–50 %)', share > 0.3 && share < 0.5, (share * 100).toFixed(1) + ' %');
}
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
