// The shared map library, without HTTP and without a database driver, so that it can be tested as it is.
// One question comes in (centre, width, smallest street class); the answer is the stored map data, or
// freshly fetched data that is stored for the next visitor.
import { gunzipSync, gzipSync } from 'node:zlib';
import { BBox, bboxAround } from '../src/core/geom';
import { mapAspect, mapRect, minRankFor } from '../src/core/layout';
import type { MapAnswer } from '../src/core/mapfetch';
import type { Store } from './store';

export interface MapQuestion {
  lon: number;
  lat: number;
  widthM: number;
  minRank: number;
}

export interface Reply {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export interface Deps {
  store: Store;
  fetchMap: (bbox: BBox, minRank: number, signal: AbortSignal) => Promise<MapAnswer>;
  /** how long a fetch from the public servers may take before the visitor's browser is told to try itself */
  budgetMs?: number;
  log?: (line: Record<string, unknown>) => void;
}

export const LIMITS = {
  minWidthM: 1200,
  maxWidthM: 8000,
  /** new places per hour over all visitors: protects the public map servers and the database */
  fetchesPerHour: 90,
  /** entries above this size are delivered but not stored */
  maxEntryBytes: 3 * 1024 * 1024,
  /** the library drops the entries unused for longest above this size (the free plan allows 1 GiB) */
  maxLibraryBytes: 400 * 1024 * 1024,
  budgetMs: 50_000,
};

const json = (status: number, value: unknown): Reply => ({
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: Buffer.from(JSON.stringify(value)),
});

/** The smallest street class the app itself ever asks for at this width ("More" detail). */
export function lowestRankFor(widthM: number): number {
  const r = mapRect();
  return minRankFor(widthM / (r.x1 - r.x0), 1);
}

/** Reads and checks the question. Anything the app itself would not ask is refused. */
export function parseQuestion(params: URLSearchParams): MapQuestion | string {
  const num = (k: string) => (/^-?\d+(\.\d+)?$/.test(params.get(k) ?? '') ? Number(params.get(k)) : NaN);
  const lon = num('lon');
  const lat = num('lat');
  const widthM = num('w');
  const minRank = num('rank');
  if (!(lon >= -180 && lon <= 180)) return 'lon must be a number between -180 and 180';
  if (!(lat >= -85 && lat <= 85)) return 'lat must be a number between -85 and 85';
  if (!Number.isInteger(widthM) || widthM < LIMITS.minWidthM || widthM > LIMITS.maxWidthM)
    return `w must be a whole number of metres between ${LIMITS.minWidthM} and ${LIMITS.maxWidthM}`;
  if (!Number.isInteger(minRank) || minRank < 1 || minRank > 9) return 'rank must be a whole number between 1 and 9';
  if (minRank < lowestRankFor(widthM)) return `rank ${minRank} is finer than this width needs (lowest: ${lowestRankFor(widthM)})`;
  return { lon, lat, widthM, minRank };
}

function deliver(payload: Buffer, acceptsGzip: boolean, meta: Record<string, string>): Reply {
  const headers: Record<string, string> = {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'private, no-store',
    vary: 'accept-encoding',
    ...meta,
  };
  if (acceptsGzip) return { status: 200, headers: { ...headers, 'content-encoding': 'gzip' }, body: payload };
  return { status: 200, headers, body: gunzipSync(payload) };
}

// two visitors asking for the same new place at the same moment share one fetch (per server instance)
const inFlight = new Map<string, Promise<{ payload: Buffer; answer: MapAnswer; stored: boolean }>>();

export async function answerMap(q: MapQuestion, acceptsGzip: boolean, deps: Deps): Promise<Reply> {
  const started = Date.now();
  const log = (outcome: string, extra: Record<string, unknown> = {}) =>
    deps.log?.({ at: 'map', outcome, w: q.widthM, rank: q.minRank, ms: Date.now() - started, ...extra });

  let found;
  try {
    found = await deps.store.find(q.lon, q.lat, q.widthM, q.minRank);
  } catch (err) {
    log('library_unavailable', { error: String((err as Error).message).slice(0, 200) });
    return json(503, { error: 'library_unavailable' });
  }
  if (found) {
    log('hit', { bytes: found.payload.length });
    return deliver(found.payload, acceptsGzip, {
      'x-streetscript-cache': 'hit',
      'x-streetscript-width': String(found.widthM),
      'x-streetscript-rank': String(found.minRank),
      'x-streetscript-source': found.source,
      'x-streetscript-created': found.createdAt.toISOString(),
    });
  }

  try {
    if ((await deps.store.createdLastHour()) >= LIMITS.fetchesPerHour) {
      log('busy');
      return json(429, { error: 'library_busy' });
    }
  } catch (err) {
    log('library_unavailable', { error: String((err as Error).message).slice(0, 200) });
    return json(503, { error: 'library_unavailable' });
  }

  const key = `${q.lon.toFixed(4)},${q.lat.toFixed(4)},${q.widthM},${q.minRank}`;
  let job = inFlight.get(key);
  if (!job) {
    job = (async () => {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), deps.budgetMs ?? LIMITS.budgetMs);
      try {
        const answer = await deps.fetchMap(bboxAround(q.lon, q.lat, q.widthM, mapAspect()), q.minRank, ctl.signal);
        // keep only what the app reads
        const raw = Buffer.from(JSON.stringify({ elements: (answer.json as { elements: unknown[] }).elements }));
        const payload = gzipSync(raw, { level: 6 });
        let stored = false;
        if (payload.length <= LIMITS.maxEntryBytes) {
          try {
            await deps.store.save(
              { lon: q.lon, lat: q.lat, widthM: q.widthM, minRank: q.minRank, payload, rawBytes: raw.length, source: answer.server, fetchMs: Math.round(answer.ms) },
              LIMITS.maxLibraryBytes,
            );
            stored = true;
          } catch (err) {
            deps.log?.({ at: 'map', outcome: 'save_failed', error: String((err as Error).message).slice(0, 200) });
          }
        }
        return { payload, answer, stored };
      } finally {
        clearTimeout(timer);
      }
    })();
    inFlight.set(key, job);
    void job.catch(() => undefined).finally(() => inFlight.delete(key));
  }

  try {
    const { payload, answer, stored } = await job;
    log('miss', { bytes: payload.length, source: answer.server, stored });
    return deliver(payload, acceptsGzip, {
      'x-streetscript-cache': stored ? 'miss' : 'miss-not-stored',
      'x-streetscript-width': String(q.widthM),
      'x-streetscript-rank': String(q.minRank),
      'x-streetscript-source': answer.server,
      'x-streetscript-fetch-ms': String(Math.round(answer.ms)),
    });
  } catch (err) {
    const timedOut = (err as Error).name === 'AbortError';
    log(timedOut ? 'upstream_timeout' : 'upstream_failed', { error: String((err as Error).message).slice(0, 200) });
    return json(timedOut ? 504 : 502, { error: timedOut ? 'map_servers_slow' : 'map_servers_failed' });
  }
}

export async function answerStats(deps: Pick<Deps, 'store' | 'log'>): Promise<Reply> {
  try {
    return json(200, await deps.store.stats());
  } catch (err) {
    deps.log?.({ at: 'stats', outcome: 'library_unavailable', error: String((err as Error).message).slice(0, 200) });
    return json(503, { error: 'library_unavailable' });
  }
}

/** Routes one request. Only GET, only the two paths the app uses. */
export async function route(method: string, url: string, acceptEncoding: string, deps: () => Promise<Deps>): Promise<Reply> {
  const u = new URL(url, 'http://app');
  if (method !== 'GET' && method !== 'HEAD') return json(405, { error: 'method_not_allowed' });
  if (u.pathname !== '/api/map' && u.pathname !== '/api/stats') return json(404, { error: 'not_found' });
  const q = u.pathname === '/api/map' ? parseQuestion(u.searchParams) : null;
  if (typeof q === 'string') return json(400, { error: 'bad_request', detail: q });
  // after a database failure, answer at once for a minute instead of letting every visitor wait for the same failure
  if (Date.now() < pausedUntil) return json(503, { error: 'library_unavailable' });
  let reply: Reply;
  try {
    const d = await deps();
    reply = q ? await answerMap(q, /\bgzip\b/.test(acceptEncoding), d) : await answerStats(d);
  } catch (err) {
    console.log(JSON.stringify({ at: 'start', outcome: 'library_unavailable', error: String((err as Error).message).slice(0, 200) }));
    reply = json(503, { error: 'library_unavailable' });
  }
  if (reply.status === 503) pausedUntil = Date.now() + 60_000;
  return reply;
}

let pausedUntil = 0;
/** For the self-tests. */
export const resetPause = () => (pausedUntil = 0);
