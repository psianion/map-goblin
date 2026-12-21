// Clear water as drawn (shared/clearWater.ts): at the piece's own place in its layer's stack,
// clipped to its own region (outer ring less its holes), in three parts.
//
// 1. The tint, in multiply blend: everything already drawn under it (floor art, its ink, the
//    lower step rings, the ground) stays visible, in blue. The layer's floor stack is drawn
//    straight into the one target the map is drawn to (no cached texture, no filter, no
//    sprite mask between the pieces), so the multiply reaches whatever lies under it there;
//    the export and a layer's thumbnail draw the same containers into a target of their own.
//    The pieces' own clips are crisp stencil masks, which keep the blend. The one path that
//    would cut it off, a sprite mask (the soft edge with no GL), is never taken: with no GL the
//    water is drawn crisp, and its fades are not drawn, as no piece's are.
// 2. The rim: a true ramp (rampMask.ts, the bank shade's) darkest on the outline and gone
//    `rimWidth` in, round holes too, in a deep blue of the tint's own hue.
// 3. The lines: one tileable net made here, laid over the region in screen blend at `lines`.
//    Ridges between scattered cells, warped so they curve, a touch brighter where they meet,
//    fading in and out in patches. Only `lineSize`, `lineSoftness` and `lineSeed` choose the
//    texture, so dragging the tint, depth, rim or strength never makes one.
//
// The piece's opacity scales all three. A soft edge and soft erases fade the tint and the
// lines through the piece's own edge mask (softPiece.ts); the rim keeps to the outline.

import { BufferImageSource, Container, Graphics, Texture } from 'pixi.js';
import type { PieceFade, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { clearWaterLook, lineColor, rimColor, waterMultiplyColor, type ClearWaterLook } from '../shared/clearWater';
import { fillPolygonsWithHoles, paintTiled } from './floorWallRenderer';
import { bankShadeRamp } from './material/materialRenderer';
import { paintRamp, paintSoftPiece, softPieceReady, type SoftPieceKey } from './softPiece';

/** Texture pixels per cell at tile scale 1, as `paintTiled` lays them. */
const PX_PER_GRID_CELL = 200;
/** Net cells along each side of one tile of the lines: they repeat no sooner than this. */
const NET_CELLS = 4;
/** How long the lines' made textures are kept, most recently used last. */
const KEPT_TEXTURES = 16;

/** How many line textures have been made since the module loaded, for the speed guard. */
let made = 0;
export function lineTexturesMade(): number {
  return made;
}

const textures = new Map<string, { texture: Texture; texelCells: number }>();

function hash(i: number, j: number, s: number): number {
  let n = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(s, 1442695041)) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n ^= n >>> 16;
  return (n >>> 0) / 4294967296;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Value noise on a lattice that wraps every `period` points, so a tile of it repeats seamlessly. */
function wrappedNoise(x: number, y: number, period: number, s: number): number {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const fx = x - i;
  const fy = y - j;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const w = (n: number) => ((n % period) + period) % period;
  const a = hash(w(i), w(j), s);
  const b = hash(w(i + 1), w(j), s);
  const c = hash(w(i), w(j + 1), s);
  const d = hash(w(i + 1), w(j + 1), s);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * The net's strength (0 to 1) at net point (x, y) of a tile NET_CELLS wide: Worley ridges
 * (where the two nearest cell points are equally near), half-width `half` in net units, a touch
 * brighter where three cells meet, faded in patches so the net reads sparse.
 */
function netAt(x: number, y: number, half: number, seed: number): number {
  const N = NET_CELLS;
  // Warped a little so the ridges curve; the warp wraps with the tile.
  const wx = x + 0.36 * (wrappedNoise(x * 2, y * 2, 2 * N, seed + 7) - 0.5);
  const wy = y + 0.36 * (wrappedNoise(x * 2 + 5, y * 2, 2 * N, seed + 8) - 0.5);
  const ix = Math.floor(wx);
  const iy = Math.floor(wy);
  let f1 = 9;
  let f2 = 9;
  let f3 = 9;
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const cx = ix + di;
      const cy = iy + dj;
      const hx = ((cx % N) + N) % N;
      const hy = ((cy % N) + N) % N;
      const d = Math.hypot(cx + hash(hx, hy, seed * 3 + 1) - wx, cy + hash(hx, hy, seed * 3 + 2) - wy);
      if (d < f1) {
        f3 = f2;
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f3 = f2;
        f2 = d;
      } else if (d < f3) f3 = d;
    }
  }
  const line = 1 - smooth(0, half, f2 - f1);
  const meet = 1 - smooth(0, half * 2.5, f3 - f1);
  const patch = smooth(0.25, 0.75, wrappedNoise(x, y, N, seed + 3));
  return Math.min(1, (line * 0.8 + meet * 0.4) * (0.3 + 0.7 * patch));
}

/**
 * One tile of the lines as RGBA bytes, `perNet` texels a net cell, NET_CELLS net cells to a
 * side: white premultiplied by the net's strength. The editor's Clear water swatch draws its
 * picture from a small one.
 */
export function lineNetPixels(lineSize: number, softness: number, seed: number, perNet: number): { pixels: Uint8Array; side: number } {
  const side = NET_CELLS * perNet;
  // Each line's half-width, cells: thin and crisp at 0, wide and blurred at 1; in net units.
  const half = (0.035 + 0.165 * softness) / lineSize;
  const pixels = new Uint8Array(side * side * 4);
  for (let j = 0; j < side; j++) {
    for (let i = 0; i < side; i++) {
      const v = Math.round(255 * netAt((i + 0.5) / perNet, (j + 0.5) / perNet, half, seed));
      pixels.fill(v, (j * side + i) * 4, (j * side + i) * 4 + 4);
    }
  }
  return { pixels, side };
}

/**
 * The lines' texture for a net `lineSize` cells to a cell, lines as soft as `softness`, the net
 * `seed` picks: white, premultiplied by the net's strength, NET_CELLS net cells to a side.
 * Made once per the three, and kept. `texelCells` is how many map cells one texel spans.
 */
export function lineTexture(lineSize: number, softness: number, seed: number): { texture: Texture; texelCells: number } {
  const key = `${lineSize}|${softness}|${seed}`;
  const hit = textures.get(key);
  if (hit && !hit.texture.destroyed) {
    textures.delete(key);
    textures.set(key, hit);
    return hit;
  }
  made++;
  // About 40 texels a cell, never fewer than 32 or more than 128 a net cell.
  const perNet = Math.min(128, Math.max(32, Math.round(lineSize * 40)));
  const { pixels, side } = lineNetPixels(lineSize, softness, seed, perNet);
  const source = new BufferImageSource({
    resource: pixels,
    width: side,
    height: side,
    format: 'rgba8unorm',
    alphaMode: 'premultiplied-alpha',
    scaleMode: 'linear',
    addressMode: 'repeat',
    autoGenerateMipmaps: false,
  });
  const entry = { texture: new Texture({ source }), texelCells: lineSize / perNet };
  textures.set(key, entry);
  // Let go of the least recently used: Pixi's texture collection frees it once nothing draws it.
  if (textures.size > KEPT_TEXTURES) textures.delete(textures.keys().next().value!);
  return entry;
}

/** What a clear water piece draws against: where its mask is kept, its edge softness and fades. */
export interface ClearWaterCtx {
  key: SoftPieceKey;
  soft: number;
  fades: readonly PieceFade[];
  /** Told when the piece was drawn through its edge mask, so the mask is kept. */
  masked: () => void;
}

/** Draws `shape`'s clear water into `piece` over `outline` (its own region): tint, rim, lines. */
export function drawClearWater(piece: Container, shape: ShapeChild, outline: Polygon[], ctx: ClearWaterCtx): void {
  const look: ClearWaterLook = clearWaterLook(shape.clearWater!);
  const opacity = Math.min(1, Math.max(0, shape.opacity ?? 1));
  if (opacity <= 0) return;
  // Through the edge mask only with GL: with none it would take a sprite mask, which cuts the blend off from what is under it.
  const masked = softPieceReady() && (ctx.soft > 0 || ctx.fades.length > 0);

  const tint = new Container();
  tint.label = 'clear-water-tint';
  tint.blendMode = 'multiply';
  const color = waterMultiplyColor(look);
  if (masked) {
    if (paintSoftPiece(tint, ctx.key, outline, Texture.WHITE, { scale: 1, tint: color, alpha: opacity }, ctx.soft, ctx.fades)) ctx.masked();
  } else {
    const g = new Graphics();
    fillPolygonsWithHoles(g, outline, { color });
    g.alpha = opacity;
    tint.addChild(g);
  }
  piece.addChild(tint);

  const rim = look.rimShade > 0 ? bankShadeRamp(outline, look.rimShade, look.rimWidth) : null;
  if (rim) {
    const shade = new Container();
    shade.label = 'clear-water-rim';
    paintRamp(shade, rim, { color: rimColor(look.tint), alpha: opacity });
    piece.addChild(shade);
  }

  if (look.lines > 0) {
    const { texture, texelCells } = lineTexture(look.lineSize, look.lineSoftness, look.lineSeed);
    const lines = new Container();
    lines.label = 'clear-water-lines';
    lines.blendMode = 'screen';
    const laid = { scale: PX_PER_GRID_CELL * texelCells, tint: lineColor(look.tint), alpha: look.lines * opacity };
    if (masked) {
      if (paintSoftPiece(lines, ctx.key, outline, texture, laid, ctx.soft, ctx.fades)) ctx.masked();
    } else paintTiled(lines, outline, texture, { ...laid, holes: true });
    piece.addChild(lines);
  }
}
