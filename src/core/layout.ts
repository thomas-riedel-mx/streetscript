// Poster layout and the street classes an area needs. Kept apart from the drawing code so that the
// server can use the same rules without loading the typeface code.
import { Rect } from './geom';

export const POSTER = { width: 1000, height: 1414, margin: 46, titleBlock: 196 };

export function mapRect(width = POSTER.width, height = POSTER.height): Rect {
  return { x0: POSTER.margin, y0: POSTER.margin, x1: width - POSTER.margin, y1: height - POSTER.margin - POSTER.titleBlock };
}
export function mapAspect(width = POSTER.width, height = POSTER.height): number {
  const r = mapRect(width, height);
  return (r.x1 - r.x0) / (r.y1 - r.y0);
}

export function minRankFor(mpu: number, detail: number): number {
  let r: number;
  if (mpu < 3.6) r = 1;
  else if (mpu < 5.5) r = 3;
  else if (mpu < 8) r = 4;
  else if (mpu < 12) r = 5;
  else if (mpu < 18) r = 6;
  else r = 7;
  return Math.max(1, Math.min(8, r - detail));
}
