// T14 — a mask that grows keeps every sprite drawn from it at its new size.
//
// Pixi measures a filter's area off the sprite's cached bounds, and a sprite only re-measures
// when its texture says it changed, which a static RenderTexture never does on resize. So the
// soft and feather copies of a mask that grew after its first render were clipped to the old
// size: By hand with everything revealed showed the map only to x≈27, cloud past it. The stub
// engine below reads every sprite's bounds as it renders, the way the filter system does.
import { describe, expect, it } from 'vitest';
import { Container, Sprite, type RenderTexture } from 'pixi.js';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { DEFAULT_FOG_LOOK, FOG_LOOK_RANGES } from '@dnd/core/src/shared/fogLook';
import { CLOUD_STRATA_FRAGMENT, CLOUD_WARP_FRAGMENT, createLivingFog } from './livingFog';
import { NOISE_TABLE_PERIOD, NOISE_TABLE_SIZE, noiseTableData } from './cloudNoise';
import { createTierCompositor } from './tierCompositor';
import { EDGE_WANDER, GLOW_FRAME_CELLS, edgeRampEnds } from './tierPlan';

/** Every sprite under a container, with the bounds it reports and the size of what it draws. */
function spritesOf(container: Container, out: { bounds: number[]; texture: number[] }[] = []) {
  for (const child of container.children) {
    if (child instanceof Sprite) {
      const b = child.bounds;
      out.push({ bounds: [b.maxX - b.minX, b.maxY - b.minY], texture: [child.texture.width, child.texture.height] });
    }
    spritesOf(child, out);
  }
  return out;
}

function measuringEngine() {
  let renders: { bounds: number[]; texture: number[] }[] = [];
  const engine = {
    renderToTexture: (container: Container, _target: RenderTexture) => {
      renders.push(...spritesOf(container));
    },
  };
  return {
    engine: engine as unknown as RenderEngine,
    /** The sprites measured since the last call. */
    take: () => {
      const out = renders;
      renders = [];
      return out;
    },
  };
}

// The cloud shader is compiled as GLSL ES 1.00 on every context, where fwidth and its kin need an
// extension: with one in it the program failed to link and no cloud was drawn.
describe('the cloud shader', () => {
  it('uses no derivative function and asks for no extension', () => {
    const fog = createLivingFog(measuringEngine().engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    const fragment = fog.mesh.shader!.glProgram!.fragment;
    expect(fragment).not.toMatch(/\b(fwidth|dFdx|dFdy)\s*\(/);
    expect(fragment).not.toMatch(/#extension/);
    fog.destroy();
  });

  it('draws no edge line of its own: the DM’s line is the cell view’s', () => {
    const fog = createLivingFog(measuringEngine().engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    expect(fog.mesh.shader!.glProgram!.fragment).not.toMatch(/uEdgeLine|uPxWorld/);
    fog.destroy();
  });
});

// Pass 2 — the players' edge is GLSL, so what a unit test can hold is the source and the inputs:
// the one-tier branches carry no inward-only cut and no crease, and the band follows the look.
describe('the players’ edge in the shader (pass 2)', () => {
  const make = () => createLivingFog(measuringEngine().engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
  /** Every `if (uOneTier > 0.5) { … }` branch of the fragment's main, up to its `} else {`. */
  const oneTierBranches = (fragment: string): string[] =>
    fragment
      .split('if (uOneTier > 0.5) {')
      .slice(1)
      .map((rest) => rest.slice(0, rest.indexOf('} else {')));

  it('cuts both ways about the painted line and draws no crease on it', () => {
    const fog = make();
    const branches = oneTierBranches(fog.mesh.shader!.glProgram!.fragment ?? '');
    expect(branches).toHaveLength(2);
    for (const branch of branches) {
      expect(branch).not.toMatch(/min\(\s*here/);
      expect(branch).not.toMatch(/\brim\b|uRim/);
    }
    // The coastline read on the player's seat is the warped one alone; a discovered wall is cut
    // after it, unwarped (Part 1).
    expect(branches[0]).toMatch(/m = max\(max\(maskAt\(vWorld \+ w \* uWarp\), own\), wallAt\(vWorld\)\) \* inMap;/);
    // …and its one-tier mask is the soft copy stretched over the band, nothing inward-only.
    expect(fog.mesh.shader!.glProgram!.fragment).toMatch(/if \(uOneTier > 0\.5\) return edgeShown\(uv\);/);
    fog.destroy();
  });

  it('wanders at most a fifth of a cell off the line, either way', () => {
    const fog = make();
    const { uWarp } = fog.mesh.shader!.resources.fogUniforms.uniforms as { uWarp: number };
    // The cloud field's offset is at most half a unit on each axis.
    expect(uWarp * Math.SQRT1_2).toBeLessThanOrEqual(EDGE_WANDER + 1e-9);
    expect(EDGE_WANDER).toBe(0.2);
    fog.destroy();
  });

  it('sets the band’s ends from the look’s Edge softness', () => {
    const fog = make();
    const uniforms = fog.mesh.shader!.resources.fogUniforms.uniforms as { uEdgeRamp: ArrayLike<number> };
    for (const fade of [1, 2, 4]) {
      fog.setLook({ ...DEFAULT_FOG_LOOK, fade });
      const [lo, hi] = edgeRampEnds(fade);
      expect(uniforms.uEdgeRamp[0]).toBeCloseTo(lo, 6);
      expect(uniforms.uEdgeRamp[1]).toBeCloseTo(hi, 6);
    }
    fog.destroy();
  });

  it('warms the cloud only over ground the party has cleared, easing out inside the frame', () => {
    const fog = make();
    const fragment = fog.mesh.shader!.glProgram!.fragment ?? '';
    // tierPlan's glowWeight, on the very reads the cut uses: each worked out once.
    expect(fragment).toMatch(/glow \*= inMap \* clamp\(2\.0 \* max\(here, own\) - 1\.0, 0\.0, 1\.0\) \* glowInset\(vWorld\);/);
    expect(fragment).toMatch(new RegExp(`clamp\\(min\\(d\\.x, d\\.y\\) / ${GLOW_FRAME_CELLS.toFixed(3).replace('.', '\\.')}, 0\\.0, 1\\.0\\)`));
    expect(fragment.match(/ownAt\(vWorld\)/g)).toHaveLength(1);
    expect(fragment.match(/maskAt\(vWorld\)/g)).toHaveLength(1);
    fog.destroy();
  });

  it('keeps the default look’s glow inside the ranges the Look sheet offers', () => {
    expect(DEFAULT_FOG_LOOK.glow).toBeGreaterThanOrEqual(FOG_LOOK_RANGES.glow.min);
    expect(DEFAULT_FOG_LOOK.glow).toBeLessThanOrEqual(FOG_LOOK_RANGES.glow.max);
  });
});

// The cloud's noise runs at half the screen's resolution each way, into a buffer the cloud pass
// stretches back; the mask that cuts the cloud is still read at every pixel.
describe('the cloud buffer', () => {
  const screen = { minX: 0, minY: 0, maxX: 40, maxY: 30 };
  const engineAt = (vp: { width: number; height: number; dpr: number }) => {
    let renders = 0;
    const engine = {
      viewport: () => vp,
      renderToTexture: () => {
        renders += 1;
      },
    } as unknown as RenderEngine;
    return { engine, renders: () => renders };
  };
  const sizeOf = (rt: RenderTexture): number[] => [rt.source.pixelWidth, rt.source.pixelHeight];

  it('is half the screen in device pixels, and follows a resize and a resolution change', () => {
    const vp = { width: 800, height: 600, dpr: 2 };
    const fog = createLivingFog(engineAt(vp).engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    fog.drawCloud(screen, false);
    expect(sizeOf(fog.cloudTextures.warp)).toEqual([800, 600]);
    expect(sizeOf(fog.cloudTextures.strata)).toEqual([800, 600]);
    // The table lowering its sharpness at run time (`setMaxResolution`).
    vp.dpr = 1;
    fog.drawCloud(screen, false);
    expect(sizeOf(fog.cloudTextures.strata)).toEqual([400, 300]);
    // A window resize, odd sizes rounding up.
    vp.width = 1001;
    vp.height = 517;
    fog.drawCloud(screen, false);
    expect(sizeOf(fog.cloudTextures.warp)).toEqual([501, 259]);
    expect(sizeOf(fog.cloudTextures.strata)).toEqual([501, 259]);
    fog.destroy();
  });

  it('keeps the textures the cloud pass is bound to when it resizes', () => {
    const vp = { width: 800, height: 600, dpr: 2 };
    const fog = createLivingFog(engineAt(vp).engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    const bound = fog.mesh.shader!.resources;
    fog.drawCloud(screen, false);
    vp.width = 1200;
    fog.drawCloud(screen, false);
    expect(bound.uCloudWarp).toBe(fog.cloudTextures.warp.source);
    expect(bound.uCloudStrata).toBe(fog.cloudTextures.strata.source);
    fog.destroy();
  });

  it('is drawn only when the screen, a setting or the clock moved', () => {
    const vp = { width: 800, height: 600, dpr: 1 };
    const { engine, renders } = engineAt(vp);
    const fog = createLivingFog(engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    fog.drawCloud(screen, false);
    const first = renders();
    expect(first).toBe(2);
    fog.drawCloud(screen, false);
    expect(renders()).toBe(first);
    fog.drawCloud({ ...screen, minX: 1 }, false);
    expect(renders()).toBe(first + 2);
    fog.setPools([{ x: 1, y: 1, inner: 1, outer: 2, warm: true }]);
    fog.drawCloud({ ...screen, minX: 1 }, false);
    expect(renders()).toBe(first + 4);
    fog.drawCloud({ ...screen, minX: 1 }, true);
    expect(renders()).toBe(first + 6);
    fog.destroy();
  });

  it('reads the cloud and the mask in the cloud pass, the noise only in the buffer', () => {
    const fog = createLivingFog(measuringEngine().engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    const fragment = fog.mesh.shader!.glProgram!.fragment;
    expect(fragment).not.toMatch(/\b(fbm|billow|vnoise|layerNoise)\s*\(/);
    expect(fragment).toMatch(/texture\(uCloudWarp, cuv\)/);
    expect(fragment).toMatch(/texture\(uCloudStrata, cuv\)/);
    expect(fragment).toMatch(/texture\(uMaskSoft, uv\)/);
    fog.destroy();
  });
});

// The cloud's octaves are samples of a baked noise table, not hashes worked out per pixel. What a
// unit test can hold: the shader source, and the table against the maths it stands in for.
describe('the cloud noise table', () => {
  const fract = (x: number): number => x - Math.floor(x);
  /** The maths' own hash and value noise, as CLOUD_NOISE_GLSL writes them. */
  const hash = (x: number, y: number): number => {
    let px = fract(x * 123.34);
    let py = fract(y * 456.21);
    const d = px * (px + 45.32) + py * (py + 45.32);
    px += d;
    py += d;
    return fract(px * py);
  };
  const vnoise = (x: number, y: number): number => {
    const [ix, iy] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - ix, y - iy];
    const [ux, uy] = [fx * fx * (3 - 2 * fx), fy * fy * (3 - 2 * fy)];
    const top = hash(ix, iy) + (hash(ix + 1, iy) - hash(ix, iy)) * ux;
    const bottom = hash(ix, iy + 1) + (hash(ix + 1, iy + 1) - hash(ix, iy + 1)) * ux;
    return top + (bottom - top) * uy;
  };
  const n = NOISE_TABLE_SIZE;
  const perUnit = n / NOISE_TABLE_PERIOD;
  const data = noiseTableData();
  const texel = (col: number, row: number): number => data[((((row % n) + n) % n) * n + (((col % n) + n) % n)) * 4]! / 255;
  /** The table as the GPU reads it: wrapping, bilinear between texel centres. */
  const tableAt = (x: number, y: number): number => {
    const [tx, ty] = [x * perUnit - 0.5, y * perUnit - 0.5];
    const [i, j] = [Math.floor(tx), Math.floor(ty)];
    const [fx, fy] = [tx - i, ty - j];
    const top = texel(i, j) * (1 - fx) + texel(i + 1, j) * fx;
    const bottom = texel(i, j + 1) * (1 - fx) + texel(i + 1, j + 1) * fx;
    return top * (1 - fy) + bottom * fy;
  };
  /** fbm as the maths runs it, over either value noise. */
  const fbm = (noise: (x: number, y: number) => number, x: number, y: number): number => {
    let s = 0;
    let a = 0.5;
    for (let i = 0; i < 4; i++) {
      s += a * noise(x, y);
      [x, y] = [(0.8 * x + 0.6 * y) * 2.03 + 11.7, (-0.6 * x + 0.8 * y) * 2.03 + 11.7];
      a *= 0.5;
    }
    return s;
  };

  it('reads every octave off the table: no hash and no octave loop left in the buffer shaders', () => {
    for (const source of [CLOUD_WARP_FRAGMENT, CLOUD_STRATA_FRAGMENT]) {
      expect(source).not.toMatch(/\bhash\s*\(/);
      expect(source).not.toMatch(/for \(int i = 0; i < 4;/);
      expect(source).toMatch(/texture\(uNoiseTable, /);
    }
  });

  it('holds the very values the maths gives inside one period', () => {
    let worst = 0;
    for (let row = 0; row < n - perUnit; row += 7) {
      for (let col = 0; col < n - perUnit; col += 5) {
        worst = Math.max(worst, Math.abs(texel(col, row) - vnoise((col + 0.5) / perUnit, (row + 0.5) / perUnit)));
      }
    }
    expect(worst).toBeLessThanOrEqual(0.5 / 255 + 1e-9);
  });

  it('tiles without a seam', () => {
    let inside = 0;
    let across = 0;
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n - 1; j++) inside = Math.max(inside, Math.abs(texel(i, j + 1) - texel(i, j)), Math.abs(texel(j + 1, i) - texel(j, i)));
      across = Math.max(across, Math.abs(texel(i, 0) - texel(i, n - 1)), Math.abs(texel(0, i) - texel(n - 1, i)));
    }
    expect(across).toBeLessThanOrEqual(inside);
  });

  it('makes the same cloud: fbm off the table has the maths fbm’s level, contrast and detail', () => {
    const maths: number[] = [];
    const table: number[] = [];
    const step = 0.11;
    for (let y = -50; y < 150; y += 1.7) {
      for (let x = -50; x < 150; x += step * 9) {
        maths.push(fbm(vnoise, x, y));
        table.push(fbm(tableAt, x, y));
      }
    }
    const mean = (v: number[]): number => v.reduce((s, x) => s + x, 0) / v.length;
    const sd = (v: number[]): number => {
      const m = mean(v);
      return Math.sqrt(mean(v.map((x) => (x - m) ** 2)));
    };
    expect(Math.abs(mean(table) - mean(maths))).toBeLessThan(0.01);
    expect(Math.abs(sd(table) - sd(maths))).toBeLessThan(0.01);
    // Detail: how much it changes over a small step, the same within a few per cent.
    const detail = (noise: (x: number, y: number) => number): number => {
      let total = 0;
      let count = 0;
      for (let y = 0; y < 60; y += 0.9) {
        for (let x = 0; x < 60; x += 0.9) {
          total += Math.abs(fbm(noise, x + step, y) - fbm(noise, x, y));
          count += 1;
        }
      }
      return total / count;
    };
    expect(detail(tableAt) / detail(vnoise)).toBeGreaterThan(0.95);
    expect(detail(tableAt) / detail(vnoise)).toBeLessThan(1.05);
  });
});

const SMALL = { minX: -0.8, minY: -0.8, maxX: 30.8, maxY: 29.8 };
/** testing-cave, By hand with everything revealed: the frame grown by the pad and feather twice. */
const BIG = { minX: -3.6, minY: -3.6, maxX: 33.6, maxY: 33.6 };

describe('the mask textures after a resize (T14)', () => {
  it('keeps the compositor’s soft copy at the new size, By sight', () => {
    const { engine, take } = measuringEngine();
    const fog = createLivingFog(engine, { dense: 1, mist: 0.6, rim: 0.75, fade: 0.6, oneTier: true });
    const tiers = createTierCompositor(engine, fog.maskTextures);
    tiers.run({ cover: SMALL, ops: [], cells: 0 }, { scale: 24, fade: 0.2 });
    take();
    tiers.run({ cover: BIG, ops: [], cells: 0 }, { scale: 24, fade: 0.2 });
    const sprites = take();
    expect(sprites.length).toBeGreaterThan(0);
    for (const s of sprites) expect(s.bounds).toEqual(s.texture);
    tiers.destroy();
    fog.destroy();
  });

  it('resizes the compositor’s own targets so a sprite drawn from one follows', () => {
    const { engine } = measuringEngine();
    const tiers = createTierCompositor(engine);
    const scrim = new Sprite(tiers.scrim);
    tiers.run({ cover: SMALL, ops: [], cells: 0 }, { scale: 24, fade: 0.2 });
    const before = scrim.bounds.maxX;
    tiers.run({ cover: BIG, ops: [], cells: 0 }, { scale: 24, fade: 0.2 });
    expect(scrim.bounds.maxX).toBeGreaterThan(before);
    expect(scrim.bounds.maxX).toBe(tiers.scrim.width);
    tiers.destroy();
  });
});
