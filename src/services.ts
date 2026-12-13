// Talks to the two public OpenStreetMap services the app needs: place search and map data.
import { BBox } from './core/geom';
import { overpassQuery } from './core/overpass';

export interface PlaceHit {
  label: string;
  name: string;
  lon: number;
  lat: number;
}

/** Place search with Nominatim. Called only when the visitor submits the search, never while typing. */
export async function searchPlace(query: string): Promise<PlaceHit[]> {
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&addressdetails=0&q=' + encodeURIComponent(query);
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('The place search answered with ' + res.status);
  const rows = (await res.json()) as { display_name: string; name?: string; lon: string; lat: string }[];
  return rows.map((r) => ({
    label: r.display_name,
    name: r.name || r.display_name.split(',')[0],
    lon: Number(r.lon),
    lat: Number(r.lat),
  }));
}

// Public Overpass servers. They differ a lot in how busy they are, so a second one is asked when the
// first has not answered after a few seconds, and the first usable answer wins.
const OVERPASS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const HEDGE_MS = 4000;

export interface MapAnswer {
  json: unknown;
  server: string;
  ms: number;
}

/** Map data for one box from the Overpass API. */
export function fetchMapData(bbox: BBox, minRank: number, signal?: AbortSignal): Promise<MapAnswer> {
  const body = 'data=' + encodeURIComponent(overpassQuery(bbox, minRank));
  const started = performance.now();
  const controllers: AbortController[] = [];
  return new Promise<MapAnswer>((resolve, reject) => {
    let next = 0;
    let pending = 0;
    let done = false;
    let lastError: unknown = new Error('No map server answered');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      done = true;
      clearTimeout(timer);
    };
    const launch = () => {
      if (done || next >= OVERPASS.length) return;
      const url = OVERPASS[next++];
      const ctl = new AbortController();
      controllers.push(ctl);
      pending++;
      clearTimeout(timer);
      timer = setTimeout(launch, HEDGE_MS);
      fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal: ctl.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error('a map server answered with ' + res.status);
          const json = await res.json(); // a busy server sends an HTML error page, which fails here
          if (!json || !Array.isArray(json.elements)) throw new Error('a map server sent an unexpected answer');
          return json;
        })
        .then((json) => {
          if (done) return;
          finish();
          for (const c of controllers) if (c !== ctl) c.abort();
          resolve({ json, server: new URL(url).host, ms: performance.now() - started });
        })
        .catch((err) => {
          pending--;
          if (done) return;
          if ((err as Error).name !== 'AbortError') lastError = err;
          if (next < OVERPASS.length) launch();
          else if (pending === 0) {
            finish();
            reject(lastError);
          }
        });
    };
    signal?.addEventListener('abort', () => {
      if (done) return;
      finish();
      for (const c of controllers) c.abort();
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
    launch();
  });
}
