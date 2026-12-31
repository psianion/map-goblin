// The one surface of a water body whose waters differ in look, strength or depth: how much each
// water counts at each texel, and the colours that gives. No Pixi, no DOM: clearWaterRenderer.ts
// uploads what is worked out here.
//
// Three steps, each kept apart so a change redoes only what follows from it:
//
// 1. The field (`bodyField`): from where each water is wet, its share of the surface, easing
//    into the next one's over JOIN_FADE cells round where they meet, never at the bank; how
//    far it counts under another; and the body's depth and distance from its bank. All the
//    distance transforms are here.
// 2. The weights (`bodyWeights`): the shares with each water's strength (its opacity, soft edge
//    and fades) taken in. See-through water lets the water under it through, not twice over.
// 3. The colours (`shadeBody`): every water's own colour at the depth there, mixed by the
//    weights and only then laid on the ground, once.

import type { Polygon } from '../types/geometry';
import type { PieceFade } from '../store/types';
import { lineColor, rimColor, waterShader, type ClearWaterLook, type WaterGround } from '../shared/clearWater';
import { distanceInside, ease, insideTexels, softMaskPixels, type MaskGrid } from './softMask';
import { distanceIn, fallOff, unit } from './rampMask';
import type { DepthField } from './clearWaterRenderer';

/** How wide the band is over which one water of a body fades into the next, cells. */
export const JOIN_FADE = 1.5;

/** The weights ease slowly: their distances are worked out on every other texel, and filtered up. */
const WEIGHT_STEP = 2;

/** What a mixed body is worked out from where its waters lie, whatever they look like. Waters are topmost first. */
export interface BodyField extends DepthField {
  /** Each texel's distance in from the body's edge, cells. */
  bank: Float32Array;
  /** Each water's share of the surface: they add up to 1. */
  shares: Float32Array[];
  /** How far each water counts under another: in full where it is wet, easing out past its edge. */
  covers: Float32Array[];
}

/** One water of a body as it draws. */
export interface BodyWater {
  outline: Polygon[];
  look: ClearWaterLook;
  opacity: number;
  soft: number;
  fades: readonly PieceFade[];
}

/** How many body fields have been worked out, and how many times one has been coloured, since the module loaded: for the speed guard. */
let fieldsBuilt = 0;
let shades = 0;
export function bodyFieldsBuilt(): number {
  return fieldsBuilt;
}
export function bodyShadesMade(): number {
  return shades;
}

/** `values`, `w` by `h` of them, each standing for `step` by `step` texels of `grid`, filtered onto it. */
function filteredUp(values: Float32Array, w: number, h: number, step: number, grid: MaskGrid): Float32Array {
  const out = new Float32Array(grid.width * grid.height);
  const at = (i: number, n: number): [number, number, number] => {
    const u = (i + 0.5) / step - 0.5;
    const lo = Math.floor(u);
    return [Math.max(0, lo), Math.min(n - 1, lo + 1), u - lo];
  };
  const cols = Array.from({ length: grid.width }, (_, i) => at(i, w));
  for (let j = 0; j < grid.height; j++) {
    const [j0, j1, fy] = at(j, h);
    for (let i = 0; i < grid.width; i++) {
      const [i0, i1, fx] = cols[i];
      const a = values[j0 * w + i0] * (1 - fx) + values[j0 * w + i1] * fx;
      const b = values[j1 * w + i0] * (1 - fx) + values[j1 * w + i1] * fx;
      out[j * grid.width + i] = a * (1 - fy) + b * fy;
    }
  }
  return out;
}

/**
 * Each texel's distance, cells, to where `wet` meets the rest of its body: positive on its own
 * side, negative on the other's. The bank is no such edge, so a water keeps its look right up
 * to it. Held to the band's reach. Null where `wet` is all of the body.
 */
function joinDistance(wet: readonly Polygon[], edge: readonly Polygon[], grid: MaskGrid): Float32Array | null {
  const res = grid.res / WEIGHT_STEP;
  const w = Math.ceil(grid.width / WEIGHT_STEP);
  const h = Math.ceil(grid.height / WEIGHT_STEP);
  const body = insideTexels(edge, grid.x, grid.y, res, w, h);
  const own = insideTexels(wet, grid.x, grid.y, res, w, h);
  const notOwn = new Uint8Array(w * h);
  const notRest = new Uint8Array(w * h);
  let rest = false;
  for (let k = 0; k < w * h; k++) {
    notOwn[k] = own[k] ^ 1;
    notRest[k] = body[k] && !own[k] ? 0 : 1;
    if (!notRest[k]) rest = true;
  }
  if (!rest) return null;
  const toRest = distanceInside(notRest, w, h);
  const toOwn = distanceInside(notOwn, w, h);
  const d = new Float32Array(w * h);
  // A texel centre lies half a texel short of the texel across the edge.
  const cells = (texels: number) => (texels > 0 ? (texels - 0.5) / res : 0);
  for (let k = 0; k < w * h; k++) d[k] = Math.min(JOIN_FADE, Math.max(-JOIN_FADE, cells(toRest[k]) - cells(toOwn[k])));
  return filteredUp(d, w, h, WEIGHT_STEP, grid);
}

const fields = new WeakMap<Polygon[], { grounds: readonly WaterGround[]; field: BodyField | null }>();

/**
 * The field of a body: `edge` its joined wet region, `grounds` its waters' (`waterGround`),
 * topmost first. The top water takes its eased distance, each lower one what is left times its
 * own, and the shares are what each has of the sum. Kept while the waters' regions, their
 * order and the ground under them are the same. Null for no grid.
 */
export function bodyField(edge: Polygon[], grounds: readonly WaterGround[], depthOf: (ground: WaterGround) => DepthField | null): BodyField | null {
  const hit = fields.get(edge);
  if (hit && hit.grounds.length === grounds.length && hit.grounds.every((g, i) => g === grounds[i])) return hit.field;
  // Ground is a property of the spot, the same whichever water's parts cover it.
  const deep = depthOf({ outline: edge, level: grounds[0].level, parts: grounds.flatMap((g) => g.parts), wet: edge, depth: null });
  let field: BodyField | null = null;
  if (deep) {
    fieldsBuilt++;
    const { grid } = deep;
    const n = grid.width * grid.height;
    const joins = grounds.map((g) => joinDistance(g.wet, edge, grid));
    const left = new Float32Array(n).fill(1);
    const sum = new Float32Array(n);
    const shares = joins.map((d) => {
      const share = new Float32Array(n);
      for (let k = 0; k < n; k++) {
        const own = d ? ease(unit(0.5 + d[k] / JOIN_FADE)) : 1;
        share[k] = left[k] * own;
        left[k] *= 1 - own;
        sum[k] += share[k];
      }
      return share;
    });
    for (const share of shares) for (let k = 0; k < n; k++) share[k] = sum[k] > 0 ? share[k] / sum[k] : 0;
    const covers = joins.map((d, i) => {
      const cover = new Float32Array(n).fill(1);
      if (!d) return cover;
      const own = insideTexels(grounds[i].wet, grid.x, grid.y, grid.res, grid.width, grid.height);
      for (let k = 0; k < n; k++) if (!own[k]) cover[k] = ease(unit(1 + d[k] / (JOIN_FADE / 2)));
      return cover;
    });
    field = { ...deep, bank: distanceIn(edge, grid), shares, covers };
  }
  fields.set(edge, { grounds, field });
  return field;
}

/** What a water's soft edge and fades leave of it at each texel, as the soft piece's shader shapes a plain colour's; null for all of it. */
export function keptOf(water: Pick<BodyWater, 'outline' | 'soft' | 'fades'>, grid: MaskGrid): Float32Array | null {
  if (!(water.soft > 0) && water.fades.length === 0) return null;
  const px = softMaskPixels(water.outline, water.soft, water.fades, grid);
  // A ramp steepest at nothing, doubled; then the fades as they are.
  return Float32Array.from({ length: px.length / 4 }, (_, k) => {
    const r = 1 - px[k * 4] / 255;
    return Math.min(1, 2 * (1 - r * r)) * (px[k * 4 + 1] / 255);
  });
}

/**
 * Each water's weight at each texel. A water's share stands for a stack: itself at its own
 * strength, then every water under it at its strength, one over the other; its weight is what
 * it shows in all of them. They add up to the water's strength there: 1 wherever full-strength
 * water lies, whatever is over it. `kept` is what each one's soft edge and fades leave (`keptOf`).
 */
export function bodyWeights(field: BodyField, opacities: readonly number[], kept: readonly (Float32Array | null)[]): Float32Array[] {
  const n = field.depth.length;
  const count = opacities.length;
  const weights = opacities.map(() => new Float32Array(n));
  const strength = (i: number, k: number) => opacities[i] * (kept[i]?.[k] ?? 1);
  for (let top = 0; top < count; top++) {
    const share = field.shares[top];
    for (let k = 0; k < n; k++) {
      if (share[k] === 0) continue;
      const own = strength(top, k);
      weights[top][k] += share[k] * own;
      let left = share[k] * (1 - own);
      for (let i = top + 1; i < count && left > 0; i++) {
        const shows = strength(i, k) * field.covers[i][k];
        weights[i][k] += left * shows;
        left *= 1 - shows;
      }
    }
  }
  return weights;
}

/** One net of lines over a body, and its colour and strength at each texel, premultiplied. */
export interface BodyNet {
  look: ClearWaterLook;
  pixels: Uint8Array;
}

/** A body's colours over its field's grid, as RGBA bytes: null for what it has none of. */
export interface BodyShades {
  /** What the ground is multiplied by. */
  multiply: Uint8Array;
  /** The body colour over that, premultiplied. */
  body: Uint8Array | null;
  /** The rim, premultiplied. */
  rim: Uint8Array | null;
  nets: BodyNet[];
}

const rgb = (c: number): [number, number, number] => [((c >> 16) & 255) / 255, ((c >> 8) & 255) / 255, (c & 255) / 255];

/** One water's part in a picture: its colour, at what opacity where it counts in full, and how much it counts at each texel. */
interface Layer {
  weight: Float32Array;
  colour: readonly number[];
  alpha: number;
  /** How wide it eases out from the bank, cells; none for all over. */
  width?: number;
}

/** `layers` laid together, each texel their weighted sum, as premultiplied RGBA bytes. */
function pictureOf(layers: readonly Layer[], bank: Float32Array): Uint8Array {
  const n = bank.length;
  const out = new Uint8Array(n * 4);
  for (let k = 0; k < n; k++) {
    let [r, g, b, a] = [0, 0, 0, 0];
    for (const l of layers) {
      const w = l.weight[k];
      if (w === 0 || (l.width !== undefined && bank[k] >= l.width)) continue;
      const by = w * l.alpha * (l.width !== undefined ? fallOff(bank[k], 0, l.width) : 1);
      r += by * l.colour[0];
      g += by * l.colour[1];
      b += by * l.colour[2];
      a += by;
    }
    if (a === 0) continue;
    const p = k * 4;
    out[p] = Math.round(255 * r);
    out[p + 1] = Math.round(255 * g);
    out[p + 2] = Math.round(255 * b);
    out[p + 3] = Math.round(255 * a);
  }
  return out;
}

/** The body's colours: each water's own at the depth there, mixed by the weights. Waters of one line size, softness and seed share one net. */
export function shadeBody(field: BodyField, weights: readonly Float32Array[], looks: readonly ClearWaterLook[]): BodyShades {
  shades++;
  const { depth, bank } = field;
  const n = depth.length;
  const multiply = new Uint8Array(n * 4).fill(255);
  const body = new Uint8Array(n * 4);
  const waters = looks.map((look, i) => ({ weight: weights[i], shade: waterShader(look), at: NaN, out: new Float32Array(7) }));
  let murky = false;
  for (let k = 0; k < n; k++) {
    let [mr, mg, mb, br, bg, bb, ba] = [1, 1, 1, 0, 0, 0, 0];
    for (const w of waters) {
      const by = w.weight[k];
      if (by === 0) continue;
      const s = w.out;
      // Most texels lie as deep as the one before.
      if (depth[k] !== w.at) w.shade((w.at = depth[k]), s);
      mr -= by * (1 - s[0]);
      mg -= by * (1 - s[1]);
      mb -= by * (1 - s[2]);
      const a = by * s[6];
      br += a * s[3];
      bg += a * s[4];
      bb += a * s[5];
      ba += a;
    }
    const p = k * 4;
    multiply[p] = Math.round(255 * mr);
    multiply[p + 1] = Math.round(255 * mg);
    multiply[p + 2] = Math.round(255 * mb);
    if (ba > 0) {
      murky = true;
      body[p] = Math.round(255 * br);
      body[p + 1] = Math.round(255 * bg);
      body[p + 2] = Math.round(255 * bb);
      body[p + 3] = Math.round(255 * ba);
    }
  }

  const rims = looks.map((look, i): Layer => ({ weight: weights[i], colour: rgb(rimColor(look.tint)), alpha: look.rimShade, width: look.rimWidth })).filter((l) => l.alpha > 0);
  const nets = new Map<string, { look: ClearWaterLook; layers: Layer[] }>();
  looks.forEach((look, i) => {
    if (look.lines <= 0) return;
    const key = `${look.lineSize}|${look.lineSoftness}|${look.lineSeed}`;
    const net = nets.get(key) ?? { look, layers: [] };
    nets.set(key, net);
    net.layers.push({ weight: weights[i], colour: rgb(lineColor(look.tint)), alpha: look.lines });
  });
  return {
    multiply,
    body: murky ? body : null,
    rim: rims.length > 0 ? pictureOf(rims, bank) : null,
    nets: [...nets.values()].map((net) => ({ look: net.look, pixels: pictureOf(net.layers, bank) })),
  };
}
