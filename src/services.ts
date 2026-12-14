// Talks to the two public OpenStreetMap services the app needs: place search and map data.
import { fetchMapData, MapAnswer } from './core/mapfetch';
import { displayName } from './core/overpass';

export { fetchMapData };
export type { MapAnswer };

export interface PlaceHit {
  label: string;
  name: string;
  lon: number;
  lat: number;
}

/** Place search with Nominatim. Called only when the visitor submits the search, never while typing. */
export async function searchPlace(query: string): Promise<PlaceHit[]> {
  const url = 'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&addressdetails=0&namedetails=1&q=' + encodeURIComponent(query);
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('The place search answered with ' + res.status);
  const rows = (await res.json()) as { display_name: string; name?: string; namedetails?: Record<string, string> | null; lon: string; lat: string }[];
  return rows.map((r) => hitFrom(r));
}

/** One search result. The poster title is the Latin version of the name when the local name is in another script. */
export function hitFrom(r: { display_name: string; name?: string; namedetails?: Record<string, string> | null; lon: string; lat: string }): PlaceHit {
  const local = r.name || r.display_name.split(',')[0];
  const name = displayName({ ...(r.namedetails ?? {}), name: local });
  return {
    label: name === local ? r.display_name : name + ' · ' + r.display_name,
    name,
    lon: Number(r.lon),
    lat: Number(r.lat),
  };
}

