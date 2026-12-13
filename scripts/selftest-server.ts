// Checks the shared map library: the rules of the server code against a store in memory, and the real
// SQL (the migration file and every statement the server sends) against an in-process PostgreSQL.
// Run with: npm test
import { readdirSync, readFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { PGlite } from '@electric-sql/pglite';
import { hedge } from '../src/core/hedge';
import { fetchMapData, MapAnswer } from '../src/core/mapfetch';
import { answerMap, Deps, LIMITS, lowestRankFor, parseQuestion, resetPause, route } from '../server/mapcache';
import { Entry, MemoryStore, PgStore, Store } from '../server/store';

let failed = 0;
const check = (name: string, ok: boolean, info = '') => {
  console.log((ok ? 'ok   ' : 'FAIL ') + name + (info ? '  (' + info + ')' : ''));
  if (!ok) failed++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const params = (s: string) => new URLSearchParams(s);

// --- the question --------------------------------------------------------------------------------
check('a normal question is accepted', typeof parseQuestion(params('lon=8.7&lat=49.41&w=2900&rank=3')) === 'object');
check('missing numbers are refused', typeof parseQuestion(params('lon=8.7&lat=49.41&w=2900')) === 'string');
check('text instead of numbers is refused', typeof parseQuestion(params('lon=8.7;drop&lat=49.41&w=2900&rank=3')) === 'string');
check('an area larger than the app offers is refused', typeof parseQuestion(params('lon=8.7&lat=49.41&w=50000&rank=7')) === 'string');
check('coordinates off the map are refused', typeof parseQuestion(params('lon=190&lat=49.41&w=2900&rank=3')) === 'string');
check('lowest class: footpaths only for close-ups', lowestRankFor(1200) === 1 && lowestRankFor(8000) >= 3, `1200 m: ${lowestRankFor(1200)}, 8000 m: ${lowestRankFor(8000)}`);
check('a huge area with every footpath is refused', typeof parseQuestion(params('lon=8.7&lat=49.41&w=8000&rank=1')) === 'string');

// --- the rules, against the store in memory ------------------------------------------------------
const mapJson = (n: number) => ({ version: 0.6, generator: 'test', elements: Array.from({ length: n }, (_, i) => ({ type: 'way', id: i, tags: { name: 'Street ' + i } })) });
function harness(store: Store, opts: { delayMs?: number; fail?: boolean; budgetMs?: number } = {}) {
  const calls = { n: 0 };
  const deps: Deps = {
    store,
    budgetMs: opts.budgetMs,
    fetchMap: (_bbox, _rank, signal) =>
      new Promise<MapAnswer>((resolve, reject) => {
        calls.n++;
        const t = setTimeout(() => (opts.fail ? reject(new Error('a map server answered with 504')) : resolve({ json: mapJson(50), server: 'test.example', ms: opts.delayMs ?? 0 })), opts.delayMs ?? 0);
        signal.addEventListener('abort', () => (clearTimeout(t), reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
      }),
  };
  return { deps, calls };
}
const q = { lon: 8.70123, lat: 49.41234, widthM: 2900, minRank: 3 };

async function rules(label: string, makeStore: () => Promise<Store>) {
  {
    const { deps, calls } = harness(await makeStore());
    const first = await answerMap(q, true, deps);
    check(`${label}: a new place is fetched once and marked as new`, first.status === 200 && calls.n === 1 && first.headers['x-streetscript-cache'] === 'miss');
    check(`${label}: the answer is gzip and holds only the elements`, first.headers['content-encoding'] === 'gzip' && Object.keys(JSON.parse(gunzipSync(first.body).toString())).join() === 'elements');
    const second = await answerMap(q, true, deps);
    check(`${label}: the second visitor gets it from the library without a fetch`, second.status === 200 && calls.n === 1 && second.headers['x-streetscript-cache'] === 'hit' && second.body.equals(first.body));
    const near = await answerMap({ ...q, lon: q.lon + 0.00004, widthM: 2000, minRank: 4 }, true, deps);
    check(`${label}: a smaller area with fewer street classes at the same place is served from the stored one`, near.headers['x-streetscript-cache'] === 'hit' && near.headers['x-streetscript-width'] === '2900' && near.headers['x-streetscript-rank'] === '3' && calls.n === 1);
    const wider = await answerMap({ ...q, widthM: 4000, minRank: 4 }, true, deps);
    check(`${label}: a larger area is fetched anew`, wider.headers['x-streetscript-cache'] === 'miss' && calls.n === 2);
    const finer = await answerMap({ ...q, widthM: 2000, minRank: 1 }, true, deps);
    check(`${label}: finer street classes are fetched anew`, finer.headers['x-streetscript-cache'] === 'miss' && calls.n === 3);
    const elsewhere = await answerMap({ ...q, lat: q.lat + 0.01 }, true, deps);
    check(`${label}: a place 1 km away is a different place`, elsewhere.headers['x-streetscript-cache'] === 'miss' && calls.n === 4);
    const plain = await answerMap(q, false, deps);
    check(`${label}: a client without gzip gets plain JSON`, !plain.headers['content-encoding'] && JSON.parse(plain.body.toString()).elements.length === 50);
    const s = await deps.store.stats();
    check(`${label}: statistics count places and reuse`, s.places === 4 && s.hits === 3 && s.bytes > 0, JSON.stringify(s));
  }
  {
    const store = await makeStore();
    const { deps, calls } = harness(store, { delayMs: 30 });
    const [a, b] = await Promise.all([answerMap(q, true, deps), answerMap(q, true, deps)]);
    check(`${label}: two visitors asking for the same new place at once cause one fetch`, a.status === 200 && b.status === 200 && calls.n === 1);
  }
  {
    const { deps } = harness(await makeStore(), { fail: true });
    const r = await answerMap(q, true, deps);
    check(`${label}: failing map servers give 502 and nothing is stored`, r.status === 502 && (await deps.store.stats()).places === 0);
  }
  {
    const { deps } = harness(await makeStore(), { delayMs: 500, budgetMs: 40 });
    const r = await answerMap(q, true, deps);
    check(`${label}: slow map servers give 504 within the time budget`, r.status === 504);
  }
  {
    const store = await makeStore();
    const payload = gzipSync(Buffer.from('{"elements":[]}'));
    const entry = (i: number): Entry => ({ lon: 10 + i * 0.01, lat: 50, widthM: 2900, minRank: 3, payload, rawBytes: 15, source: 't', fetchMs: 1 });
    for (let i = 0; i < LIMITS.fetchesPerHour; i++) await store.save(entry(i), 1e9);
    const { deps, calls } = harness(store);
    const r = await answerMap(q, true, deps);
    check(`${label}: after ${LIMITS.fetchesPerHour} new places in an hour further fetches are refused with 429`, r.status === 429 && calls.n === 0);
    const known = await answerMap({ lon: 10, lat: 50, widthM: 2900, minRank: 3 }, true, deps);
    check(`${label}: places already stored are still served then`, known.status === 200 && known.headers['x-streetscript-cache'] === 'hit');
  }
  {
    const store = await makeStore();
    const big = (i: number): Entry => ({ lon: 20 + i * 0.01, lat: 50, widthM: 2900, minRank: 3, payload: Buffer.alloc(1000, i), rawBytes: 1000, source: 't', fetchMs: 1 });
    await store.save(big(0), 2500);
    await sleep(15);
    await store.save(big(1), 2500);
    await sleep(15);
    await store.find(20, 50, 2900, 3); // entry 0 is used again, entry 1 is now the one unused for longest
    await sleep(15);
    await store.save(big(2), 2500);
    const left = [await store.find(20, 50, 2900, 3), await store.find(20.01, 50, 2900, 3), await store.find(20.02, 50, 2900, 3)].map((x) => !!x);
    check(`${label}: a full library drops the entry unused for longest`, left.join() === 'true,false,true', left.join());
    await store.save({ ...big(2), payload: Buffer.alloc(1000, 9) }, 2500);
    const again = await store.find(20.02, 50, 2900, 3);
    check(`${label}: saving the same place again replaces it`, (await store.stats()).places === 2 && again!.payload[0] === 9);
  }
}

await rules('memory', async () => new MemoryStore());

// entries older than 30 days are not served (clock moved in the memory store; the SQL uses the same limit)
{
  let now = Date.now();
  const store = new MemoryStore(() => now);
  const { deps, calls } = harness(store);
  await answerMap(q, true, deps);
  now += 31 * 86400e3;
  const r = await answerMap(q, true, deps);
  check('memory: an entry older than 30 days is fetched anew', r.headers['x-streetscript-cache'] === 'miss' && calls.n === 2);
}

// --- the real SQL --------------------------------------------------------------------------------
const migrations = readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort();
check('migration files are named <14 digits>_<name>.sql', migrations.length > 0 && migrations.every((f) => /^\d{14}_[a-z0-9_]+\.sql$/.test(f)), migrations.join(', '));
const freshDb = async () => {
  const db = new PGlite();
  for (const f of migrations) await db.exec(readFileSync('migrations/' + f, 'utf8'));
  return db;
};
await rules('postgres', async () => new PgStore(await freshDb()));
{
  const db = await freshDb();
  const rls = await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where oid = 'public.map_cache'::regclass`);
  const grants = await db.query(`select 1 from information_schema.role_table_grants where table_name = 'map_cache' and grantee not in (select tableowner from pg_tables where tablename = 'map_cache')`);
  const policies = await db.query(`select 1 from pg_policies where tablename = 'map_cache'`);
  check('postgres: row level security is on, with no grant and no policy (server-only table)', rls.rows[0].relrowsecurity === true && grants.rows.length === 0 && policies.rows.length === 0);
  let refused = false;
  try {
    await db.query(`insert into public.map_cache (lon, lat, width_m, min_rank, payload, raw_bytes, source, fetch_ms) values (500, 0, 2900, 3, '\\x00', 1, 't', 1)`);
  } catch {
    refused = true;
  }
  check('postgres: the table itself refuses impossible coordinates', refused);
  await db.query(`insert into public.map_cache (lon, lat, width_m, min_rank, payload, raw_bytes, source, fetch_ms, created_at) values (30, 50, 2900, 3, '\\x00', 1, 't', 1, now() - interval '31 days')`);
  check('postgres: an entry older than 30 days is not served', (await new PgStore(db).find(30, 50, 2900, 3)) === null);
}

// --- asking the public map servers ---------------------------------------------------------------
{
  const realFetch = globalThis.fetch;
  const seen: string[] = [];
  const stub = (plan: Record<string, (n: number) => Response | Promise<Response>>) => {
    const count: Record<string, number> = {};
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      const host = new URL(url).host;
      count[host] = (count[host] ?? 0) + 1;
      seen.push(host + '#' + count[host] + (new Headers(init?.headers).get('user-agent') ? ' ua' : ''));
      return plan[host](count[host]);
    }) as never;
  };
  const good = () => new Response(JSON.stringify({ elements: [{ type: 'node', id: 1 }] }), { headers: { 'content-type': 'application/json' } });
  const page = () => new Response('<?xml version="1.0"?><html>busy</html>', { status: 200 });
  const servers = ['https://one.example/api', 'https://two.example/api'];
  const quick = { servers, hedgeMs: 40, retryPauseMs: 20 };
  const box: [number, number, number, number] = [8.6, 49.4, 8.7, 49.5];

  stub({ 'one.example': () => new Response('busy', { status: 429 }), 'two.example': () => good() });
  const a = await fetchMapData(box, 3, undefined, { 'User-Agent': 'test' }, quick);
  check('map servers: when the first refuses, the second is asked at once', a.server === 'two.example' && seen.join() === 'one.example#1 ua,two.example#1 ua', seen.join());

  seen.length = 0;
  stub({ 'one.example': (n) => (n === 1 ? new Response('busy', { status: 504 }) : good()), 'two.example': () => page() });
  const b = await fetchMapData(box, 3, undefined, {}, quick);
  check('map servers: when all fail, they are asked a second time and a recovered server answers', b.server === 'one.example' && seen.length === 3, seen.join());

  seen.length = 0;
  stub({ 'one.example': () => new Response('busy', { status: 504 }), 'two.example': () => page() });
  let message = '';
  await fetchMapData(box, 3, undefined, {}, quick).catch((e) => (message = e.message));
  check('map servers: after two rounds the error names every server and its reason', seen.length === 4 && message.includes('one.example: status 504') && message.includes('two.example: an error page'), message);

  seen.length = 0;
  stub({ 'one.example': () => new Promise<Response>((r) => setTimeout(() => r(good()), 120)), 'two.example': () => good() });
  const c = await fetchMapData(box, 3, undefined, {}, quick);
  check('map servers: a slow first server is overtaken by the second', c.server === 'two.example');
  globalThis.fetch = realFetch;
}

// --- routing -------------------------------------------------------------------------------------
{
  const { deps } = harness(new MemoryStore());
  const ok = () => Promise.resolve(deps);
  check('route: unknown paths give 404', (await route('GET', '/api/other', '', ok)).status === 404);
  check('route: writing methods give 405', (await route('POST', '/api/map?lon=8.7&lat=49.41&w=2900&rank=3', '', ok)).status === 405);
  check('route: a bad question gives 400', (await route('GET', '/api/map?lon=8.7', '', ok)).status === 400);
  const good = await route('GET', '/api/map?lon=8.7&lat=49.41&w=2900&rank=3', 'gzip, br', ok);
  check('route: a good question gives the map', good.status === 200 && good.headers['content-encoding'] === 'gzip');
  const stats = await route('GET', '/api/stats', '', ok);
  check('route: statistics are served', stats.status === 200 && JSON.parse(stats.body.toString()).places === 1);
  let tries = 0;
  const broken = () => (tries++, Promise.reject(new Error('database is paused')));
  const down = await route('GET', '/api/stats', '', broken);
  const downAgain = await route('GET', '/api/map?lon=8.7&lat=49.41&w=2900&rank=3', '', broken);
  check('route: without a database the answer is 503, and the next visitor does not wait for the same failure', down.status === 503 && downAgain.status === 503 && tries === 1);
  resetPause();
  const brokenStore = { ...new MemoryStore(), find: () => Promise.reject(new Error('connection refused')) } as unknown as Store;
  const lost = await route('GET', '/api/map?lon=8.7&lat=49.41&w=2900&rank=3', '', () => Promise.resolve({ ...deps, store: brokenStore }));
  check('route: a database failure during a request gives 503', lost.status === 503);
  resetPause();
}

// --- the browser's choice between the library and the public servers ------------------------------
{
  const after = <T>(ms: number, v: T, fail = false) => (signal: AbortSignal) =>
    new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => (fail ? reject(new Error('failed')) : resolve(v)), ms);
      signal.addEventListener('abort', () => (clearTimeout(t), reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    });
  let secondRan = false;
  const fast = await hedge(after(10, 'library'), (s) => ((secondRan = true), after(10, 'direct')(s)), 60);
  await sleep(80);
  check('hedge: a quick library answer wins and the public servers are never asked', fast.from === 'first' && !secondRan);
  const t0 = Date.now();
  const failing = await hedge(after(10, 'library', true), after(10, 'direct'), 5000);
  check('hedge: when the library fails the public servers are asked at once', failing.from === 'second' && Date.now() - t0 < 500);
  const slow = await hedge(after(300, 'library'), after(20, 'direct'), 40);
  check('hedge: when the library is slow the public servers are asked too and may win', slow.from === 'second');
  const lateWin = await hedge(after(80, 'library'), after(300, 'direct'), 40);
  check('hedge: the library can still win after the public servers were asked', lateWin.from === 'first');
  const lateRescue = await hedge(after(120, 'library'), after(10, 'direct', true), 40);
  check('hedge: a failing public server does not spoil a slow library answer', lateRescue.from === 'first');
  let bothFailed = false;
  await hedge(after(10, 'a', true), after(10, 'b', true), 40).catch(() => (bothFailed = true));
  check('hedge: when both fail the error is reported', bothFailed);
  const ctl = new AbortController();
  let aborted = false;
  const p = hedge(after(200, 'a'), after(200, 'b'), 20, ctl.signal).catch((e) => (aborted = e.name === 'AbortError'));
  setTimeout(() => ctl.abort(), 50);
  await p;
  check('hedge: a new search cancels the running one', aborted);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);
