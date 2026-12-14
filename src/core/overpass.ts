// Reads the JSON that the Overpass API returns for `out geom` and sorts it into map layers.
import { P, stitchLines } from './geom';

export interface Road {
  name: string;
  cls: string;
  rank: number;
  tunnel: boolean;
  pts: P[]; // lon, lat
}
export interface WaterLine {
  name: string;
  kind: string;
  pts: P[];
}
export type AreaKind = 'water' | 'green' | 'sand';
export interface Area {
  kind: AreaKind;
  name: string;
  rings: P[][]; // outer rings first; drawn with the even-odd rule
}
export interface Place {
  name: string;
  kind: string;
  ll: P;
}
export interface Landmark {
  name: string;
  /** 3 = sights and stations, 2 = squares and public buildings, 1 = the rest */
  score: number;
  ll: P;
}
export interface MapData {
  landmarks: Landmark[];
  roads: Road[];
  waterLines: WaterLine[];
  areas: Area[];
  coast: P[][];
  rails: P[][];
  places: Place[];
}

export const ROAD_RANK: Record<string, number> = {
  motorway: 9,
  trunk: 9,
  primary: 8,
  secondary: 7,
  tertiary: 6,
  unclassified: 5,
  residential: 5,
  living_street: 4,
  pedestrian: 4,
  service: 3,
  track: 2,
  cycleway: 2,
  footway: 1,
  path: 1,
  steps: 1,
  motorway_link: 7,
  trunk_link: 7,
  primary_link: 6,
  secondary_link: 5,
  tertiary_link: 4,
};

type Tags = Record<string, string>;
interface OsmGeom {
  lat: number;
  lon: number;
}
interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  tags?: Tags;
  center?: OsmGeom;
  geometry?: (OsmGeom | null)[];
  members?: { type: string; role?: string; geometry?: (OsmGeom | null)[] }[];
}

const toPts = (g?: (OsmGeom | null)[]): P[] => (g ?? []).filter((x): x is OsmGeom => !!x).map((x) => [x.lon, x.lat]);

function areaKind(t: Tags): AreaKind | null {
  if (t.natural === 'water' || t.waterway === 'riverbank' || t.landuse === 'reservoir' || t.landuse === 'basin') return 'water';
  if (t.natural === 'beach' || t.natural === 'sand') return 'sand';
  if (
    t.leisure === 'park' ||
    t.leisure === 'garden' ||
    t.leisure === 'golf_course' ||
    t.natural === 'wood' ||
    t.natural === 'scrub' ||
    t.landuse === 'forest' ||
    t.landuse === 'grass' ||
    t.landuse === 'meadow' ||
    t.landuse === 'cemetery' ||
    t.landuse === 'recreation_ground' ||
    t.landuse === 'village_green'
  )
    return 'green';
  return null;
}

function landmarkScore(t: Tags): number {
  if (t.tourism && /^(museum|attraction|viewpoint|zoo|theme_park|gallery)$/.test(t.tourism)) return 3;
  if (t.historic && /^(castle|monument|memorial|ruins|fort|palace|city_gate|church|monastery)$/.test(t.historic)) return 3;
  if (t.railway === 'station') return 3;
  if (t.place === 'square') return 2;
  if (t.amenity && /^(theatre|townhall|university|place_of_worship|library|marketplace)$/.test(t.amenity)) return 2;
  if (t.amenity === 'hospital' || t.leisure === 'stadium') return 1;
  return 0;
}

// The poster typeface has Latin letters only. A name in another script (Japanese, Greek, Cyrillic,
// Arabic …) would be drawn with a fallback font whose widths the layout cannot measure. OpenStreetMap
// often carries a Latin version of such a name, so that one is used when there is one.
const NOT_LATIN = /[^\u0000-\u024F\u1E00-\u1EFF\u2000-\u206F\u20A0-\u20BF]/;
const LATIN_KEYS = ['name:en', 'int_name'];

/** The name to write on the poster: the local name, or its Latin version when the local one is in another script. */
export function displayName(t: Tags): string {
  const name = (t.name ?? '').trim();
  if (!name || !NOT_LATIN.test(name)) return name;
  const usable = (v: string | undefined) => (v && v.trim() && !NOT_LATIN.test(v) ? v.trim() : '');
  for (const k of LATIN_KEYS) {
    const v = usable(t[k]);
    if (v) return v;
  }
  // transliterations: name:ja-Latn, name:sr-Latn, name:ja_rm, name:zh_pinyin, name:ko_rm …
  for (const k of Object.keys(t).sort()) {
    if (/^name:[a-z]{2,3}([-_]Latn|_rm|_pinyin)$/.test(k)) {
      const v = usable(t[k]);
      if (v) return v;
    }
  }
  return name;
}

const isClosed = (pts: P[]) => pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];

export function parseOverpass(json: { elements: OsmElement[] }): MapData {
  const data: MapData = { landmarks: [], roads: [], waterLines: [], areas: [], coast: [], rails: [], places: [] };
  for (const el of json.elements ?? []) {
    const t = el.tags ?? {};
    // named sights arrive as a point: a node, or a way/relation reduced to its centre
    const at = el.center ?? (el.type === 'node' && el.lon !== undefined && el.lat !== undefined ? { lon: el.lon, lat: el.lat } : null);
    if (at && t.name && !el.geometry && !el.members) {
      const score = landmarkScore(t);
      if (score) data.landmarks.push({ name: displayName(t), score, ll: [at.lon, at.lat] });
      if (el.type !== 'node') continue;
    }
    if (el.type === 'node') {
      if (t.place && t.name && el.lon !== undefined && el.lat !== undefined) {
        data.places.push({ name: displayName(t), kind: t.place, ll: [el.lon, el.lat] });
      }
      continue;
    }
    if (el.type === 'way') {
      const pts = toPts(el.geometry);
      if (pts.length < 2) continue;
      if (t.natural === 'coastline') {
        data.coast.push(pts);
        continue;
      }
      if (t.highway && ROAD_RANK[t.highway] !== undefined && t.area !== 'yes') {
        data.roads.push({
          name: displayName(t),
          cls: t.highway,
          rank: ROAD_RANK[t.highway],
          tunnel: t.tunnel === 'yes' || t.tunnel === 'building_passage',
          pts,
        });
        continue;
      }
      if (t.waterway === 'river' || t.waterway === 'stream' || t.waterway === 'canal') {
        if (t.tunnel !== 'yes' && t.tunnel !== 'culvert') data.waterLines.push({ name: displayName(t), kind: t.waterway, pts });
        continue;
      }
      if (t.railway === 'rail' && t.tunnel !== 'yes') {
        data.rails.push(pts);
        continue;
      }
      const kind = areaKind(t);
      if (kind && isClosed(pts)) data.areas.push({ kind, name: displayName(t), rings: [pts] });
      continue;
    }
    if (el.type === 'relation') {
      const kind = areaKind(t);
      if (!kind) continue;
      const outer: P[][] = [];
      const inner: P[][] = [];
      for (const m of el.members ?? []) {
        if (m.type !== 'way') continue;
        const pts = toPts(m.geometry);
        if (pts.length < 2) continue;
        (m.role === 'inner' ? inner : outer).push(pts);
      }
      const rings = [...stitchLines(outer, true), ...stitchLines(inner, true)].filter(isClosedLoose);
      if (rings.length) data.areas.push({ kind, name: displayName(t), rings });
    }
  }
  return data;
}

function isClosedLoose(pts: P[]): boolean {
  if (pts.length < 4) return false;
  const a = pts[0];
  const b = pts[pts.length - 1];
  return Math.abs(a[0] - b[0]) < 1e-7 && Math.abs(a[1] - b[1]) < 1e-7;
}

/**
 * The Overpass query for one bounding box. Only the street classes that will be drawn are asked for,
 * and ways are returned without their node lists: both keep the answer small and quick.
 */
export function overpassQuery(bbox: [number, number, number, number], minRank = 1): string {
  const [w, s, e, n] = bbox;
  const classes = (from: number, to: number) =>
    Object.keys(ROAD_RANK)
      .filter((k) => ROAD_RANK[k] >= from && ROAD_RANK[k] < to)
      .join('|');
  const dotted = Math.max(minRank, 4); // unnamed streets are only drawn from this class upwards
  const namedOnly = classes(minRank, dotted);
  return `[out:json][timeout:40][bbox:${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}];
(
  way["highway"~"^(${classes(dotted, 99)})$"];
${namedOnly ? `  way["highway"~"^(${namedOnly})$"]["name"];\n` : ''}  way["natural"="coastline"];
  way["waterway"~"^(river|stream|canal)$"]["name"];
  way["natural"~"^(water|wood|beach|scrub|sand)$"];
  way["leisure"~"^(park|garden|golf_course)$"];
  way["landuse"~"^(forest|grass|meadow|cemetery|recreation_ground|village_green|reservoir|basin)$"];
);
out tags geom qt;
(
  relation["type"="multipolygon"]["natural"~"^(water|wood|beach|scrub)$"];
  relation["type"="multipolygon"]["leisure"~"^(park|garden)$"];
  relation["type"="multipolygon"]["landuse"~"^(forest|grass|meadow|cemetery)$"];
);
out geom qt;
(
  node["place"~"^(city|town|village|suburb|quarter|neighbourhood)$"];
  nwr["name"]["tourism"~"^(museum|attraction|viewpoint|zoo|theme_park|gallery)$"];
  nwr["name"]["historic"~"^(castle|monument|memorial|ruins|fort|palace|city_gate|church|monastery)$"];
  nwr["name"]["amenity"~"^(theatre|townhall|university|place_of_worship|library|marketplace|hospital)$"];
  nwr["name"]["railway"="station"];
  nwr["name"]["place"="square"];
  nwr["name"]["leisure"="stadium"];
);
out tags center qt;`;
}
