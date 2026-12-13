// Fetches map data for one box from the public Overpass servers. Used by the browser and by the server.
import { BBox } from './geom';
import { overpassQuery } from './overpass';

// Public Overpass servers, the quickest first (measured 13 Dec 2026: the first answered a whole town
// in about 3 seconds, the second in 10 to 15). They differ a lot in how busy they are, so the next one
// is asked when a server has not answered after a few seconds, and the first usable answer wins.
const OVERPASS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const HEDGE_MS = 4000;
/** When every server has failed, all are asked once more after a short pause: a busy server often answers the second time. */
const ROUNDS = 2;
const RETRY_PAUSE_MS = 2500;

export interface MapAnswer {
  json: unknown;
  server: string;
  ms: number;
}

export interface FetchOptions {
  signal?: AbortSignal;
  headers?: Record<string, string>;
  /** for tests */
  servers?: string[];
  hedgeMs?: number;
  retryPauseMs?: number;
}

/** Map data for one box from the Overpass API. */
export function fetchMapData(bbox: BBox, minRank: number, signal?: AbortSignal, extraHeaders: Record<string, string> = {}, opts: FetchOptions = {}): Promise<MapAnswer> {
  const body = 'data=' + encodeURIComponent(overpassQuery(bbox, minRank));
  const servers = opts.servers ?? OVERPASS;
  const started = performance.now();
  const controllers: AbortController[] = [];
  return new Promise<MapAnswer>((resolve, reject) => {
    let next = 0;
    let round = 1;
    let pending = 0;
    let done = false;
    const failures: string[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      done = true;
      clearTimeout(timer);
    };
    const launch = () => {
      if (done || next >= servers.length) return;
      const url = servers[next++];
      const host = new URL(url).host;
      const ctl = new AbortController();
      controllers.push(ctl);
      pending++;
      clearTimeout(timer);
      timer = setTimeout(launch, opts.hedgeMs ?? HEDGE_MS);
      fetch(url, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...extraHeaders }, signal: ctl.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error('status ' + res.status);
          let json;
          try {
            json = await res.json(); // a busy server sends an HTML or XML error page, which fails here
          } catch (err) {
            if ((err as Error).name === 'AbortError') throw err;
            throw new Error('an error page instead of data');
          }
          if (!json || !Array.isArray(json.elements)) throw new Error('an unexpected answer');
          return json;
        })
        .then((json) => {
          if (done) return;
          finish();
          for (const c of controllers) if (c !== ctl) c.abort();
          resolve({ json, server: host, ms: performance.now() - started });
        })
        .catch((err) => {
          pending--;
          if (done) return;
          if ((err as Error).name !== 'AbortError') failures.push(host + ': ' + ((err as Error).message || 'no connection'));
          if (next < servers.length) launch();
          else if (pending === 0) {
            clearTimeout(timer);
            if (round < ROUNDS) {
              round++;
              next = 0;
              timer = setTimeout(launch, opts.retryPauseMs ?? RETRY_PAUSE_MS);
            } else {
              finish();
              reject(new Error('no map server answered (' + failures.join('; ') + ')'));
            }
          }
        });
    };
    const abort = () => {
      if (done) return;
      finish();
      for (const c of controllers) c.abort();
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort);
    launch();
  });
}
