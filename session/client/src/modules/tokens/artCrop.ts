// The geometry and drawing behind the token picture editor (`TokenArtEditor.tsx`): where a
// picture sits inside the token's circle, and the 512 px square it is saved as. A frame need not
// be square: the campaign cover uses the same helpers with a wide frame.

/** The side of the saved picture, in pixels. */
export const ART_PX = 512;
/** The upload route's cap (`POST /api/campaigns/:id/assets`). */
export const ART_CAP_BYTES = 2 * 1024 * 1024;
export const MAX_ZOOM = 4;

/** The ten ring colours offered, then "no ring". The first eight are the seat colours. */
export const RING_COLOURS = [
  '#2f7dd1',
  '#c2410c',
  '#15803d',
  '#9333ea',
  '#be185d',
  '#0f766e',
  '#a16207',
  '#4f46e5',
  '#e5e5e5',
  '#262626',
] as const;
export const NO_RING = 'none';

/**
 * How the picture sits in the frame: `zoom` 1 just covers it, and `x`, `y` move the picture's
 * centre from the frame's, `x` in frame widths and `y` in frame heights (for the token's circle,
 * both are its diameter).
 */
export interface Crop {
  zoom: number;
  x: number;
  y: number;
}

export const CENTRED: Crop = { zoom: 1, x: 0, y: 0 };

/** Where to draw a `w` by `h` picture so it fills a `width` by `height` frame (a square by default) as `crop` says. */
export function coverRect(w: number, h: number, crop: Crop, width: number, height = width): { x: number; y: number; w: number; h: number } {
  const scale = Math.max(width / Math.max(1, w), height / Math.max(1, h)) * crop.zoom;
  const dw = w * scale;
  const dh = h * scale;
  return { x: width / 2 + crop.x * width - dw / 2, y: height / 2 + crop.y * height - dh / 2, w: dw, h: dh };
}

/** Keeps the zoom in range and the picture over the whole frame; `aspect` is the frame's width over its height. */
export function clampCrop(w: number, h: number, crop: Crop, aspect = 1): Crop {
  const zoom = Math.min(MAX_ZOOM, Math.max(1, crop.zoom));
  // The picture's size in frame heights at this zoom.
  const fit = Math.max(aspect / Math.max(1, w), 1 / Math.max(1, h)) * zoom;
  const maxX = ((w * fit) / aspect - 1) / 2;
  const maxY = (h * fit - 1) / 2;
  const clamp = (v: number, m: number) => Math.min(m, Math.max(-m, v)) || 0;
  return { zoom, x: clamp(crop.x, maxX), y: clamp(crop.y, maxY) };
}

/** What to draw and how: the frame's size in pixels, and the WebP qualities to try in turn. */
export interface ArtSize {
  width: number;
  height: number;
  /** Tried in order until one comes in under the cap. */
  qualities: readonly number[];
  /**
   * What to encode as instead when the browser cannot encode WebP (it hands back PNG, which takes
   * no quality, so the steps would make the same file each time). Absent: the PNG is kept.
   */
  fallbackType?: 'image/jpeg';
}

/** The token picture: a 512 px square at one quality. */
export const TOKEN_ART: ArtSize = { width: ART_PX, height: ART_PX, qualities: [0.9] };

/**
 * Draws the crop into the frame (the 512 px token square unless `size` says otherwise) and
 * encodes it as WebP, stepping down through `size.qualities` while it is over the cap. A browser
 * that cannot encode WebP hands back PNG from the same call, which the upload route also takes;
 * with `size.fallbackType` the steps run in that type instead.
 */
export async function encodeArt(img: HTMLImageElement, crop: Crop, size: ArtSize = TOKEN_ART): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This browser cannot draw the picture.');
  const r = coverRect(img.naturalWidth, img.naturalHeight, crop, size.width, size.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, r.x, r.y, r.w, r.h);
  const encode = (type: string, quality: number) => new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));
  let type = 'image/webp';
  for (const quality of size.qualities) {
    let blob = await encode(type, quality);
    if (blob && size.fallbackType && type === 'image/webp' && blob.type !== 'image/webp') {
      type = size.fallbackType;
      blob = await encode(type, quality);
    }
    if (!blob) throw new Error('The picture could not be saved.');
    if (blob.size <= ART_CAP_BYTES) return blob;
  }
  throw new Error('The picture is too large to upload.');
}
