// Where the shared map library lives. The real store is the app's Postgres database on AWS Amplify;
// the memory store has the same behaviour and is what the self-tests run against.

export interface Entry {
  lon: number;
  lat: number;
  widthM: number;
  minRank: number;
  /** gzip-compressed JSON */
  payload: Buffer;
  rawBytes: number;
  source: string;
  fetchMs: number;
}

export interface Found {
  widthM: number;
  minRank: number;
  payload: Buffer;
  source: string;
  createdAt: Date;
}

export interface Stats {
  places: number;
  bytes: number;
  hits: number;
}

export interface Store {
  /** The smallest stored area around this centre that covers the wanted width and street classes. */
  find(lon: number, lat: number, widthM: number, minRank: number): Promise<Found | null>;
  /** Store an entry, then drop the entries unused for longest until the library fits `maxBytes`. */
  save(entry: Entry, maxBytes: number): Promise<void>;
  /** How many entries were created in the last hour: the brake on fetches from the public servers. */
  createdLastHour(): Promise<number>;
  stats(): Promise<Stats>;
}

export const MAX_AGE_DAYS = 30;
/** Two centres closer than this (in degrees, about 10 m) are the same place. */
export const SAME_PLACE = 1e-4;
export const round4 = (v: number) => Math.round(v * 1e4) / 1e4;

interface MemoryRow extends Entry {
  createdAt: number;
  lastUsedAt: number;
  hits: number;
}

export class MemoryStore implements Store {
  rows: MemoryRow[] = [];
  constructor(private now: () => number = Date.now) {}

  async find(lon: number, lat: number, widthM: number, minRank: number): Promise<Found | null> {
    const t = this.now();
    const hits = this.rows.filter(
      (r) =>
        Math.abs(r.lon - round4(lon)) <= SAME_PLACE + 1e-9 &&
        Math.abs(r.lat - round4(lat)) <= SAME_PLACE + 1e-9 &&
        r.widthM >= widthM &&
        r.minRank <= minRank &&
        t - r.createdAt < MAX_AGE_DAYS * 86400e3,
    );
    hits.sort((a, b) => a.widthM - b.widthM || b.minRank - a.minRank);
    const r = hits[0];
    if (!r) return null;
    r.hits++;
    r.lastUsedAt = t;
    return { widthM: r.widthM, minRank: r.minRank, payload: r.payload, source: r.source, createdAt: new Date(r.createdAt) };
  }

  async save(e: Entry, maxBytes: number): Promise<void> {
    const t = this.now();
    const key = (r: Entry) => `${round4(r.lon)},${round4(r.lat)},${r.widthM},${r.minRank}`;
    this.rows = this.rows.filter((r) => key(r) !== key(e));
    this.rows.push({ ...e, lon: round4(e.lon), lat: round4(e.lat), createdAt: t, lastUsedAt: t, hits: 0 });
    const byUse = [...this.rows].sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    let sum = 0;
    const keep = new Set<MemoryRow>();
    for (const r of byUse) {
      sum += r.payload.length;
      if (sum <= maxBytes) keep.add(r);
    }
    this.rows = this.rows.filter((r) => keep.has(r));
  }

  async createdLastHour(): Promise<number> {
    const t = this.now();
    return this.rows.filter((r) => t - r.createdAt < 3600e3).length;
  }

  async stats(): Promise<Stats> {
    return {
      places: this.rows.length,
      bytes: this.rows.reduce((s, r) => s + r.payload.length, 0),
      hits: this.rows.reduce((s, r) => s + r.hits, 0),
    };
  }
}

/** The few methods of a `pg` pool the store needs. */
export interface Sql {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>;
}

export class PgStore implements Store {
  constructor(private db: Sql) {}

  async find(lon: number, lat: number, widthM: number, minRank: number): Promise<Found | null> {
    // one statement: pick the entry and count the use
    const { rows } = await this.db.query(
      `update public.map_cache c
          set hits = c.hits + 1, last_used_at = now()
        where c.id = (
          select id from public.map_cache
           where lon between $1::numeric - ${SAME_PLACE} and $1::numeric + ${SAME_PLACE}
             and lat between $2::numeric - ${SAME_PLACE} and $2::numeric + ${SAME_PLACE}
             and width_m >= $3 and min_rank <= $4
             and created_at > now() - interval '${MAX_AGE_DAYS} days'
           order by width_m asc, min_rank desc
           limit 1)
        returning c.width_m, c.min_rank, c.payload, c.source, c.created_at`,
      [round4(lon), round4(lat), widthM, minRank],
    );
    const r = rows[0];
    if (!r) return null;
    return { widthM: r.width_m, minRank: r.min_rank, payload: Buffer.isBuffer(r.payload) ? r.payload : Buffer.from(r.payload), source: r.source, createdAt: new Date(r.created_at) };
  }

  async save(e: Entry, maxBytes: number): Promise<void> {
    await this.db.query(
      `insert into public.map_cache (lon, lat, width_m, min_rank, payload, raw_bytes, source, fetch_ms)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict (lon, lat, width_m, min_rank) do update
         set payload = excluded.payload, raw_bytes = excluded.raw_bytes, source = excluded.source,
             fetch_ms = excluded.fetch_ms, created_at = now(), last_used_at = now()`,
      [round4(e.lon), round4(e.lat), e.widthM, e.minRank, e.payload, e.rawBytes, e.source, e.fetchMs],
    );
    await this.db.query(
      `delete from public.map_cache where id in (
         select id from (
           select id, sum(octet_length(payload)) over (order by last_used_at desc, id desc) as running
             from public.map_cache) t
          where running > $1)`,
      [maxBytes],
    );
  }

  async createdLastHour(): Promise<number> {
    const { rows } = await this.db.query(`select count(*)::int as n from public.map_cache where created_at > now() - interval '1 hour'`);
    return rows[0].n;
  }

  async stats(): Promise<Stats> {
    const { rows } = await this.db.query(
      `select count(*)::int as places, coalesce(sum(octet_length(payload)), 0)::bigint as bytes, coalesce(sum(hits), 0)::bigint as hits from public.map_cache`,
    );
    return { places: rows[0].places, bytes: Number(rows[0].bytes), hits: Number(rows[0].hits) };
  }
}
