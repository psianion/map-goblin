// Soft static art blurred once, into a picture of its own, instead of through a live BlurFilter
// on every frame.
//
// A live blur re-renders its content offscreen and runs every blur pass each time the screen is
// drawn — six to eight render-target switches per blurred piece, on art that never changes. On
// a tile-based GPU (every Apple chip) each switch writes the whole tile memory out, which is how
// five shadow pieces came to cost half a frame on an M1 at the table. Baked, the same piece is
// one textured quad.
//
// The live path keeps its softness a fixed number of cells at any zoom by setting the blur from
// the screen's px per cell (`blurStrengthFor` and friends). A bake does the same at a fixed px
// per cell, so the picture is that softness in world space and scales with the map like the art.

import { Matrix, RenderTexture, Sprite, type BlurFilter, type Container } from 'pixi.js';
import { getEngineSingleton } from './engineSingleton';

/** Texture px per grid cell a soft piece is baked at: soft art holds up under any zoom from here. */
export const BAKE_PX_PER_CELL = 32;

/** Longest side of one baked picture, px: a large piece bakes coarser rather than past what a GPU holds. */
export const MAX_BAKE_SIDE = 2048;

/**
 * All baked pictures together, px: about 64 MB. Past it a piece keeps its live blur — slower to
 * draw, but a phone's GPU is never asked to hold more pictures than it has room for.
 */
export const BAKE_BUDGET_PX = 16 * 1024 * 1024;

/** Pixels held by the baked pictures alive now. */
let bakedPx = 0;

/**
 * Draw `source` — whose `filters` hold `blur` — once into a picture, and return a sprite that
 * stands in its place in the same local space. `tune` sets the blur for a px per cell the way the
 * live path sets it for the zoom. The sprite composites with the blur's own blend (a shadow's
 * multiply), and its picture goes when it does.
 *
 * Null when no engine is running (tests, an export with no screen) or `source` draws nothing:
 * the caller keeps the live filter then. `source` must sit at its parent's origin, unrotated and
 * unscaled — the sprite is placed in the parent's space.
 */
export function bakeSoft(source: Container, blur: BlurFilter, tune: (pxPerCell: number) => void): Sprite | null {
  const engine = getEngineSingleton()?.engine;
  if (!engine) return null;
  const local = source.getLocalBounds();
  if (!(local.width > 0 && local.height > 0)) return null;

  let px = BAKE_PX_PER_CELL;
  tune(px);
  let pad = blur.padding / px;
  const side = Math.max(local.width, local.height) + 2 * pad;
  if (side * px > MAX_BAKE_SIDE) {
    px = MAX_BAKE_SIDE / side;
    tune(px);
    pad = blur.padding / px;
  }
  const x = local.x - pad;
  const y = local.y - pad;
  const width = Math.ceil((local.width + 2 * pad) * px);
  const height = Math.ceil((local.height + 2 * pad) * px);
  if (bakedPx + width * height > BAKE_BUDGET_PX) return null;
  const texture = RenderTexture.create({ width, height, resolution: 1 });
  bakedPx += width * height;

  // The blur draws plain into the picture; the sprite carries the blend onto the ground.
  const blend = blur.blendMode;
  blur.blendMode = 'normal';
  engine.renderer().render({
    container: source,
    target: texture,
    clear: true,
    clearColor: [0, 0, 0, 0],
    transform: new Matrix(px, 0, 0, px, -x * px, -y * px),
  });
  blur.blendMode = blend;

  const sprite = new Sprite(texture);
  sprite.label = `${source.label}-baked`;
  sprite.position.set(x, y);
  sprite.scale.set(1 / px);
  if (blend !== 'inherit') sprite.blendMode = blend;
  sprite.on('destroyed', () => {
    bakedPx -= width * height;
    texture.destroy(true);
  });
  return sprite;
}
