/**
 * Edge transition detection and rendering.
 *
 * Detects boundaries between shapes with different textures and blends across them: where the
 * second floor is a texture, that texture ramps in over the seam; where it is a plain colour, a
 * semi-transparent wash of that colour lies along it. Uses AABB pre-filtering
 * to avoid O(n²) Clipper2 calls — only tests pairs whose bounding boxes
 * overlap within the transition width.
 */

import { Container, Graphics, type Texture } from 'pixi.js';
import type { ShapeChild, DungeonLayer } from '../store/types';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { flattenRing } from '../shared/bezier';
import type { Polygon } from '../types/geometry';
import { armLateTextureRebuild, shapeFloorFill, type TiledLook } from './floorWallRenderer';
import { layerFloorFallback } from './levelLook';
import { distanceIn, distanceOut, fieldOf, keptRamp, rampGrid, unit, type Ramp } from './rampMask';
import { ease } from './softMask';
import { paintRamp } from './softPiece';

interface AABB {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function computeAABB(points: [number, number][]): AABB {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

function aabbOverlap(a: AABB, b: AABB, margin: number): boolean {
  return (
    a.minX - margin <= b.maxX &&
    a.maxX + margin >= b.minX &&
    a.minY - margin <= b.maxY &&
    a.maxY + margin >= b.minY
  );
}

function parseColor(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}

/**
 * Resolve the effective texture identity for a shape.
 * Shapes without a textureId are considered "solid color" (null).
 */
function shapeTextureKey(shape: ShapeChild): string | null {
  return shape.textureId ?? null;
}

export interface TransitionStrip {
  polygons: Polygon[];
  colorA: string;
  colorB: string;
  /** Cut round the rooms: its rings wound negative are holes. */
  cut?: true;
  /** The second floor, whose look the strip blends in over the first's, and its outline as drawn. */
  b?: { shape: ShapeChild; ring: Polygon };
}

function signedArea(poly: Polygon): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

function trace(g: Graphics, poly: Polygon): void {
  g.moveTo(poly[0][0], poly[0][1]);
  for (let i = 1; i < poly.length; i++) g.lineTo(poly[i][0], poly[i][1]);
  g.closePath();
}

/**
 * Detect edge transitions between adjacent shapes with different textures.
 * Returns polygonal strips along the boundaries.
 *
 * Algorithm:
 * 1. AABB pre-filter: skip pairs whose bboxes don't overlap within transitionWidth
 * 2. For overlapping pairs with different textures:
 *    a. Inflate shape A outward by transitionWidth/2
 *    b. Inflate shape B outward by transitionWidth/2
 *    c. Intersect the inflated regions — this gives the transition strip
 */
export function detectEdgeTransitions(
  shapes: ShapeChild[],
  transitionWidth: number,
): TransitionStrip[] {
  if (shapes.length < 2 || transitionWidth <= 0) return [];

  const strips: TransitionStrip[] = [];
  const halfWidth = transitionWidth / 2;

  // Flatten once up front: transition strips must hug the drawn boundary of a
  // curved room, not the straight chords between its anchors.
  const rings: Polygon[] = shapes.map((s) => flattenRing(s.contours[0] ?? [], s.tangents?.[0]));

  // Pre-compute AABBs
  const aabbs: AABB[] = rings.map((r) => computeAABB(r));

  for (let i = 0; i < shapes.length; i++) {
    for (let j = i + 1; j < shapes.length; j++) {
      const shapeA = shapes[i];
      const shapeB = shapes[j];

      // Skip pairs with same texture
      const texA = shapeTextureKey(shapeA);
      const texB = shapeTextureKey(shapeB);
      if (texA === texB) continue;

      // AABB pre-filter
      if (!aabbOverlap(aabbs[i], aabbs[j], transitionWidth)) continue;

      // Skip shapes with too few points
      if (rings[i].length < 3 || rings[j].length < 3) continue;

      // Inflate both shapes and intersect
      const inflatedA = clipper2Engine.inflate([rings[i]], halfWidth);
      const inflatedB = clipper2Engine.inflate([rings[j]], halfWidth);

      if (inflatedA.length === 0 || inflatedB.length === 0) continue;

      const intersection = clipper2Engine.intersection(inflatedA, inflatedB);
      if (intersection.length === 0) continue;

      strips.push({
        polygons: intersection,
        colorA: shapeA.textureTint,
        colorB: shapeB.textureTint,
        b: { shape: shapeB, ring: rings[j] },
      });
    }
  }

  return strips;
}

/**
 * The wash a layer draws: its edge transition strips (Blend only, between walled floors),
 * less what `cover` hands back (where the layer's rooms lie: each room's floor blends at its
 * own seams). `cover` is asked only when there is a strip to cut.
 */
export function washStrips(layer: DungeonLayer, cover?: () => Polygon[]): TransitionStrip[] {
  const s = layer.style;
  if (!s.showEdgeTransitions || s.edgeTransitionWidth <= 0) return [];
  // Between walled floors only: the strips are clipped to their union, where no ground piece is.
  const shapeChildren = layer.children.filter((c): c is ShapeChild => c.childType === 'shape' && !c.ground);
  if (shapeChildren.length < 2) return [];
  const strips = detectEdgeTransitions(shapeChildren, s.edgeTransitionWidth);
  if (strips.length === 0 || !cover) return strips;
  const off = cover();
  if (off.length === 0) return strips;
  return strips
    .map((strip): TransitionStrip => ({ ...strip, polygons: clipper2Engine.difference(strip.polygons, off), cut: true }))
    .filter((strip) => strip.polygons.length > 0);
}

/** Texels per cell a seam's ramp is worked out at: a strip a quarter of a cell wide still gets eight across it. */
const SEAM_TEXELS_PER_CELL = 32;
/** How far round a strip its ramp's grid reaches, cells. */
const SEAM_PAD = 0.1;

/**
 * The ramp a textured seam is painted through: within the strip, clear half the band width
 * outside the second floor's outline (on the first floor), full half the width inside it, eased
 * across, worked out texel by texel from each texel's distance to that outline. No steps.
 */
export function seamRampOf(strip: TransitionStrip, width: number): Ramp | null {
  const b = strip.b;
  if (!b) return null;
  return keptRamp('edgeSeam', [strip.polygons, b.ring, width], () => {
    const grid = rampGrid(strip.polygons, SEAM_PAD, SEAM_TEXELS_PER_CELL);
    if (!grid) return null;
    const din = distanceIn([b.ring], grid);
    const dout = distanceOut([b.ring], grid);
    const half = width / 2;
    return {
      field: fieldOf(grid, (_x, _y, k) => ease(unit((din[k] - dout[k] + half) / width))),
      clip: strip.polygons,
    };
  });
}

/** How a floor's texture is laid: its own scale, turn, offset, tint and opacity, as the floor itself is drawn. */
function floorLook(shape: ShapeChild): TiledLook {
  const tint = shape.textureTint && shape.textureTint.toLowerCase() !== '#ffffff' ? parseColor(shape.textureTint) : NaN;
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

/**
 * How one strip is drawn. Where the second floor is a texture, that texture laid as the floor
 * lays it, through the seam's ramp (`seamRampOf`), so its planks run on from the floor beside
 * it; while its art is still on its way, the floor's stand-in colour through the same ramp, the
 * layer redrawn once the art lands. A floor of a plain colour keeps the flat wash.
 */
export type SeamPaint =
  | { kind: 'wash'; strip: TransitionStrip }
  | { kind: 'texture'; strip: TransitionStrip; ramp: Ramp; texture: Texture; look: TiledLook }
  | { kind: 'standIn'; strip: TransitionStrip; ramp: Ramp; color: number; alpha: number; waitFor: string };

/** Each strip the layer's Blend draws (`washStrips`), with how it is drawn. */
export function seamPaints(layer: DungeonLayer, cover?: () => Polygon[]): SeamPaint[] {
  const fallback = layerFloorFallback(layer);
  return washStrips(layer, cover).map((strip): SeamPaint => {
    if (!strip.b) return { kind: 'wash', strip };
    const fill = shapeFloorFill(strip.b.shape, layer.style, fallback);
    if (fill.kind === 'solid' && !fill.waitFor) return { kind: 'wash', strip };
    const ramp = seamRampOf(strip, layer.style.edgeTransitionWidth);
    if (!ramp) return { kind: 'wash', strip };
    const look = floorLook(strip.b.shape);
    return fill.kind === 'texture'
      ? { kind: 'texture', strip, ramp, texture: fill.texture, look }
      : { kind: 'standIn', strip, ramp, color: fill.color, alpha: look.alpha ?? 1, waitFor: fill.waitFor! };
  });
}

/**
 * Render edge transition strips into the floor sublayer: a textured second floor ramps in over
 * the seam (see `seamPaints`); a plain one as a semi-transparent wash of its colour.
 */
export function renderEdgeTransitions(
  parent: Container,
  layer: DungeonLayer,
  cover?: () => Polygon[],
): void {
  for (const paint of seamPaints(layer, cover)) {
    if (paint.kind === 'texture') {
      paintRamp(parent, paint.ramp, { texture: paint.texture, look: paint.look });
      continue;
    }
    if (paint.kind === 'standIn') {
      armLateTextureRebuild(layer.id, paint.waitFor);
      paintRamp(parent, paint.ramp, { color: paint.color, alpha: paint.alpha });
      continue;
    }
    const strip = paint.strip;
    const g = new Graphics();
    g.alpha = 0.4; // Semi-transparent blend

    if (strip.cut) {
      // Outers filled, the rooms' holes cut.
      const rings = strip.polygons.filter((p) => p.length >= 3);
      const outers = rings.filter((p) => signedArea(p) >= 0);
      const holes = rings.filter((p) => signedArea(p) < 0);
      if (outers.length === 0) {
        g.destroy();
        continue;
      }
      for (const p of outers) trace(g, p);
      g.fill({ color: parseColor(strip.colorB) });
      if (holes.length > 0) {
        for (const p of holes) trace(g, p);
        g.cut();
      }
      parent.addChild(g);
      continue;
    }

    for (const poly of strip.polygons) {
      if (poly.length < 3) continue;
      // Blend toward colorB for the transition visual
      g.moveTo(poly[0][0], poly[0][1]);
      for (let i = 1; i < poly.length; i++) {
        g.lineTo(poly[i][0], poly[i][1]);
      }
      g.closePath();
      g.fill({ color: parseColor(strip.colorB) });
    }

    parent.addChild(g);
  }
}
