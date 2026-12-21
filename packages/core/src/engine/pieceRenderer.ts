// Draws one floor piece at its own place in the layer's stack: its fill, and round it the
// dressing that is paint only, so a piece drawn later simply covers it with no extra geometry.
//
// A piece is painted to its own region (its outer ring less its own holes), never to the
// layer's floor union: that is what lets the piece under a hole show through it. In order:
// a water piece's shore band outside its outline; the fill, crisp or with a natural soft edge
// and faded where a soft erase went (softPiece.ts; the dressing below keeps to the outline,
// fades or not), or for clear water its tint, rim and lines (clearWaterRenderer.ts); over water
// its bank shade, shallow line, waterline and falls; its step rings (stepRingsRenderer.ts); a
// floor's painted border (`edgePaint`); and a ground piece's rock rim (`ground` with `edgeMaterial`).
// Wall art is not drawn here: stone walls stand in the walls sublayer and a walled cave's
// rock in the materials sublayer, above every piece.

import { Container, Graphics, Texture } from 'pixi.js';
import type { DungeonLayer, DungeonStyle, PieceFade, ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { bandSetArt, bandSize } from '../assets/packCatalog';
import { cavePockets, wallWidthPin } from '../shared/caveFloor';
import { isWaterMaterial } from '../assets/materialKit';
import { resolveTexture } from '../assets/textureLoader';
import { pieceRings } from '../shared/pieces';
import { borderWidthOf, wobbleSeed } from '../shared/plateauShade';
import { bandFillColor, drawOutlineBand, fittedFloor, type FloorFit } from './caveBandRenderer';
import { armLateTextureRebuild, fillPolygonsWithHoles, paintTiled, shapeFloorFill, type TiledLook } from './floorWallRenderer';
import { drawFalls, drawShore, drawWaterEdge, waterEdgeOf, type WaterEdge } from './material/materialRenderer';
import { innerBandRamp, mouthRamp } from './softEdge';
import { paintRamp, paintSoftPiece, softPieceReady } from './softPiece';
import type { Ramp } from './rampMask';
import { bakedFades } from '../shared/pieceFades';
import { drawClearWater } from './clearWaterRenderer';
import { drawStepRings } from './stepRingsRenderer';

/** What a layer's pieces are drawn against, worked out once a rebuild. */
export interface PieceCtx {
  layer: DungeonLayer;
  style: DungeonStyle;
  /** What a piece with no texture of its own paints with: its level's floor texture. */
  floorFallback: string | undefined;
  /** Every water piece's outline on the layer: a shore stops where water meets water. */
  water: Polygon[];
  /** A floor's paint-only overshoot (`DungeonStyle.floorBleed`), cells. */
  bleedOf(shape: ShapeChild): number;
  /** The walled floors' union was filled in one colour already: their own fills are skipped. */
  unionFilled: boolean;
  /** The ids of the pieces drawn with an edge mask, for `pruneSoftMasks`. */
  soft: Set<string>;
  /** A walled floor's painted border is drawn by the caller, over the walled extras: skipped here. */
  bordersOverExtras?: boolean;
  /** Where a measured kit's rock asks the walled floors to be painted off and on (`bandFloorFit`). */
  fit?: FloorFit;
  /** The layer's cave mouths (`mouthLines`): a walled floor fades out across each. */
  mouths?: Polygon[];
  /** The seed a mouth's fade wanders by. */
  mouthSeed?: number;
}

function area(ring: Polygon): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const j = (i + 1) % ring.length;
    a += ring[i][0] * ring[j][1] - ring[j][0] * ring[i][1];
  }
  return a / 2;
}

const outlines = new WeakMap<ShapeChild, Polygon[]>();

/**
 * A piece's region as rings wound the way Clipper winds them and the fills read them: its
 * outer ring positive, its holes negative. Kept per piece: immer hands out a new object
 * exactly when the piece changed.
 */
export function pieceOutline(shape: ShapeChild): Polygon[] {
  const hit = outlines.get(shape);
  if (hit) return hit;
  const [outer, ...holes] = pieceRings(shape);
  const out: Polygon[] = [];
  if (outer && outer.length >= 3) {
    out.push(area(outer) >= 0 ? outer : [...outer].reverse());
    for (const h of holes) if (h.length >= 3) out.push(area(h) < 0 ? h : [...h].reverse());
  }
  outlines.set(shape, out);
  return out;
}

const pocketFills = new WeakMap<Polygon[], Polygon[]>();

/**
 * The region a piece's fill is painted over: its own (`pieceOutline`), and for a cave floor the
 * sliver pockets at its seams that it paints (`cavePockets`), so the junction with the floor it
 * runs into reads as floor. Its own outline wherever it has none. Kept per set of pockets.
 */
export function pieceFillOutline(shape: ShapeChild, layer: Pick<DungeonLayer, 'id' | 'children'>): Polygon[] {
  const outline = pieceOutline(shape);
  const pockets = shape.edgeMaterial && !shape.ground ? cavePockets(layer).get(shape.id) : undefined;
  if (!pockets) return outline;
  // Each pocket lies outside the floor's own outline, against it: painted as one more ring, with no union.
  let hit = pocketFills.get(pockets);
  if (!hit) pocketFills.set(pockets, (hit = [...outline, ...pockets]));
  return hit;
}

const fadesOf = new WeakMap<ShapeChild, PieceFade[]>();

/** A piece's fades where its outline is drawn: its transform applied. Kept per piece, as its outline is. */
export function pieceFades(shape: ShapeChild): PieceFade[] {
  const hit = fadesOf.get(shape);
  if (hit) return hit;
  const out = bakedFades(shape) ?? [];
  fadesOf.set(shape, out);
  return out;
}

/**
 * Whether a piece is water: clear water, or filled with a floor texture tagged `water`. Water
 * meeting water of either kind has no shore between the two.
 */
export function isWaterPiece(shape: Pick<ShapeChild, 'textureId' | 'clearWater'>): boolean {
  return !!shape.clearWater || (!!shape.textureId && isWaterMaterial(shape.textureId));
}

/** The edge a water piece draws; null for any other piece, and for clear water, which has no shore, bank or falls. */
export function pieceWaterEdge(shape: ShapeChild): WaterEdge | null {
  if (!shape.textureId || shape.clearWater) return null;
  return waterEdgeOf({ material: shape.textureId, shore: shape.shore, shoreWidth: shape.shoreWidth, shallowLine: shape.shallowLine, height: shape.height });
}

/** How a piece's texture is laid: the floor's own scale, turn, offset, tint and opacity. */
function lookOf(shape: ShapeChild): TiledLook {
  const tint = shape.textureTint && shape.textureTint.toLowerCase() !== '#ffffff' ? parseInt(shape.textureTint.replace('#', ''), 16) : NaN;
  const alpha = Math.min(1, Math.max(0, shape.opacity ?? 1));
  return {
    scale: shape.textureScale || 1,
    rotation: shape.textureFillRotation,
    offsetX: shape.textureOffsetX ?? 0,
    offsetY: shape.textureOffsetY ?? 0,
    tint: Number.isNaN(tint) ? undefined : tint,
    alpha: alpha < 1 ? alpha : undefined,
  };
}

/** A texture the piece's dressing needs: itself when loaded, else null with a re-bake armed for when it lands. */
function artOf(layerId: string, id: string) {
  const tex = resolveTexture(id);
  if (tex.width > 1) return tex;
  armLateTextureRebuild(layerId, id);
  return null;
}

/**
 * The ramp a floor's painted border fades by: a band just inside its own outline, or, for a
 * walled floor under a measured kit's rock (`fit`), inside the outline as fitted to the rock.
 */
export function pieceBorderRamp(shape: ShapeChild, fit?: FloorFit): Ramp | null {
  return innerBandRamp(pieceRings(shape), borderWidthOf(shape.edgePaintWidth), wobbleSeed(shape.id), fit);
}

/**
 * The other walled floors of the layer near a walled floor, where its painted border may meet
 * them: their outlines, cut to the floor's box grown by twice the band's width (anything further
 * cannot reach the band once grown by its width). Empty for a ground piece, or a floor with no
 * walled floor near it.
 */
function borderNeighbours(layer: DungeonLayer, shape: ShapeChild, width: number): Polygon[] {
  if (shape.ground) return [];
  const box = boxOf(pieceOutline(shape), 2 * width);
  const out: Polygon[] = [];
  for (const c of layer.children) {
    if (c === shape || c.childType !== 'shape' || c.visible === false || c.ground || !overlaps(box, boxOf(pieceOutline(c), 0))) continue;
    for (const ring of pieceOutline(c)) {
      const cut = clipToBox(ring, box);
      if (cut.length >= 3) out.push(cut);
    }
  }
  return out;
}

/** `ring` cut to the box `[x0, y0, x1, y1]` (Sutherland–Hodgman): what of its region lies in it, winding kept. */
function clipToBox(ring: Polygon, [x0, y0, x1, y1]: [number, number, number, number]): Polygon {
  let pts: Polygon = ring;
  const sides: [(p: readonly [number, number]) => boolean, (p: readonly [number, number], q: readonly [number, number]) => [number, number]][] = [
    [(p) => p[0] >= x0, (p, q) => [x0, p[1] + ((q[1] - p[1]) * (x0 - p[0])) / (q[0] - p[0])]],
    [(p) => p[0] <= x1, (p, q) => [x1, p[1] + ((q[1] - p[1]) * (x1 - p[0])) / (q[0] - p[0])]],
    [(p) => p[1] >= y0, (p, q) => [p[0] + ((q[0] - p[0]) * (y0 - p[1])) / (q[1] - p[1]), y0]],
    [(p) => p[1] <= y1, (p, q) => [p[0] + ((q[0] - p[0]) * (y1 - p[1])) / (q[1] - p[1]), y1]],
  ];
  for (const [inside, cross] of sides) {
    const next: Polygon = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const q = pts[(i + 1) % pts.length];
      if (inside(p)) {
        next.push(p);
        if (!inside(q)) next.push(cross(p, q));
      } else if (inside(q)) next.push(cross(p, q));
    }
    pts = next;
    if (pts.length === 0) break;
  }
  return pts;
}

const borderCuts = new WeakMap<ShapeChild, { key: string; clip: Polygon[] }>();

/**
 * `ramp` (a walled floor's painted border) cut where the floor meets another walled floor
 * (`borderNeighbours`, grown by the band's width), so no band lies along a seam (where no wall
 * hides its outer edge) or over the blend there. Null where nothing of it is left. Kept per floor
 * while what lies near it is the same, so a drag elsewhere on the layer cuts it again for nothing;
 * a floor with nothing near it makes no Clipper call.
 */
function borderCut(layer: DungeonLayer, shape: ShapeChild, ramp: Ramp): Ramp | null {
  if (!ramp.clip) return ramp;
  const width = borderWidthOf(shape.edgePaintWidth);
  const near = borderNeighbours(layer, shape, width);
  if (near.length === 0) return ramp;
  const key = JSON.stringify([ramp.clip, near, width]);
  let hit = borderCuts.get(shape);
  if (!hit || hit.key !== key) borderCuts.set(shape, (hit = { key, clip: clipper2Engine.difference(ramp.clip, clipper2Engine.inflate(near, width)) }));
  return hit.clip.length === 0 ? null : { ...ramp, clip: hit.clip };
}

function boxOf(rings: Polygon[], grow: number): [number, number, number, number] {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const r of rings) {
    for (const [x, y] of r) {
      if (x < b[0]) b[0] = x;
      if (y < b[1]) b[1] = y;
      if (x > b[2]) b[2] = x;
      if (y > b[3]) b[3] = y;
    }
  }
  return [b[0] - grow, b[1] - grow, b[2] + grow, b[3] + grow];
}

const overlaps = (a: [number, number, number, number], b: [number, number, number, number]): boolean =>
  a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/**
 * A floor's painted border: its texture in a band just inside its own outline, ragged and soft
 * on its inner side, laid with the floor's own look. Paint only. Not drawn along a seam with
 * another walled floor of the layer.
 */
export function drawPieceBorder(host: Container, layer: DungeonLayer, shape: ShapeChild, fit?: FloorFit): void {
  const tex = artOf(layer.id, shape.edgePaint!);
  if (!tex) return;
  const whole = pieceBorderRamp(shape, fit);
  const ramp = whole && borderCut(layer, shape, whole);
  if (!ramp) return;
  const band = new Container();
  band.label = `floor-border-${shape.id}`;
  paintRamp(band, ramp, { texture: tex, look: lookOf(shape) });
  host.addChild(band);
}

/** Draws `shape` into `host`, after what it holds. */
export function drawPiece(host: Container, shape: ShapeChild, ctx: PieceCtx): void {
  const outline = pieceOutline(shape);
  if (outline.length === 0) return;
  const { layer } = ctx;
  const piece = new Container();
  piece.label = `piece-${shape.id}`;

  // A patch from an older map that was painted on floors shows only where the floors are.
  if (shape.keptToFloors && layer.mergedFloor && layer.mergedFloor.length > 0) {
    const mask = new Graphics();
    fillPolygonsWithHoles(mask, layer.mergedFloor, { color: 0xffffff });
    piece.addChild(mask);
    piece.mask = mask;
  }

  const edge = pieceWaterEdge(shape);
  if (edge?.shore && resolveTexture(edge.shore.textureId).width <= 1) armLateTextureRebuild(layer.id, edge.shore.textureId);
  const shored = edge ? drawShore(piece, outline, edge, ctx.water) : false;

  if (shape.clearWater) {
    // No texture of its own: a tint over what is under it, its rim and its lines (clearWaterRenderer.ts).
    const fades = shape.fades && shape.fades.length > 0 && softPieceReady() ? pieceFades(shape) : [];
    const key = { layerId: layer.id, pieceId: shape.id, shape: [shape.contours, shape.tangents, shape.transform, shape.fades] };
    drawClearWater(piece, shape, outline, { key, soft: Math.max(0, shape.soft ?? 0), fades, masked: () => ctx.soft.add(shape.id) });
  } else if (!(ctx.unionFilled && !shape.ground)) {
    const fill = shapeFloorFill(shape, ctx.style, ctx.floorFallback);
    const bleed = ctx.bleedOf(shape);
    // A walled floor's edge is its wall's: softness is for ground.
    const soft = shape.ground ? Math.max(0, shape.soft ?? 0) : 0;
    const look = lookOf(shape);
    // Soft erases fade the fill through its mask, whatever the piece; with no GL they are not drawn.
    const fades = shape.fades && shape.fades.length > 0 && softPieceReady() ? pieceFades(shape) : [];
    const key = { layerId: layer.id, pieceId: shape.id, shape: [shape.contours, shape.tangents, shape.transform, shape.fades] };
    if (fill.kind === 'texture' && ((soft > 0 && !shored) || fades.length > 0)) {
      // Water with a shore stays crisp against it; anything else soft blends at its edge.
      if (paintSoftPiece(piece, key, outline, fill.texture, look, shored ? 0 : soft, fades)) ctx.soft.add(shape.id);
    } else if (fill.kind === 'solid' && fades.length > 0) {
      // A plain colour faded: the same mask over a white tile tinted the colour.
      if (fill.waitFor) armLateTextureRebuild(layer.id, fill.waitFor);
      if (paintSoftPiece(piece, key, outline, Texture.WHITE, { scale: 1, tint: fill.color, alpha: look.alpha }, 0, fades)) ctx.soft.add(shape.id);
    } else {
      // A cave floor fills the sliver pockets at its seams too.
      const filled = pieceFillOutline(shape, layer);
      // Grown by the bleed: a dropped ring would be a hole in the floor, so every ring Clipper hands back is drawn.
      const grown = bleed > 0 ? clipper2Engine.inflate(filled, bleed) : filled;
      // A walled floor meets the measured kit's rock round it; ground keeps its own edge.
      const region = shape.ground ? (grown.length > 0 ? grown : filled) : fittedFloor(grown.length > 0 ? grown : filled, ctx.fit);
      // …and fades out across a cave mouth.
      const faded = shape.ground ? null : mouthRamp(region, ctx.mouths ?? [], ctx.mouthSeed ?? 0);
      if (faded && fill.kind === 'texture') {
        paintRamp(piece, faded, { texture: fill.texture, look });
      } else if (faded && fill.kind === 'solid') {
        if (fill.waitFor) armLateTextureRebuild(layer.id, fill.waitFor);
        paintRamp(piece, faded, { color: fill.color, alpha: look.alpha ?? 1 });
      } else if (fill.kind === 'texture') {
        paintTiled(piece, region, fill.texture, { ...look, holes: true });
      } else {
        // Texture not loaded yet: re-bake when it lands.
        if (fill.waitFor) armLateTextureRebuild(layer.id, fill.waitFor);
        const g = new Graphics();
        fillPolygonsWithHoles(g, region, { color: fill.color });
        g.alpha = look.alpha ?? 1;
        piece.addChild(g);
      }
    }
  }

  if (edge) {
    drawWaterEdge(piece, outline, edge, shored);
    drawFalls(piece, layer, outline);
  }
  // A walled floor's steps, like its painted border, are drawn by the caller over the walled extras.
  if (shape.steps && !(ctx.bordersOverExtras && !shape.ground)) drawStepRings(piece, shape);
  if (shape.edgePaint && !(ctx.bordersOverExtras && !shape.ground)) drawPieceBorder(piece, layer, shape, shape.ground ? undefined : ctx.fit);
  if (shape.ground && shape.edgeMaterial) {
    // The rock rim of a ground piece: the band walk a cave gets, with no wall behind it.
    for (const e of bandSetArt(shape.edgeMaterial).values()) artOf(layer.id, e.id);
    const size = bandSize(shape.edgeMaterial, wallWidthPin(shape) ?? ctx.style.wallWidth);
    drawOutlineBand(piece, outline, shape.edgeMaterial, bandFillColor({ floorColor: ctx.style.floorColor, textureId: shape.textureId }), [], size);
  }
  host.addChild(piece);
}
