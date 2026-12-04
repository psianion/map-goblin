// The cloud's noise, shared by the two shaders that draw it: the living fog over the map
// (`livingFog.ts`) and the scene-change clouds over the whole screen (`renderer/curtain`). One
// copy, so a look drawn by either is the same weather: the same strata, the same lobes, read off
// the same `FogLook` layers. Plain functions with no uniforms and no texture reads, so the chunk
// drops into either shader as it is. The living fog draws the same noise off a baked table
// instead (`CLOUD_NOISE_TABLE_GLSL`): the same lattice values inside one period, a texture sample
// per octave where the maths took four hashes.
import type { FogLayer, FogLayerType } from '@dnd/core/src/shared/fogLook';

/** `layerNoise`, which picks one character per layer type out of whichever `fbm`/`billow` precede it. */
const LAYER_NOISE_GLSL = /* glsl */ `
  // One noise character per layer type — ported verbatim from the mockup. 0 billow =
  // cauliflower cloud, 1 smoke = warped streaky fbm, 2 haze = smooth low-contrast veil,
  // 3 streaks = fbm stretched along the layer's own drift direction.
  float layerNoise(int type, vec2 p, vec2 dir) {
    if (type == 1) {
      vec2 q = p + 0.7 * (vec2(fbm(p * 0.9 + 3.1), fbm(p * 0.9 + 7.7)) - 0.5);
      return smoothstep(0.22, 0.78, fbm(q));
    }
    if (type == 2) return clamp(0.5 + 1.1 * (fbm(p * 0.6) - 0.5), 0.0, 1.0);
    if (type == 3) {
      vec2 q = vec2(dot(p, dir), dot(p, vec2(-dir.y, dir.x)));
      return smoothstep(0.2, 0.8, fbm(q * vec2(0.35, 2.2)));
    }
    return billow(p);
  }`;

/**
 * hash → value noise → fbm and billow, and `layerNoise`, which picks one character per layer
 * type. Ported verbatim from docs/mockups/2026-09-09-fog-current-vs-living.html's right panel.
 */
export const CLOUD_NOISE_GLSL = /* glsl */ `  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
               mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = r * p * 2.03 + 11.7; a *= 0.5; }
    return s;
  }
  // Puffy cauliflower lobes, not streaky filaments: |2n-1| plateaus at the noise extrema.
  float billow(vec2 p) {
    float s = 0.0;
    float a = 0.55;
    mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
    for (int i = 0; i < 4; i++) { s += a * abs(2.0 * vnoise(p) - 1.0); p = r * p * 1.94 + 11.7; a *= 0.52; }
    return s;
  }${LAYER_NOISE_GLSL}`;

/** The noise table's side in texels, and how many lattice units it holds before it repeats. */
export const NOISE_TABLE_SIZE = 512;
export const NOISE_TABLE_PERIOD = 64;

const fract = (x: number): number => x - Math.floor(x);
/** `hash` above, in double precision. */
const hash = (x: number, y: number): number => {
  let px = fract(x * 123.34);
  let py = fract(y * 456.21);
  const d = px * (px + 45.32) + py * (py + 45.32);
  px += d;
  py += d;
  return fract(px * py);
};

let noiseTable: Uint8Array | null = null;

/**
 * One octave of `vnoise`, baked into a picture that tiles: the shader's own hash on a lattice
 * that wraps every `NOISE_TABLE_PERIOD` units, so inside one period the values are the very ones
 * the maths gave, and the picture's edges meet. Eight texels to a lattice unit, sampled at
 * their centres with the smooth interpolation baked in, so linear filtering between them stays
 * a smooth ramp at any zoom the cloud is seen at. Red holds the value; alpha is opaque so no
 * upload premultiplies it. Built once per page, about a quarter of a million texels.
 */
export function noiseTableData(): Uint8Array {
  if (noiseTable) return noiseTable;
  const size = NOISE_TABLE_SIZE;
  const period = NOISE_TABLE_PERIOD;
  const perUnit = size / period;
  const data = new Uint8Array(size * size * 4);
  const wrap = (i: number): number => ((i % period) + period) % period;
  for (let row = 0; row < size; row++) {
    const y = (row + 0.5) / perUnit;
    const iy = Math.floor(y);
    const fy = y - iy;
    const uy = fy * fy * (3 - 2 * fy);
    for (let col = 0; col < size; col++) {
      const x = (col + 0.5) / perUnit;
      const ix = Math.floor(x);
      const fx = x - ix;
      const ux = fx * fx * (3 - 2 * fx);
      const a = hash(wrap(ix), wrap(iy));
      const b = hash(wrap(ix + 1), wrap(iy));
      const c = hash(wrap(ix), wrap(iy + 1));
      const d = hash(wrap(ix + 1), wrap(iy + 1));
      const top = a + (b - a) * ux;
      const v = top + (c + (d - c) * ux - top) * uy;
      const at = (row * size + col) * 4;
      data[at] = Math.round(v * 255);
      data[at + 3] = 255;
    }
  }
  noiseTable = data;
  return data;
}

/**
 * The same fbm, billow and `layerNoise` as `CLOUD_NOISE_GLSL`, with every octave a sample of the
 * noise table (`uNoiseTable`, wrapping, linear) instead of four hashes worked out per pixel. The
 * octaves keep the maths' own rotations, spacing and weights, so the cloud keeps its scale,
 * contrast and drift; written out, not looped, as the four samples they are.
 */
export const CLOUD_NOISE_TABLE_GLSL = /* glsl */ `  uniform sampler2D uNoiseTable;
  float vnoise(vec2 p) {
    return texture(uNoiseTable, p * ${(1 / NOISE_TABLE_PERIOD).toFixed(6)}).r;
  }
  float fbm(vec2 p) {
    mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
    vec2 p1 = r * p * 2.03 + 11.7;
    vec2 p2 = r * p1 * 2.03 + 11.7;
    vec2 p3 = r * p2 * 2.03 + 11.7;
    return 0.5 * vnoise(p) + 0.25 * vnoise(p1) + 0.125 * vnoise(p2) + 0.0625 * vnoise(p3);
  }
  // Puffy cauliflower lobes, not streaky filaments: |2n-1| plateaus at the noise extrema.
  float billow(vec2 p) {
    mat2 r = mat2(0.8, -0.6, 0.6, 0.8);
    vec2 p1 = r * p * 1.94 + 11.7;
    vec2 p2 = r * p1 * 1.94 + 11.7;
    vec2 p3 = r * p2 * 1.94 + 11.7;
    return 0.55 * abs(2.0 * vnoise(p) - 1.0) + 0.286 * abs(2.0 * vnoise(p1) - 1.0)
      + 0.14872 * abs(2.0 * vnoise(p2) - 1.0) + 0.0773344 * abs(2.0 * vnoise(p3) - 1.0);
  }${LAYER_NOISE_GLSL}`;

/** The `type` argument `layerNoise` takes for each layer type. */
export const LAYER_TYPE_CODE: Record<FogLayerType, number> = { billow: 0, smoke: 1, haze: 2, streaks: 3 };

/**
 * D6's provisional heavy-fog cap: at most one 'smoke' layer (12 noise evaluations against 4
 * for the other three types) unless the caller has turned heavy fog on. An extra smoke layer
 * demotes to 'billow' rather than being dropped, so a preset authored with two stays a
 * three-layer cloud instead of quietly losing a stratum.
 */
export const capLayers = (layers: readonly FogLayer[], heavy: boolean): readonly FogLayer[] => {
  if (heavy) return layers;
  let seenSmoke = false;
  return layers.map((layer) => {
    if (layer.type !== 'smoke') return layer;
    if (!seenSmoke) {
      seenSmoke = true;
      return layer;
    }
    return { ...layer, type: 'billow' };
  });
};
