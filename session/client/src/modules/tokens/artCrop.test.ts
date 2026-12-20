import { afterEach, describe, expect, it, vi } from 'vitest';
import { ART_CAP_BYTES, ART_PX, CENTRED, clampCrop, coverRect, encodeArt } from './artCrop';

afterEach(() => vi.restoreAllMocks());

describe('coverRect', () => {
  it('fills the square with the short side at zoom 1, centred', () => {
    expect(coverRect(800, 400, CENTRED, 512)).toEqual({ x: -256, y: 0, w: 1024, h: 512 });
  });

  it('moves the picture by circle diameters and scales by the zoom', () => {
    const r = coverRect(400, 400, { zoom: 2, x: 0.25, y: -0.25 }, 100);
    expect(r).toEqual({ x: -25, y: -75, w: 200, h: 200 });
  });

  it('fills a wide frame by whichever side covers it, moving by frame widths and heights', () => {
    // A square picture in a 16:9 frame is fitted to the width and runs over top and bottom.
    expect(coverRect(400, 400, CENTRED, 1600, 900)).toEqual({ x: 0, y: -350, w: 1600, h: 1600 });
    // A very wide picture is fitted to the height instead.
    expect(coverRect(4000, 900, { zoom: 1, x: 0.1, y: 0 }, 1600, 900)).toEqual({ x: -1040, y: 0, w: 4000, h: 900 });
  });
});

describe('clampCrop', () => {
  it('keeps the zoom between 1 and 4', () => {
    expect(clampCrop(100, 100, { zoom: 0.2, x: 0, y: 0 }).zoom).toBe(1);
    expect(clampCrop(100, 100, { zoom: 9, x: 0, y: 0 }).zoom).toBe(4);
  });

  it('never lets the picture uncover the circle', () => {
    // A square at zoom 1 cannot move at all; a 2:1 picture moves half a diameter sideways.
    expect(clampCrop(100, 100, { zoom: 1, x: 0.3, y: -0.3 })).toEqual({ zoom: 1, x: 0, y: 0 });
    expect(clampCrop(200, 100, { zoom: 1, x: 0.9, y: 0.2 })).toEqual({ zoom: 1, x: 0.5, y: 0 });
  });

  it('never lets the picture uncover a wide frame', () => {
    // A 16:9 picture in a 16:9 frame cannot move at zoom 1; at zoom 2 it moves half a frame each way.
    const still = clampCrop(1600, 900, { zoom: 1, x: 0.3, y: -0.3 }, 16 / 9);
    expect(still.x).toBeCloseTo(0);
    expect(still.y).toBeCloseTo(0);
    const zoomed = clampCrop(1600, 900, { zoom: 2, x: 0.9, y: -0.9 }, 16 / 9);
    expect(zoomed.zoom).toBe(2);
    expect(zoomed.x).toBeCloseTo(0.5);
    expect(zoomed.y).toBeCloseTo(-0.5);
    // A square picture covers the width, so it only moves up and down: (16/9 - 1) / 2 frame heights.
    const square = clampCrop(100, 100, { zoom: 1, x: 0.4, y: 0.9 }, 16 / 9);
    expect(square.x).toBeCloseTo(0);
    expect(square.y).toBeCloseTo(7 / 18);
  });
});

describe('encodeArt', () => {
  function fakeCanvas(blob: Blob | null) {
    const drawImage = vi.fn();
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => ({ drawImage, imageSmoothingQuality: 'low' }),
      toBlob: vi.fn((done: (b: Blob | null) => void, _type?: string, _quality?: number) => done(blob)),
    };
    const real = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(((tag: string) =>
      tag === 'canvas' ? (canvas as unknown as HTMLCanvasElement) : real(tag)) as typeof document.createElement);
    return { canvas, drawImage };
  }
  const img = { naturalWidth: 1000, naturalHeight: 500 } as HTMLImageElement;

  it('draws a 512 px square as WebP, under the upload cap', async () => {
    const { canvas, drawImage } = fakeCanvas(new Blob([new Uint8Array(40_000)], { type: 'image/webp' }));
    const out = await encodeArt(img, CENTRED);
    expect([canvas.width, canvas.height]).toEqual([ART_PX, ART_PX]);
    expect(canvas.toBlob.mock.calls[0][1]).toBe('image/webp');
    expect(drawImage).toHaveBeenCalledWith(img, -256, 0, 1024, 512);
    expect(out.type).toBe('image/webp');
    expect(out.size).toBeLessThanOrEqual(ART_CAP_BYTES);
  });

  it('takes the PNG a browser without WebP encoding hands back', async () => {
    fakeCanvas(new Blob([new Uint8Array(10)], { type: 'image/png' }));
    expect((await encodeArt(img, CENTRED)).type).toBe('image/png');
  });

  it('refuses a picture over the cap rather than send one the server turns away', async () => {
    const { canvas } = fakeCanvas(new Blob([new Uint8Array(ART_CAP_BYTES + 1)], { type: 'image/png' }));
    await expect(encodeArt(img, CENTRED)).rejects.toThrow(/too large/);
    // The token picture is tried once, at one quality.
    expect(canvas.toBlob.mock.calls.map((c) => c[2])).toEqual([0.9]);
  });

  it('draws another size and steps the quality down until it is under the cap', async () => {
    const big = new Blob([new Uint8Array(ART_CAP_BYTES + 1)], { type: 'image/webp' });
    const small = new Blob([new Uint8Array(1_000)], { type: 'image/webp' });
    const { canvas, drawImage } = fakeCanvas(big);
    canvas.toBlob
      .mockImplementationOnce((done: (b: Blob | null) => void) => done(big))
      .mockImplementationOnce((done: (b: Blob | null) => void) => done(small));
    const wide = { naturalWidth: 3200, naturalHeight: 1440 } as HTMLImageElement;
    const out = await encodeArt(wide, CENTRED, { width: 1280, height: 720, qualities: [0.9, 0.8, 0.7] });
    expect([canvas.width, canvas.height]).toEqual([1280, 720]);
    // 3200 x 1440 into 1280 x 720: fitted to the height, centred.
    expect(drawImage).toHaveBeenCalledWith(wide, -160, 0, 1600, 720);
    expect(canvas.toBlob.mock.calls.map((c) => c[2])).toEqual([0.9, 0.8]);
    expect(out).toBe(small);
  });

  it('steps through JPEG instead when the browser hands back PNG for WebP and a fallback is named', async () => {
    const png = new Blob([new Uint8Array(ART_CAP_BYTES + 1)], { type: 'image/png' });
    const bigJpeg = new Blob([new Uint8Array(ART_CAP_BYTES + 1)], { type: 'image/jpeg' });
    const smallJpeg = new Blob([new Uint8Array(1_000)], { type: 'image/jpeg' });
    const { canvas } = fakeCanvas(png);
    canvas.toBlob
      .mockImplementationOnce((done: (b: Blob | null) => void) => done(png))
      .mockImplementationOnce((done: (b: Blob | null) => void) => done(bigJpeg))
      .mockImplementationOnce((done: (b: Blob | null) => void) => done(smallJpeg));
    const out = await encodeArt(img, CENTRED, { width: 1280, height: 720, qualities: [0.9, 0.8, 0.7], fallbackType: 'image/jpeg' });
    // One WebP try, then JPEG from the same quality down.
    expect(canvas.toBlob.mock.calls.map((c) => [c[1], c[2]])).toEqual([
      ['image/webp', 0.9],
      ['image/jpeg', 0.9],
      ['image/jpeg', 0.8],
    ]);
    expect(out).toBe(smallJpeg);
  });

  it('keeps the PNG on the token path, with no fallback named', async () => {
    const { canvas } = fakeCanvas(new Blob([new Uint8Array(10)], { type: 'image/png' }));
    expect((await encodeArt(img, CENTRED)).type).toBe('image/png');
    expect(canvas.toBlob.mock.calls.map((c) => c[1])).toEqual(['image/webp']);
  });
});
