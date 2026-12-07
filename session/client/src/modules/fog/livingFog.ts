// The living fog's paint: an animated cloud shader over the mask geometry the fog layers
// already compute. This file owns no fog *decisions* at all — where the fog is stays the
// business of `FogRenderer`/`FogOverlay` and the ring geometry they build on mutation; what
// arrives here is that geometry rasterised into a small mask texture, and everything below
// is about how the cover over it looks and breathes.
//
// The discipline the mask layers live by carries over with one stated exception. The mask
// texture is re-rendered on fog mutation (and per frame only while a reveal fade is
// running); the *shader* runs every frame the stage draws, because a time uniform is the
// whole of its animation — that is the one per-frame cost this feature adds, and the fps
// gate in sprint3-fog is the budget it answers to. Reduced motion freezes the clock
// instead of the cover: a still cloud is still a cloud, and nothing then moves.
//
// Three light strata with independent drift vectors, not one field: layers sliding over
// each other is what reads as weather rather than as a scrolling texture. Each layer picks
// its own noise character (`layerNoise`) — puffy billow, warped-streaky smoke, a smooth
// haze, or fbm stretched along its own drift — ported verbatim from
// docs/mockups/2026-09-09-fog-current-vs-living.html's right panel, which is the reference
// look this file now targets (v2, "living fog"; the v1 fixed three-billow-band stack it
// replaces is gone).
//
// The coastline on the player's seat (pass 2) is centred on the painted line: the cloud thins
// from full strength a band inside the fog to nothing a band inside the clear ground, and the
// cloud field moves that cut a fifth of a cell at most, either way. So a sliver of fogged
// terrain can show through thin cloud beside cleared ground; what stands there is never sent.
// The flat scrim beneath it (FogRenderer) opens only that band round the cleared cells.
//
// ponytail: pixi through @dnd/core, the same reach-through TokenRenderer documents.
import {
  BlurFilter,
  BufferImageSource,
  Container,
  Geometry,
  Graphics,
  Mesh,
  RenderTexture,
  Shader,
  Sprite,
  UniformGroup,
} from 'pixi.js';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { FogLook } from '@dnd/core/src/shared/fogLook';
import { DEFAULT_FOG_LOOK } from '@dnd/core/src/shared/fogLook';
import { isFrozen } from '@dnd/core/src/shared/freeze';
import type { Bounds } from './FogRenderer';
import { CLOUD_NOISE_TABLE_GLSL, LAYER_TYPE_CODE, NOISE_TABLE_SIZE, capLayers, noiseTableData } from './cloudNoise';
import {
  EDGE_FEATHER_FROM,
  EDGE_WANDER,
  EDGE_WISP,
  FRAME_SHADOW_CELLS,
  FRAME_SHADOW_DEPTH,
  WALL_CUT_FROM,
  blurPasses,
  edgeRampEnds,
  outsideFrame,
  type OwnClearing,
} from './tierPlan';

/** The table-facing cloud shape — shared with `MapSettings.fogLook` (canvas) and
 * `SceneFog.look` (the DM's live override) so all three runtimes agree on one type
 * (docs/2026-09-09-living-fog-v2-plan.md D7). Types and the shipped default live in core (canvas needs them too, and never depends on session-client);
 * only the shader itself stays here. */
export type { FogLayerType, FogLayer, FogLook } from '@dnd/core/src/shared/fogLook';
export { DEFAULT_FOG_LOOK } from '@dnd/core/src/shared/fogLook';

/**
 * Top of the shader's dense-cover ramp in mask units (memory grey = 0.5, live = 1): the
 * further past 0.5, the more of the full cover a remembered room keeps under its mist. The
 * mockup's 0.62 left explored rooms reading almost clean; provisional until the lock-defaults
 * session settles it.
 */
export const MEMORY_HOLD = 0.8;
/** Mask texel value for the memory tier — must match what the shader's tier ramp expects. */
export const MASK_MEMORY = 0x808080;

/**
 * How many pools the cloud fades over at once. The lighting pass composites 24 lights
 * (`MAX_RENDERED_LIGHTS`) and a party has a handful of darkvision eyes; past this the
 * furthest from the mask are dropped, which errs towards the cloud closing at the geometry.
 */
export const MAX_POOLS = 40;

/** T13 — how many of the seat's own tokens the shader clears round at once (§2.8). */
export const MAX_OWN = 8;

/**
 * How far the coastline may wander, in world units (= grid cells), per unit of the cloud
 * field's offset. The offset is at most half a unit on each axis, so the cut moves at most
 * `EDGE_WANDER` off the painted line, either way.
 */
const EDGE_WARP = EDGE_WANDER * Math.SQRT2;

/** Pass 2 — torch glow's reach, in light radii, and its peak tint at full Torch glow. */
const GLOW_REACH = 1.2;
const GLOW_PEAK = 0.45;

/**
 * One noise unit ≈ this many cells — the drift and billow scales below are tuned to it.
 * Matches the mockup's own unit (its `uv` is world position divided by its map's height,
 * fixed at 14 cells) so a preset's `scale`/`speed` numbers port to `uLayerA` unchanged —
 * anything else would need every preset re-tuned by hand against a different ruler.
 */
const NOISE_CELLS = 14;

/**
 * Mask-blur cells per unit of `FogLook.fade` (D1), measured off the mockup rather than
 * guessed. The mockup blurs its memory-tier mask by `10 * fade` css px, on a mask texture
 * `min(900, imgW/2)` px wide standing for a `W = 14 * aspect` cell-wide world; its demo
 * image is 1342px wide at an aspect that puts `W` at about 18.8 cells, so the texture is
 * 671px for 18.8 cells — about 35.7 px/cell. Radius in cells is then
 * `10 * fade / 35.7 ≈ 0.28 * fade`. At the new default fade (2.5) that lands at 0.7 cells,
 * close to the fixed 0.6 cells (`FOG_FADE / 2`) production used before this dial existed —
 * the port widens the look on purpose without jumping it.
 */
const FADE_BLUR_CELLS_PER_UNIT = 0.28;

/** `uSeamLobe`'s fixed value — see the seam comment in FRAGMENT for what it does. Not part
 * of `FogLook`: the wobble is a shape decision for this shader, not a table-facing dial. */
const SEAM_LOBE = 0.12;

/**
 * The mask texture's resolution, in texels per world unit, bounded both ways: enough that a
 * cell is a few texels (the feather ramps drawn into the mask survive), capped so a big map
 * does not ask for a texture the GPU minds. The texture's long side stays ≤ 2048.
 */
const maskScale = (w: number, h: number): number =>
  Math.min(24, Math.max(6, 2048 / Math.max(w, h)));

/** A cover rect this much wider than a real map is the "player holds nothing" EVERYTHING
 * bounds — no texture covers that, and no texture needs to: a null mask rect makes the
 * shader answer "hidden" everywhere, which is exactly that player's fog. */
const COVERABLE_MAX = 4096;

const VERTEX = /* glsl */ `
  in vec2 aPosition;
  out vec2 vWorld;
  uniform mat3 uProjectionMatrix;
  uniform mat3 uWorldTransformMatrix;
  uniform mat3 uTransformMatrix;
  uniform vec4 uCoverRect;
  void main() {
    vec3 pos = uTransformMatrix * vec3(aPosition, 1.0);
    gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * pos).xy, 0.0, 1.0);
    // World position comes from the cover rect, never from the matrices: uTransformMatrix
    // is the mesh's *accumulated* transform, and the player layer mirroring the camera puts
    // screen-space in it — the first live walk read every mask sample out of range that way.
    vWorld = uCoverRect.xy + aPosition * uCoverRect.zw;
  }
`;

/**
 * The most a stratum's noise reaches (billow's four octaves at their peak), so the cloud buffer
 * stores every stratum whole in a 0..1 channel.
 */
const STRATA_RANGE = 1.0625;

/**
 * How big the cloud buffer is for a screen: half its device pixels each way, so the cloud's noise
 * runs for a quarter of the pixels the screen has.
 */
export const cloudBufferSize = (vp: { width: number; height: number; dpr: number }): [number, number] => [
  Math.max(1, Math.ceil((vp.width * vp.dpr) / 2)),
  Math.max(1, Math.ceil((vp.height * vp.dpr) / 2)),
];

/** The cloud buffer's quad: the screen's world rect (`uCloudRect`), drawn over the whole target. */
const CLOUD_VERTEX = /* glsl */ `
  in vec2 aPosition;
  out vec2 vWorld;
  out vec2 vUv;
  uniform mat3 uProjectionMatrix;
  uniform mat3 uWorldTransformMatrix;
  uniform mat3 uTransformMatrix;
  uniform vec4 uCloudRect;
  void main() {
    vec3 pos = uTransformMatrix * vec3(aPosition, 1.0);
    gl_Position = vec4((uProjectionMatrix * uWorldTransformMatrix * pos).xy, 0.0, 1.0);
    vWorld = uCloudRect.xy + aPosition * uCloudRect.zw;
    vUv = aPosition;
  }
`;

/**
 * The cloud buffer's first half: the shared warp field and the torch glow, at half resolution.
 * Both are smooth over many pixels, so stretched back with linear filtering they read as they did
 * worked out at every pixel. rg = the warp + 0.5, b = the glow (clamped as the cloud uses it).
 */
export const CLOUD_WARP_FRAGMENT = /* glsl */ `
  #define MAX_POOLS ${MAX_POOLS}
  precision mediump float;
  in vec2 vWorld;
  uniform float uTime;
  uniform float uWind;
  uniform float uNoise;
  uniform vec4 uPools[MAX_POOLS];
  uniform int uPoolCount;

${CLOUD_NOISE_TABLE_GLSL}

  void main() {
    // One wind multiplier drives every layer's drift and the shared warp field (D6) — wind
    // reads through the same uTime reduced motion already freezes, so slowing/stopping the
    // clock stops the wind too, with nothing extra to gate.
    float t = uTime * uWind;
    vec2 uv = vWorld * uNoise;
    // Shared gentle warp keeps every stratum organic without reading as smoke.
    vec2 wp = uv * 1.6 + vec2(t * 0.012, -t * 0.004);
    vec2 w = vec2(fbm(wp), fbm(wp + vec2(5.2, 1.3))) - 0.5;

    // Torch glow (D4): the party's light warms the fog around it, as lamps do in real mist.
    // Darkvision pools stay cold — a torch is a light, a darkvision ring is an eye, and only
    // the light should tint the cloud warm. T8: the player's seat sends only the lights it may
    // know of (glowPools in FogRenderer), so a lamp on ground nobody has revealed warms nothing.
    float glow = 0.0;
    for (int i = 0; i < MAX_POOLS; i++) {
      if (i >= uPoolCount) break;
      vec4 p = uPools[i];
      if (p.z >= 0.0) continue; // not warm — see uPools' comment in FRAGMENT
      glow += 1.0 - smoothstep(0.0, p.w * ${GLOW_REACH.toFixed(3)}, distance(vWorld, p.xy));
    }
    gl_FragColor = vec4(w + 0.5, clamp(glow, 0.0, 1.0), 1.0);
  }
`;

/**
 * The cloud buffer's second half: the three strata's noise, each layer's own character and
 * drift, read through the first half's warp at the same texel. rgb = the three layers.
 */
export const CLOUD_STRATA_FRAGMENT = /* glsl */ `
  precision mediump float;
  in vec2 vWorld;
  in vec2 vUv;
  uniform sampler2D uCloudWarp;
  uniform float uTime;
  uniform float uWind;
  uniform float uNoise;
  uniform vec4 uLayerA[3];
  uniform vec4 uLayerB[3];

${CLOUD_NOISE_TABLE_GLSL}

  void main() {
    float t = uTime * uWind;
    vec2 uv = vWorld * uNoise;
    vec2 w = texture(uCloudWarp, vUv).rg - 0.5;
    vec3 strata = vec3(0.0);
    for (int i = 0; i < 3; i++) {
      int type = int(uLayerA[i].x + 0.5);
      float scale = uLayerA[i].z;
      float speed = uLayerA[i].w;
      float angle = uLayerB[i].x;
      vec2 dir = vec2(cos(angle), sin(angle));
      float ni = layerNoise(type, uv * scale + dir * (t * speed) + 0.6 * w, dir);
      if (i == 0) strata.r = ni;
      else if (i == 1) strata.g = ni;
      else strata.b = ni;
    }
    gl_FragColor = vec4(strata / ${STRATA_RANGE.toFixed(4)}, 1.0);
  }
`;

const FRAGMENT = /* glsl */ `
  #define MAX_POOLS ${MAX_POOLS}
  #define MAX_OWN ${MAX_OWN}
  precision mediump float;
  in vec2 vWorld;
  // The cloud buffer (CLOUD_WARP_FRAGMENT, CLOUD_STRATA_FRAGMENT) and the world rect it covers.
  uniform sampler2D uCloudWarp;
  uniform sampler2D uCloudStrata;
  uniform vec4 uCloudRect;
  uniform sampler2D uMask;
  uniform sampler2D uMaskSoft;
  // P8 — the mask's coverage, blurred by EDGE_FEATHER_CELLS: the inward feather at hidden ground.
  uniform sampler2D uMaskEdge;
  // Part 1 — the discovered walls and rock bands, blurred for their cut (tierPlan's wall target).
  uniform sampler2D uMaskWall;
  // …and the sides of them no one has seen into, kept whole (tierPlan's shut target).
  uniform sampler2D uMaskShut;
  uniform float uWarp;
  uniform float uDense;
  uniform float uMist;
  uniform float uMemoryHold;
  uniform float uRim;
  uniform float uFade;
  uniform float uSeamLobe;
  uniform float uVeil;
  uniform float uGlow;
  // T8 — 1 on the player's seat: the mask is shown or hidden, no memory tier and no pools.
  uniform float uOneTier;
  // Pass 2 — the soft copy's values at the two ends of the band the players' cloud thins across.
  uniform vec2 uEdgeRamp;
  uniform vec4 uMaskRect;
  // P7 — the map frame (minX, minY, maxX, maxY); maxX <= minX is "no frame".
  uniform vec4 uFrame;
  // T6 — one mask texel, in world units: how far in from the frame the tier is read.
  uniform float uTexel;
  uniform vec3 uDeep;
  // The base lifted toward white — the rim/underlay tint. Not read by this pass yet: the
  // blurred-floor underlay it feeds is WP3 (D3), not shipped here. Kept in sync now so that
  // work adds no further palette wiring.
  uniform vec3 uMid;
  uniform vec3 uWash;
  uniform float uWashAlpha;
  // Each layer as two vec4s — the only uniform shapes proven in this codebase's UniformGroup
  // (a scalar and a vec4 array; see uPools below, already one). uLayerA = (type, strength,
  // scale, speed); uLayerB = (angle, tint.r, tint.g, tint.b).
  uniform vec4 uLayerA[3];
  uniform vec4 uLayerB[3];
  // The pools live sight runs out over in the dark — x, y, and the radius it is whole to
  // and the one it is gone by — and how many are set. A pool's warmth (a light source, vs a
  // darkvision eye) packs into the *sign* of its inner radius rather than a fourth uniform
  // array: nothing in this codebase proves a second array-shaped uniform uploads without a
  // live GL context to check it against (this file's tests explain why), and vec4 already
  // carries the one spare bit torch glow needs. poolAt and CLOUD_WARP_FRAGMENT's glow both read
  // abs()/the sign of .z for it — see LivingFog.setPools in the TS half of this file.
  uniform vec4 uPools[MAX_POOLS];
  uniform int uPoolCount;
  // T13 — the seat's own tokens (x, y, inner, outer): clear to inner, gone by outer (§2.8).
  uniform vec4 uOwn[MAX_OWN];
  uniform int uOwnCount;

  // The tier mask, softened inward only. Live texels read the blurred copy, remapped so the
  // fade lands exactly on the neighbour's level at the line (a 1|0 edge blurs to 0.5 there,
  // a 1|0.5 edge to 0.75 — so 2b−1 is 0 against hidden and 0.5 against a memory); memory and
  // hidden texels read themselves, flat. Nothing is ever lifted above what the geometry says,
  // and a remembered room a few cells wide is not misted to void by the dark around it,
  // which a plain min(sharp, blurred) did.
  // How far into a pool this point still is: 1 out to the inner radius, easing to 0 at the
  // outer one on the lighting pass's own rim curve (the smoothstep in falloffAt), taken over
  // every pool and kept at the nearest. A torch and a darkvision ring both ease out over their
  // last quarter, the torch on to a pad past its radius where its light already is (the
  // caller sets inner and outer to say so: nightPools in FogRenderer). So
  // live sight runs out on the player's seat the way light does, and no circle is drawn.
  float poolAt(vec2 world) {
    float best = 0.0;
    for (int i = 0; i < MAX_POOLS; i++) {
      if (i >= uPoolCount) break;
      vec4 p = uPools[i];
      float iz = abs(p.z);
      float r = clamp((distance(world, p.xy) - iz) / max(p.w - iz, 1e-3), 0.0, 1.0);
      best = max(best, 1.0 - r * r * (3.0 - 2.0 * r));
    }
    return best;
  }
  // T6 — 1 on the map, 0 past its frame: a hard line, so the map ends like a page. (P7 eased
  // this over the last cell inside the frame, which is where the torch tint showed as a line.)
  float onMap(vec2 p) {
    if (uFrame.z <= uFrame.x) return 1.0;
    return step(uFrame.x, p.x) * step(p.x, uFrame.z) * step(uFrame.y, p.y) * step(p.y, uFrame.w);
  }
  // T6 — tierPlan's onMapSample: every tier read is held on the map, a texel and a half in from
  // its edge, so neither the bilinear tap nor the coastline warp drags the void past the frame
  // in over the map (the warp did, as cloud puffs). Past the frame this reads the tier just
  // inside it, which the cut in main() then covers and the shadow below is scaled by.
  vec2 onMapSample(vec2 p) {
    if (uFrame.z <= uFrame.x) return p;
    vec2 inset = vec2(1.5 * uTexel);
    return clamp(p, uFrame.xy + inset, uFrame.zw - inset);
  }
  // T6 — tierPlan's frameShadow: the map's shadow on the cloud, full on the edge, gone
  // FRAME_SHADOW_CELLS past it, rounded at the corners, and nothing on the map itself.
  float frameShadow(vec2 p) {
    if (uFrame.z <= uFrame.x) return 0.0;
    float d = length(max(max(uFrame.xy - p, p - uFrame.zw), 0.0));
    if (d <= 0.0) return 0.0;
    float t = 1.0 - clamp(d / ${FRAME_SHADOW_CELLS.toFixed(3)}, 0.0, 1.0);
    return ${FRAME_SHADOW_DEPTH.toFixed(3)} * t * t;
  }
  // P8 — tierPlan's edgeFeather: 0 on and past the boundary with hidden ground, 1 a feather in.
  float edgeAt(vec2 uv) {
    float t = clamp((texture(uMaskEdge, uv).a - ${EDGE_FEATHER_FROM.toFixed(3)}) / ${(1 - EDGE_FEATHER_FROM).toFixed(3)}, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
  }
  // Pass 2 — tierPlan's edgeShown: the soft copy (blurred by edgeBlurCells for the look's fade)
  // stretched so the band's ends read 0 and 1, and the painted line itself half.
  float edgeShown(vec2 uv) {
    return clamp((texture(uMaskSoft, uv).r - uEdgeRamp.x) / max(uEdgeRamp.y - uEdgeRamp.x, 1e-3), 0.0, 1.0);
  }
  // T13 — tierPlan's ownClearAt: a round, feathered clearing on each of the seat's own tokens.
  float ownAt(vec2 world) {
    float best = 0.0;
    for (int i = 0; i < MAX_OWN; i++) {
      if (i >= uOwnCount) break;
      vec4 o = uOwn[i];
      float t = clamp((distance(world, o.xy) - o.z) / max(o.w - o.z, 1e-3), 0.0, 1.0);
      best = max(best, 1.0 - t * t * (3.0 - 2.0 * t));
    }
    return best;
  }
  // Part 1 — tierPlan's wallCut: a discovered wall's own shape, read where it is (no warp), so the
  // cut keeps to its drawn edge. None on and past that edge, all of it a ramp in.
  float wallAt(vec2 world) {
    vec2 uv = (world - uMaskRect.xy) * uMaskRect.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
    float t = clamp((texture(uMaskWall, uv).a - ${WALL_CUT_FROM.toFixed(3)}) / ${(1 - WALL_CUT_FROM).toFixed(3)}, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
  }
  // Part 1 — the same read of the shut sides (tierPlan's shutSides): how whole the cloud is kept
  // there, behind a discovered wall no one has seen past.
  float shutAt(vec2 world) {
    vec2 uv = (world - uMaskRect.xy) * uMaskRect.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
    float t = clamp((texture(uMaskShut, uv).a - ${WALL_CUT_FROM.toFixed(3)}) / ${(1 - WALL_CUT_FROM).toFixed(3)}, 0.0, 1.0);
    return t * t * (3.0 - 2.0 * t);
  }
  float maskAt(vec2 world) {
    world = onMapSample(world);
    vec2 uv = (world - uMaskRect.xy) * uMaskRect.zw;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 0.0;
    // Pass 2 — on the player's seat revealed ground is one tier, read off the soft copy alone.
    if (uOneTier > 0.5) return edgeShown(uv);
    float s = texture(uMask, uv).r;
    // P8 — every tier eases in from hidden over the feather rather than stepping up at the
    // geometry's edge. Inward only (0 at the line), and a product, so the tier still never
    // reads above what the hard mask says. This is what turns the cut into mist.
    float e = edgeAt(uv);
    // Hidden and memory texels read themselves, flat. Everything above the memory grey — a
    // live texel, or the feather ramp drawn at a live edge — goes through the blur and the
    // pools below, capped by the hard value so nothing here ever lifts the tier above what
    // the geometry says. The feather used to come back raw instead, and that put a step at
    // every light's radius in the dark: pool-limited on one texel, the bare feather on the
    // next, memory a cell later — the circle the pale mist then traced around each torch.
    if (s < 0.51) return s * e;
    float live = clamp(2.0 * texture(uMaskSoft, uv).r - 1.0, 0.0, 1.0);
    // In the dark every live texel is inside some pool's geometry; the pools say how far.
    // The fade lands on the memory grey, not on hidden: what a token sees it has explored,
    // so past a ring the ground is a memory, and a band fading to denser cloud than the
    // remembered floor behind it read as a blue smear. The geometry's own edge, through the
    // blur, still takes a pool's rim to hidden wherever nothing was ever seen past it.
    // Floored at the memory level, because a texel the hard mask calls live is ground the
    // player holds: at worst it reads as its own memory, never as hidden. The remap above
    // runs to 0 across the blur, so without the floor the cloud formed a faint ring just
    // inside every sight edge — the same tier step as the rim and the wisps, arriving one
    // level lower down. The pool branch already floors for this reason; so does this one now.
    float tier = min(s, max(live, 0.5));
    return (uPoolCount > 0 ? min(tier, max(poolAt(world), 0.5)) : tier) * e;
  }

  void main() {
    // The cloud itself — its warp, its three strata and the torch glow — is worked out at half
    // the screen's resolution into the cloud buffer, and read back here stretched with linear
    // filtering. Everything that cuts the cloud (the mask, the own clearings, the frame) is still
    // read at every pixel, so the edge is exactly as sharp or as soft as before.
    vec2 cuv = (vWorld - uCloudRect.xy) / uCloudRect.zw;
    vec4 warpGlow = texture(uCloudWarp, cuv);
    vec3 strata = texture(uCloudStrata, cuv).rgb * ${STRATA_RANGE.toFixed(4)};
    vec2 w = warpGlow.rg - 0.5;

    // The layer stack (D5): each of the 3 layers picks its own noise character, tint and
    // drift. Density is the strength-weighted mean; colour mixes up from the base, one tint
    // per layer. top keeps the last layer's own noise apart, the way the old fixed stack
    // did, for the extra wobble the cut's d term below wants.
    float den = 0.0;
    float wsum = 0.0;
    float top = 0.0;
    vec3 col = uDeep;
    for (int i = 0; i < 3; i++) {
      float strength = uLayerA[i].y;
      vec3 tint = uLayerB[i].yzw;
      float ni = i == 0 ? strata.r : (i == 1 ? strata.g : strata.b);
      den += strength * ni;
      wsum += strength;
      col = mix(col, tint, strength * (0.15 + 0.85 * smoothstep(0.25, 0.90, ni)));
      if (i == 2) top = ni;
    }
    den = clamp(den / max(wsum, 0.05), 0.0, 1.0);
    // The stack's total strength is how much cloud there is; den above is only its shape.
    // Over hidden ground the cover is flat uDense whatever the stack does, and over live
    // sight only the veil is left, so the mist over explored ground is where a strength
    // dial has to show: it scales that mist, capped at three layers at full strength, so a
    // dial at max puts real cloud on a revealed room instead of re-shaping a fixed haze.
    // uMist is set for a stack weight of 1, so the look's defaults (weight 1.25) land on
    // the mist the renderer used to pass whole.
    float weight = clamp(wsum, 0.0, 3.0);

    // Torch glow (D4), from the cloud buffer: see CLOUD_WARP_FRAGMENT.
    float glow = warpGlow.b;
    // P7 — and only over the map: a torch by the edge does not warm the cover out in the void.
    float inMap = onMap(vWorld);
    glow *= inMap;
    // Pass 2 — a lamp warms a patch of the cloud and does not flatten it into one colour.
    col = mix(col, vec3(1.0, 0.80, 0.50), clamp(glow, 0.0, 1.0) * uGlow * ${GLOW_PEAK.toFixed(3)});

    // The coastline. T6 — the frame is the one coast it does not wander on: every read is held
    // on the map, and the cover past the frame is cut in hard by inMap rather than blurred or
    // warped. T13 — the own clearing after the warp, so it stays round and on the token.
    float here = maskAt(vWorld);
    float m;
    if (uOneTier > 0.5) {
      // Pass 2 — the warped read alone, so the cut wanders both ways about the painted line.
      // Part 1 — and a discovered wall taken out after it all, on its own shape.
      // The sides behind it no one has seen into are kept whole first, the own clearing included.
      m = max(min(max(maskAt(vWorld + w * uWarp), ownAt(vWorld)), 1.0 - shutAt(vWorld)), wallAt(vWorld)) * inMap;
    } else {
      // min() is the security half — lobes eat inward, bays never open outward.
      m = max(min(here, maskAt(vWorld + w * uWarp)), ownAt(vWorld)) * inMap;
    }

    // T6 — the map's soft shadow on the cloud just past its edge, in the cloud's own shaded base
    // rather than black, and only where the map beside it is shown: past unexplored ground the
    // cloud runs on unmarked. Past the frame, here is the tier just inside it (onMapSample).
    col = mix(col, uDeep * 0.55, frameShadow(vWorld) * clamp(2.0 * here, 0.0, 1.0));

    float alpha;
    float seamGate = 1.0;
    if (uOneTier > 0.5) {
      // Pass 2 — the players' cloud thins out across the painted line: full where m is 0 (a band
      // inside the fog), half on the line, gone where m is 1 (a band inside the clear ground).
      // The cloud's own density pushes the cut about inside the band, so it breaks into wisps,
      // and the push fades to nothing at both ends, so the band's ends hold. No crease on it.
      // tierPlan's edgeCover.
      float e = clamp(m + (den - 0.5) * ${EDGE_WISP.toFixed(3)} * 4.0 * m * (1.0 - m), 0.0, 1.0);
      alpha = uDense * (1.0 - e * e * (3.0 - 2.0 * e));
    } else {
      // mFog floors the live/memory step at the memory level (min(m,0.5)*2 is 1 for both m=0.5
      // and m=1) so the cut terms below — d, body, wisp, rim — cannot see which of the two this
      // point is: they answer one question only, "is this ground hidden at all", the same
      // clamp kept from the pre-v2 shader that closed the ring bug (5e3ce63, 7e48810). The
      // 0.85 factor on mFog (against the mockup's bare mFog) reopens the mockup's own
      // "m*1.7 - 0.42" body threshold at the memory tier: the mockup's memory (m=0.5) sends
      // 0.5*1.7-0.42=0.43 into its d, and mFog*0.85-0.42 at mFog=1 lands there too
      // (1*0.85-0.42=0.43) — same cut depth, ported onto production's floored mFog instead of
      // the mockup's unclamped m.
      float mFog = min(m, 0.5) * 2.0;
      float d = den - (mFog * 0.85 - 0.42) + (top - 0.5) * 0.10;
      // uFade widens every one of these ramps together — a bigger fade spends the cut over
      // more world, never a sharper one.
      float body = smoothstep(-0.08 * uFade, 0.14 * uFade, d);
      float wisp = smoothstep(-0.20 * uFade, -0.06 * uFade, d) * (1.0 - body);

      // The fog is denser and darker right at its cut edge, which after the clamp above is the
      // only edge it can see: explored meeting hidden. A shadowed crease at the cut, not an ink
      // outline: 0.85 of the base (the mockup's value; the old 0.6 drew a stroke under every
      // sight line once the body around it went pale).
      float rim = smoothstep(0.0, 0.12 * uFade, d) * (1.0 - smoothstep(0.12 * uFade, 0.36 * uFade, d));
      col = mix(col, uDeep * 0.85, rim * uRim);

      // Hidden ground renders at exactly uDense, flat — the player seat passes 1.0, so
      // nothing beneath the cover (map bounds included) can telegraph through it. The ramp's
      // top (uMemoryHold) sits past the memory grey, so a remembered room keeps a share of the
      // dense cover under its mist — the further past 0.5, the more it keeps — while the seam
      // gate below, not this ramp, is what takes the cover off toward live sight.
      float hiddenness = 1.0 - smoothstep(0.10, uMemoryHold, m);
      float aBody = mix(uMist * weight * (0.45 + 0.55 * den), uDense, hiddenness);
      alpha = body * aBody + wisp * aBody * 0.28;

      // D2 — the live/memory seam, organic instead of the flat ramp v1 shipped. seam wobbles
      // the cut position by the cloud's own density (bounded ±uSeamLobe/2) so the edge is not
      // a geometric line, while staying *monotonic* in m for any fixed den: seam is linear in
      // m with a den-only offset, so as m rises from memory to live the gate below can only
      // fall or hold, never rise back — which is what keeps this a fade instead of a ring
      // (unlike the mockup's unclamped coastline, which a ring bug already forced production
      // away from twice: 5e3ce63, 7e48810). The ramp [A, B] widens with uFade (a wider fade
      // reads as a softer seam, matching the cut's own widening above) and B is held under
      // 1.0 so the gate reaches exactly 0 once m reaches 1 (live sight has no cover left but
      // the veil) rather than asymptoting toward it. A few den values right at the memory edge
      // (m≈0.5) still leave a small residual past B when uSeamLobe pushes seam under it — that
      // residual is the wobble doing its job: an organic edge, not a hairline.
      float seam = m + (den - 0.5) * uSeamLobe;
      float seamA = 1.0 - 0.5 * clamp(uFade / 2.5, 0.2, 1.0);
      float seamB = 1.0 - 0.001;
      seamGate = 1.0 - smoothstep(seamA, seamB, seam);
      alpha *= seamGate;
    }

    // A thin drifting veil over ground the party can see: the fog never fully leaves, only
    // thins. Gated by den (thicker cloud, more veil) and by m (only over live sight — a
    // memory keeps its own mist term above, not this).
    float veil = uVeil * smoothstep(0.35, 0.95, den) * smoothstep(0.55, 1.0, m);
    alpha = clamp(max(alpha, veil), 0.0, 1.0);

    // The cover's one hard promise, said in its own line so no dial can talk it out of it:
    // ground the mask calls hidden (m = 0 — a hidden texel is exactly 0, and the blur only
    // ever runs over live ones) renders at uDense whatever the cloud is doing. The cut terms
    // above would let it slip: at a wide enough fade the body ramp no longer saturates over
    // the shallowest cloud (uFade above ~2.6 at den 0), and the player seat's 1.0 would then
    // be a fraction — a see-through hole in unexplored ground.
    alpha = max(alpha, uDense * (1.0 - smoothstep(0.0, 0.10, m)));

    // The memory wash, under the cloud: the explored tier's own darkening, read off the same
    // seam ramp the cloud fades on so the two cannot disagree about where a tier begins.
    float washA = uWashAlpha * seamGate;
    vec3 rgbOut = col * alpha + uWash * washA * (1.0 - alpha);
    float aOut = alpha + washA * (1.0 - alpha);
    gl_FragColor = vec4(rgbOut, aOut);
  }
`;

/** '#rrggbb' → [r, g, b] in 0..1; anything unparseable answers as mid grey. */
const rgb = (hex: string): [number, number, number] => {
  const n = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  const v = n ? parseInt(n, 16) : 0x808080;
  return [((v >> 16) & 0xff) / 255, ((v >> 8) & 0xff) / 255, (v & 0xff) / 255];
};

export interface FogPalette {
  /**
   * Shade one of this look's colours — the mist base or a layer's tint — toward the scene's
   * grade and darkness. The same pull the pre-v2 `fogPalette` always did (grade-hue pull,
   * darken with `darkness`), generalised from the old fixed deep/mid/high identity to any
   * hex a `FogLook` names, so the scene grade lands on the base *and* on every layer tint
   * (D8), not only on three hardcoded stops.
   */
  shade(hex: string): [number, number, number];
}

/**
 * The seat's fog colours: pulled toward the scene's composed grade at unit luminance rather
 * than multiplied by it (which would kill a bright mist outright on a near-black grade), and
 * settled a step darker as the scene's `darkness` rises. `fogPalette(grade, darkness).shade`
 * is applied identically to the mist base and to every layer's own tint — one grade, every
 * stratum, see `LivingFog.setLook`.
 */
export function fogPalette(grade: string, darkness: number): FogPalette {
  const g = rgb(grade);
  const lum = Math.max(0.02, 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2]);
  const tint = g.map((c) => Math.min(2.2, c / lum)) as [number, number, number];
  const T = 0.55;
  const dim = 1 - 0.175 * darkness;
  return {
    shade: (hex) => {
      const c = rgb(hex);
      return [0, 1, 2].map((i) => c[i] * (1 - T + T * tint[i]) * dim) as [number, number, number];
    },
  };
}

/** One pool the clear tier runs out over — see `LivingFog.setPools`. */
export interface FogPool {
  x: number;
  y: number;
  /** Whole out to here… */
  inner: number;
  /** …and gone by here. */
  outer: number;
  /** A light source glows the fog warm near it (D4); a darkvision eye does not — it is the
   * party's own sight running out in the dark, not a source of light. */
  warm: boolean;
}

// FogLayerType/FogLayer/FogLook and DEFAULT_FOG_LOOK live in
// @dnd/core/src/shared/fogLook and are re-exported above. `dense`/`mist`/`rim` stay on
// `LivingFogLook` (below): they are the tier's own opacities, not part of the weather a DM
// dials.

export interface LivingFogLook {
  /** Cover over never-explored ground. The player seat passes exactly 1 — see the shader. */
  dense: number;
  /**
   * How far a tier's edge fades inward, in cells, before the first `setLook` call recomputes
   * it from `FogLook.fade` (`FADE_BLUR_CELLS_PER_UNIT`) — the blur radius of the soft mask.
   */
  fade: number;
  /** The mist over the memory tier, at a layer-stack weight of 1 (the shader scales it by
   *  the stack's total strength). */
  mist: number;
  /** How dark the cut edge's rim goes. */
  rim: number;
  /**
   * T8 — the player's seat: the mask is shown or hidden and nothing between, so the cloud thins
   * across the painted line alone (pass 2) and pools only warm it. Absent: the DM haze's three tiers.
   */
  oneTier?: boolean;
}

export interface LivingFog {
  /** The animated cover. The caller parents it where its seat's draw order wants it. */
  mesh: Mesh<Geometry, Shader>;
  /** Point the mask texture at this world rect (null ⇒ everything is hidden). */
  setMaskBounds(bounds: Bounds | null): void;
  /**
   * P7 — the map frame the torch glow stays inside (null: no frame, glow anywhere). T6: and
   * where the cover is cut hard and the shadow falls; set it before `setLook`, since the soft
   * blur reads the cover past it as shown.
   */
  setFrame(frame: Bounds | null): void;
  /**
   * The textures the cloud shader samples, for the caller that paints them — the raster tier
   * compositor, which composites the whole mask on the GPU.
   *
   * These are the same two objects for the life of this fog: the shader's bind group holds
   * their *sources*, so a caller may resize them in place but must never swap them.
   */
  readonly maskTextures: { mask: RenderTexture; maskSoft: RenderTexture; maskEdge: RenderTexture; maskWall: RenderTexture; maskShut: RenderTexture };
  /**
   * Where the mask textures currently sit and what they are sized at, or null when the last
   * `setMaskBounds` found nothing coverable — which is "hidden everywhere", and wants no
   * paint at all.
   */
  maskFit(): { scale: number; bounds: Bounds } | null;
  /** Shade `setLook`'s base and layer tints toward this scene's grade and darkness — kept so
   * a later `setLook` (a new preset, a slider) and a later `setPalette` (the scene's grade or
   * darkness changing) can each fire on their own without clobbering the other's state. */
  setPalette(palette: FogPalette): void;
  /** The weather itself: base colour, the three layers, wind/fade/veil/glow. Also updates the
   * mask's own blur radius (D1) and re-renders the soft mask if one is already sized, so a
   * fade change shows without waiting on the next fog mutation. */
  setLook(look: FogLook): void;
  /** The mist over the memory tier, 0..1 — the caller eases it with the light level. */
  setMist(mist: number): void;
  /**
   * The pools live sight runs out over, world units: whole out to `inner`, gone by `outer`.
   * Empty (the default, and daylight) leaves the geometry's edge as the only edge.
   */
  setPools(pools: readonly FogPool[]): void;
  /** T13 — the seat's own tokens, each cleared round and feathered whatever the mask says (§2.8). */
  setOwn(own: readonly OwnClearing[]): void;
  /** Stretch the cover quad over a world rect (the visible viewport, plus margin). */
  cover(bounds: Bounds): void;
  /** Advance the clock. The caller decides whether reduced motion freezes it. */
  advance(dtSeconds: number): void;
  /**
   * Draw the cloud into its half-size buffer over the screen's world rect, sized off the engine's
   * viewport and resolution as they are now. Only when something it is drawn from moved — the
   * screen, its size, a setting — or `clockDue` says the clock's step is due on screen.
   */
  drawCloud(screen: Bounds, clockDue: boolean): void;
  /** The cloud buffer's two targets, for tests and dev probes. */
  readonly cloudTextures: { warp: RenderTexture; strata: RenderTexture };
  destroy(): void;
}

export function createLivingFog(engine: RenderEngine, initialLook: LivingFogLook): LivingFog {
  // A unit quad; `cover` moves and stretches it. The transform is what the vertex shader
  // reads the world position back out of, so the fragment works in world units.
  const geometry = new Geometry({
    attributes: { aPosition: [0, 0, 1, 0, 1, 1, 0, 1] },
    indexBuffer: [0, 1, 2, 0, 2, 3],
  });

  // T14 — dynamic, so the sprites drawn from it hear `setMaskBounds`' resize. A static texture's
  // sprite keeps the bounds of its first render, and the filters on it clip to those: a mask that
  // grew afterwards was cut off at the old size (By hand, Reveal all: cloud past x≈27).
  const maskRT = RenderTexture.create({ width: 4, height: 4, dynamic: true });
  // The softened copy: `maskRT` through one blur, re-rendered whenever the mask is.
  const maskSoftRT = RenderTexture.create({ width: 4, height: 4 });
  const soften = new BlurFilter({ strength: 0, quality: 2 });
  // Pass 2 — on the player's seat the soft copy is the tier compositor's alone, blurred for the
  // look's band (`edgeBlurCells`) on every rebuild, which a look change always is. This one is
  // the three tiers' copy.
  const softSprite = new Sprite(maskRT);
  // T6 — the cover past the map's edge, read as shown by both blurs (in texels: these scenes
  // are unscaled), so neither fades a tier toward the frame. The shader cuts the edge itself.
  const softBeyond = new Graphics();
  const softGroup = new Container();
  softGroup.addChild(softSprite, softBeyond);
  softGroup.filters = [soften];
  const softScene = new Container();
  softScene.addChild(softGroup);
  // P8 — and the feather copy, which the tier compositor paints.
  const maskEdgeRT = RenderTexture.create({ width: 4, height: 4 });
  // Part 1 — and the discovered walls, which it paints too.
  const maskWallRT = RenderTexture.create({ width: 4, height: 4 });
  // …and the sides of them no one has seen into.
  const maskShutRT = RenderTexture.create({ width: 4, height: 4 });
  const maskScene = new Container();

  // The cloud buffer, half the screen each way (`cloudBufferSize`): the warp and glow in one
  // target, the three strata in the other, which reads the first. Resized in place, like the
  // masks: the shaders' binds hold their sources.
  const cloudWarpRT = RenderTexture.create({ width: 1, height: 1, resolution: 1 });
  const cloudStrataRT = RenderTexture.create({ width: 1, height: 1, resolution: 1 });
  // The noise the buffer's octaves are read off (`noiseTableData`): wrapping, so it tiles.
  const noiseTable = new BufferImageSource({
    resource: noiseTableData(),
    width: NOISE_TABLE_SIZE,
    height: NOISE_TABLE_SIZE,
    format: 'rgba8unorm',
    scaleMode: 'linear',
    addressMode: 'repeat',
    label: 'fog-noise-table',
  });

  // One uniform group for the cloud pass and the buffer's two: each program reads the names it
  // declares, so a setting lands in every pass that uses it.
  const fogUniforms = new UniformGroup({
    uTime: { value: 0, type: 'f32' },
    uWind: { value: DEFAULT_FOG_LOOK.wind, type: 'f32' },
    uNoise: { value: 1 / NOISE_CELLS, type: 'f32' },
    uWarp: { value: EDGE_WARP, type: 'f32' },
    uDense: { value: initialLook.dense, type: 'f32' },
    uMist: { value: initialLook.mist, type: 'f32' },
    uMemoryHold: { value: MEMORY_HOLD, type: 'f32' },
    uRim: { value: initialLook.rim, type: 'f32' },
    uFade: { value: DEFAULT_FOG_LOOK.fade, type: 'f32' },
    uSeamLobe: { value: SEAM_LOBE, type: 'f32' },
    uVeil: { value: DEFAULT_FOG_LOOK.veil, type: 'f32' },
    uGlow: { value: DEFAULT_FOG_LOOK.glow, type: 'f32' },
    uOneTier: { value: initialLook.oneTier ? 1 : 0, type: 'f32' },
    uEdgeRamp: { value: edgeRampEnds(DEFAULT_FOG_LOOK.fade), type: 'vec2<f32>' },
    uMaskRect: { value: [0, 0, 0, 0], type: 'vec4<f32>' },
    uFrame: { value: [0, 0, 0, 0], type: 'vec4<f32>' },
    uTexel: { value: 0, type: 'f32' },
    uCoverRect: { value: [0, 0, 1, 1], type: 'vec4<f32>' },
    uDeep: { value: [0, 0, 0], type: 'vec3<f32>' },
    uMid: { value: [0, 0, 0], type: 'vec3<f32>' },
    uWash: { value: [0, 0, 0], type: 'vec3<f32>' },
    uWashAlpha: { value: 0, type: 'f32' },
    uPools: { value: new Float32Array(MAX_POOLS * 4), type: 'vec4<f32>', size: MAX_POOLS },
    uPoolCount: { value: 0, type: 'i32' },
    uOwn: { value: new Float32Array(MAX_OWN * 4), type: 'vec4<f32>', size: MAX_OWN },
    uOwnCount: { value: 0, type: 'i32' },
    uLayerA: { value: new Float32Array(3 * 4), type: 'vec4<f32>', size: 3 },
    uLayerB: { value: new Float32Array(3 * 4), type: 'vec4<f32>', size: 3 },
    uCloudRect: { value: [0, 0, 1, 1], type: 'vec4<f32>' },
  });
  const shader = Shader.from({
    gl: { vertex: VERTEX, fragment: FRAGMENT },
    resources: {
      uMask: maskRT.source,
      uMaskSoft: maskSoftRT.source,
      uMaskEdge: maskEdgeRT.source,
      uMaskWall: maskWallRT.source,
      uMaskShut: maskShutRT.source,
      uCloudWarp: cloudWarpRT.source,
      uCloudStrata: cloudStrataRT.source,
      fogUniforms,
    },
  });
  const cloudWarpShader = Shader.from({
    gl: { vertex: CLOUD_VERTEX, fragment: CLOUD_WARP_FRAGMENT },
    resources: { uNoiseTable: noiseTable, fogUniforms },
  });
  const cloudStrataShader = Shader.from({
    gl: { vertex: CLOUD_VERTEX, fragment: CLOUD_STRATA_FRAGMENT },
    resources: { uCloudWarp: cloudWarpRT.source, uNoiseTable: noiseTable, fogUniforms },
  });
  const cloudWarpMesh = new Mesh({ geometry, shader: cloudWarpShader });
  const cloudStrataMesh = new Mesh({ geometry, shader: cloudStrataShader });
  const cloudWarpScene = new Container();
  cloudWarpScene.addChild(cloudWarpMesh);
  const cloudStrataScene = new Container();
  cloudStrataScene.addChild(cloudStrataMesh);
  /** The screen rect the buffer was last drawn over, and whether a setting it reads moved since. */
  let cloudAt: Bounds | null = null;
  let cloudStale = true;

  const uniforms = fogUniforms.uniforms as {
    uTime: number;
    uWind: number;
    uFade: number;
    uVeil: number;
    uGlow: number;
    uMist: number;
    uMemoryHold: number;
    uPools: Float32Array;
    uPoolCount: number;
    uOwn: Float32Array;
    uOwnCount: number;
    uMaskRect: Float32Array | number[];
    uFrame: Float32Array | number[];
    uTexel: number;
    uEdgeRamp: Float32Array | number[];
    uCoverRect: Float32Array | number[];
    uCloudRect: Float32Array | number[];
    uDeep: Float32Array | number[];
    uMid: Float32Array | number[];
    uLayerA: Float32Array;
    uLayerB: Float32Array;
  };

  const mesh = new Mesh({ geometry, shader });
  mesh.eventMode = 'none';

  // Dev-only instruments, on `__testProbe`'s rationale: the mask texture is the one thing
  // a browser walk cannot read off the DOM, and every fog bug so far has been "which half
  // is wrong — the geometry or the texture".
  if (import.meta.env.DEV) {
    const dbg = ((window as Window & { __livingFog?: unknown[] }).__livingFog ??= []);
    dbg.push({ rt: () => maskRT, soft: () => maskSoftRT, scene: maskScene, mesh });
  }

  let rect: { minX: number; minY: number; w: number; h: number } | null = null;
  /** Texels per world unit the mask textures are currently sized at — `maskTarget`'s. */
  let scale = 0;
  let time = 0;
  /** No grading until the scene hands one over — an identity shade so the first `setLook`,
   * called before the first `setPalette`, still paints real colours. */
  let palette: FogPalette = { shade: (hex) => rgb(hex) };
  let currentLook: FogLook = DEFAULT_FOG_LOOK;
  /** The mask blur radius in cells, live — `setMaskBounds` reads it on every resize, `setLook`
   * recomputes it from `FogLook.fade` (D1). Starts at the constructor's own cells so a mask
   * built before the first `setLook` still gets a sane blur. */
  let fadeCells = initialLook.fade;
  /** T6 — the map frame `setFrame` last named, for the blurs' `beyond` fill. */
  let frame: Bounds | null = null;

  /** T6 — the mask rect past the frame, white in both blur sources, in texels. */
  const drawBeyond = (): void => {
    softBeyond.clear();
    if (!rect || !frame) return;
    const [sx, sy] = [maskScene.scale.x, maskScene.scale.y];
    const bounds = { minX: rect.minX, minY: rect.minY, maxX: rect.minX + rect.w, maxY: rect.minY + rect.h };
    for (const r of outsideFrame(bounds, frame)) {
      softBeyond.rect((r.minX - rect.minX) * sx, (r.minY - rect.minY) * sy, (r.maxX - r.minX) * sx, (r.maxY - r.minY) * sy);
      softBeyond.fill({ color: 0xffffff, alpha: 1 });
    }
  };

  const setVec = (target: Float32Array | number[], values: readonly number[]): void => {
    for (let i = 0; i < values.length; i++) target[i] = values[i];
  };
  const distanceToMask = (p: { x: number; y: number }): number =>
    rect ? Math.hypot(p.x - (rect.minX + rect.w / 2), p.y - (rect.minY + rect.h / 2)) : 0;

  /** Re-shade the current look's base and layer tints and push every layer uniform — the one
   * place `setPalette` and `setLook` both land, so neither can leave the other stale. */
  const applyLookColors = (): void => {
    const base = palette.shade(currentLook.base);
    setVec(uniforms.uDeep, base);
    setVec(uniforms.uMid, base.map((v) => v + (1 - v) * 0.45));
    const layers = capLayers(currentLook.layers, currentLook.heavy ?? false);
    layers.forEach((layer, i) => {
      uniforms.uLayerA[i * 4 + 0] = LAYER_TYPE_CODE[layer.type];
      uniforms.uLayerA[i * 4 + 1] = layer.strength;
      uniforms.uLayerA[i * 4 + 2] = layer.scale;
      uniforms.uLayerA[i * 4 + 3] = layer.speed;
      const tint = palette.shade(layer.tint);
      uniforms.uLayerB[i * 4 + 0] = (layer.angle * Math.PI) / 180;
      uniforms.uLayerB[i * 4 + 1] = tint[0];
      uniforms.uLayerB[i * 4 + 2] = tint[1];
      uniforms.uLayerB[i * 4 + 3] = tint[2];
    });
    cloudStale = true;
  };
  applyLookColors();

  return {
    mesh,
    setMaskBounds(bounds) {
      const w = bounds ? bounds.maxX - bounds.minX : 0;
      const h = bounds ? bounds.maxY - bounds.minY : 0;
      if (!bounds || w <= 0 || h <= 0 || Math.max(w, h) > COVERABLE_MAX) {
        rect = null;
        scale = 0;
        setVec(uniforms.uMaskRect, [0, 0, 0, 0]); // degenerate ⇒ maskAt answers hidden
        uniforms.uTexel = 0;
        drawBeyond();
        return;
      }
      rect = { minX: bounds.minX, minY: bounds.minY, w, h };
      const s = maskScale(w, h);
      scale = s;
      const [tw, th] = [Math.ceil(w * s), Math.ceil(h * s)];
      if (maskRT.width !== tw || maskRT.height !== th) {
        // Resize in place rather than recreate: the shader's bind group holds the texture
        // *source*, and a fresh RenderTexture is a fresh source the bind does not follow.
        maskRT.resize(tw, th);
        maskSoftRT.resize(tw, th);
        maskEdgeRT.resize(tw, th);
        maskWallRT.resize(tw, th);
        maskShutRT.resize(tw, th);
      }
      soften.strength = fadeCells * s;
      soften.quality = blurPasses(soften.strength);
      maskScene.scale.set(tw / w, th / h);
      maskScene.position.set(-bounds.minX * (tw / w), -bounds.minY * (th / h));
      setVec(uniforms.uMaskRect, [bounds.minX, bounds.minY, 1 / w, 1 / h]);
      uniforms.uTexel = 1 / s;
      drawBeyond();
    },
    setFrame(next) {
      frame = next;
      setVec(uniforms.uFrame, next ? [next.minX, next.minY, next.maxX, next.maxY] : [0, 0, 0, 0]);
      drawBeyond();
    },
    maskTextures: { mask: maskRT, maskSoft: maskSoftRT, maskEdge: maskEdgeRT, maskWall: maskWallRT, maskShut: maskShutRT },
    maskFit() {
      return rect
        ? {
            scale,
            bounds: {
              minX: rect.minX,
              minY: rect.minY,
              maxX: rect.minX + rect.w,
              maxY: rect.minY + rect.h,
            },
          }
        : null;
    },
    setPalette(p) {
      palette = p;
      applyLookColors();
    },
    setLook(look) {
      currentLook = look;
      uniforms.uWind = look.wind;
      uniforms.uFade = look.fade;
      uniforms.uVeil = look.veil;
      uniforms.uGlow = look.glow;
      setVec(uniforms.uEdgeRamp, edgeRampEnds(look.fade));
      applyLookColors();
      fadeCells = FADE_BLUR_CELLS_PER_UNIT * look.fade;
      if (rect && !initialLook.oneTier) {
        // The mask geometry has not changed, only how much the soft copy blurs it — so only
        // the soft render needs to run again.
        soften.strength = fadeCells * scale;
        soften.quality = blurPasses(soften.strength);
        engine.renderToTexture(softScene, maskSoftRT, true, 'live');
      }
    },
    setMist(mist) {
      uniforms.uMist = Math.min(1, Math.max(0, mist));
    },
    setPools(pools) {
      // Nearest the mask first when there are too many: the ones a seat can see are the ones
      // that matter, and the mask is where the seat is looking.
      const kept =
        pools.length <= MAX_POOLS
          ? pools
          : [...pools]
              .sort((a, b) => distanceToMask(a) - distanceToMask(b))
              .slice(0, MAX_POOLS);
      kept.forEach((p, i) => {
        uniforms.uPools[i * 4] = p.x;
        uniforms.uPools[i * 4 + 1] = p.y;
        // Warm packs as a negative inner radius (never negative on its own — a radius is
        // never below 0) rather than a fourth uniform array; see FRAGMENT's `uPools` comment.
        uniforms.uPools[i * 4 + 2] = p.warm ? -Math.max(p.inner, 1e-4) : p.inner;
        uniforms.uPools[i * 4 + 3] = p.outer;
      });
      uniforms.uPoolCount = kept.length;
      cloudStale = true;
    },
    setOwn(own) {
      const kept = own.slice(0, MAX_OWN);
      kept.forEach((o, i) => {
        uniforms.uOwn[i * 4] = o.x;
        uniforms.uOwn[i * 4 + 1] = o.y;
        uniforms.uOwn[i * 4 + 2] = o.inner;
        uniforms.uOwn[i * 4 + 3] = o.outer;
      });
      uniforms.uOwnCount = kept.length;
    },
    cover(bounds) {
      const [w, h] = [bounds.maxX - bounds.minX, bounds.maxY - bounds.minY];
      mesh.position.set(bounds.minX, bounds.minY);
      mesh.scale.set(w, h);
      setVec(uniforms.uCoverRect, [bounds.minX, bounds.minY, w, h]);
    },
    advance(dtSeconds) {
      // Freeze mode (`?freeze=`, shared/freeze.ts): the cloud stands at one phase for pixel tests.
      time = isFrozen() ? 0 : time + dtSeconds;
      uniforms.uTime = time;
    },
    drawCloud(screen, clockDue) {
      const [w, h] = [screen.maxX - screen.minX, screen.maxY - screen.minY];
      if (!(w > 0 && h > 0)) return;
      const [tw, th] = cloudBufferSize(engine.viewport());
      const sized = cloudWarpRT.width === tw && cloudWarpRT.height === th;
      const moved =
        !cloudAt ||
        cloudAt.minX !== screen.minX ||
        cloudAt.minY !== screen.minY ||
        cloudAt.maxX !== screen.maxX ||
        cloudAt.maxY !== screen.maxY;
      if (!clockDue && !cloudStale && sized && !moved) return;
      cloudStale = false;
      cloudAt = { ...screen };
      if (!sized) {
        // In place, never recreated — the cloud pass's bind holds the sources.
        cloudWarpRT.resize(tw, th);
        cloudStrataRT.resize(tw, th);
      }
      setVec(uniforms.uCloudRect, [screen.minX, screen.minY, w, h]);
      cloudWarpMesh.scale.set(tw, th);
      cloudStrataMesh.scale.set(tw, th);
      // The warp first: the strata read it.
      engine.renderToTexture(cloudWarpScene, cloudWarpRT, true, 'live');
      engine.renderToTexture(cloudStrataScene, cloudStrataRT, true, 'live');
    },
    cloudTextures: { warp: cloudWarpRT, strata: cloudStrataRT },
    destroy() {
      if (!mesh.destroyed) mesh.destroy();
      cloudWarpScene.destroy({ children: true });
      cloudStrataScene.destroy({ children: true });
      cloudWarpShader.destroy();
      cloudStrataShader.destroy();
      cloudWarpRT.destroy(true);
      cloudStrataRT.destroy(true);
      noiseTable.destroy();
      maskScene.destroy({ children: true });
      softScene.destroy({ children: true });
      soften.destroy();
      maskEdgeRT.destroy(true);
      maskWallRT.destroy(true);
      maskShutRT.destroy(true);
      maskRT.destroy(true);
      maskSoftRT.destroy(true);
      geometry.destroy();
      shader.destroy();
    },
  };
}
