/**
 * Thumbnails and previews, drawn from the decoded pixels. Re-encoding through a
 * canvas writes a fresh JPEG with no EXIF, XMP or maker notes, so these carry no
 * location, camera serial or editing history.
 */

/** Longest edge of a grid thumbnail. */
export const THUMB_EDGE = 400;
/** Longest edge of a full-screen preview. */
export const PREVIEW_EDGE = 2048;
const THUMB_QUALITY = 0.8;
const PREVIEW_QUALITY = 0.85;

export interface Rendered {
  /** Original's pixel size, after EXIF rotation. */
  width: number;
  height: number;
  thumb: Blob;
  preview: Blob;
}

/** Scale to fit within `max` on the longest edge, never enlarging. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Halve until within 2× of the target, then draw at the target: much sharper than one big step. */
function downscale(source: CanvasImageSource, width: number, height: number, target: { width: number; height: number }): HTMLCanvasElement {
  let current: CanvasImageSource = source;
  let w = width;
  let h = height;
  while (w / 2 >= target.width && h / 2 >= target.height) {
    w = Math.round(w / 2);
    h = Math.round(h / 2);
    current = draw(current, w, h);
  }
  return draw(current, target.width, target.height);
}

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser can't draw images");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(source, 0, 0, width, height);
  return canvas;
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Couldn't encode the image"))), "image/jpeg", quality),
  );
}

/** Decode once, then make the preview, and the thumbnail from the preview. */
export async function renderVersions(file: Blob): Promise<Rendered> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const { width, height } = bitmap;
    const previewSize = fitWithin(width, height, PREVIEW_EDGE);
    const previewCanvas = downscale(bitmap, width, height, previewSize);
    const thumbCanvas = downscale(previewCanvas, previewSize.width, previewSize.height, fitWithin(width, height, THUMB_EDGE));
    const [preview, thumb] = await Promise.all([encode(previewCanvas, PREVIEW_QUALITY), encode(thumbCanvas, THUMB_QUALITY)]);
    // Release the canvases' pixel memory straight away; phones are tight on it.
    previewCanvas.width = previewCanvas.height = thumbCanvas.width = thumbCanvas.height = 0;
    return { width, height, thumb, preview };
  } finally {
    bitmap.close();
  }
}
