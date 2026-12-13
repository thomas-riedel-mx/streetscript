// The shared map library on the app's own server: places that any visitor has drawn before are
// delivered at once. Every failure here is harmless; the app then asks the public map servers itself.

export interface SharedAnswer {
  json: unknown;
  /** true when the place was already in the library */
  hit: boolean;
  /** true when this answer was stored for the next visitor */
  stored: boolean;
  /** the public server the data originally came from */
  source: string;
  /** when the stored data was fetched (hits only) */
  created: Date | null;
  widthM: number;
  minRank: number;
  ms: number;
}

export async function fetchShared(lon: number, lat: number, widthM: number, minRank: number, signal?: AbortSignal): Promise<SharedAnswer> {
  const started = performance.now();
  const url = `/api/map?lon=${lon.toFixed(5)}&lat=${lat.toFixed(5)}&w=${Math.round(widthM)}&rank=${minRank}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error('the shared library answered with ' + res.status);
  if (!(res.headers.get('content-type') ?? '').includes('json')) throw new Error('the shared library is not available here');
  const json = await res.json();
  if (!json || !Array.isArray(json.elements)) throw new Error('the shared library sent an unexpected answer');
  const state = res.headers.get('x-streetscript-cache') ?? '';
  const created = res.headers.get('x-streetscript-created');
  return {
    json,
    hit: state === 'hit',
    stored: state === 'miss',
    source: res.headers.get('x-streetscript-source') ?? '',
    created: created ? new Date(created) : null,
    widthM: Number(res.headers.get('x-streetscript-width')) || widthM,
    minRank: Number(res.headers.get('x-streetscript-rank')) || minRank,
    ms: performance.now() - started,
  };
}

export interface LibraryStats {
  places: number;
  bytes: number;
  hits: number;
}

/** Size of the library, or null where there is none (local development, a paused database). */
export async function fetchStats(): Promise<LibraryStats | null> {
  try {
    const res = await fetch('/api/stats', { headers: { Accept: 'application/json' } });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    const s = await res.json();
    return typeof s?.places === 'number' ? (s as LibraryStats) : null;
  } catch {
    return null;
  }
}
