// Text measuring with the real font files, so the layout is the same in the browser and in tests.
// @ts-ignore opentype.js ships without matching type declarations for this version
import * as opentypeNs from 'opentype.js';

// the package exposes `parse` directly in bundlers and under `default` in Node
const opentype: any = (opentypeNs as any).parse ? opentypeNs : (opentypeNs as any).default;

export interface FontFile {
  weight: number;
  /** font bytes in a format opentype.js can read (TTF, OTF or WOFF) */
  data: ArrayBuffer;
}

export interface FontSet {
  family: string;
  /** @font-face rules with the fonts embedded, placed inside the SVG so it renders the same everywhere */
  css: string;
  measure: (text: string, weight: number, size: number, trackingEm?: number) => number;
}

interface Parsed {
  weight: number;
  font: any;
}

export function buildFontSet(family: string, files: FontFile[], css: string): FontSet {
  const parsed: Parsed[] = files.map((f) => ({ weight: f.weight, font: opentype.parse(f.data) }));
  const cache = new Map<string, number>();
  const advance = (ch: string, weight: number): number => {
    const key = weight + ch;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let adv = 0.56; // fallback for characters the font does not have (drawn with a system font)
    for (const p of parsed) {
      if (p.weight !== weight) continue;
      const idx = p.font.charToGlyphIndex(ch);
      if (idx > 0) {
        adv = p.font.glyphs.get(idx).advanceWidth / p.font.unitsPerEm;
        break;
      }
    }
    cache.set(key, adv);
    return adv;
  };
  return {
    family,
    css,
    measure: (text, weight, size, trackingEm = 0) => {
      let w = 0;
      let n = 0;
      for (const ch of text) {
        w += advance(ch, weight);
        n++;
      }
      return (w + Math.max(0, n - 1) * trackingEm) * size;
    },
  };
}

export const escapeXml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
