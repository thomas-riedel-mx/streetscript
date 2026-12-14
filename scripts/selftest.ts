// Checks the drawing core against the bundled demo city. Run with: npm test
import { readFileSync } from 'node:fs';
import { bboxAround, clipPolyline, readableParts, roundedPath, seaPolygons, signedArea, stitchLines, P } from '../src/core/geom';
import { MapData, displayName, overpassQuery, parseOverpass } from '../src/core/overpass';
import { mapAspect, mapRect, renderPoster, THEMES } from '../src/core/render';
import { loadFonts } from './node-fonts';

let failed = 0;
const check = (name: string, ok: boolean, info = '') => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  (' + info + ')' : ''));
  if (!ok) failed++;
};

const fonts = loadFonts();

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
  check(`[${theme.id}] every text run has a positive length`, lengths.length === stats.streetRuns + stats.dottedRuns + [...svg.matchAll(/id="w/g)].length && lengths.every((l) => l > 0));
  check(`[${theme.id}] sights are labelled and unnamed streets are dotted`, stats.landmarks > 0 && stats.dottedRuns > 0, `${stats.landmarks} sights, ${stats.dottedRuns} dotted`);
  const ids = [...svg.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  check(`[${theme.id}] element ids are unique`, new Set(ids).size === ids.length);
  const refs = [...svg.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  check(`[${theme.id}] every reference points to an existing path`, refs.every((r) => ids.includes(r)));
}

// --- names must not run on top of each other -----------------------------------------------------
{
  const centre: [number, number] = [10, 50];
  const bbox = bboxAround(centre[0], centre[1], 1000, mapAspect());
  const street = (name: string, dLat: number) => ({ name, cls: 'residential', rank: 5, tunnel: false, pts: [[9.995, 50 + dLat], [10.005, 50 + dLat]] as P[] });
  const base: MapData = { landmarks: [], roads: [], waterLines: [], areas: [], coast: [], rails: [], places: [] };
  const opts = { bbox, title: 'T', theme: THEMES[0], fonts };
  const close = renderPoster({ ...base, roads: [street('Alpha Street', 0), street('Beta Street', 0.00002)] }, opts).stats;
  check('two streets 2 m apart: only one name is written', close.streetNames === 1 && close.crowded === 1, JSON.stringify([close.streetNames, close.crowded]));
  const apart = renderPoster({ ...base, roads: [street('Alpha Street', 0), street('Beta Street', 0.0006)] }, opts).stats;
  check('two streets 67 m apart: both names are written', apart.streetNames === 2 && apart.crowded === 0);
  const crossing = renderPoster(
    { ...base, roads: [street('Alpha Street', 0), { name: 'Gamma Street', cls: 'residential', rank: 5, tunnel: false, pts: [[10, 49.997], [10, 50.003]] }] },
    opts,
  ).stats;
  check('two streets that cross: both names are written', crossing.streetNames === 2);
  const lone = renderPoster({ ...base, roads: [{ name: '', cls: 'residential', rank: 5, tunnel: false, pts: [[9.995, 50], [10.005, 50]] }] }, opts).stats;
  check('a street without a name becomes a row of dots', lone.dottedRuns === 1 && lone.streetNames === 0);
}

// --- reading the map service's answer ------------------------------------------------------------
{
  const parsed = parseOverpass({
    elements: [
      { type: 'way', id: 1, tags: { highway: 'residential', name: 'A' }, geometry: [{ lat: 1, lon: 1 }, { lat: 1, lon: 2 }] },
      { type: 'way', id: 2, center: { lat: 1, lon: 1.5 }, tags: { name: 'Old Castle', historic: 'castle' } },
      { type: 'node', id: 3, lat: 1, lon: 1.2, tags: { name: 'Station', railway: 'station' } },
      { type: 'node', id: 4, lat: 1, lon: 1.3, tags: { name: 'Oldtown', place: 'suburb' } },
      { type: 'node', id: 5, lat: 1, lon: 1.4, tags: { name: 'Some Shop', shop: 'bakery' } },
    ] as never,
  });
  check('answer is sorted into streets, sights and districts', parsed.roads.length === 1 && parsed.landmarks.length === 2 && parsed.places.length === 1);
  const q5 = overpassQuery([1, 2, 3, 4], 5);
  const q1 = overpassQuery([1, 2, 3, 4], 1);
  check('query: box is south,west,north,east', q5.includes('[bbox:2.00000,1.00000,4.00000,3.00000]'));
  check('query: footpaths are only asked for when they will be drawn', !q5.includes('footway') && q1.includes('footway'));
}

// names in other scripts
check('a Latin name is kept as it is, accents included', displayName({ name: 'Rue Grimaldi', 'name:en': 'Grimaldi Street' }) === 'Rue Grimaldi' && displayName({ name: 'Calle de Alcalá' }) === 'Calle de Alcalá' && displayName({ name: 'Đường Lê Lợi' }) === 'Đường Lê Lợi');
check('a Japanese name is replaced by its English version', displayName({ name: '四条通', 'name:en': 'Shijo-dori', 'name:ja-Latn': 'Shijō-dōri' }) === 'Shijo-dori');
check('without an English version the international name is used', displayName({ name: 'Тверская улица', int_name: 'Tverskaya Street' }) === 'Tverskaya Street');
check('without either a transliteration is used', displayName({ name: '四条通', 'name:ja-Latn': 'Shijō-dōri' }) === 'Shijō-dōri' && displayName({ name: '四条通', 'name:ja_rm': 'Shijō-dōri' }) === 'Shijō-dōri');
check('a version that is itself not Latin is skipped', displayName({ name: 'Οδός Ερμού', 'name:en': 'Ερμού', int_name: 'Ermou' }) === 'Ermou');
check('a name with no Latin version stays as it is', displayName({ name: '四条通', 'name:ko': '시조도리' }) === '四条通');
check('an empty or missing name stays empty', displayName({}) === '' && displayName({ name: '  ' }) === '');
{
  const p = parseOverpass({ elements: [{ type: 'way', id: 1, tags: { highway: 'primary', name: '四条通', 'name:en': 'Shijo-dori' }, geometry: [{ lat: 35, lon: 135.7 }, { lat: 35, lon: 135.71 }] }] } as never);
  check('the map layers carry the Latin version of a street name', p.roads.length === 1 && p.roads[0].name === 'Shijo-dori', p.roads.map((r) => r.name).join(','));
}

{
  const { hitFrom } = await import('../src/services');
  const kyoto = hitFrom({ display_name: '京都市, 京都府, 日本', name: '京都市', namedetails: { name: '京都市', 'name:en': 'Kyoto' }, lon: '135.7', lat: '35.0' });
  check('a place found under a name in another script gets a Latin poster title', kyoto.name === 'Kyoto' && kyoto.label.startsWith('Kyoto · 京都市'), kyoto.label);
  const lyon = hitFrom({ display_name: 'Lyon, Métropole de Lyon, France', name: 'Lyon', namedetails: null, lon: '4.8', lat: '45.7' });
  check('a place with a Latin name keeps name and label', lyon.name === 'Lyon' && lyon.label === 'Lyon, Métropole de Lyon, France');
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
