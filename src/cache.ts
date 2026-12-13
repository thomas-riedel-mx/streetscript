// Keeps downloaded map data in this browser (IndexedDB), so that a place is fetched only once.
import { MapData } from './core/overpass';

export interface CachedMap {
  key: string;
  lon: number;
  lat: number;
  widthM: number;
  minRank: number;
  saved: number;
  data: MapData;
}

const DB = 'streetscript';
const STORE = 'maps';
const MAX_ENTRIES = 12;
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function all(db: IDBDatabase): Promise<CachedMap[]> {
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE).objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result as CachedMap[]);
    req.onerror = () => reject(req.error);
  });
}

/** Stored data that covers the wanted area and street classes, or null. Never throws. */
export async function findCached(lon: number, lat: number, widthM: number, minRank: number): Promise<CachedMap | null> {
  try {
    const db = await open();
    const now = Date.now();
    const rows = await all(db).finally(() => db.close()); // an open connection would block other tabs
    const hits = rows.filter(
      (e) =>
        Math.abs(e.lon - lon) < 1e-4 && Math.abs(e.lat - lat) < 1e-4 && e.widthM >= widthM && e.minRank <= minRank && now - e.saved < MAX_AGE_MS,
    );
    hits.sort((a, b) => a.widthM - b.widthM);
    return hits[0] ?? null;
  } catch {
    return null;
  }
}

/** Store map data and keep only the newest entries. Never throws: the cache is a convenience. */
export async function saveCached(lon: number, lat: number, widthM: number, minRank: number, data: MapData): Promise<void> {
  try {
    const db = await open();
    const entry: CachedMap = { key: `${lon.toFixed(4)},${lat.toFixed(4)},${widthM},${minRank}`, lon, lat, widthM, minRank, saved: Date.now(), data };
    const old = (await all(db)).sort((a, b) => b.saved - a.saved).slice(MAX_ENTRIES - 1);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      for (const o of old) store.delete(o.key);
      store.put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    }).finally(() => db.close());
  } catch {
    /* private mode or a full disk: carry on without the cache */
  }
}
