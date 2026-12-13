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
export interface MapData {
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

const isClosed = (pts: P[]) => pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];

export function parseOverpass(json: { elements: OsmElement[] }): MapData {
  const data: MapData = { roads: [], waterLines: [], areas: [], coast: [], rails: [], places: [] };
  for (const el of json.elements ?? []) {
    const t = el.tags ?? {};
    if (el.type === 'node') {
      if (t.place && t.name && el.lon !== undefined && el.lat !== undefined) {
        data.places.push({ name: t.name, kind: t.place, ll: [el.lon, el.lat] });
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
          name: (t.name ?? '').trim(),
          cls: t.highway,
          rank: ROAD_RANK[t.highway],
          tunnel: t.tunnel === 'yes' || t.tunnel === 'building_passage',
          pts,
        });
        continue;
      }
      if (t.waterway === 'river' || t.waterway === 'stream' || t.waterway === 'canal') {
        if (t.tunnel !== 'yes' && t.tunnel !== 'culvert') data.waterLines.push({ name: (t.name ?? '').trim(), kind: t.waterway, pts });
        continue;
      }
      if (t.railway === 'rail' && t.tunnel !== 'yes') {
        data.rails.push(pts);
        continue;
      }
      const kind = areaKind(t);
      if (kind && isClosed(pts)) data.areas.push({ kind, name: (t.name ?? '').trim(), rings: [pts] });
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
      if (rings.length) data.areas.push({ kind, name: (t.name ?? '').trim(), rings });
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

/** The Overpass query for one bounding box (south, west, north, east). */
export function overpassQuery(bbox: [number, number, number, number]): string {
  const [w, s, e, n] = bbox;
  const b = `${s.toFixed(5)},${w.toFixed(5)},${n.toFixed(5)},${e.toFixed(5)}`;
  return `[out:json][timeout:40];
(
  way["highway"](${b});
  way["natural"="coastline"](${b});
  way["waterway"~"^(river|stream|canal)$"](${b});
  way["natural"~"^(water|wood|beach|scrub|sand)$"](${b});
  way["leisure"~"^(park|garden|golf_course)$"](${b});
  way["landuse"~"^(forest|grass|meadow|cemetery|recreation_ground|village_green|reservoir|basin)$"](${b});
  way["railway"="rail"](${b});
  relation["type"="multipolygon"]["natural"~"^(water|wood|beach|scrub)$"](${b});
  relation["type"="multipolygon"]["leisure"~"^(park|garden)$"](${b});
  relation["type"="multipolygon"]["landuse"~"^(forest|grass|meadow|cemetery)$"](${b});
  node["place"~"^(city|town|village|suburb|quarter|neighbourhood)$"](${b});
);
out geom;`;
}
