// A clear water tile's picture: a few cells of stone floor with a hollow in the middle, seen
// through the water, drawn the way the map draws it (the colour at each depth from the water's
// own shader, the rim darkening its edge, the pale net over the top), so the tile reads as what
// it paints, not as a name. A preset's tile shows that preset's look; with none, the pool.

import { useEffect, useRef } from 'react';
import type { ClearWater } from '@/store/types';
import { CLEAR_WATER_TINT, clearWaterLook, lineColor, PLAIN_DEPTH, FULL_DEPTH, rimColor, waterShader } from '@dnd/core/src/shared/clearWater';
import { lineNetPixels } from '@dnd/core/src/engine/clearWaterRenderer';

/** Texels across and down: the 56 by 44 thumb at twice its size. */
const W = 112;
const H = 88;
/** Texels to a floor cell in the picture. */
const CELL = 16;

const channels = (n: number): [number, number, number] => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
const smooth = (t: number): number => {
  const u = Math.min(1, Math.max(0, t));
  return u * u * (3 - 2 * u);
};

/** Each look's pixels, worked out once: they never change. */
const drawn = new Map<string, ImageData>();

function picture(ctx: CanvasRenderingContext2D, water: ClearWater): ImageData {
  const key = JSON.stringify(water);
  const hit = drawn.get(key);
  if (hit) return hit;
  const look = clearWaterLook(water);
  const shade = waterShader(look);
  const rim = channels(rimColor(look.tint)).map((c) => c / 255);
  const pale = channels(lineColor(look.tint)).map((c) => c / 255);
  // A net cell two floor cells across, as the default lines sit, at the look's own softness.
  const { pixels: net, side } = lineNetPixels(2, look.lineSoftness, look.lineSeed, 2 * CELL);
  const s = new Float32Array(7);
  const img = ctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Stone floor: a light grey with darker grout between the cells.
      const grout = x % CELL === 0 || y % CELL === 0 ? 0.62 : 1;
      const stone = 0.74 * grout;
      // A hollow in the middle, its depth easing in from the floor round it.
      const r = Math.hypot((x - W / 2) / (W * 0.28), (y - H / 2) / (H * 0.3));
      shade(PLAIN_DEPTH + (FULL_DEPTH - PLAIN_DEPTH) * smooth((1 - r) / 0.35), s);
      // The rim: darkest on the edge, gone a cell in.
      const edge = Math.min(x, y, W - 1 - x, H - 1 - y) / CELL;
      const rimmed = look.rimShade * (1 - Math.min(1, edge)) ** 2;
      const lines = (net[((y % side) * side + (x % side)) * 4] / 255) * look.lines * 1.75;
      const k = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        let v = stone * s[c];
        v += (s[3 + c] - v) * s[6];
        v += (rim[c] - v) * rimmed;
        img.data[k + c] = Math.round(255 * (1 - (1 - v) * (1 - pale[c] * lines)));
      }
      img.data[k + 3] = 255;
    }
  }
  drawn.set(key, img);
  return img;
}

export function ClearWaterSwatch({ look = { tint: CLEAR_WATER_TINT } }: { look?: ClearWater }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const key = JSON.stringify(look);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    canvas.width = W;
    canvas.height = H;
    ctx.putImageData(picture(ctx, JSON.parse(key) as ClearWater), 0, 0);
  }, [key]);
  return <canvas ref={ref} aria-hidden className="h-full w-full object-cover" />;
}
