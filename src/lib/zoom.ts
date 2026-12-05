/**
 * Zoom and pan for the full-screen photo. A view is a scale plus an offset of
 * the image's centre, in screen pixels; points are measured from the centre of
 * the image's box.
 */

export interface View {
  scale: number;
  x: number;
  y: number;
}

export const MAX_SCALE = 6;
/** Scale a double tap zooms to. */
export const TAP_SCALE = 2.5;
export const FIT: View = { scale: 1, x: 0, y: 0 };

/** Keep the scale in range and the image covering its box, so it can't be dragged away. */
export function clampView(v: View, width: number, height: number): View {
  const scale = Math.min(MAX_SCALE, Math.max(1, v.scale));
  if (scale === 1) return FIT;
  const maxX = (width * (scale - 1)) / 2;
  const maxY = (height * (scale - 1)) / 2;
  return { scale, x: Math.min(maxX, Math.max(-maxX, v.x)), y: Math.min(maxY, Math.max(-maxY, v.y)) };
}

/** Change the scale while keeping the point (px, py) where it is on screen. */
export function zoomAbout(v: View, scale: number, px: number, py: number): View {
  const k = scale / v.scale;
  return { scale, x: px - (px - v.x) * k, y: py - (py - v.y) * k };
}
