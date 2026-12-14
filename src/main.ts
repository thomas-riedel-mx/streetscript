import '@fontsource/barlow-condensed/500.css';
import '@fontsource/barlow-condensed/600.css';
import './style.css';
import { bboxAround } from './core/geom';
import { MapData, parseOverpass } from './core/overpass';
import { mapAspect, mapRect, minRankFor, renderPoster, RenderStats, THEMES, Theme } from './core/render';
import { FontSet } from './core/text';
import { findCached, saveCached } from './cache';
import { loadFonts } from './fonts';
import { hedge } from './core/hedge';
import { fetchMapData, PlaceHit, searchPlace } from './services';
import { fetchShared, fetchStats } from './shared';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface State {
  lon: number;
  lat: number;
  widthM: number;
  data: MapData | null;
  /** the area the loaded data covers, so that changing letters or colours needs no new download */
  dataWidthM: number;
  /** the smallest street class the loaded data contains */
  dataMinRank: number;
  theme: Theme;
  svg: string;
}

const DEMO = { lon: 7.4245, lat: 43.7385, widthM: 2900, title: 'Monaco', sea: 'Mer Méditerranée' };

const state: State = { lon: DEMO.lon, lat: DEMO.lat, widthM: DEMO.widthM, data: null, dataWidthM: 0, dataMinRank: 1, theme: THEMES[0], svg: '' };
let fonts: FontSet;

const poster = $('poster');
const status = $('status');
const title = $<HTMLInputElement>('title');
const subtitle = $<HTMLInputElement>('subtitle');
const sea = $<HTMLInputElement>('sea');
const detail = $<HTMLSelectElement>('detail');
const scale = $<HTMLInputElement>('scale');
const width = $<HTMLInputElement>('width');

function say(text: string, error = false) {
  status.textContent = text;
  status.classList.toggle('error', error);
}

function coords(lat: number, lon: number): string {
  const f = (v: number, pos: string, neg: string) => `${Math.abs(v).toFixed(4)}° ${v >= 0 ? pos : neg}`;
  return `${f(lat, 'N', 'S')} · ${f(lon, 'E', 'W')}`;
}

/** How long the shared library may take before the browser also asks the public map servers itself. */
const SHARED_PATIENCE_MS = 8000;
const seconds = (ms: number) => (ms < 9500 ? (ms / 1000).toFixed(1) : (ms / 1000).toFixed(0));
function ago(d: Date): string {
  const days = Math.floor((Date.now() - d.getTime()) / 86400e3);
  return days <= 0 ? 'first drawn today' : days === 1 ? 'first drawn yesterday' : `first drawn ${days} days ago`;
}
async function showLibrary() {
  const s = await fetchStats();
  $('library').textContent = s ? `Shared library: ${s.places.toLocaleString('en')} ${s.places === 1 ? 'place' : 'places'} drawn so far, reused ${s.hits.toLocaleString('en')} times. ` : '';
}

/** The smallest street class needed for an area of this width with the chosen detail setting. */
function neededRank(widthM: number): number {
  const r = mapRect();
  return minRankFor(widthM / (r.x1 - r.x0), Number(detail.value));
}

function describe(s: RenderStats): string {
  return `${s.streetNames.toLocaleString('en')} street names, ${s.characters.toLocaleString('en')} letters. One poster unit is about ${s.mpu.toFixed(1)} m.`;
}

function draw() {
  if (!state.data) return;
  const bbox = bboxAround(state.lon, state.lat, state.widthM, mapAspect());
  const { svg, stats } = renderPoster(state.data, {
    bbox,
    title: title.value || ' ',
    subtitle: subtitle.value,
    seaLabel: sea.value.trim(),
    theme: state.theme,
    fonts,
    detail: Number(detail.value),
    textScale: Number(scale.value),
  });
  state.svg = svg;
  poster.innerHTML = svg;
  if (stats.streetNames === 0) say('No named streets were found in this area. Try a larger area or another place.', true);
  else say(describe(stats));
}

function syncOutputs() {
  $('widthOut').textContent = (Number(width.value) / 1000).toFixed(1) + ' km wide';
  $('scaleOut').textContent = Math.round(Number(scale.value) * 100) + ' %';
}

/** On a narrow screen the poster sits above the controls; bring it back into view after a new drawing. */
function revealPoster() {
  if (window.matchMedia('(max-width: 860px)').matches) poster.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function loadDemo(reveal = false) {
  say('Loading the Monaco demo …');
  poster.classList.add('busy');
  try {
    const json = await (await fetch(import.meta.env.BASE_URL + 'demo/monaco.json')).json();
    state.data = parseOverpass(json);
    state.lon = DEMO.lon;
    state.lat = DEMO.lat;
    state.widthM = DEMO.widthM;
    state.dataWidthM = 6000; // the demo file covers the whole principality and its neighbours
    state.dataMinRank = 1;
    width.value = String(DEMO.widthM);
    title.value = DEMO.title;
    subtitle.value = coords(DEMO.lat, DEMO.lon);
    sea.value = DEMO.sea;
    syncOutputs();
    draw();
    if (reveal) revealPoster();
  } catch (err) {
    say('The demo could not be loaded: ' + (err as Error).message, true);
  } finally {
    poster.classList.remove('busy');
  }
}

let running: AbortController | null = null;
async function loadPlace() {
  running?.abort();
  running = new AbortController();
  const drawButton = $<HTMLButtonElement>('draw');
  state.widthM = Number(width.value);
  const bbox = bboxAround(state.lon, state.lat, state.widthM, mapAspect());
  const rank = neededRank(state.widthM);
  poster.classList.add('busy');
  drawButton.disabled = true;
  const drawLabel = drawButton.textContent;
  drawButton.textContent = 'Fetching …';
  try {
    const cached = await findCached(state.lon, state.lat, state.widthM, rank);
    if (cached) {
      state.data = cached.data;
      state.dataWidthM = cached.widthM;
      state.dataMinRank = cached.minRank;
      draw();
      say(status.textContent + ' Loaded from this browser, no download needed.');
      revealPoster();
      return;
    }
    say('Fetching the streets … a place nobody has drawn before takes a few seconds, sometimes half a minute; every later visit is immediate.');
    // The shared library on the app's server first. It fetches a new place itself and keeps it for everyone.
    // When it fails, or after SHARED_PATIENCE_MS without an answer, the browser asks the public servers too.
    const got = await hedge(
      (signal) => fetchShared(state.lon, state.lat, state.widthM, rank, signal),
      (signal) => fetchMapData(bbox, rank, signal),
      SHARED_PATIENCE_MS,
      running.signal,
    );
    let note: string;
    if (got.from === 'first') {
      const a = got.value;
      state.data = parseOverpass(a.json as never);
      state.dataWidthM = a.widthM;
      state.dataMinRank = a.minRank;
      if (a.hit) note = ` Loaded in ${seconds(a.ms)} s from the shared library${a.created ? ' (' + ago(a.created) + ')' : ''}.`;
      else note = ` Fetched in ${seconds(a.ms)} s${a.source ? ' from ' + a.source : ''}${a.stored ? ' and added to the shared library: the next visitor gets this place at once' : ''}.`;
      void showLibrary();
    } else {
      const a = got.value;
      state.data = parseOverpass(a.json as never);
      state.dataWidthM = state.widthM;
      state.dataMinRank = rank;
      note = ` Fetched in ${seconds(a.ms)} s from ${a.server}.`;
    }
    void saveCached(state.lon, state.lat, state.dataWidthM, state.dataMinRank, state.data);
    draw();
    say(status.textContent + note);
    revealPoster();
  } catch (err) {
    if ((err as Error).name !== 'AbortError')
      say('The map data could not be fetched (' + (err as Error).message + '). The public map servers are sometimes busy; please try again in a moment.', true);
  } finally {
    poster.classList.remove('busy');
    drawButton.disabled = false;
    drawButton.textContent = drawLabel;
  }
}

function choose(hit: PlaceHit) {
  state.lon = hit.lon;
  state.lat = hit.lat;
  title.value = hit.name;
  subtitle.value = coords(hit.lat, hit.lon);
  sea.value = '';
  $('hits').hidden = true;
  void loadPlace();
}

function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

const fileBase = () => (title.value.trim() || 'poster').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'poster';

async function exportPng() {
  if (!state.svg) return;
  say('Preparing the image …');
  const url = URL.createObjectURL(new Blob([state.svg], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    await new Promise<void>((ok, fail) => {
      img.onload = () => ok();
      img.onerror = () => fail(new Error('the browser could not rasterise the poster'));
      img.src = url;
    });
    const k = 3; // 3000 x 4242 pixels: enough for a 25 x 36 cm print at 300 dpi
    const canvas = document.createElement('canvas');
    canvas.width = 1000 * k;
    canvas.height = 1414 * k;
    canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png'));
    if (!blob) throw new Error('the browser could not create the image');
    download(fileBase() + '-streetscript.png', blob);
    say('Image saved (3000 × 4242 pixels).');
  } catch (err) {
    say('The image export failed: ' + (err as Error).message, true);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function setupThemes() {
  const box = $('themes');
  for (const t of THEMES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(t === state.theme));
    b.innerHTML = `<span class="swatch" style="background:${t.bg}"></span>${t.label}`;
    b.addEventListener('click', () => {
      state.theme = t;
      box.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    });
    box.appendChild(b);
  }
}

async function start() {
  syncOutputs();
  setupThemes();
  say('Loading the typeface …');
  fonts = await loadFonts();

  $('search').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const q = $<HTMLInputElement>('q').value.trim();
    const list = $('hits');
    if (!q) return;
    say('Searching …');
    try {
      const hits = await searchPlace(q);
      list.innerHTML = '';
      if (!hits.length) {
        list.hidden = true;
        say('Nothing found for “' + q + '”. Try a different spelling or add the country.', true);
        return;
      }
      for (const h of hits) {
        const li = document.createElement('li');
        li.tabIndex = 0;
        li.textContent = h.label;
        li.addEventListener('click', () => choose(h));
        li.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') choose(h);
        });
        list.appendChild(li);
      }
      list.hidden = false;
      say('Pick the place you mean.');
    } catch (err) {
      say('The place search is not reachable right now (' + (err as Error).message + ').', true);
    }
  });

  $('draw').addEventListener('click', () => void loadPlace());
  $('demo').addEventListener('click', () => void loadDemo(true));
  $('svg').addEventListener('click', () => {
    if (state.svg) download(fileBase() + '-streetscript.svg', new Blob([state.svg], { type: 'image/svg+xml' }));
  });
  $('png').addEventListener('click', () => void exportPng());

  width.addEventListener('input', () => {
    syncOutputs();
    // zooming in needs no new data; zooming out beyond what is loaded does
    const w = Number(width.value);
    if (state.data && w <= state.dataWidthM && neededRank(w) >= state.dataMinRank) {
      state.widthM = w;
      draw();
    } else say(w > state.dataWidthM ? 'Press “Draw this place” to fetch the larger area.' : 'Press “Draw this place” to fetch the small streets for this close-up.');
  });
  scale.addEventListener('input', () => {
    syncOutputs();
    draw();
  });
  for (const el of [title, subtitle, sea]) el.addEventListener('input', () => draw());
  detail.addEventListener('change', () => {
    if (state.data && neededRank(state.widthM) < state.dataMinRank) say('Press “Draw this place” to fetch the smaller streets.');
    else draw();
  });

  void showLibrary();
  await loadDemo();
}

void start();
