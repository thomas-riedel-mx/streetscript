// Fetches map data for one box from the public Overpass servers. Used by the browser and by the server.
import { BBox } from './geom';
import { overpassQuery } from './overpass';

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
export function fetchMapData(bbox: BBox, minRank: number, signal?: AbortSignal, extraHeaders: Record<string, string> = {}): Promise<MapAnswer> {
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
      fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders }, signal: ctl.signal })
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
