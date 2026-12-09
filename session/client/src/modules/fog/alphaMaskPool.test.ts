// Regression test for the table's "Cannot read properties of null (reading '0')" render crash
// (getResource <- set inverse <- AlphaMaskPipe.execute), with Pixi's own AlphaMaskPipe,
// MaskFilter, BigPool and RenderTexture. Only the renderer around the pipe is faked.
//
// Pixi keeps AlphaMaskEffects in the global BigPool. Before 8.20 a pooled effect's MaskFilter
// kept its bind group subscribed to the last mask texture it applied. Destroying that texture
// (livingFog.destroy() -> maskRT.destroy(true) when the table unmounts for the lobby) made the
// bind group destroy itself (BindGroup.onResourceChange sees `resource.destroyed`), and the next
// alpha mask anywhere, in any renderer, got that effect back and threw on `inverse`.
// The fix is Pixi's own since 8.20: the pipe returns its effects to the pool at the end of the
// frame (postrender), and AlphaMaskEffect.reset() parks the pooled filter on Texture.EMPTY.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AlphaMaskPipe, BigPool, Matrix, RenderTexture, Sprite } from 'pixi.js';

type Effect = { filters: { apply: (...a: unknown[]) => void }[] };

/** Just enough renderer for AlphaMaskPipe.execute with a sprite mask (no render-to-texture). */
function fakeRenderer() {
  const stack: Effect[] = [];
  const filterManager = { calculateSpriteMatrix: (m: Matrix) => m, applyFilter: () => {} };
  return {
    // The pipe registers here and hands its effects back to the pool in postrender.
    runners: { postrender: { add: () => {}, remove: () => {} } },
    filter: {
      push: (i: { filterEffect: Effect }) => stack.push(i.filterEffect),
      // FilterSystem.pop applies each filter; MaskFilter.apply binds the mask's texture source.
      pop: () => {
        for (const f of stack.pop()!.filters) f.apply(filterManager, null, null, false);
      },
    },
  };
}

/** One masked draw, as the instruction set runs it: pushMaskBegin, pushMaskEnd, popMaskEnd. */
function drawMasked(pipe: AlphaMaskPipe, maskSprite: Sprite): void {
  const mask = { mask: maskSprite, renderMaskToTexture: false };
  const maskedContainer = {};
  for (const action of ['pushMaskBegin', 'pushMaskEnd', 'popMaskEnd']) {
    pipe.execute({ renderPipeId: 'alphaMask', action, mask, inverse: false, maskedContainer, canBundle: false } as never);
  }
}

/** Lobby round trip: the old table draws the fog stencil, unmounts, a new table draws any alpha mask. */
function lobbyRoundTrip(): void {
  // The table before "Back to lobby": a token layer wearing the fog's sight sprite.
  const before = new AlphaMaskPipe(fakeRenderer() as never);
  const maskRT = RenderTexture.create({ width: 4, height: 4, dynamic: true }); // livingFog's maskRT
  drawMasked(before, new Sprite(maskRT));
  // The frame ends: the pipe returns its effect to the pool.
  before.postrender();
  // Back to lobby: GameRenderer unmounts, the fog's cleanup runs livingFog.destroy().
  maskRT.destroy(true);
  before.destroy();
  // Start the table: a new engine, and the first alpha mask it draws (a floor ramp, say).
  const after = new AlphaMaskPipe(fakeRenderer() as never);
  const ramp = new Sprite(RenderTexture.create({ width: 4, height: 4 }));
  drawMasked(after, ramp);
}

describe('alpha mask pool after a worn mask texture is destroyed', () => {
  beforeEach(() => BigPool.clear());
  afterEach(() => BigPool.clear());

  it('draws the next alpha mask after the fog mask texture is destroyed', () => {
    expect(() => lobbyRoundTrip()).not.toThrow();
  });
});
