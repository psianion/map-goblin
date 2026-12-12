/** All of a frame, its largest centred square, or (`content`) the box round its art. */
export type ThumbnailFit = 'contain' | 'cover' | 'content';

/** The part of a frame a thumbnail shows: all of it, or the largest centred square. `content` is measured from the pixels: see `opaqueBounds`. */
export function thumbnailCrop(
  frame: { x: number; y: number; width: number; height: number },
  fit: ThumbnailFit,
): { x: number; y: number; width: number; height: number } {
  if (fit !== 'cover') return { x: frame.x, y: frame.y, width: frame.width, height: frame.height };
  const side = Math.min(frame.width, frame.height);
  return {
    x: frame.x + (frame.width - side) / 2,
    y: frame.y + (frame.height - side) / 2,
    width: side,
    height: side,
  };
}

/**
 * The box round the pixels at least a quarter opaque, in an RGBA image `w` by `h`; the whole
 * image when none is. A swatch cropped to it shows a cliff's rock, not the clear tile round it.
 */
export function opaqueBounds(rgba: ArrayLike<number>, w: number, h: number): { x: number; y: number; width: number; height: number } {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (rgba[(y * w + x) * 4 + 3] < 64) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? { x: 0, y: 0, width: w, height: h } : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}
