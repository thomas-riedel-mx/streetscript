// Draws a city as type: every street is written out in its own name.
import {
  BBox,
  P,
  Rect,
  clipPolygon,
  clipPolyline,
  makeProjection,
  polylineLength,
  readableParts,
  ringBounds,
  ringPath,
  roundedPath,
  seaPolygons,
  signedArea,
  simplify,
  stitchLines,
  stitchStreet,
} from './geom';
import { AreaKind, MapData } from './overpass';
import { FontSet, escapeXml } from './text';

export interface Theme {
  id: string;
  label: string;
  bg: string;
  /** street colours from the biggest roads down to footpaths */
  inkMajor: string;
  inkMid: string;
  inkMinor: string;
  water: string;
  waterTint: string;
  green: string;
  greenTint: string;
  sand: string;
  sandTint: string;
  accent: string;
  frame: string;
}

export const THEMES: Theme[] = [
  {
    id: 'paper',
    label: 'Paper',
    bg: '#F5F0E6',
    inkMajor: '#1F1E1C',
    inkMid: '#45423C',
    inkMinor: '#7B756A',
    water: '#2C7A99',
    waterTint: '#D9E9EE',
    green: '#4F7F45',
    greenTint: '#E1EBD6',
    sand: '#A9853F',
    sandTint: '#F1E4C6',
    accent: '#B8432B',
    frame: '#1F1E1C',
  },
  {
    id: 'night',
    label: 'Night',
    bg: '#0E151C',
    inkMajor: '#F4EBDD',
    inkMid: '#C7C0B3',
    inkMinor: '#8794A0',
    water: '#58B4D8',
    waterTint: '#0C2A3B',
    green: '#79C07B',
    greenTint: '#12301F',
    sand: '#D9B36A',
    sandTint: '#2E2718',
    accent: '#FFB24D',
    frame: '#F4EBDD',
  },
  {
    id: 'ink',
    label: 'Ink',
    bg: '#FFFFFF',
    inkMajor: '#000000',
    inkMid: '#2E2E2E',
    inkMinor: '#6A6A6A',
    water: '#3A3A3A',
    waterTint: '#EDEDED',
    green: '#555555',
    greenTint: '#F4F4F4',
    sand: '#777777',
    sandTint: '#F8F8F8',
    accent: '#000000',
    frame: '#000000',
  },
];

export interface RenderOptions {
  bbox: BBox;
  title: string;
  subtitle?: string;
  /** written into the sea; leave empty for a plain tint */
  seaLabel?: string;
  theme: Theme;
  fonts: FontSet;
  /** -1 fewer small streets, 0 automatic, 1 more */
  detail?: number;
  textScale?: number;
  showPlaces?: boolean;
  width?: number;
  height?: number;
}

export interface RenderStats {
  mpu: number;
  streetNames: number;
  streetRuns: number;
  skippedShort: number;
  duplicates: number;
  /** names left out because a bigger street already fills the space */
  crowded: number;
  /** runs that were set smaller to fit between their neighbours */
  shrunk: number;
  dottedRuns: number;
  landmarks: number;
  areas: number;
  seaPolygons: number;
  characters: number;
}

export const POSTER = { width: 1000, height: 1414, margin: 46, titleBlock: 196 };

export function mapRect(width = POSTER.width, height = POSTER.height): Rect {
  return { x0: POSTER.margin, y0: POSTER.margin, x1: width - POSTER.margin, y1: height - POSTER.margin - POSTER.titleBlock };
}
export function mapAspect(width = POSTER.width, height = POSTER.height): number {
  const r = mapRect(width, height);
  return (r.x1 - r.x0) / (r.y1 - r.y0);
}

const RANK_SIZE: Record<number, number> = { 9: 14.5, 8: 13, 7: 11, 6: 9.2, 5: 7.4, 4: 6.4, 3: 5.2, 2: 4.6, 1: 4.2 };
const SEP = ' · ';
const fmt = (n: number) => (Math.round(n * 100) / 100).toString();

/** The smallest street class that is drawn at a given scale (1 = footpaths … 9 = motorways). */
export function minRankFor(mpu: number, detail: number): number {
  let r: number;
  if (mpu < 3.6) r = 1;
  else if (mpu < 5.5) r = 3;
  else if (mpu < 8) r = 4;
  else if (mpu < 12) r = 5;
  else if (mpu < 18) r = 6;
  else r = 7;
  return Math.max(1, Math.min(8, r - detail));
}

interface Fit {
  text: string;
  textLength: number;
  startOffset: number;
  squeeze: boolean;
  size: number;
}

/** Repeat a name along a run of the given length so that it fills the run exactly. */
function fitName(name: string, L: number, size: number, weight: number, fonts: FontSet): Fit | null {
  const up = name.toLocaleUpperCase();
  for (const k of [1, 0.86, 0.74, 0.64]) {
    let fs = size * k;
    const pad = fs * 0.9;
    const avail = L - pad;
    let w1 = fonts.measure(up, weight, fs, 0.03);
    if (avail < w1 * 0.86) continue;
    let wsep = fonts.measure(SEP, weight, fs, 0.03);
    // try the two nearest repeat counts and keep the one that is distorted least
    const guess = (avail + wsep) / (w1 + wsep);
    let n = 1;
    let best = Infinity;
    for (const c of [Math.floor(guess), Math.ceil(guess)]) {
      if (c < 1) continue;
      const ratio = avail / (c * w1 + (c - 1) * wsep);
      const cost = ratio < 1 ? (1 / ratio - 1) * 2.2 : ratio - 1; // squeezing looks worse than spacing out
      if (ratio > 0.86 && cost < best) {
        best = cost;
        n = c;
      }
    }
    let ratio = avail / (n * w1 + (n - 1) * wsep);
    if (n === 1 && ratio > 1.22) {
      // one name on a long run: make the letters bigger before letting them drift apart
      const grow = Math.min(ratio / 1.12, 1.18);
      fs *= grow;
      w1 *= grow;
      wsep *= grow;
      ratio = (L - fs * 0.9) / w1;
    }
    const text = Array(n).fill(up).join(SEP);
    const natural = n * w1 + (n - 1) * wsep;
    if (ratio > 1.34) {
      const textLength = natural * 1.34;
      return { text, textLength, startOffset: (L - textLength) / 2, squeeze: false, size: fs };
    }
    const padNow = fs * 0.9;
    return { text, textLength: L - padNow, startOffset: padNow / 2, squeeze: ratio < 1, size: fs };
  }
  return null;
}

/** Distance from a point to a polyline. */
function distToLine(p: P, line: P[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    const d = Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
    if (d < best) best = d;
  }
  return best;
}

/** Points spread evenly along a polyline. */
function samplePoints(line: P[], count: number): P[] {
  const total = polylineLength(line);
  const out: P[] = [];
  for (let k = 0; k < count; k++) {
    let target = (total * (k + 0.5)) / count;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (target <= d || i === line.length - 1) {
        const t = d ? Math.min(1, target / d) : 0;
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        break;
      }
      target -= d;
    }
  }
  return out;
}

interface Run {
  d: string;
  fit: Fit;
  rank: number;
  tunnel: boolean;
  length: number;
}

function areaRows(
  id: string,
  rings: P[][],
  name: string,
  size: number,
  weight: number,
  angle: number,
  lineGap: number,
  tracking: number,
  fill: string,
  opacity: number,
  fonts: FontSet,
): { svg: string; chars: number } {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const r of rings) {
    const b = ringBounds(r);
    x0 = Math.min(x0, b.x0);
    y0 = Math.min(y0, b.y0);
    x1 = Math.max(x1, b.x1);
    y1 = Math.max(y1, b.y1);
  }
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const reach = Math.hypot(x1 - x0, y1 - y0) / 2 + size;
  const up = name.toLocaleUpperCase();
  const gap = '   ';
  const unit = fonts.measure(up + gap, weight, size, tracking);
  const n = Math.ceil((2 * reach) / unit) + 2;
  const line = Array(n).fill(up).join(gap);
  const rows: string[] = [];
  let chars = 0;
  let i = 0;
  for (let y = cy - reach; y <= cy + reach; y += size * lineGap, i++) {
    const shift = i % 2 ? unit / 2 : 0;
    rows.push(`<text x="${fmt(cx - reach - shift)}" y="${fmt(y)}">${escapeXml(line)}</text>`);
    chars += line.length;
  }
  const svg =
    `<clipPath id="${id}"><path clip-rule="evenodd" d="${rings.map(ringPath).join('')}"/></clipPath>` +
    `<g clip-path="url(#${id})"><g transform="rotate(${angle} ${fmt(cx)} ${fmt(cy)})" font-size="${fmt(size)}" font-weight="${weight}" letter-spacing="${fmt(
      tracking * size,
    )}" fill="${fill}" opacity="${opacity}">${rows.join('')}</g></g>`;
  return { svg, chars };
}

/** Remembers where text already runs, so that later text can keep out of its way. */
interface Mark {
  x: number;
  y: number;
  dx: number;
  dy: number;
  hw: number;
  owner: number;
}
class Occupancy {
  private cells = new Map<number, Mark[]>();
  private readonly cell = 12;
  private static walk(line: P[], step: number, fn: (x: number, y: number, dx: number, dy: number) => void) {
    let carry = step / 2;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-9) continue;
      const dx = (b[0] - a[0]) / len;
      const dy = (b[1] - a[1]) / len;
      let d = carry;
      for (; d <= len; d += step) fn(a[0] + dx * d, a[1] + dy * d, dx, dy);
      carry = d - len;
    }
  }
  private put(m: Mark) {
    const k = Math.floor(m.x / this.cell) * 100003 + Math.floor(m.y / this.cell);
    const list = this.cells.get(k);
    if (list) list.push(m);
    else this.cells.set(k, [m]);
  }
  private some(x: number, y: number, reach: number, test: (m: Mark, d: number) => boolean): boolean {
    const c0 = Math.floor((x - reach) / this.cell);
    const c1 = Math.floor((x + reach) / this.cell);
    const r0 = Math.floor((y - reach) / this.cell);
    const r1 = Math.floor((y + reach) / this.cell);
    for (let c = c0; c <= c1; c++)
      for (let r = r0; r <= r1; r++) {
        const list = this.cells.get(c * 100003 + r);
        if (!list) continue;
        for (const m of list) if (test(m, Math.hypot(m.x - x, m.y - y))) return true;
      }
    return false;
  }
  addLine(line: P[], hw: number, owner: number) {
    Occupancy.walk(line, Math.max(1.5, hw * 0.9), (x, y, dx, dy) => this.put({ x, y, dx, dy, hw, owner }));
  }
  /** Share of a line that would run alongside text that is already there. Crossings do not count. */
  parallelShare(line: P[], hw: number): number {
    let n = 0;
    let hit = 0;
    Occupancy.walk(line, Math.max(1.5, hw), (x, y, dx, dy) => {
      n++;
      if (this.some(x, y, hw + 10, (m, d) => d < (hw + m.hw) * 0.85 && Math.abs(dx * m.dx + dy * m.dy) > 0.72)) hit++;
    });
    return n ? hit / n : 0;
  }
  blocked(x: number, y: number, r: number): boolean {
    return this.some(x, y, r + 10, (m, d) => d < m.hw + r);
  }
}

export function renderPoster(data: MapData, o: RenderOptions): { svg: string; stats: RenderStats } {
  const W = o.width ?? POSTER.width;
  const H = o.height ?? POSTER.height;
  const rect = mapRect(W, H);
  const proj = makeProjection(o.bbox, rect);
  const t = o.theme;
  const fonts = o.fonts;
  const textScale = (o.textScale ?? 1) * Math.max(0.8, Math.min(1.35, Math.pow(3.2 / proj.mpu, 0.35)));
  const minRank = minRankFor(proj.mpu, o.detail ?? 0);
  const stats: RenderStats = { mpu: proj.mpu, streetNames: 0, streetRuns: 0, skippedShort: 0, duplicates: 0, crowded: 0, shrunk: 0, dottedRuns: 0, landmarks: 0, areas: 0, seaPolygons: 0, characters: 0 };
  const defs: string[] = [];
  const layers: string[] = [];
  let nextId = 0;
  const id = (p: string) => p + (nextId++).toString(36);

  // ---- areas: parks, beaches, lakes ------------------------------------------------------------
  const tint: Record<AreaKind, string> = { green: t.greenTint, sand: t.sandTint, water: t.waterTint };
  const ink: Record<AreaKind, string> = { green: t.green, sand: t.sand, water: t.water };
  for (const kind of ['green', 'sand', 'water'] as AreaKind[]) {
    for (const a of data.areas) {
      if (a.kind !== kind) continue;
      const rings = a.rings
        .map((r) => clipPolygon(r.map(proj.f), rect))
        .filter((r) => r.length > 2 && Math.abs(signedArea(r)) > 6);
      if (!rings.length) continue;
      const area = Math.abs(signedArea(rings[0]));
      layers.push(`<path fill-rule="evenodd" fill="${tint[kind]}" d="${rings.map(ringPath).join('')}"/>`);
      stats.areas++;
      if (a.name && area > 900) {
        const size = Math.max(5.2, Math.min(12.5, Math.sqrt(area) / 7.5)) * (o.textScale ?? 1);
        const rows = areaRows(id('c'), rings, a.name, size, 600, kind === 'green' ? -14 : 0, 1.32, 0.06, ink[kind], 0.92, fonts);
        layers.push(rows.svg);
        stats.characters += rows.chars;
      }
    }
  }

  // ---- the sea ---------------------------------------------------------------------------------
  if (data.coast.length) {
    const chains = stitchLines(data.coast, false).map((c) => c.map(proj.f));
    const sea = seaPolygons(chains, rect);
    if (sea.length) {
      stats.seaPolygons = sea.length;
      layers.push(`<path fill-rule="evenodd" fill="${t.waterTint}" d="${sea.map(ringPath).join('')}"/>`);
      if (o.seaLabel) {
        const rows = areaRows(id('c'), sea, o.seaLabel, 10.5 * (o.textScale ?? 1), 500, -9, 2.7, 0.5, t.water, 0.6, fonts);
        layers.push(rows.svg);
        stats.characters += rows.chars;
      }
    }
  }

  // ---- rivers and streams ----------------------------------------------------------------------
  const waterSize: Record<string, number> = { river: 11, canal: 9, stream: 6 };
  const waterGroups = new Map<string, P[][]>();
  for (const w of data.waterLines) {
    if (!w.name) continue;
    const k = w.kind + '|' + w.name;
    (waterGroups.get(k) ?? waterGroups.set(k, []).get(k)!).push(w.pts);
  }
  for (const [k, segs] of waterGroups) {
    const [kind, name] = k.split('|');
    const size = (waterSize[kind] ?? 6) * textScale;
    for (const chain of stitchLines(segs, true)) {
      for (const piece of clipPolyline(chain.map(proj.f), rect)) {
        for (const part of readableParts(simplify(piece, 0.8))) {
          const { d, length } = roundedPath(part, size * 3);
          const fit = fitName(name, length, size, 500, fonts);
          if (!fit) continue;
          const pid = id('w');
          defs.push(`<path id="${pid}" d="${d}"/>`);
          layers.push(
            `<text font-size="${fmt(fit.size)}" font-weight="500" fill="${t.water}" dy="${fmt(fit.size * 0.34)}"><textPath href="#${pid}" startOffset="${fmt(
              fit.startOffset,
            )}" textLength="${fmt(fit.textLength)}" lengthAdjust="${fit.squeeze ? 'spacingAndGlyphs' : 'spacing'}">${escapeXml(fit.text)}</textPath></text>`,
          );
          stats.characters += fit.text.length;
        }
      }
    }
  }

  // ---- district names: large and pale, underneath the streets ---------------------------------
  if (o.showPlaces !== false) {
    const placeSize: Record<string, number> = { town: 40, village: 30, suburb: 28, quarter: 23, neighbourhood: 20 };
    const boxes: Rect[] = [];
    const sorted = data.places.filter((p) => placeSize[p.kind]).sort((a, b) => placeSize[b.kind] - placeSize[a.kind]);
    for (const p of sorted) {
      const size = placeSize[p.kind];
      const [x, y] = proj.f(p.ll);
      if (x < rect.x0 + 30 || x > rect.x1 - 30 || y < rect.y0 + 20 || y > rect.y1 - 20) continue;
      const label = p.name.toLocaleUpperCase();
      const w = fonts.measure(label, 600, size, 0.3);
      const box: Rect = { x0: x - w / 2, x1: x + w / 2, y0: y - size * 0.6, y1: y + size * 0.6 };
      if (boxes.some((b) => box.x0 < b.x1 && box.x1 > b.x0 && box.y0 < b.y1 && box.y1 > b.y0)) continue;
      boxes.push(box);
      layers.push(
        `<text x="${fmt(x)}" y="${fmt(y + size * 0.35)}" text-anchor="middle" font-size="${size}" font-weight="600" letter-spacing="${fmt(
          size * 0.3,
        )}" fill="${t.accent}" opacity="0.2">${escapeXml(label)}</text>`,
      );
    }
  }

  // ---- streets ---------------------------------------------------------------------------------
  // One group per street name. Its class is the one that covers most of its length.
  const groups = new Map<string, { name: string; tunnel: boolean; segs: P[][]; byRank: Map<number, number> }>();
  const unnamed = new Map<number, P[][]>();
  for (const r of data.roads) {
    if (!r.name) {
      if (!r.tunnel && r.rank >= Math.max(minRank, 4) && !r.cls.endsWith('_link')) (unnamed.get(r.rank) ?? unnamed.set(r.rank, []).get(r.rank)!).push(r.pts);
      continue;
    }
    const key = r.name + (r.tunnel ? '|tunnel' : '');
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { name: r.name, tunnel: r.tunnel, segs: [], byRank: new Map() }));
    g.segs.push(r.pts);
    g.byRank.set(r.rank, (g.byRank.get(r.rank) ?? 0) + polylineLength(r.pts));
  }
  interface Candidate {
    name: string;
    part: P[];
    rank: number;
    tunnel: boolean;
    size: number;
    weight: number;
    length: number;
  }
  const candidates: Candidate[] = [];
  for (const g of groups.values()) {
    let rank = 1;
    let most = -1;
    for (const [rk, len] of g.byRank) if (len > most || (len === most && rk > rank)) [rank, most] = [rk, len];
    if (rank < minRank) continue;
    const size = (RANK_SIZE[rank] ?? 5) * textScale * (g.tunnel ? 0.8 : 1);
    const weight = rank >= 6 ? 600 : 500;
    const parts: P[][] = [];
    for (const chain of stitchStreet(g.segs))
      for (const piece of clipPolyline(chain.map(proj.f), rect)) for (const part of readableParts(simplify(piece, 0.7))) parts.push(part);
    parts.sort((a, b) => polylineLength(b) - polylineLength(a));
    const kept: P[][] = [];
    for (const part of parts) {
      const length = polylineLength(part);
      if (length < size * 2.2) {
        stats.skippedShort++;
        continue;
      }
      // the second carriageway of a divided road would print the name twice, on top of itself
      const near = samplePoints(part, 5).filter((q) => kept.some((k) => distToLine(q, k) < size * 2.2)).length;
      if (near >= 4) {
        stats.duplicates++;
        continue;
      }
      kept.push(part);
      candidates.push({ name: g.name, part, rank, tunnel: g.tunnel, size, weight, length });
    }
  }
  // Place the biggest streets first. A smaller street that would run alongside text that is already
  // there is set smaller, and left out if even that does not fit. Crossings are fine: they weave.
  candidates.sort((a, b) => Number(a.tunnel) - Number(b.tunnel) || b.rank - a.rank || b.length - a.length);
  const occ = new Occupancy();
  const occTunnel = new Occupancy();
  const runs: Run[] = [];
  const namesDrawn = new Set<string>();
  let owner = 0;
  for (const c of candidates) {
    let placed = false;
    let tooShort = false;
    // tunnels keep out of each other's way, but streets above ground ignore them
    const field = c.tunnel ? occTunnel : occ;
    for (const k of [1, 0.8, 0.66]) {
      const size = c.size * k;
      if (field.parallelShare(c.part, size * 0.56) > 0.22) continue;
      const { d, length } = roundedPath(c.part, size * 2.6);
      const fit = fitName(c.name, length, size, c.weight, fonts);
      if (!fit) {
        tooShort = true;
        break;
      }
      field.addLine(c.part, fit.size * 0.56, ++owner);
      if (k < 1) stats.shrunk++;
      runs.push({ d, fit, rank: c.rank, tunnel: c.tunnel, length });
      namesDrawn.add(c.name);
      placed = true;
      break;
    }
    if (!placed) {
      if (tooShort) stats.skippedShort++;
      else stats.crowded++;
    }
  }

  // Streets without a name are still part of the town: they become a row of dots (type, not a line).
  const dotted: string[] = [];
  for (const [rank, segs] of [...unnamed].sort((a, b) => b[0] - a[0])) {
    const size = (RANK_SIZE[rank] ?? 5) * textScale * 0.62;
    const parts: P[][] = [];
    for (const chain of stitchStreet(segs))
      for (const piece of clipPolyline(chain.map(proj.f), rect)) for (const part of readableParts(simplify(piece, 0.7), 100)) parts.push(part);
    parts.sort((a, b) => polylineLength(b) - polylineLength(a));
    for (const part of parts) {
      if (polylineLength(part) < size * 5) continue;
      if (occ.parallelShare(part, size * 0.5) > 0.06) continue;
      const { d, length } = roundedPath(part, size * 3);
      const n = Math.max(3, Math.round(length / (size * 1.05)));
      const pid = id('u');
      defs.push(`<path id="${pid}" d="${d}"/>`);
      dotted.push(
        `<text font-size="${fmt(size * 1.7)}" dy="${fmt(size * 0.55)}"><textPath href="#${pid}" startOffset="${fmt(size * 0.5)}" textLength="${fmt(
          length - size,
        )}" lengthAdjust="spacing">${Array(n).fill('·').join(' ')}</textPath></text>`,
      );
      occ.addLine(part, size * 0.5, ++owner);
      stats.dottedRuns++;
    }
  }
  if (dotted.length) layers.push(`<g font-weight="600" fill="${t.inkMinor}" opacity="0.7">${dotted.join('')}</g>`);

  // tunnels lie underneath everything; then small streets first so that big ones cut through them
  runs.sort((a, b) => Number(b.tunnel) - Number(a.tunnel) || a.rank - b.rank || a.length - b.length);
  const colourOf = (rank: number) => (rank >= 7 ? t.inkMajor : rank >= 5 ? t.inkMid : t.inkMinor);
  for (const r of runs) {
    const pid = id('s');
    const weight = r.rank >= 6 ? 600 : 500;
    defs.push(`<path id="${pid}" d="${r.d}"/>`);
    // a band in the paper colour first: bigger streets cut cleanly through smaller ones, like a weave
    if (!r.tunnel) layers.push(`<use href="#${pid}" fill="none" stroke="${t.bg}" stroke-width="${fmt(r.fit.size * 1.18)}"/>`);
    layers.push(
      `<text font-size="${fmt(r.fit.size)}" font-weight="${weight}" fill="${r.tunnel ? t.inkMinor : colourOf(r.rank)}"${r.tunnel ? ' opacity="0.55"' : ''} dy="${fmt(
        r.fit.size * 0.34,
      )}"><textPath href="#${pid}" startOffset="${fmt(r.fit.startOffset)}" textLength="${fmt(r.fit.textLength)}" lengthAdjust="${
        r.fit.squeeze ? 'spacingAndGlyphs' : 'spacing'
      }">${escapeXml(r.fit.text)}</textPath></text>`,
    );
    stats.characters += r.fit.text.length;
  }
  stats.streetRuns = runs.length;
  stats.streetNames = namesDrawn.size;

  // ---- sights, squares and stations: small labels, only where nothing else is written ----------
  {
    const size = 5.3 * textScale;
    const tracking = 0.09;
    const sorted = [...data.landmarks].sort((a, b) => b.score - a.score || a.name.length - b.name.length);
    const seen = new Set<string>();
    for (const l of sorted) {
      if (stats.landmarks >= 80) break;
      if (seen.has(l.name)) continue;
      const [x, y] = proj.f(l.ll);
      const up = l.name.toLocaleUpperCase();
      let lines = [up];
      if (fonts.measure(up, 600, size, tracking) > 62 && up.includes(' ')) {
        // break at the space nearest to the middle
        let best = -1;
        for (let i = 0; i < up.length; i++) if (up[i] === ' ' && (best < 0 || Math.abs(i - up.length / 2) < Math.abs(best - up.length / 2))) best = i;
        lines = [up.slice(0, best), up.slice(best + 1)];
      }
      const w = Math.max(...lines.map((s) => fonts.measure(s, 600, size, tracking)));
      const h = lines.length * size * 1.18;
      if (x - w / 2 < rect.x0 + 4 || x + w / 2 > rect.x1 - 4 || y - h / 2 < rect.y0 + 4 || y + h / 2 > rect.y1 - 4) continue;
      let free = true;
      for (let px = x - w / 2; px <= x + w / 2 && free; px += 2.5) for (let py = y - h / 2; py <= y + h / 2; py += 2.5) if (occ.blocked(px, py, 1.6)) free = false;
      if (!free) continue;
      seen.add(l.name);
      const y0 = y - h / 2 + size * 0.9;
      lines.forEach((_, i) => {
        const ly = y - h / 2 + size * 0.59 + i * size * 1.18;
        occ.addLine(
          [
            [x - w / 2, ly],
            [x + w / 2, ly],
          ],
          size * 0.75,
          ++owner,
        );
      });
      layers.push(
        `<text text-anchor="middle" font-size="${fmt(size)}" font-weight="600" letter-spacing="${fmt(size * tracking)}" fill="${t.accent}">${lines
          .map((s, i) => `<tspan x="${fmt(x)}" y="${fmt(y0 + i * size * 1.18)}">${escapeXml(s)}</tspan>`)
          .join('')}</text>`,
      );
      stats.landmarks++;
      stats.characters += up.length;
    }
  }

  // ---- frame and title -------------------------------------------------------------------------
  const cx = W / 2;
  const ty = rect.y1;
  const title = o.title.toLocaleUpperCase();
  let titleSize = 70;
  const maxTitle = (rect.x1 - rect.x0) * 0.94;
  const titleWidth = (s: number) => fonts.measure(title, 600, s, 0.26);
  if (titleWidth(titleSize) > maxTitle) titleSize = (titleSize * maxTitle) / titleWidth(titleSize);
  const frame =
    `<rect x="${rect.x0}" y="${rect.y0}" width="${rect.x1 - rect.x0}" height="${rect.y1 - rect.y0}" fill="none" stroke="${t.frame}" stroke-width="1.4"/>` +
    `<text x="${cx}" y="${fmt(ty + 96)}" text-anchor="middle" font-size="${fmt(titleSize)}" font-weight="600" letter-spacing="${fmt(
      titleSize * 0.26,
    )}" fill="${t.inkMajor}">${escapeXml(title)}</text>` +
    `<line x1="${cx - 60}" y1="${fmt(ty + 122)}" x2="${cx + 60}" y2="${fmt(ty + 122)}" stroke="${t.accent}" stroke-width="1.6"/>` +
    (o.subtitle
      ? `<text x="${cx}" y="${fmt(ty + 152)}" text-anchor="middle" font-size="15" font-weight="500" letter-spacing="5.4" fill="${t.inkMid}">${escapeXml(
          o.subtitle.toLocaleUpperCase(),
        )}</text>`
      : '') +
    `<text x="${rect.x1}" y="${fmt(H - POSTER.margin + 4)}" text-anchor="end" font-size="8.2" font-weight="500" letter-spacing="0.9" fill="${
      t.inkMinor
    }">MAP DATA © OPENSTREETMAP CONTRIBUTORS · EVERY STREET IS WRITTEN IN ITS OWN NAME</text>`;

  const clipId = id('m');
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="'${fonts.family}', 'Arial Narrow', sans-serif">` +
    `<style>${fonts.css}text{font-kerning:none}</style>` +
    `<defs><clipPath id="${clipId}"><rect x="${rect.x0}" y="${rect.y0}" width="${rect.x1 - rect.x0}" height="${rect.y1 - rect.y0}"/></clipPath>${defs.join(
      '',
    )}</defs>` +
    `<rect width="${W}" height="${H}" fill="${t.bg}"/>` +
    `<g clip-path="url(#${clipId})">${layers.join('')}</g>` +
    frame +
    `</svg>`;
  return { svg, stats };
}
