// Step rings as drawn (shared/stepRings.ts): over a floor piece's fill, inside its outline, so
// it reads as steps rising toward the middle. Ring k (1 to count) is the outline inset by k
// step widths, holes respected; the rings stop at the first inset that comes out empty. Outer
// ring first, each: the brightening inside it (each step up a little lighter), a soft shade it
// casts on the step below (a true ramp, a third of a step wide), then the ink line on its edge.

import { Container, Graphics } from 'pixi.js';
import type { ShapeChild } from '../store/types';
import type { Polygon } from '../types/geometry';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { stepRingsLook } from '../shared/stepRings';
import { fillPolygonsWithHoles } from './floorWallRenderer';
import { outsideBandRamp } from './softEdge';
import { paintRamp } from './softPiece';
import { pieceOutline } from './pieceRenderer';

/** The steps' ink: the drawn edges' near-black. */
const INK = 0x17130f;
/** The ink line's width, cells. */
const INK_WIDTH = 0.04;
/** What one step up brightens by at full Lift. */
const LIFT_PER_STEP = 0.3;
/** How far the shade reaches onto the step below, as a share of the step's width. */
const SHADE_REACH = 1 / 3;

/** How many ring sets have been worked out since the module loaded, for the speed guard. */
let built = 0;
export function ringSetsBuilt(): number {
  return built;
}

interface RingSet {
  tangents: ShapeChild['tangents'];
  transform: ShapeChild['transform'];
  count: number;
  width: number;
  rings: Polygon[][];
}

/**
 * Kept by the piece's stored contours: immer hands out new ones exactly when the outline
 * changed, so a change to the steps' line, shade or lift, or to anything else on the piece,
 * works none of them out again.
 */
const ringSets = new WeakMap<ShapeChild['contours'], RingSet>();

/** A piece's step rings, outer first: each the outline inset by one more step (Clipper rings: holes wound the other way). */
export function stepRingsOf(shape: ShapeChild): Polygon[][] {
  if (!shape.steps) return [];
  const { count, width } = stepRingsLook(shape.steps);
  const hit = ringSets.get(shape.contours);
  if (hit && hit.tangents === shape.tangents && hit.transform === shape.transform && hit.count === count && hit.width === width) return hit.rings;
  built++;
  const outline = pieceOutline(shape);
  const rings: Polygon[][] = [];
  for (let k = 1; k <= count && outline.length > 0; k++) {
    // Mitred, so a step keeps the outline's corners as it goes in.
    const inset = clipper2Engine.inflate(outline, -k * width, 'miter').filter((r) => r.length >= 3);
    if (inset.length === 0) break;
    rings.push(inset);
  }
  ringSets.set(shape.contours, { tangents: shape.tangents, transform: shape.transform, count, width, rings });
  return rings;
}

/** Draws `shape`'s step rings into `host`, after what it holds. Nothing for a piece without steps. */
export function drawStepRings(host: Container, shape: ShapeChild): void {
  const rings = stepRingsOf(shape);
  if (rings.length === 0) return;
  const look = stepRingsLook(shape.steps!);
  const steps = new Container();
  steps.label = `steps-${shape.id}`;
  for (const ring of rings) {
    if (look.lift > 0) {
      const lift = new Graphics();
      fillPolygonsWithHoles(lift, ring, { color: 0xffffff });
      lift.alpha = look.lift * LIFT_PER_STEP;
      steps.addChild(lift);
    }
    const reach = look.width * SHADE_REACH;
    const shade = look.shade > 0 ? outsideBandRamp(ring, reach, reach, []) : null;
    if (shade) paintRamp(steps, shade, { color: INK, alpha: look.shade });
    if (look.line > 0) {
      const ink = new Graphics();
      for (const r of ring) ink.poly(r.flat(), true).stroke({ width: INK_WIDTH, color: INK, alpha: look.line, join: 'miter' });
      steps.addChild(ink);
    }
  }
  host.addChild(steps);
}
