// The app's small server: the shared map library behind /api. Everything else is the static site.
// It runs on AWS Amplify's Node.js runtime and listens where the platform tells it to.
import { createServer } from 'node:http';
import pg from 'pg';
import { createDatabaseConnector } from '@aws-amplifygen3/db-js';
import { fetchMapData } from '../src/core/mapfetch';
import { Deps, route } from './mapcache';
import { PgStore } from './store';

const USER_AGENT = 'Streetscript/0.2 (+https://github.com/thomas-riedel-mx/streetscript)';

let ready: Promise<Deps> | null = null;
/** Connects to the app's database on first use. No password is stored anywhere: the platform signs the login. */
function deps(): Promise<Deps> {
  ready ??= (async () => {
    const config = await createDatabaseConnector().pgConfig();
    const pool = new pg.Pool({ ...config, max: 2, connectionTimeoutMillis: 8000 });
    pool.on('error', (err) => console.log(JSON.stringify({ at: 'pool', outcome: 'error', error: err.message.slice(0, 200) })));
    return {
      store: new PgStore(pool),
      fetchMap: (bbox, minRank, signal) => fetchMapData(bbox, minRank, signal, { 'User-Agent': USER_AGENT }),
      log: (line) => console.log(JSON.stringify(line)),
    } satisfies Deps;
  })();
  ready.catch(() => (ready = null)); // try again on the next request
  return ready;
}

createServer((req, res) => {
  route(req.method ?? 'GET', req.url ?? '/', String(req.headers['accept-encoding'] ?? ''), deps)
    .catch((err) => {
      console.log(JSON.stringify({ at: 'server', outcome: 'error', error: String(err?.message).slice(0, 200) }));
      return { status: 500, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: Buffer.from('{"error":"server_error"}') };
    })
    .then((reply) => {
      res.writeHead(reply.status, { ...reply.headers, 'content-length': String(reply.body.length) });
      res.end(req.method === 'HEAD' ? undefined : reply.body);
    });
}).listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
