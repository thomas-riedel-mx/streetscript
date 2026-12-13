// Loads the bundled font in the browser: the WOFF files for measuring, WOFF2 embedded in the poster.
import latin500 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-500-normal.woff?url';
import latinExt500 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-ext-500-normal.woff?url';
import latin600 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff?url';
import latinExt600 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-ext-600-normal.woff?url';
import latin500w2 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-500-normal.woff2?inline';
import latinExt500w2 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-ext-500-normal.woff2?inline';
import latin600w2 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2?inline';
import latinExt600w2 from '@fontsource/barlow-condensed/files/barlow-condensed-latin-ext-600-normal.woff2?inline';
import { buildFontSet, FontSet } from './core/text';

const LATIN =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';

const face = (weight: number, dataUri: string, range: string) =>
  `@font-face{font-family:'Barlow Condensed';font-style:normal;font-weight:${weight};src:url(${dataUri}) format('woff2');unicode-range:${range}}`;

export async function loadFonts(): Promise<FontSet> {
  const get = async (url: string) => (await fetch(url)).arrayBuffer();
  const [a, b, c, d] = await Promise.all([get(latin500), get(latinExt500), get(latin600), get(latinExt600)]);
  const css =
    face(500, latin500w2, LATIN) + face(500, latinExt500w2, LATIN_EXT) + face(600, latin600w2, LATIN) + face(600, latinExt600w2, LATIN_EXT);
  return buildFontSet(
    'Barlow Condensed',
    [
      { weight: 500, data: a },
      { weight: 500, data: b },
      { weight: 600, data: c },
      { weight: 600, data: d },
    ],
    css,
  );
}
