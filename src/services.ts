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

const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];

/** Map data for one box from the Overpass API; tries a second public server when the first is busy. */
export async function fetchMapData(bbox: BBox, signal?: AbortSignal): Promise<unknown> {
  const body = 'data=' + encodeURIComponent(overpassQuery(bbox));
  let lastError: unknown = new Error('No map server answered');
  for (const url of OVERPASS) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal,
      });
      if (!res.ok) throw new Error('The map server answered with ' + res.status);
      const json = await res.json();
      if (!json || !Array.isArray(json.elements)) throw new Error('The map server sent an unexpected answer');
      return json;
    } catch (err) {
      if ((err as Error).name === 'AbortError') throw err;
      lastError = err;
    }
  }
  throw lastError;
}
