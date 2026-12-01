// The cloud's noise, shared by the two shaders that draw it: the living fog over the map
// (`livingFog.ts`) and the scene-change clouds over the whole screen (`renderer/curtain`). One
// copy, so a look drawn by either is the same weather: the same strata, the same lobes, read off
// the same `FogLook` layers. Plain functions with no uniforms and no texture reads, so the chunk
// drops into either shader as it is.
import type { FogLayer, FogLayerType } from '@dnd/core/src/shared/fogLook';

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
  }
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
