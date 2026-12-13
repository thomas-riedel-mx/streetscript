// Geometry helpers. Everything here is pure and runs in the browser and in Node.

export type P = [number, number];
export type Rect = { x0: number; y0: number; x1: number; y1: number };
export type BBox = [number, number, number, number]; // west, south, east, north

const M_PER_DEG = 111320;

/** A lon/lat box around a centre that is `widthM` metres wide and has the aspect of the map area. */
export function bboxAround(lon: number, lat: number, widthM: number, aspect: number): BBox {
  const kx = Math.cos((lat * Math.PI) / 180);
  const dLon = widthM / (M_PER_DEG * kx);
  const dLat = widthM / aspect / M_PER_DEG;
  return [lon - dLon / 2, lat - dLat / 2, lon + dLon / 2, lat + dLat / 2];
}

export interface Projection {
  /** poster units per degree of latitude */
  scale: number;
  /** metres per poster unit */
  mpu: number;
  f: (ll: P) => P;
}

/** Local equirectangular projection: accurate enough at city scale and keeps north up. */
export function makeProjection(bbox: BBox, rect: Rect): Projection {
  const [W, S, E, N] = bbox;
  const lat0 = (S + N) / 2;
  const kx = Math.cos((lat0 * Math.PI) / 180);
  const w = rect.x1 - rect.x0;
  const h = rect.y1 - rect.y0;
  const s = Math.max(w / ((E - W) * kx), h / (N - S)); // cover the whole map area
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const lonC = (W + E) / 2;
  const latC = (S + N) / 2;
  return {
    scale: s,
    mpu: M_PER_DEG / s,
    f: (ll) => [cx + (ll[0] - lonC) * kx * s, cy - (ll[1] - latC) * s],
  };
}

export const dist = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function polylineLength(pts: P[]): number {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist(pts[i - 1], pts[i]);
  return L;
}

/** Liang–Barsky clip of one segment. Returns the clipped segment or null. */
function clipSegment(a: P, b: P, r: Rect): [P, P] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const p = [-dx, dx, -dy, dy];
  const q = [a[0] - r.x0, r.x1 - a[0], a[1] - r.y0, r.y1 - a[1]];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null;
    } else {
      const t = q[i] / p[i];
      if (p[i] < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return [
    [a[0] + t0 * dx, a[1] + t0 * dy],
    [a[0] + t1 * dx, a[1] + t1 * dy],
  ];
}

/** Clip a polyline to a rectangle. A line that leaves and re-enters yields several pieces. */
export function clipPolyline(pts: P[], r: Rect): P[][] {
  const out: P[][] = [];
  let cur: P[] = [];
  for (let i = 1; i < pts.length; i++) {
    const c = clipSegment(pts[i - 1], pts[i], r);
    if (!c) {
      if (cur.length > 1) out.push(cur);
      cur = [];
      continue;
    }
    const [a, b] = c;
    if (cur.length === 0) cur.push(a);
    else if (dist(cur[cur.length - 1], a) > 1e-6) {
      if (cur.length > 1) out.push(cur);
      cur = [a];
    }
    if (dist(a, b) > 1e-9) cur.push(b);
    if (dist(b, pts[i]) > 1e-6) {
      if (cur.length > 1) out.push(cur);
      cur = [];
    }
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

/** Sutherland–Hodgman polygon clip against a rectangle. */
export function clipPolygon(ring: P[], r: Rect): P[] {
  type Edge = { inside: (p: P) => boolean; cut: (a: P, b: P) => P };
  const edges: Edge[] = [
    { inside: (p) => p[0] >= r.x0, cut: (a, b) => [r.x0, a[1] + ((b[1] - a[1]) * (r.x0 - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[0] <= r.x1, cut: (a, b) => [r.x1, a[1] + ((b[1] - a[1]) * (r.x1 - a[0])) / (b[0] - a[0])] },
    { inside: (p) => p[1] >= r.y0, cut: (a, b) => [a[0] + ((b[0] - a[0]) * (r.y0 - a[1])) / (b[1] - a[1]), r.y0] },
    { inside: (p) => p[1] <= r.y1, cut: (a, b) => [a[0] + ((b[0] - a[0]) * (r.y1 - a[1])) / (b[1] - a[1]), r.y1] },
  ];
  let poly = ring.slice();
  if (poly.length > 1 && dist(poly[0], poly[poly.length - 1]) < 1e-9) poly.pop();
  for (const e of edges) {
    if (poly.length === 0) break;
    const next: P[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const ia = e.inside(a);
      const ib = e.inside(b);
      if (ia && ib) next.push(b);
      else if (ia && !ib) next.push(e.cut(a, b));
      else if (!ia && ib) {
        next.push(e.cut(a, b));
        next.push(b);
      }
    }
    poly = next;
  }
  return poly;
}

/** Signed area in screen coordinates (y down): positive = clockwise as seen on the poster. */
export function signedArea(ring: P[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function ringBounds(ring: P[]): Rect {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity;
  for (const p of ring) {
    if (p[0] < x0) x0 = p[0];
    if (p[0] > x1) x1 = p[0];
    if (p[1] < y0) y0 = p[1];
    if (p[1] > y1) y1 = p[1];
  }
  return { x0, y0, x1, y1 };
}

/** Douglas–Peucker simplification. */
export function simplify(pts: P[], tol: number): P[] {
  if (pts.length < 3) return pts.slice();
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack: [number, number][] = [[0, pts.length - 1]];
  while (stack.length) {
    const [i0, i1] = stack.pop()!;
    const a = pts[i0];
    const b = pts[i1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy) || 1e-12;
    let worst = -1;
    let wi = -1;
    for (let i = i0 + 1; i < i1; i++) {
      const d = Math.abs((pts[i][0] - a[0]) * dy - (pts[i][1] - a[1]) * dx) / len;
      if (d > worst) {
        worst = d;
        wi = i;
      }
    }
    if (worst > tol) {
      keep[wi] = 1;
      stack.push([i0, wi], [wi, i1]);
    }
  }
  return pts.filter((_, i) => keep[i]);
}

const keyOf = (p: P) => p[0].toFixed(5) + ',' + p[1].toFixed(5);

/**
 * Join lines that share end points into longer chains.
 * `allowReverse` false keeps every line's direction (needed for coastlines, where the side matters).
 */
export function stitchLines(lines: P[][], allowReverse: boolean): P[][] {
  const used = new Uint8Array(lines.length);
  const byStart = new Map<string, number[]>();
  const byEnd = new Map<string, number[]>();
  lines.forEach((l, i) => {
    const s = keyOf(l[0]);
    const e = keyOf(l[l.length - 1]);
    (byStart.get(s) ?? byStart.set(s, []).get(s)!).push(i);
    (byEnd.get(e) ?? byEnd.set(e, []).get(e)!).push(i);
  });
  const pick = (m: Map<string, number[]>, k: string) => (m.get(k) ?? []).find((i) => !used[i]);
  const out: P[][] = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let chain = lines[i].slice();
    for (;;) {
      if (chain.length > 2 && keyOf(chain[0]) === keyOf(chain[chain.length - 1])) break; // closed
      const tail = keyOf(chain[chain.length - 1]);
      let j = pick(byStart, tail);
      if (j !== undefined) {
        used[j] = 1;
        chain = chain.concat(lines[j].slice(1));
        continue;
      }
      if (allowReverse) {
        j = pick(byEnd, tail);
        if (j !== undefined) {
          used[j] = 1;
          chain = chain.concat(lines[j].slice().reverse().slice(1));
          continue;
        }
      }
      const head = keyOf(chain[0]);
      j = pick(byEnd, head);
      if (j !== undefined) {
        used[j] = 1;
        chain = lines[j].slice(0, -1).concat(chain);
        continue;
      }
      if (allowReverse) {
        j = pick(byStart, head);
        if (j !== undefined) {
          used[j] = 1;
          chain = lines[j].slice().reverse().slice(0, -1).concat(chain);
          continue;
        }
      }
      break;
    }
    out.push(chain);
  }
  return out;
}

/**
 * Join the pieces of one street. At a junction where more than two pieces of the same street meet,
 * the two that continue most straight are joined; the others start their own run.
 */
export function stitchStreet(segs: P[][]): P[][] {
  type End = { seg: number; end: 0 | 1; dir: P };
  const ends = new Map<string, End[]>();
  segs.forEach((s, i) => {
    const n = s.length;
    const unit = (a: P, b: P): P => {
      const d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-12;
      return [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    };
    const k0 = keyOf(s[0]);
    const k1 = keyOf(s[n - 1]);
    (ends.get(k0) ?? ends.set(k0, []).get(k0)!).push({ seg: i, end: 0, dir: unit(s[0], s[1]) });
    (ends.get(k1) ?? ends.set(k1, []).get(k1)!).push({ seg: i, end: 1, dir: unit(s[n - 1], s[n - 2]) });
  });
  const link: (null | [number, 0 | 1])[][] = segs.map(() => [null, null]);
  for (const list of ends.values()) {
    if (list.length < 2) continue;
    const pairs: [number, number, number][] = [];
    for (let a = 0; a < list.length; a++)
      for (let b = a + 1; b < list.length; b++) {
        if (list[a].seg === list[b].seg) continue;
        const dot = list[a].dir[0] * list[b].dir[0] + list[a].dir[1] * list[b].dir[1];
        pairs.push([dot, a, b]);
      }
    pairs.sort((x, y) => x[0] - y[0]); // most opposite directions first = straightest continuation
    const taken = new Set<number>();
    for (const [dot, a, b] of pairs) {
      if (dot > -0.3 && list.length > 2) break; // sharp fork: leave separate
      if (taken.has(a) || taken.has(b)) continue;
      taken.add(a);
      taken.add(b);
      link[list[a].seg][list[a].end] = [list[b].seg, list[b].end];
      link[list[b].seg][list[b].end] = [list[a].seg, list[a].end];
    }
  }
  const used = new Uint8Array(segs.length);
  const out: P[][] = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    // walk back to the beginning of the chain
    let seg = i;
    let enter: 0 | 1 = 0;
    const seen = new Set<number>([i]);
    for (;;) {
      const l: null | [number, 0 | 1] = link[seg][enter];
      if (!l || seen.has(l[0])) break;
      seen.add(l[0]);
      seg = l[0];
      enter = l[1] === 0 ? 1 : 0;
    }
    // walk forward and collect
    let chain: P[] = [];
    for (;;) {
      used[seg] = 1;
      const pts = enter === 0 ? segs[seg] : segs[seg].slice().reverse();
      chain = chain.length ? chain.concat(pts.slice(1)) : pts.slice();
      const exit: 0 | 1 = enter === 0 ? 1 : 0;
      const l: null | [number, 0 | 1] = link[seg][exit];
      if (!l || used[l[0]]) break;
      seg = l[0];
      enter = l[1];
    }
    out.push(chain);
  }
  return out;
}

/** +1 when text along this direction reads left to right; steep streets read from bottom to top. */
function readingSign(dir: P): 1 | -1 {
  if (Math.abs(dir[0]) < 0.2) return dir[1] < 0 ? 1 : -1;
  return dir[0] > 0 ? 1 : -1;
}

/**
 * Split a run where the reading direction would turn upside down or where it bends sharply,
 * and orient every part so that its text reads from left to right.
 */
export function readableParts(pts: P[], sharpDeg = 78): P[][] {
  if (pts.length < 2) return [];
  const parts: P[][] = [];
  let cur: P[] = [pts[0]];
  let state = 0; // +1 reads rightwards, -1 leftwards, 0 unknown
  let prevDir: P | null = null;
  const cosSharp = Math.cos((sharpDeg * Math.PI) / 180);
  // the state above only decides where to split; the direction of a part follows its whole course
  const flush = () => {
    if (cur.length < 2) return;
    const a = cur[0];
    const b = cur[cur.length - 1];
    const d = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const sign = d > 1e-9 ? readingSign([(b[0] - a[0]) / d, (b[1] - a[1]) / d]) : state;
    parts.push(sign < 0 ? cur.slice().reverse() : cur);
  };
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const d = dist(a, b);
    if (d < 1e-9) continue;
    const dir: P = [(b[0] - a[0]) / d, (b[1] - a[1]) / d];
    let split = false;
    if (prevDir && dir[0] * prevDir[0] + dir[1] * prevDir[1] < cosSharp) split = true;
    let next = state;
    if (state === 0) next = readingSign(dir);
    else if (state > 0 && dir[0] < -0.35) next = -1;
    else if (state < 0 && dir[0] > 0.35) next = 1;
    if (next !== state && state !== 0) split = true;
    if (split) {
      flush();
      cur = [a];
      next = readingSign(dir);
    }
    state = next;
    cur.push(b);
    prevDir = dir;
  }
  flush();
  return parts;
}

/** SVG path with rounded corners, and its length. */
export function roundedPath(pts: P[], radius: number): { d: string; length: number } {
  const f = (n: number) => (Math.round(n * 100) / 100).toString();
  if (pts.length === 2) {
    return { d: `M${f(pts[0][0])} ${f(pts[0][1])}L${f(pts[1][0])} ${f(pts[1][1])}`, length: dist(pts[0], pts[1]) };
  }
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  let length = 0;
  let last = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const l1 = dist(p0, p1);
    const l2 = dist(p1, p2);
    const r = Math.min(radius, l1 / 2, l2 / 2);
    const a: P = [p1[0] + ((p0[0] - p1[0]) * r) / l1, p1[1] + ((p0[1] - p1[1]) * r) / l1];
    const b: P = [p1[0] + ((p2[0] - p1[0]) * r) / l2, p1[1] + ((p2[1] - p1[1]) * r) / l2];
    d += `L${f(a[0])} ${f(a[1])}Q${f(p1[0])} ${f(p1[1])} ${f(b[0])} ${f(b[1])}`;
    length += dist(last, a);
    // length of the quadratic curve a -> p1 -> b, sampled
    let prev = a;
    for (let k = 1; k <= 8; k++) {
      const t = k / 8;
      const q: P = [
        (1 - t) * (1 - t) * a[0] + 2 * (1 - t) * t * p1[0] + t * t * b[0],
        (1 - t) * (1 - t) * a[1] + 2 * (1 - t) * t * p1[1] + t * t * b[1],
      ];
      length += dist(prev, q);
      prev = q;
    }
    last = b;
  }
  const end = pts[pts.length - 1];
  d += `L${f(end[0])} ${f(end[1])}`;
  length += dist(last, end);
  return { d, length };
}

export function ringPath(ring: P[]): string {
  const f = (n: number) => (Math.round(n * 100) / 100).toString();
  return 'M' + ring.map((p) => `${f(p[0])} ${f(p[1])}`).join('L') + 'Z';
}

/**
 * Turn coastline pieces into sea polygons inside a rectangle.
 * OpenStreetMap draws coastlines with the land on the left and the water on the right.
 * `chains` are projected (poster units, y down) and already stitched; direction must be kept.
 */
export function seaPolygons(chains: P[][], r: Rect): P[][] {
  const w = r.x1 - r.x0;
  const h = r.y1 - r.y0;
  const eps = 1e-4;
  const onBoundary = (p: P) =>
    Math.abs(p[0] - r.x0) < eps || Math.abs(p[0] - r.x1) < eps || Math.abs(p[1] - r.y0) < eps || Math.abs(p[1] - r.y1) < eps;
  // position along the frame, clockwise on the poster, starting at the top-left corner
  const param = (p: P): number => {
    if (Math.abs(p[1] - r.y0) < eps) return p[0] - r.x0;
    if (Math.abs(p[0] - r.x1) < eps) return w + (p[1] - r.y0);
    if (Math.abs(p[1] - r.y1) < eps) return w + h + (r.x1 - p[0]);
    return 2 * w + h + (r.y1 - p[1]);
  };
  const perimeter = 2 * (w + h);
  const corners: [number, P][] = [
    [0, [r.x0, r.y0]],
    [w, [r.x1, r.y0]],
    [w + h, [r.x1, r.y1]],
    [2 * w + h, [r.x0, r.y1]],
  ];

  const open: P[][] = [];
  const loops: P[][] = [];
  for (const chain of chains) {
    const closed = chain.length > 3 && dist(chain[0], chain[chain.length - 1]) < 1e-6;
    const pieces = clipPolyline(chain, r);
    if (closed && pieces.length === 1 && pieces[0].length === chain.length) {
      loops.push(chain);
      continue;
    }
    // a closed chain that is cut by the frame: re-join the piece that wraps around the start point
    if (closed && pieces.length > 1) {
      const first = pieces[0];
      const lastP = pieces[pieces.length - 1];
      if (!onBoundary(first[0]) && !onBoundary(lastP[lastP.length - 1])) {
        pieces[0] = lastP.concat(first.slice(1));
        pieces.pop();
      }
    }
    for (const p of pieces) if (onBoundary(p[0]) && onBoundary(p[p.length - 1])) open.push(p);
  }

  const result: P[][] = [];
  if (open.length) {
    const entries = open.map((p, i) => ({ i, t: param(p[0]) })).sort((a, b) => a.t - b.t);
    const used = new Uint8Array(open.length);
    for (let s = 0; s < open.length; s++) {
      if (used[s]) continue;
      const poly: P[] = [];
      let cur = s;
      for (let guard = 0; guard < open.length + 2; guard++) {
        used[cur] = 1;
        const piece = open[cur];
        for (const p of piece) poly.push(p);
        const tExit = param(piece[piece.length - 1]);
        // next entry clockwise after the exit point
        let next = entries.find((e) => e.t > tExit + 1e-9);
        const tNext = next ? next.t : entries[0].t + perimeter;
        if (!next) next = entries[0];
        // add the frame corners passed on the way
        for (let lap = 0; lap < 2; lap++)
          for (const [tc, c] of corners) {
            const t = tc + lap * perimeter;
            if (t > tExit + 1e-9 && t < tNext - 1e-9) poly.push(c);
          }
        if (next.i === s) break;
        if (used[next.i]) break;
        cur = next.i;
      }
      if (poly.length > 2) result.push(poly);
    }
  } else if (loops.length) {
    // only islands in view: the sea is the whole frame
    result.push([
      [r.x0, r.y0],
      [r.x1, r.y0],
      [r.x1, r.y1],
      [r.x0, r.y1],
    ]);
  }
  // islands become holes (the renderer fills with the even-odd rule)
  if (result.length) for (const l of loops) result.push(l.slice(0, -1));
  return result;
}
