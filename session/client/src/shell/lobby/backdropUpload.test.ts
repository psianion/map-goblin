import { describe, expect, it } from 'vitest';
import { backdropSize, greyPixels } from './backdropUpload';

describe('the lobby backdrop', () => {
  it('is at most 64 pixels wide and keeps the picture’s aspect', () => {
    expect(backdropSize(480, 320)).toEqual({ width: 64, height: 43 });
    expect(backdropSize(240, 480)).toEqual({ width: 64, height: 128 });
    expect(backdropSize(40, 30)).toEqual({ width: 40, height: 30 });
    expect(backdropSize(480, 1)).toEqual({ width: 64, height: 1 });
  });

  it('turns every pixel grey and leaves alpha alone', () => {
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 200, 200, 200, 255]);
    greyPixels(data);
    expect(Array.from(data)).toEqual([76, 76, 76, 255, 150, 150, 150, 128, 29, 29, 29, 0, 200, 200, 200, 255]);
  });
});
