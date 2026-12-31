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
// The piece's opacity scales all of it. A soft edge and soft erases fade the tint, the body
// and the lines through the piece's own edge mask (softPiece.ts, or baked into the depth
// field's colours); the rim keeps to the wet edge. Falls are not drawn.

import { BufferImageSource, Container, Graphics, Sprite, Texture } from 'pixi.js';
import type { DungeonLayer, PieceFade, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { clearWaterLook, clearWatersOf, lineColor, rimColor, waterBodies, waterGround, waterShader, type BodyPart, type ClearWaterLook, type WaterGround } from '../shared/clearWater';
import { armLateTextureRebuild, fillPolygonsWithHoles, paintTiled } from './floorWallRenderer';
import { bankShadeRamp, clearWaterEdge, drawShore, drawWaterEdge, WATERLINE_WIDTH } from './material/materialRenderer';
import { paintRamp, paintSoftPiece, softPieceReady, texelTexture, type SoftPieceKey } from './softPiece';
import { distanceInside, ease, insideTexels, maskGridFor, softMaskPixels, type MaskGrid } from './softMask';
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
  const edge = soft > 0 || fades.length > 0 ? softMaskPixels(ground.outline, soft, fades, grid) : null;
  const shade = waterShader(look);
  const out = new Float32Array(7);
  const mult = new Uint8Array(n * 4);
  const body = new Uint8Array(n * 4);
  for (let k = 0; k < n; k++) {
    shade(depth[k], out);
    let keep = 1;
    if (edge) {
      // The soft piece's shader on a white tile: a ramp steepest at nothing, doubled; then the fades as they are.
      const r = 1 - edge[k * 4] / 255;
      keep = Math.min(1, 2 * (1 - r * r)) * (edge[k * 4 + 1] / 255);
    }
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

/**
 * Draws `shape`'s clear water into `piece` where it is wet (`ground`): its shore, the tint and
 * body colour, the rim, the lines, the shallow line and the waterline.
 */
export function drawClearWater(piece: Container, shape: ShapeChild, ground: WaterGround, ctx: ClearWaterCtx): void {
  const look: ClearWaterLook = clearWaterLook(shape.clearWater!);
  const opacity = Math.min(1, Math.max(0, shape.opacity ?? 1));
  if (opacity <= 0 || ground.wet.length === 0) return;
  const { outline, wet } = ground;
  const shown = ctx.body?.shown ?? wet;
  // Through the edge mask only with GL: with none it would take a sprite mask, which cuts the blend off from what is under it.
  const masked = softPieceReady() && (ctx.soft > 0 || ctx.fades.length > 0);

  const edge = clearWaterEdge(shape);
  if (edge.shore && resolveTexture(edge.shore.textureId).width <= 1) armLateTextureRebuild(ctx.key.layerId, edge.shore.textureId);
  const shored = drawShore(piece, wet, edge, ctx.water);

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
      tint.addChild(shownOnly(gridSprite(colours.multiply, colours.field.grid, opacity)));
      body.addChild(shownOnly(gridSprite(colours.body, colours.field.grid, opacity)));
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

  if (!ctx.body) drawWaterEdge(piece, wet, edge, shored);
  else if (shown.length > 0 && (edge.shallow || shored)) {
    const along = new Container();
    drawWaterEdge(along, ctx.body.edge, edge, shored);
    const cut = cutTo(along, lineRoom(shown));
    cut.label = 'clear-water-edge';
    piece.addChild(cut);
  }
}

/**
 * A layer's clear water, into its water sublayer, replacing what was drawn: each piece in the
 * layer's order, bottom first, where it is wet. `soft` gathers the pieces drawn through an
 * edge mask. A layer with no water empties the sublayer and does nothing else.
 */
export function drawLayerWater(host: Container, layer: DungeonLayer, soft: Set<string>): void {
  for (const child of host.removeChildren()) child.destroy({ children: true });
  const drawn = new Set<string>();
  const waters = clearWatersOf(layer.children);
  if (waters.length > 0) {
    const bottomUp = [...waters].reverse();
    const grounds = bottomUp.map((w) => waterGround(layer, w));
    const wets = grounds.filter((g) => g.wet.length > 0).map((g) => g.wet);
    const water = wets.length > 1 ? clipper2Engine.union(wets.flat(), []) : (wets[0] ?? []);
    const bodies = waterBodies(layer);
    bottomUp.forEach((shape, i) => {
      if (grounds[i].outline.length === 0) return;
      const piece = new Container();
      piece.label = `water-${shape.id}`;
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
      drawClearWater(piece, shape, grounds[i], { key, soft: Math.max(0, shape.soft ?? 0), fades, masked: () => soft.add(shape.id), water, body: bodies.get(shape) });
      drawn.add(shape.id);
      host.addChild(piece);
    });
  }
  pruneDepthTextures(layer.id, drawn);
}
