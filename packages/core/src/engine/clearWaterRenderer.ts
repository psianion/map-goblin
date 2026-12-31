// Clear water as drawn (shared/clearWater.ts): in the layer's water sublayer, over every floor
// piece and the Elevation tops and edges and under the shadows, grid, walls and props, so it
// tints the pits, ledges and slope faces under it. Only where it is wet (`waterGround`): what
// stands at or above its level inside the outline (islands, platforms, the bank) stays dry,
// cut crisp. In order:
//
// 0. The shore band on the land side round where it is wet, under everything else
//    (materialRenderer.ts's `drawShore`).
// 1. The tint, in multiply blend: everything already drawn under it (floor art, its ink, the
//    Elevation's slopes, the ground) stays visible, in blue. The layer's sublayers are drawn
//    straight into the one target the map is drawn to (no cached texture, no filter, no
//    sprite mask between them), so the multiply reaches whatever lies under it there; the
//    export and a layer's thumbnail draw the same containers into a target of their own. Its
//    clips are crisp stencil masks, which keep the blend. Water all one depth is one colour;
//    water over ground of several heights takes its colour from a depth field, the depth
//    eased across each edge between two levels as a true ramp (`depthField`), worked out once
//    per water and ground and kept.
// 2. The body colour over it, in normal blend: a constant wash below Clarity 1, and deep
//    water's own colour, stronger the deeper and the murkier.
// 3. The rim: a true ramp (rampMask.ts, the bank shade's) darkest on the wet edge and gone
//    `rimWidth` in, in a deep blue of the tint's own hue.
// 4. The lines: one tileable net made here, laid over the wet region in screen blend at
//    `lines`. Ridges between scattered cells, warped so they curve, a touch brighter where they
//    meet, fading in and out in patches. Only `lineSize`, `lineSoftness` and `lineSeed` choose
//    the texture, so dragging the tint, depth, rim or strength never makes one.
// 5. The shallow line and, with a shore, the waterline, along the wet edge.
//
// Waters that touch at one level are one body (`waterBodies`): the tint, body colour and lines
// of each draw only where no crisp, solid water of the body lies over it, so no spot takes them
// twice, and the rim, the shallow line and the waterline run along the whole body's edge, never
// between two of its waters, each water's own where it shows. The shore stays each piece's.
//
// A body whose waters differ in look, strength or depth, or that has see-through water in it,
// draws its tint, body colour, rim and lines as one surface instead (waterBlend.ts), each
// water's easing into the next one's. With no GL it is cut as any other body.
//
// The piece's opacity scales all of it. A soft edge and soft erases fade the tint, the body
// and the lines through the piece's own edge mask (softPiece.ts, or baked into the depth
// field's colours); the rim keeps to the wet edge. Falls are not drawn.

import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { DungeonLayer, PieceFade, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { clearWaterLook, clearWatersOf, coversWater, lineColor, rimColor, waterBodies, waterGround, waterShader, type BodyPart, type ClearWaterLook, type WaterGround } from '../shared/clearWater';
import { armLateTextureRebuild, fillPolygonsWithHoles, paintTiled } from './floorWallRenderer';
import { bankShadeRamp, clearWaterEdge, drawShore, drawWaterEdge, WATERLINE_WIDTH } from './material/materialRenderer';
import { paintNet, paintRamp, paintSoftPiece, softPieceReady, texelTexture, type SoftPieceKey } from './softPiece';
import { distanceInside, ease, insideTexels, maskGridFor, type MaskGrid } from './softMask';
import { bodyField, bodyPaint, bodyWeights, keptOf, netsOf, shadeColours, shadeNet, shadeRim, type BodyField, type BodyPaint, type BodyWater } from './waterBlend';
import { resolveTexture } from '../assets/textureLoader';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { pieceFades } from './pieceRenderer';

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

// ─── The depth field ───────────────────────────────────────

/** A depth field's texels a cell and longest side: as fine as a soft piece's mask, on the same grid. */
const DEPTH_TEXELS_PER_CELL = 16;
const DEPTH_MAX_DIM = 1024;
/** The field reaches this far past the outline, cells, so texels at the wet edge filter cleanly. */
const DEPTH_PAD = 0.25;
/** How far into the deeper side, cells, the depth eases from one level to the next. */
export const DEPTH_EASE = 0.6;

/** The water's depth, squares, at each texel of a grid over its box. */
export interface DepthField {
  grid: MaskGrid;
  depth: Float32Array;
}

/** How many depth fields have been worked out since the module loaded, for the speed guard. */
let fieldsMade = 0;
export function depthFieldsMade(): number {
  return fieldsMade;
}

const fields = new WeakMap<WaterGround, DepthField | null>();

/**
 * The depth at each texel over the water's box: its level less the ground where it is wet.
 * Across an edge between two wet levels it eases from the one to the other over DEPTH_EASE
 * cells on the deeper side, a smoothstep of the distance in, so it never shows a step. The wet
 * edge is cut crisp and draws no ease: a texel that is not wet counts as deep for every level,
 * so only a shallower wet texel starts an ease, and next to one it reads about as shallow,
 * which is what the filtering at the cut samples. Kept per ground (`waterGround`), which is new
 * exactly when the water, its level or the ground under it changed. Null for no grid.
 */
export function depthField(ground: WaterGround): DepthField | null {
  const hit = fields.get(ground);
  if (hit !== undefined) return hit;
  const grid = maskGridFor(ground.outline, DEPTH_PAD, DEPTH_TEXELS_PER_CELL, DEPTH_MAX_DIM);
  let field: DepthField | null = null;
  if (grid) {
    fieldsMade++;
    const { x, y, res, width: W, height: H } = grid;
    const n = W * H;
    const wet = ground.parts.filter((p) => p.ground < ground.level);
    // Each wet texel's own depth; NaN where it is not wet.
    const raw = new Float32Array(n).fill(NaN);
    for (const part of wet) {
      const inside = insideTexels(part.rings, x, y, res, W, H);
      const d = ground.level - part.ground;
      for (let k = 0; k < n; k++) if (inside[k]) raw[k] = d;
    }
    const levels = [...new Set(wet.map((p) => ground.level - p.ground))].sort((a, b) => a - b);
    const depth = new Float32Array(n).fill(levels[0] ?? 0);
    const reach = DEPTH_EASE * res;
    const deeper = new Uint8Array(n);
    for (let i = 1; i < levels.length; i++) {
      // At least this deep, or not wet (NaN fails the test): the distance in from the nearest shallower wet texel.
      for (let k = 0; k < n; k++) deeper[k] = raw[k] < levels[i] ? 0 : 1;
      const dist = distanceInside(deeper, W, H);
      const step = levels[i] - levels[i - 1];
      // The texel centre's distance to the edge: half a texel short of the texel across it.
      for (let k = 0; k < n; k++) if (deeper[k]) depth[k] += step * ease(Math.min(1, Math.max(0, (dist[k] - 0.5) / reach)));
    }
    field = { grid, depth };
  }
  fields.set(ground, field);
  return field;
}

/** A depth field's colours as two textures over its grid: what the ground is multiplied by, and the body colour over it. */
interface Tinted {
  field: DepthField;
  /** The look and softness the colours were worked out for. */
  key: string;
  fades: readonly PieceFade[];
  multiply: Texture;
  body: Texture;
}

/** Per layer, per piece id. */
const tinted = new Map<string, Map<string, Tinted>>();

const sameFades = (a: readonly PieceFade[], b: readonly PieceFade[]): boolean => a === b || (a.length === 0 && b.length === 0);

/**
 * The colour textures of a water over ground of several heights: each texel's colour at its
 * depth (`waterShader`), with the piece's soft edge and fades baked in (the edge as the soft
 * piece's shader shapes a plain colour's), so the two sprites need no mask but the wet cut.
 * Kept per piece while its depth field, look, softness and fades are the same.
 */
function depthTextures(key: SoftPieceKey, ground: WaterGround, look: ClearWaterLook, soft: number, fades: readonly PieceFade[]): Tinted | null {
  const field = depthField(ground);
  if (!field) return null;
  let byPiece = tinted.get(key.layerId);
  if (!byPiece) tinted.set(key.layerId, (byPiece = new Map()));
  const lookKey = `${look.tint}|${look.depth}|${look.clarity}|${soft}`;
  const hit = byPiece.get(key.pieceId);
  if (hit && hit.field === field && hit.key === lookKey && sameFades(hit.fades, fades) && !hit.multiply.destroyed) return hit;
  if (hit) {
    hit.multiply.destroy(true);
    hit.body.destroy(true);
  }
  const { grid, depth } = field;
  const n = depth.length;
  const kept = keptOf({ outline: ground.outline, soft, fades }, grid);
  const shade = waterShader(look);
  const out = new Float32Array(7);
  const mult = new Uint8Array(n * 4);
  const body = new Uint8Array(n * 4);
  for (let k = 0; k < n; k++) {
    shade(depth[k], out);
    const keep = kept ? kept[k] : 1;
    const a = out[6] * keep;
    for (let c = 0; c < 3; c++) {
      mult[k * 4 + c] = Math.round(255 * (1 - (1 - out[c]) * keep));
      body[k * 4 + c] = Math.round(255 * out[3 + c] * a);
    }
    mult[k * 4 + 3] = 255;
    body[k * 4 + 3] = Math.round(255 * a);
  }
  const entry: Tinted = { field, key: lookKey, fades, multiply: texelTexture(mult, grid, true), body: texelTexture(body, grid, true) };
  byPiece.set(key.pieceId, entry);
  return entry;
}

/** Lets go of the colour textures of waters no longer drawn on the layer. */
function pruneDepthTextures(layerId: string, drawn: ReadonlySet<string>): void {
  const byPiece = tinted.get(layerId);
  if (!byPiece) return;
  for (const [id, entry] of byPiece) {
    if (drawn.has(id)) continue;
    entry.multiply.destroy(true);
    entry.body.destroy(true);
    byPiece.delete(id);
  }
  if (byPiece.size === 0) tinted.delete(layerId);
}

/** One picture of a mixed body: its bytes, the texture they are uploaded to, and what they show. */
interface Picture {
  key: string;
  pixels: Uint8Array;
  texture: Texture;
}

/** A mixed body's pictures, and what they were worked out from. */
interface MixedBody {
  field: BodyField;
  waters: readonly BodyWater[];
  kept: (Float32Array | null)[];
  weights: Float32Array[];
  paint: BodyPaint;
  multiply: Picture;
  body: Picture;
  /** Whether any of the body colour shows. */
  murky: boolean;
  rim: Picture | null;
  nets: Picture[];
}

/** Per layer, per body: the ids of its waters, topmost first. */
const mixed = new Map<string, Map<string, MixedBody>>();

const picturesOf = (m: MixedBody): Picture[] => [m.multiply, m.body, ...(m.rim ? [m.rim] : []), ...m.nets];

/** `last` where it fits `grid`, to be written over and uploaded in place; else a new picture. */
function pictureFor(last: Picture | null | undefined, grid: MaskGrid, key: string): Picture {
  const source = last?.texture.destroyed ? undefined : last?.texture.source;
  if (last && source?.width === grid.width && source.height === grid.height) return { ...last, key };
  const pixels = new Uint8Array(grid.width * grid.height * 4);
  return { key, pixels, texture: texelTexture(pixels, grid, true) };
}

/**
 * The pictures of a mixed body, its waters topmost first. Each is worked out again only when
 * what it shows changed: the colours for a tint, Depth or Clarity, the rim for its own settings
 * or a tint, a net for its waters' strength of lines or tint; all of them, with the weights, for
 * a change of strength, soft edge or fade, or a new field (`bodyField`).
 */
function mixedPictures(layerId: string, id: string, field: BodyField, waters: readonly BodyWater[]): MixedBody {
  let byBody = mixed.get(layerId);
  if (!byBody) mixed.set(layerId, (byBody = new Map()));
  const last = byBody.get(id);
  const was = last?.field === field ? last : undefined;
  const keeps = waters.map((w, i) => !!was && was.waters[i].soft === w.soft && sameFades(was.waters[i].fades, w.fades));
  const same = !!was && keeps.every((k, i) => k && was.waters[i].opacity === waters[i].opacity);
  const kept = waters.map((w, i) => (keeps[i] ? was!.kept[i] : keptOf(w, field.grid)));
  const weights = same ? was!.weights : bodyWeights(field, waters.map((w) => w.opacity), kept);
  const paint = same ? was!.paint : bodyPaint(field, weights, kept);
  const looks = waters.map((w) => w.look);

  /** `old` as it is while it shows `key`, else written again by `shade` and uploaded. */
  const redo = (old: Picture | null | undefined, grid: MaskGrid, key: string, shade: (pixels: Uint8Array) => void): Picture => {
    if (same && old?.key === key && !old.texture.destroyed) return old;
    const next = pictureFor(old, grid, key);
    shade(next.pixels);
    next.texture.source.update();
    return next;
  };
  let murky = last?.murky ?? false;
  const colourKey = JSON.stringify(looks.map((l) => [l.tint, l.depth, l.clarity]));
  let body = last?.body;
  const multiply = redo(last?.multiply, paint.grid, colourKey, (pixels) => {
    body = pictureFor(last?.body, paint.grid, colourKey);
    murky = shadeColours(paint, looks, pixels, body.pixels);
    body.texture.source.update();
  });
  const rim = looks.some((l) => l.rimShade > 0)
    ? redo(last?.rim, field.grid, JSON.stringify(looks.map((l) => l.rimShade > 0 && [l.tint, l.rimShade, l.rimWidth])), (pixels) => shadeRim(field, weights, looks, pixels))
    : null;
  const nets = netsOf(looks).map((net, n) =>
    redo(last?.nets[n], paint.grid, JSON.stringify(net.map((i) => [i, looks[i].tint, looks[i].lines])), (pixels) => shadeNet(paint, looks, net, pixels)),
  );
  const entry: MixedBody = { field, waters, kept, weights, paint, multiply, body: body!, murky, rim, nets };
  if (last) {
    const live = new Set(picturesOf(entry).map((p) => p.texture));
    for (const p of picturesOf(last)) if (!live.has(p.texture)) p.texture.destroy(true);
  }
  byBody.set(id, entry);
  return entry;
}

/** Lets go of the textures of bodies no longer drawn on the layer. */
function pruneMixed(layerId: string, drawn: ReadonlySet<string>): void {
  const byBody = mixed.get(layerId);
  if (!byBody) return;
  for (const [id, entry] of byBody) {
    if (drawn.has(id)) continue;
    for (const p of picturesOf(entry)) p.texture.destroy(true);
    byBody.delete(id);
  }
  if (byBody.size === 0) mixed.delete(layerId);
}

/** A texture laid over a grid's box. */
function gridSprite(texture: Texture, grid: MaskGrid, alpha: number): Sprite {
  const sprite = new Sprite(texture);
  sprite.position.set(grid.x, grid.y);
  sprite.scale.set(1 / grid.res);
  sprite.alpha = alpha;
  return sprite;
}

// ─── Drawing ───────────────────────────────────────────────

/** What a clear water piece draws against: where its mask is kept, its edge softness and fades, and the layer's other water. */
export interface ClearWaterCtx {
  key: SoftPieceKey;
  soft: number;
  fades: readonly PieceFade[];
  /** Told when the piece was drawn through its edge mask, so the mask is kept. */
  masked: () => void;
  /** Every clear water's wet region on the layer, as one: a shore stops where water meets water. */
  water: Polygon[];
  /** Its part of the water body it is one of several waters of; none for a water by itself. */
  body?: BodyPart;
}

const toColor = (r: number, g: number, b: number): number => (Math.round(255 * r) << 16) | (Math.round(255 * g) << 8) | Math.round(255 * b);

/** `child` cut to `region`, by a crisp stencil (which keeps the blend). */
function cutTo(child: Container, region: Polygon[]): Container {
  const cut = new Graphics();
  fillPolygonsWithHoles(cut, region, { color: 0xffffff });
  const holder = new Container();
  holder.addChild(child, cut);
  holder.mask = cut;
  return holder;
}

/** The region a body's water shows in, grown to take in the outer half of a line along its edge; kept per region. */
const lineRooms = new WeakMap<Polygon[], Polygon[]>();
function lineRoom(shown: Polygon[]): Polygon[] {
  let room = lineRooms.get(shown);
  if (!room) lineRooms.set(shown, (room = clipper2Engine.inflate(shown, WATERLINE_WIDTH)));
  return room;
}

const opacityOf = (shape: ShapeChild): number => Math.min(1, Math.max(0, shape.opacity ?? 1));

/** A water's shore into `into`, drawn again once its art lands; true when it drew. */
function shoreInto(into: Container, shape: ShapeChild, wet: Polygon[], water: Polygon[], layerId: string): boolean {
  const edge = clearWaterEdge(shape);
  if (edge.shore && resolveTexture(edge.shore.textureId).width <= 1) armLateTextureRebuild(layerId, edge.shore.textureId);
  return drawShore(into, wet, edge, water);
}

/** The shallow line and waterline of one water of a body: along the body's edge, where that water shows. */
function drawBodyEdge(piece: Container, shape: ShapeChild, part: BodyPart, shored: boolean): void {
  const edge = clearWaterEdge(shape);
  if (part.shown.length === 0 || !(edge.shallow || shored)) return;
  const along = new Container();
  drawWaterEdge(along, part.edge, edge, shored);
  const cut = cutTo(along, lineRoom(part.shown));
  cut.label = 'clear-water-edge';
  piece.addChild(cut);
}

/**
 * Whether a body of several waters is one mixed surface: they differ in look or depth, or one
 * lets what is under it through (see-through, soft or faded). A body with an older map's water
 * kept to the floors is not mixed: that one shows only where the floors are.
 */
function mixes(waters: readonly ShapeChild[], grounds: readonly WaterGround[]): boolean {
  if (waters.some((w) => w.keptToFloors)) return false;
  const look = (w: ShapeChild) => JSON.stringify({ ...clearWaterLook(w.clearWater!), level: undefined }).toLowerCase();
  const [first] = waters;
  return waters.some((w, i) => !coversWater(w) || look(w) !== look(first) || grounds[i].depth === null || grounds[i].depth !== grounds[0].depth);
}

/**
 * Draws a mixed body's one surface into `into`: its waters' shores, then the tint, the body
 * colour, the rim and the lines, cut to the body's wet edge. `waters` and `grounds` are topmost
 * first. The waters whose shore drew; null with no grid to draw it on.
 */
function drawMixedBody(into: Container, layerId: string, part: BodyPart, grounds: readonly WaterGround[], water: Polygon[]): { id: string; shored: Set<ShapeChild> } | null {
  const { waters, edge } = part;
  const field = bodyField(edge, grounds, depthField);
  if (!field) return null;
  const shored = new Set<ShapeChild>();
  for (let i = waters.length - 1; i >= 0; i--) if (opacityOf(waters[i]) > 0 && shoreInto(into, waters[i], grounds[i].wet, water, layerId)) shored.add(waters[i]);

  const id = waters.map((w) => w.id).join(',');
  const drawn = mixedPictures(layerId, id, field, waters.map((w, i) => ({
    outline: grounds[i].outline,
    look: clearWaterLook(w.clearWater!),
    opacity: opacityOf(w),
    soft: Math.max(0, w.soft ?? 0),
    fades: w.fades && w.fades.length > 0 ? pieceFades(w) : [],
  })));
  const layDown = (label: string, picture: Picture, grid: MaskGrid, blend?: 'multiply') => {
    const holder = new Container();
    holder.label = label;
    if (blend) holder.blendMode = blend;
    holder.addChild(cutTo(gridSprite(picture.texture, grid, 1), edge));
    into.addChild(holder);
  };
  layDown('clear-water-tint', drawn.multiply, drawn.paint.grid, 'multiply');
  if (drawn.murky) layDown('clear-water-body', drawn.body, drawn.paint.grid);
  if (drawn.rim) layDown('clear-water-rim', drawn.rim, field.grid);
  if (drawn.nets.length > 0) {
    const lines = new Container();
    lines.label = 'clear-water-lines';
    lines.blendMode = 'screen';
    netsOf(drawn.waters.map((w) => w.look)).forEach(([first], n) => {
      const { lineSize, lineSoftness, lineSeed } = drawn.waters[first].look;
      const { texture, texelCells } = lineTexture(lineSize, lineSoftness, lineSeed);
      paintNet(lines, texture, { scale: PX_PER_GRID_CELL * texelCells }, drawn.nets[n].texture, drawn.paint.grid, edge);
    });
    into.addChild(lines);
  }
  return { id, shored };
}

/**
 * Draws `shape`'s clear water into `piece` where it is wet (`ground`): its shore, the tint and
 * body colour, the rim, the lines, the shallow line and the waterline.
 */
export function drawClearWater(piece: Container, shape: ShapeChild, ground: WaterGround, ctx: ClearWaterCtx): void {
  const look: ClearWaterLook = clearWaterLook(shape.clearWater!);
  const opacity = opacityOf(shape);
  if (opacity <= 0 || ground.wet.length === 0) return;
  const { outline, wet } = ground;
  const shown = ctx.body?.shown ?? wet;
  // Through the edge mask only with GL: with none it would take a sprite mask, which cuts the blend off from what is under it.
  const masked = softPieceReady() && (ctx.soft > 0 || ctx.fades.length > 0);

  const shored = shoreInto(piece, shape, wet, ctx.water, ctx.key.layerId);

  /** Cut to where it shows; itself where that is all of it. */
  const shownOnly = (child: Container): Container => (shown === outline ? child : cutTo(child, shown));

  /** A plain colour over where it shows, through the edge mask when there is one. */
  const flat = (host: Container, color: number, alpha: number): void => {
    if (masked) {
      const inner = new Container();
      if (paintSoftPiece(inner, ctx.key, outline, Texture.WHITE, { scale: 1, tint: color, alpha }, ctx.soft, ctx.fades)) ctx.masked();
      host.addChild(shownOnly(inner));
    } else {
      const g = new Graphics();
      fillPolygonsWithHoles(g, shown, { color });
      g.alpha = alpha;
      host.addChild(g);
    }
  };

  const tint = new Container();
  tint.label = 'clear-water-tint';
  tint.blendMode = 'multiply';
  const body = new Container();
  body.label = 'clear-water-body';
  if (shown.length === 0) {
    // Wholly under other water of its body: it shows nowhere.
  } else if (ground.depth !== null) {
    // One depth throughout: one colour, as the pool of old.
    const s = new Float32Array(7);
    waterShader(look)(ground.depth, s);
    flat(tint, toColor(s[0], s[1], s[2]), opacity);
    if (s[6] > 0) flat(body, toColor(s[3], s[4], s[5]), s[6] * opacity);
  } else {
    const colours = depthTextures(ctx.key, ground, look, ctx.soft, ctx.fades);
    if (colours) {
      // Always cut: the sprite covers the field's whole box, coloured past the outline too.
      tint.addChild(cutTo(gridSprite(colours.multiply, colours.field.grid, opacity), shown));
      body.addChild(cutTo(gridSprite(colours.body, colours.field.grid, opacity), shown));
    }
  }
  piece.addChild(tint);
  if (body.children.length > 0) piece.addChild(body);
  else body.destroy();

  const rim = look.rimShade > 0 && shown.length > 0 ? bankShadeRamp(ctx.body?.edge ?? wet, look.rimShade, look.rimWidth) : null;
  if (rim) {
    const shade = new Container();
    shade.label = 'clear-water-rim';
    paintRamp(shade, ctx.body ? { field: rim.field, clip: shown } : rim, { color: rimColor(look.tint), alpha: opacity });
    piece.addChild(shade);
  }

  if (look.lines > 0 && shown.length > 0) {
    const { texture, texelCells } = lineTexture(look.lineSize, look.lineSoftness, look.lineSeed);
    const lines = new Container();
    lines.label = 'clear-water-lines';
    lines.blendMode = 'screen';
    const laid = { scale: PX_PER_GRID_CELL * texelCells, tint: lineColor(look.tint), alpha: look.lines * opacity };
    if (masked) {
      const inner = new Container();
      if (paintSoftPiece(inner, ctx.key, outline, texture, laid, ctx.soft, ctx.fades)) ctx.masked();
      lines.addChild(shownOnly(inner));
    } else paintTiled(lines, shown, texture, { ...laid, holes: true });
    piece.addChild(lines);
  }

  if (ctx.body) drawBodyEdge(piece, shape, ctx.body, shored);
  else drawWaterEdge(piece, wet, clearWaterEdge(shape), shored);
}

/**
 * A layer's clear water, into its water sublayer, replacing what was drawn: each piece in the
 * layer's order, bottom first, where it is wet. `soft` gathers the pieces drawn through an
 * edge mask. A mixed body's one surface lies where its lowest water does, under every one's
 * edge lines. A layer with no water empties the sublayer and does nothing else.
 */
export function drawLayerWater(host: Container, layer: DungeonLayer, soft: Set<string>): void {
  for (const child of host.removeChildren()) child.destroy({ children: true });
  const drawn = new Set<string>();
  const drawnBodies = new Set<string>();
  const waters = clearWatersOf(layer.children);
  if (waters.length > 0) {
    const bottomUp = [...waters].reverse();
    const grounds = bottomUp.map((w) => waterGround(layer, w));
    const wets = grounds.filter((g) => g.wet.length > 0).map((g) => g.wet);
    const water = wets.length > 1 ? clipper2Engine.union(wets.flat(), []) : (wets[0] ?? []);
    const bodies = waterBodies(layer);
    /** The waters whose shore drew, of each body drawn as one surface; null for a body that is not. */
    const surfaces = new Map<BodyPart['waters'], ReadonlySet<ShapeChild> | null>();
    const shoredIn = (part: BodyPart): ReadonlySet<ShapeChild> | null => {
      let shored = surfaces.get(part.waters);
      if (shored === undefined) {
        const under = part.waters.map((w) => waterGround(layer, w));
        const surface = new Container();
        const made = softPieceReady() && mixes(part.waters, under) ? drawMixedBody(surface, layer.id, part, under, water) : null;
        surface.label = `water-body-${made?.id}`;
        if (made) {
          host.addChild(surface);
          drawnBodies.add(made.id);
        } else surface.destroy();
        surfaces.set(part.waters, (shored = made?.shored ?? null));
      }
      return shored;
    };
    bottomUp.forEach((shape, i) => {
      if (grounds[i].outline.length === 0) return;
      const part = bodies.get(shape);
      const shored = part && shoredIn(part);
      const piece = new Container();
      piece.label = `water-${shape.id}`;
      if (part && shored) {
        if (opacityOf(shape) > 0) drawBodyEdge(piece, shape, part, shored.has(shape));
        host.addChild(piece);
        return;
      }
      // A patch from an older map that was painted on floors shows only where the floors are.
      if (shape.keptToFloors && layer.mergedFloor && layer.mergedFloor.length > 0) {
        const mask = new Graphics();
        fillPolygonsWithHoles(mask, layer.mergedFloor, { color: 0xffffff });
        piece.addChild(mask);
        piece.mask = mask;
      }
      // Soft erases fade it through its mask; with no GL they are not drawn.
      const fades = shape.fades && shape.fades.length > 0 && softPieceReady() ? pieceFades(shape) : [];
      const key = { layerId: layer.id, pieceId: shape.id, shape: [shape.contours, shape.tangents, shape.transform, shape.fades] };
      drawClearWater(piece, shape, grounds[i], { key, soft: Math.max(0, shape.soft ?? 0), fades, masked: () => soft.add(shape.id), water, body: part });
      drawn.add(shape.id);
      host.addChild(piece);
    });
  }
  pruneDepthTextures(layer.id, drawn);
  pruneMixed(layer.id, drawnBodies);
}
