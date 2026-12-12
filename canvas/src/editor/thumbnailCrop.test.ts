import { describe, it, expect } from 'vitest';
import { opaqueBounds, thumbnailCrop } from './thumbnailCrop';

describe('thumbnailCrop', () => {
  const band = { x: 10, y: 66, width: 200, height: 68 };

  it('contain keeps the whole frame', () => {
    expect(thumbnailCrop(band, 'contain')).toEqual(band);
  });

  it('cover takes the largest centred square', () => {
    expect(thumbnailCrop(band, 'cover')).toEqual({ x: 76, y: 66, width: 68, height: 68 });
    expect(thumbnailCrop({ x: 0, y: 0, width: 50, height: 150 }, 'cover')).toEqual({ x: 0, y: 50, width: 50, height: 50 });
  });
});

describe('opaqueBounds', () => {
  /** A w by h image, clear but for the cells `solid` lists (alpha 255) and one faint pixel. */
  const image = (w: number, h: number, solid: [number, number][]) => {
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (const [x, y] of solid) rgba[(y * w + x) * 4 + 3] = 255;
    rgba[3] = 20; // (0, 0) all but clear: not art
    return rgba;
  };

  it('boxes the art and leaves the clear tile round it', () => {
    expect(opaqueBounds(image(10, 8, [[2, 5], [7, 6], [4, 7]]), 10, 8)).toEqual({ x: 2, y: 5, width: 6, height: 3 });
  });

  it('keeps the whole image when nothing is opaque', () => {
    expect(opaqueBounds(image(4, 3, []), 4, 3)).toEqual({ x: 0, y: 0, width: 4, height: 3 });
  });
});
