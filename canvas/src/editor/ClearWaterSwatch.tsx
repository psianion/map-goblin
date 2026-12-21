// The Clear water swatch's picture: a few cells of stone floor seen through clear water, drawn
// the way the map draws it (the tint multiplied over the floor, the rim darkening its edge, the
// pale net over the top), so the tile reads as what it paints, not as a name.

import { useEffect, useRef } from 'react';
import { CLEAR_WATER_LINE_SOFTNESS, CLEAR_WATER_RIM_SHADE, CLEAR_WATER_TINT, lineColor, rimColor } from '@dnd/core/src/shared/clearWater';
import { lineNetPixels } from '@dnd/core/src/engine/clearWaterRenderer';

/** Texels across and down: the 56 by 44 thumb at twice its size. */
const W = 112;
const H = 88;
/** Texels to a floor cell in the picture. */
const CELL = 16;

const channels = (n: number): [number, number, number] => [(n >> 16) & 255, (n >> 8) & 255, n & 255];

/** The picture's pixels, worked out once: they never change. */
let drawn: ImageData | null = null;

function picture(ctx: CanvasRenderingContext2D): ImageData {
  if (drawn) return drawn;
  const tint = channels(parseInt(CLEAR_WATER_TINT.slice(1), 16)).map((c) => c / 255);
  const rim = channels(rimColor(CLEAR_WATER_TINT)).map((c) => c / 255);
  const pale = channels(lineColor(CLEAR_WATER_TINT)).map((c) => c / 255);
  // A net cell two floor cells across, as the default lines sit.
  const { pixels: net, side } = lineNetPixels(2, CLEAR_WATER_LINE_SOFTNESS, 0, 2 * CELL);
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Stone floor: a light grey with darker grout between the cells.
      const grout = x % CELL === 0 || y % CELL === 0 ? 0.62 : 1;
      const stone = 0.74 * grout;
      // The rim: darkest on the edge, gone a cell in.
      const edge = Math.min(x, y, W - 1 - x, H - 1 - y) / CELL;
      const shade = CLEAR_WATER_RIM_SHADE * (1 - Math.min(1, edge)) ** 2;
      const lines = (net[((y % side) * side + (x % side)) * 4] / 255) * 0.35;
      const k = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const under = stone * tint[c];
        const shaded = under + (rim[c] - under) * shade;
        img.data[k + c] = Math.round(255 * (1 - (1 - shaded) * (1 - pale[c] * lines)));
      }
      img.data[k + 3] = 255;
    }
  }
  drawn = img;
  return img;
}

export function ClearWaterSwatch() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.width = W;
    canvas.height = H;
    ctx.putImageData(picture(ctx), 0, 0);
  }, []);
  return <canvas ref={ref} aria-hidden className="h-full w-full object-cover" />;
}
