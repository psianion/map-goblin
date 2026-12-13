// Node-based wall renderer — GitHub #19. Replaces the TilingSprite strip path.
//
// Geometry decisions live in wallLayout.ts (pure, unit-tested). This file only
// turns nodes into sprites: resolve the texture, anchor it, rotate it, scale it.

import { Sprite, Container, Graphics, Rectangle, Texture } from 'pixi.js';
import type { DungeonStyle, WallSegment } from '../store/types';
import type { CornerStyle, WallEdits } from '../shared/types';
import type { Polygon } from '../types/geometry';
import { standaloneWallLook, styleWallLook, wallTypeGroup, type WallLook, type WallTypeGroup } from '../shared/wallLook';
import * as textureLoader from '../assets/textureLoader';
import { resolveTexture } from '../assets/textureLoader';
import {
  bandSetArt,
  bandSize,
  getBandSet,
  getWallPieces,
  isBandSet,
  isColoredSet,
  isMeasuredBandSet,
  type CatalogEntry,
} from '../assets/packCatalog';
import { bandPiecesFor, kitTransitions } from '../assets/caveWallKit';
import { ringOpeningGaps } from '../shared/caveFloor';
import { cutRun, transitionAt } from './caveTransitions';
import type { WalkPlacement } from './caveWalk';
import { findWallJoints, findWallMeetings, type EndCut, type JointSpine } from './wallJoints';
import { doorKitFor } from '../assets/doorKits';
import {
  bandFillColor,
  layBandChain,
  layBandRing,
  mouthEnds,
  mouthPieces,
  orientRings,
  placeBand,
  planDrawnBand,
  withConnectors,
  type BandFloor,
  type BandRingRef,
  type DrawnBandPlan,
} from './caveBandRenderer';
import {
  layoutWall,
  applyWallEdits,
  withoutNodeOffsets,
  fillRun,
  nodeSpriteScale,
  pieceWorldLength,
  isClosedSpine,
  endingPose,
  junctionCornerStyle,
  DEFAULT_WALL_OVERLAP,
  type WallClip,
  type WallPieceSpec,
  type WallNode,
} from './wallLayout';

export interface DoorGap {
  /** Resolved wall id. Floor-ring edges are `floor:{ring}:{edge}`. */
  wallId: string;
  position: [number, number];
  width: number;
  /**
   * Ring index for a gap on a floor-ring edge, absent for a standalone wall.
   * A ring is laid out as one polygon, so gaps are collected per ring, not per
   * edge — matching is by ring plus the distance test `withoutDoorGaps` already
   * does, which is what keeps a gap off the neighbouring ring's stones.
   */
  ring?: number;
  /** An erased mouth, not a door: a run stopping at it ends in a taper rather than a jamb. */
  mouth?: boolean;
  /**
   * An Opening laid with a cave-mouth piece of the rock's kit, by its key: the piece lies across
   * it (`mouthPieces`) and the rock stops at its ends untapered, however the line curves there.
   */
  entrance?: string;
}

/**
 * Band thickness of a set, in px — the straights' content height. Pieces that
 * carry no contentRect (corners, endings) are scaled against this so their arms
 * match the straights they join.
 */
export function referenceBandPx(setId: string): number {
  const straights = getWallPieces(setId, 'straight');
  const longest = [...straights].sort(
    (a, b) => (b.contentRect?.w ?? b.naturalWidth) - (a.contentRect?.w ?? a.naturalWidth),
  )[0];
  return longest?.contentRect?.h ?? longest?.naturalHeight ?? 200;
}

/**
 * Whether a corner piece turns rounded or sharp. A pack's own 'rounded' or 'sharp' tag
 * wins; the GG sets declare neither, so their letters answer: Corner_A and Corner_C are
 * square, B, D and E (the wide arc) round. A corner neither names is sharp.
 */
export function cornerShapeOf(entry: Pick<CatalogEntry, 'tags' | 'material'>): CornerStyle {
  if (entry.tags.includes('rounded')) return 'rounded';
  if (entry.tags.includes('sharp')) return 'sharp';
  return /_Corner_[BDE](_|$)/.test(entry.material) ? 'rounded' : 'sharp';
}

function toSpec(entry: CatalogEntry, role: WallPieceSpec['role'], bandPx: number): WallPieceSpec {
  // resolveTexture trims to contentRect when one exists, so a piece that has one
  // is measured by its own content. One that does not arrives as a full padded
  // tile and is scaled against the set's band instead.
  const cr = entry.contentRect;
  return {
    id: entry.id,
    role,
    lengthPx: cr?.w ?? entry.naturalWidth,
    thicknessPx: cr?.h ?? bandPx,
    authoredTurn: role === 'corner' ? Math.PI / 2 : undefined,
    // 'standalone' marks pieces drawn with chipped free ends (they don't reach
    // their tile edge) — offered for manual swap, never auto-placed.
    swapOnly: entry.tags.includes('standalone') || undefined,
    cornerShape: role === 'corner' ? cornerShapeOf(entry) : undefined,
    faced: entry.tags.includes('faced') || undefined,
    face: role !== 'corner' ? undefined : entry.tags.includes('corner-in') ? 'in' : entry.tags.includes('corner-out') ? 'out' : undefined,
    bodyIn: role === 'straight' && cr && entry.tags.includes('faced') ? { y: cr.y, tileH: entry.naturalHeight } : undefined,
  };
}

/** Faced straights drawn their whole painted height, by entry id (see `WallPieceSpec.bodyIn`). */
const wholeHeight = new Map<string, { tex: Texture; src: Texture }>();

/**
 * A faced straight's texture its tile's whole height: `trimmed` is its content rect (the body)
 * cut from the tile, so the rows above and below come back by moving the frame up and growing it.
 */
function wholeHeightTexture(id: string, trimmed: Texture, body: NonNullable<WallPieceSpec['bodyIn']>): Texture {
  const hit = wholeHeight.get(id);
  if (hit && hit.src === trimmed) return hit.tex;
  const f = trimmed.frame;
  const tex = new Texture({ source: trimmed.source, frame: new Rectangle(f.x, f.y - body.y, f.width, body.tileH) });
  wholeHeight.set(id, { tex, src: trimmed });
  return tex;
}

/**
 * Every piece the layout engine may place, for one wall set.
 *
 * Deliberately excluded (see spec §3.3):
 * - `Corner_D/E/F` (2x2, 3x3) — inconsistent authoring origins inside their
 *   tiles, so they cannot be placed by tile centre. Manual swaps only.
 * - `Connector_DIAG` — a diagonal run, not a rock; wrong shape for a fan.
 * - `Joint_A/B` — cross and tee, for wall intersections, which this pass does
 *   not detect.
 * - `path` — the 8x1 seamless strip the old renderer tiled.
 */
export function buildPieceSpecs(setId: string): WallPieceSpec[] {
  const bandPx = referenceBandPx(setId);
  const specs: WallPieceSpec[] = [];

  for (const e of getWallPieces(setId, 'straight')) {
    specs.push(toSpec(e, 'straight', bandPx));
  }
  for (const e of getWallPieces(setId, 'connector')) {
    if (/diag/i.test(e.id)) continue;
    specs.push(toSpec(e, 'rock', bandPx));
  }
  for (const e of getWallPieces(setId, 'corner')) {
    if (e.gridSize !== '1x1') continue;
    specs.push(toSpec(e, 'corner', bandPx));
  }
  for (const e of getWallPieces(setId, 'ending')) {
    specs.push(toSpec(e, 'ending', bandPx));
  }
  return specs;
}

/**
 * Stable per-wall seed so a wall re-renders identically across sessions.
 * Exported because the node overlay must reproduce the exact same layout the
 * renderer drew — a different seed would put the handles on different stones.
 */
export function seedForPoints(points: [number, number][]): number {
  let h = 0x811c9dc5;
  for (const [x, y] of points) {
    h ^= Math.round(x * 16) | 0; h = Math.imul(h, 0x01000193);
    h ^= Math.round(y * 16) | 0; h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Fill `parent` from index `from` onward, reusing the sprites already there.
 *
 * A drag rebuilds this container every frame and every stone was a `destroy()`
 * plus a fresh `new Sprite` — for a wall whose piece count barely changes
 * between frames. Reassigning texture and transform in place keeps the same
 * objects, so only a wall that grew allocates. Returns the next free index.
 */
function placeNodes(
  parent: Container,
  nodes: WallNode[],
  specById: Map<string, WallPieceSpec>,
  wallWidth: number,
  tint: number,
  from: number,
  waitFor?: (textureId: string) => void,
): number {
  let at = from;
  for (const node of nodes) {
    const spec = specById.get(node.pieceId);
    if (!spec) continue;
    const resolved = resolveTexture(node.pieceId);
    // Pack art decodes on first use: a piece still on its fallback redraws when it lands.
    if (resolved.width <= 1) waitFor?.(node.pieceId);
    if (resolved.width === 0) continue;
    const body = resolved.width > 1 ? spec.bodyIn : undefined;
    const tex = body ? wholeHeightTexture(node.pieceId, resolved, body) : resolved;

    // A cave band's ground strip shares this pool (placeBand); a slot holding
    // one is pushed along rather than dressed up as a stone. So is a slot of the
    // other kind of stone: a mitred one is a sprite under a mask, held together.
    const slot = parent.children[at];
    let sprite: Sprite;
    let mask: Graphics | null = null;
    if (node.clips?.length) {
      let held: Container;
      if (slot && slot.label === CLIPPED_STONE) {
        held = slot as Container;
      } else {
        held = new Container();
        held.label = CLIPPED_STONE;
        const g = new Graphics();
        held.addChild(new Sprite(tex), g);
        held.mask = g;
        if (slot) parent.addChildAt(held, at);
        else parent.addChild(held);
      }
      sprite = held.children[0] as Sprite;
      sprite.texture = tex;
      mask = held.children[1] as Graphics;
    } else if (slot instanceof Sprite) {
      sprite = slot;
      sprite.texture = tex;
    } else {
      sprite = new Sprite(tex);
      if (slot) parent.addChildAt(sprite, at);
      else parent.addChild(sprite);
    }
    // 0.5 lands on the visible stone for straights and rocks: resolveTexture
    // hands those back already trimmed to contentRect, so the anchor is the
    // stone's own centre and a resize grows it evenly in every direction rather
    // than off one end. Corners and endings carry no contentRect and arrive as
    // full padded tiles, where 0.5 is the authored attachment point — the vertex
    // for an elbow, the wall end for a cap — which is the point they should grow
    // about anyway, so it stays correct for them too. A faced straight drawn its tile's whole
    // height is anchored on its body's middle, so the body rides the spine as a corner's does.
    if (body) sprite.anchor.set(0.5, (body.y + spec.thicknessPx / 2) / body.tileH);
    else sprite.anchor.set(0.5);
    sprite.position.set(node.x, node.y);
    sprite.rotation = node.angle;
    const [sx, sy] = nodeSpriteScale(node, spec, wallWidth);
    sprite.scale.set(node.mirror ? -sx : sx, sy);
    sprite.tint = tint;
    // A corner or end cap cut out of a door's opening is masked over its whole tile.
    if (mask) drawStoneClip(mask, node, ...stoneHalves(node, spec, wallWidth));
    at++;
  }
  return at;
}

/** The label of a mitred stone's holder: its sprite, and the mask that cuts it. */
const CLIPPED_STONE = 'clipped-stone';

/**
 * A mitred stone's mask: a box well round the stone, cut by each of its half-planes,
 * so the art is cut along the bisector and never sheared.
 */
function drawStoneClip(g: Graphics, node: WallNode, halfLen: number, halfThick: number): void {
  const ux = Math.cos(node.angle);
  const uy = Math.sin(node.angle);
  const a = halfLen + halfThick;
  const b = 2 * halfThick;
  let poly: [number, number][] = [[a, b], [-a, b], [-a, -b], [a, -b]].map(([p, q]): [number, number] => [
    node.x + ux * p - uy * q,
    node.y + uy * p + ux * q,
  ]);
  for (const c of node.clips ?? []) {
    const side = ([x, y]: [number, number]) => (x - c.x) * c.nx + (y - c.y) * c.ny;
    const out: [number, number][] = [];
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k];
      const q = poly[(k + 1) % poly.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const f = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
      }
    }
    poly = out;
  }
  g.clear();
  if (poly.length >= 3) g.poly(poly.flat()).fill({ color: 0xffffff });
}

/** Drop the tail of the pool a shorter layout no longer needs. */
function trimTo(parent: Container, count: number): void {
  while (parent.children.length > count) {
    // A mitred stone takes its sprite and mask with it.
    parent.removeChildAt(parent.children.length - 1).destroy({ children: true });
  }
}

/**
 * Shortest stretch of wall still worth a stone, as a fraction of the band
 * thickness. Below this a fragment reads as a smear rather than masonry — the
 * judgement `fillRun`'s MIN_PIECE_SCALE makes about a piece, made here about the
 * run it would have to fill.
 */
const MIN_RUN_FRAC = 0.5;

/**
 * How far below its natural length a stone may be squeezed to fit a run before
 * the run is refilled with smaller stones instead.
 *
 * The squeeze exists so a door never leaves bare floor beside it, but it was
 * unbounded: on stone-slate at the default wall width the longest straight is
 * nearly five cells, so a one-and-a-half-cell residual run drew it at 0.30 of
 * its natural length and a 0.4-cell run at 0.08 — hairline slivers whose ink
 * outlines pile onto each other instead of the continuous clean segments the
 * art guide asks for. Above this fraction a squeezed stone still reads as
 * masonry; below it the run wants different stones, not a thinner one.
 */
const MIN_FIT_FRAC = 0.65;

/** Quantised world point, so the same run found from two stones keys alike. */
function runKey(x0: number, y0: number, x1: number, y1: number): string {
  const q = (v: number): number => Math.round(v * 1e4);
  // Normalised end-for-end: two stones facing opposite ways along one wall walk
  // the same run from opposite directions.
  const [ax, ay, bx, by] =
    q(x0) < q(x1) || (q(x0) === q(x1) && q(y0) <= q(y1))
      ? [x0, y0, x1, y1]
      : [x1, y1, x0, y0];
  return `${q(ax)}:${q(ay)}:${q(bx)}:${q(by)}`;
}

/** One stone's claim on one run, in that stone's own axis coordinates. */
interface RunClaim {
  node: WallNode;
  cos: number;
  sin: number;
  halfLength: number;
  a: number;
  b: number;
  /** Index of the claiming stone in the input, to keep the draw order. */
  order: number;
}

/**
 * Cut the stones a door opening passes through.
 *
 * The hard part is that a stone can be much longer than a door. stone-slate's
 * longest straight is 600px of content on a 61px band, so at the default wall
 * width it is nearly five CELLS long — more than half a nine-cell wall. A
 * one-cell door on that wall does not land between two stones, it lands inside
 * one, with cells of that same stone still covering wall on either side.
 *
 * So a stone is not treated as a unit that must end up wholly outside the
 * opening. The wall is cut into the runs the openings leave, and each stone is
 * placed into every run its own body reaches: kept whole and slid flush to the
 * run's edge where the run can take it, squeezed along the spine to fit where it
 * cannot, and emitted twice when a door splits it and both sides still hold
 * enough of it to be worth drawing. The runs are bounded by the wall's own ends,
 * so nothing can be pushed off the end of the wall it belongs to.
 *
 * Squeezing lands on `scale`, the run-fit axis, so a fitted stone keeps the
 * band's thickness instead of being smeared across it.
 *
 * Copies, never mutates — the node arrays are shared with the overlay — and
 * carries `t` across unchanged, because that is the anchor every hand edit on
 * the wall is keyed to.
 *
 * Exported for the unit test; the renderer is its only real caller.
 */
export function withoutDoorGaps(
  nodes: WallNode[],
  gaps: DoorGap[],
  specById: Map<string, WallPieceSpec>,
  wallWidth: number,
  /**
   * The two ends of an open wall, world units, so a stone pushed clear of an
   * opening is held inside the wall it belongs to. On a closed ring, the ends of
   * the side each stone stands on (see {@link ringSideEnds}), so a stone pushed
   * clear of a door stays between that side's corners.
   */
  wallEnds?: [[number, number], [number, number]] | ((node: WallNode) => [[number, number], [number, number]] | undefined),
): WallNode[] {
  if (gaps.length === 0) return nodes;

  const minRun = wallWidth * MIN_RUN_FRAC;
  const straights = [...specById.values()].filter((s) => s.role === 'straight');
  // Runs are found stone by stone, on each stone's own axis, so one stretch of
  // wall is found once per stone that reaches it. Collected under a world-space
  // key so the run is decided once, for all of them together.
  const byRun = new Map<string, RunClaim[]>();
  // Stones lap over their neighbours by design, so which one is drawn last is
  // visible. Every batch keeps the index of the earliest stone it came from and
  // the batches are laid out in that order, so the shingling still runs the way
  // the wall does.
  const batches: { order: number; made: WallNode[] }[] = [];

  for (const [index, node] of nodes.entries()) {
    const spec = specById.get(node.pieceId);
    // Same length the sprite will be drawn at — nodeSpriteScale's along-spine
    // factor times the piece's own length is exactly this.
    const halfLength = spec
      ? (pieceWorldLength(spec, wallWidth) * node.scale * node.sizeScale) / 2
      : 0;

    const cos = Math.cos(node.angle);
    const sin = Math.sin(node.angle);

    // Every opening on this wall, as an interval on the stone's own axis with
    // the stone's centre at zero.
    const cuts: [number, number][] = [];
    // Whether any of them actually passes through this stone's body, which is a
    // different question from which of them bound its runs. Openings that reach
    // the stone decide whether it is rearranged at all; every opening on the
    // wall bounds the runs it may be rearranged into, because a stone slides
    // along its run to sit flush against the opening that cut it and a run
    // bounded only by the openings already touching the stone runs straight
    // through the next door along — which is what put a full-size stone across
    // a second doorway.
    let touched = false;
    for (const gap of gaps) {
      const dx = gap.position[0] - node.x;
      const dy = gap.position[1] - node.y;
      const along = dx * cos + dy * sin;
      const across = -dx * sin + dy * cos;
      // A door on the far side of a room projects onto this stone's axis just as
      // happily as one on its own edge. The perpendicular distance is what says
      // which edge the gap belongs to, so it is checked first.
      if (Math.abs(across) > wallWidth) continue;
      const half = gap.width / 2;
      if (Math.abs(along) < halfLength + half) touched = true;
      cuts.push([along - half, along + half]);
    }
    // Untouched by every opening, so it comes out as the very same object it
    // went in as. End caps and cornerstones live here: they are placed on an
    // authored anchor — the wall's own endpoint, the vertex — and straddle it on
    // purpose, so a door elsewhere on the wall must not slide them inboard.
    if (!touched) { batches.push({ order: index, made: [node] }); continue; }
    cuts.sort((a, b) => a[0] - b[0]);

    // The wall's own ends, projected onto this stone's axis. Projection rather
    // than arc length because a stone is not always laid facing along the spine
    // — an opening cap is turned to face out of the wall, a cornerstone on a
    // sharp turn lies square across it — and an arc-length bound would then hold
    // the stone inside a wall running the other way.
    let lo = -Infinity;
    let hi = Infinity;
    const ends = typeof wallEnds === 'function' ? wallEnds(node) : wallEnds;
    if (ends) {
      const p0 = (ends[0][0] - node.x) * cos + (ends[0][1] - node.y) * sin;
      const p1 = (ends[1][0] - node.x) * cos + (ends[1][1] - node.y) * sin;
      lo = Math.min(p0, p1);
      hi = Math.max(p0, p1);
    }

    // What is left of the wall once every opening is taken out of it.
    const runs: [number, number][] = [];
    let cursor = lo;
    for (const [a, b] of cuts) {
      const end = Math.min(a, hi);
      if (end > cursor) runs.push([cursor, end]);
      if (b > cursor) cursor = b;
    }
    if (cursor < hi) runs.push([cursor, hi]);

    for (const [a, b] of runs) {
      // How much of this stone's own body the run holds. A run the stone barely
      // reaches into is its neighbour's to fill, not its.
      if (Math.min(b, halfLength) - Math.max(a, -halfLength) < minRun) continue;
      claim(runKey(node.x + cos * a, node.y + sin * a, node.x + cos * b, node.y + sin * b), {
        node, cos, sin, halfLength, a, b, order: index,
      });
    }
  }

  for (const claims of byRun.values()) {
    const order = claims[0].order;

    // A run at least as long as one of its stones is tiled by whole stones, the
    // way the layout pass drew it — nothing to reconsider.
    if (claims.some((c) => c.b - c.a >= 2 * c.halfLength)) {
      batches.push({ order, made: claims.map(place) });
      continue;
    }

    // Every stone here is longer than the run, and a squeezed stone spans the
    // whole run on its own — so emitting one per claim stacks identical slabs of
    // ink on one patch of wall. One stone covers it; the rest are redundant.
    // Take the one that has to give up least.
    const best = claims.reduce((a, c) =>
      (c.b - c.a) / (2 * c.halfLength) > (a.b - a.a) / (2 * a.halfLength) ? c : a,
    );
    batches.push({
      order,
      made:
        (best.b - best.a) / (2 * best.halfLength) >= MIN_FIT_FRAC
          ? [place(best)]
          : // Too short for even the smallest stone that reaches it. Squeezing
            // anyway is what drew the sliver comb, so the run gets stones chosen
            // to suit it instead — fewer of them, each near its natural length.
            refill(best),
    });
  }

  batches.sort((p, q) => p.order - q.order);
  return batches.flatMap((b) => b.made);

  function claim(key: string, c: RunClaim): void {
    const at = byRun.get(key);
    if (at) at.push(c);
    else byRun.set(key, [c]);
  }

  /** Today's placement: whole and slid flush where it fits, squeezed where not. */
  function place(c: RunClaim): WallNode {
    const { node, cos, sin, halfLength, a, b } = c;
    const room = b - a;
    const fits = room >= 2 * halfLength;
    // Whole stone, as near home as the run allows — which is what keeps a long
    // run exact and its stones full size. Squeezed onto the run when the run is
    // shorter than the stone, because the alternative is the bug this replaced:
    // a cell and a half of bare floor beside every door.
    const shift = fits
      ? Math.min(Math.max(0, a + halfLength), b - halfLength)
      : (a + b) / 2;
    const squeeze = fits ? 1 : room / (2 * halfLength);

    return shift === 0 && squeeze === 1
      ? node
      : {
          ...node,
          x: node.x + cos * shift,
          y: node.y + sin * shift,
          // ponytail: a door through the middle of a long stone still emits it
          // once per side. Overlapping masonry is what this pack draws anyway;
          // dedupe if the sprite count ever shows up in a profile.
          scale: node.scale * squeeze,
        };
  }

  /** Re-lay one short run out of whatever straights the set actually has. */
  function refill(c: RunClaim): WallNode[] {
    const { node, cos, sin, a, b } = c;
    const room = b - a;
    const sx = node.x + cos * a;
    const sy = node.y + sin * a;
    // Stable in the wall's own frame, so the run redraws identically every time.
    const seed = (Math.round(sx * 1e3) * 73856093) ^ (Math.round(sy * 1e3) * 19349663);
    const filled = fillRun(room, straights, wallWidth, DEFAULT_WALL_OVERLAP, seed >>> 0, 0);
    if (filled.length === 0) return [place(c)];

    const made: WallNode[] = [];
    let along = 0;
    for (const { piece, scale } of filled) {
      const wl = pieceWorldLength(piece, wallWidth) * scale;
      made.push({
        ...node,
        x: sx + cos * (along + wl / 2),
        y: sy + sin * (along + wl / 2),
        pieceId: piece.id,
        scale,
        // A refilled fragment is a fresh piece, not the donor resized, so the
        // donor's own hand-resize does not carry onto it.
        sizeScale: 1,
        kind: 'straight',
        // ponytail: the whole run inherits the donor's t. Nothing downstream
        // reads t off this function's output — placeNodes ignores it and the
        // node overlay recomputes its own layout — so distinct values would buy
        // nothing today. Interpolate if an edit handle ever keys off these.
      });
      along += wl * (1 - DEFAULT_WALL_OVERLAP);
    }
    return made;
  }
}

/**
 * How far a continuous set's band runs on past a door gap's edge, cells: under the frame post
 * standing there, so the post's soft painted edge never shows floor between it and the wall.
 */
export const GAP_TUCK = 0.01;

/**
 * A door's opening in a wall of a continuous set: along the door's stretch from `a` (unit `u`),
 * `s0` to `s1` (the gap tucked `GAP_TUCK` under its posts), and `h` either side of the line, half
 * the width of the wall the door hangs on. `host` names that wall (its id, or `ring:{i}`).
 */
export interface DoorBox {
  ax: number;
  ay: number;
  ux: number;
  uy: number;
  s0: number;
  s1: number;
  h: number;
  host?: string;
}

/** The opening (`DoorBox`) each of `gaps` makes in a wall `wallWidth` wide laid along `spine`. */
export function doorBoxes(gaps: readonly DoorGap[], spine: readonly [number, number][], closed: boolean, wallWidth: number, host?: string): DoorBox[] {
  if (gaps.length === 0) return [];
  const n = closed && isClosedSpine(spine as [number, number][]) ? spine.length - 1 : spine.length;
  const segs = closed ? n : n - 1;
  const dirAt = (k: number): [number, number] | null => {
    const [a, b] = [spine[k], spine[(k + 1) % n]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return L > 1e-9 ? [(b[0] - a[0]) / L, (b[1] - a[1]) / L] : null;
  };
  const boxes: DoorBox[] = [];
  for (const g of gaps) {
    let best = { d: Infinity, k: -1, s: 0 };
    for (let k = 0; k < segs; k++) {
      const u = dirAt(k);
      if (!u) continue;
      const a = spine[k];
      const L = Math.hypot(spine[(k + 1) % n][0] - a[0], spine[(k + 1) % n][1] - a[1]);
      const s = Math.max(0, Math.min(L, (g.position[0] - a[0]) * u[0] + (g.position[1] - a[1]) * u[1]));
      const d = Math.hypot(g.position[0] - a[0] - u[0] * s, g.position[1] - a[1] - u[1] * s);
      if (d < best.d) best = { d, k, s };
    }
    if (best.k < 0 || best.d > wallWidth) continue;
    const u = dirAt(best.k)!;
    const a = spine[best.k];
    const half = g.width / 2;
    // Not held off a corner: the opening wins over the join and the leg round it.
    const s0 = best.s - half + GAP_TUCK;
    const s1 = best.s + half - GAP_TUCK;
    if (s1 > s0) boxes.push({ ax: a[0], ay: a[1], ux: u[0], uy: u[1], s0, s1, h: wallWidth / 2, ...(host !== undefined && { host }) });
  }
  return boxes;
}

/**
 * Half a stone's drawn length and thickness, cells: its box. A corner or an end cap has no
 * content rect and is drawn as its whole padded tile, taken as square.
 */
function stoneHalves(node: WallNode, spec: WallPieceSpec, wallWidth: number): [number, number] {
  const [sx, sy] = nodeSpriteScale(node, spec, wallWidth);
  const padded = spec.role === 'corner' || spec.role === 'ending';
  return [(spec.lengthPx * sx) / 2, ((padded ? spec.lengthPx : spec.thicknessPx) * sy) / 2];
}

/** Below this area (cells²) what a stone's box keeps under its clips draws nothing. */
const EMPTY_AREA = 1e-6;

/** Whether a stone's box (`halves` about its pose) keeps any area under `clips`. */
function keepsArea(node: WallNode, [halfLen, halfThick]: [number, number], clips: readonly WallClip[]): boolean {
  const ux = Math.cos(node.angle);
  const uy = Math.sin(node.angle);
  let poly: [number, number][] = [[halfLen, halfThick], [-halfLen, halfThick], [-halfLen, -halfThick], [halfLen, -halfThick]].map(([p, q]): [number, number] => [
    node.x + ux * p - uy * q,
    node.y + uy * p + ux * q,
  ]);
  for (const c of clips) {
    const side = ([x, y]: [number, number]) => (x - c.x) * c.nx + (y - c.y) * c.ny;
    const out: [number, number][] = [];
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k];
      const q = poly[(k + 1) % poly.length];
      const sp = side(p);
      const sq = side(q);
      if (sp >= 0) out.push(p);
      if (sp >= 0 !== sq >= 0) {
        const f = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
      }
    }
    poly = out;
    if (poly.length < 3) return false;
  }
  let area = 0;
  for (let k = 0; k < poly.length; k++) {
    const [x0, y0] = poly[k];
    const [x1, y1] = poly[(k + 1) % poly.length];
    area += x0 * y1 - x1 * y0;
  }
  return Math.abs(area) / 2 > EMPTY_AREA;
}

/**
 * Cut a continuous set's run (`nodes`, laid along `spine`) at each door opening on it (`gaps`),
 * and out of every other door's opening on the layer it reaches into (`others`, `doorBoxes`).
 *
 * A continuous set is one band along each stretch, so its stones are not moved or squeezed to
 * clear a door the way `withoutDoorGaps` shuffles hand-set masonry: each stone the opening
 * crosses is cut on the opening's edge, a half-plane clip drawn by the stone's mask, and kept on
 * each side that still shows. The band therefore runs right up to the gap's edge (the posts'
 * outer faces), tucked `GAP_TUCK` under them, on every width and every slant, and nothing else
 * is left in the opening.
 *
 * The opening wins over everything else too: a corner join, the leg round a corner, another wall
 * ending on the corner or on the door's wall. Any other stone whose box reaches into the opening
 * (the gap along the door's line, the door's wall's width across it) is cut out of it and kept
 * everywhere else, as up to four pieces under half-planes: beyond either edge, and beside the
 * opening on either side of its line. A stone that reaches no opening comes back as itself.
 */
export function clipDoorGaps(
  nodes: WallNode[],
  gaps: readonly DoorGap[],
  spine: readonly [number, number][],
  closed: boolean,
  specById: Map<string, WallPieceSpec>,
  wallWidth: number,
  others: readonly DoorBox[] = [],
): WallNode[] {
  const own = doorBoxes(gaps, spine, closed, wallWidth);
  const cuts = others.length ? [...own, ...others] : own;
  if (cuts.length === 0) return nodes;

  const out: WallNode[] = [];
  for (const node of nodes) {
    const spec = specById.get(node.pieceId);
    if (!spec) {
      out.push(node);
      continue;
    }
    const halves = stoneHalves(node, spec, wallWidth);
    const half = (pieceWorldLength(spec, wallWidth) * node.scale * node.sizeScale) / 2;
    const reach = Math.hypot(halves[0], halves[1]);
    const cos = Math.cos(node.angle);
    const sin = Math.sin(node.angle);
    let pieces = [node];
    for (const c of cuts) {
      const along = (node.x - c.ax) * c.ux + (node.y - c.ay) * c.uy;
      const across = -(node.x - c.ax) * c.uy + (node.y - c.ay) * c.ux;
      // A stone lying along the opening's own line: cut on its two edges.
      if (node.kind !== 'corner' && Math.abs(cos * c.uy - sin * c.ux) <= 1e-3 && Math.abs(across) <= wallWidth / 4) {
        if (along + half <= c.s0 || along - half >= c.s1) continue;
        const next: WallNode[] = [];
        for (const p of pieces) {
          // A piece already cut by another opening (a door on a drawn wall laid over a ring's
          // edge cuts both) keeps only what still shows.
          const keep = (q: WallNode) => p === node || keepsArea(q, halves, q.clips!);
          if (along - half < c.s0 - 1e-6) {
            const q = { ...p, clips: [...(p.clips ?? []), { x: c.ax + c.ux * c.s0, y: c.ay + c.uy * c.s0, nx: -c.ux, ny: -c.uy }] };
            if (keep(q)) next.push(q);
          }
          if (along + half > c.s1 + 1e-6) {
            const q = { ...p, clips: [...(p.clips ?? []), { x: c.ax + c.ux * c.s1, y: c.ay + c.uy * c.s1, nx: c.ux, ny: c.uy }] };
            if (keep(q)) next.push(q);
          }
        }
        pieces = next;
        continue;
      }
      // Any other stone: out of the box only, where its box reaches in.
      if (along + reach <= c.s0 || along - reach >= c.s1 || Math.abs(across) - reach >= c.h) continue;
      const near: WallClip = { x: c.ax + c.ux * c.s0, y: c.ay + c.uy * c.s0, nx: -c.ux, ny: -c.uy };
      const far: WallClip = { x: c.ax + c.ux * c.s1, y: c.ay + c.uy * c.s1, nx: c.ux, ny: c.uy };
      const inside: WallClip[] = [
        { ...near, nx: c.ux, ny: c.uy },
        { ...far, nx: -c.ux, ny: -c.uy },
      ];
      const box: WallClip[] = [
        ...inside,
        { x: c.ax + c.uy * c.h, y: c.ay - c.ux * c.h, nx: -c.uy, ny: c.ux },
        { x: c.ax - c.uy * c.h, y: c.ay + c.ux * c.h, nx: c.uy, ny: -c.ux },
      ];
      const sides: WallClip[][] = [
        [near],
        [far],
        [...inside, { x: c.ax - c.uy * c.h, y: c.ay + c.ux * c.h, nx: -c.uy, ny: c.ux }],
        [...inside, { x: c.ax + c.uy * c.h, y: c.ay - c.ux * c.h, nx: c.uy, ny: -c.ux }],
      ];
      const next: WallNode[] = [];
      for (const p of pieces) {
        const clips = p.clips ?? [];
        if (!keepsArea(p, halves, [...clips, ...box])) {
          next.push(p);
          continue;
        }
        for (const side of sides) {
          const cut = [...clips, ...side];
          if (keepsArea(p, halves, cut)) next.push({ ...p, clips: cut });
        }
      }
      pieces = next;
    }
    out.push(...pieces);
  }
  return out;
}

/** Whether a stone's box (`halves` about its pose) lies wholly inside every one of `clips`. */
function boxWithin(node: WallNode, [halfLen, halfThick]: [number, number], clips: readonly WallClip[]): boolean {
  const ux = Math.cos(node.angle);
  const uy = Math.sin(node.angle);
  for (const [p, q] of [[halfLen, halfThick], [-halfLen, halfThick], [-halfLen, -halfThick], [halfLen, -halfThick]]) {
    const x = node.x + ux * p - uy * q;
    const y = node.y + uy * p + ux * q;
    if (clips.some((c) => (x - c.x) * c.nx + (y - c.y) * c.ny < -1e-9)) return false;
  }
  return true;
}

/**
 * A continuous run carried on past its end by `cut.extend`, to fill the corner it makes with the
 * wall it meets: copies of its end stone, laid on along the end's way out, each tucked under the
 * last as the run's own stones are. None of the run's own stones moves.
 */
function runOn(nodes: WallNode[], cut: EndCut, specById: Map<string, WallPieceSpec>, wallWidth: number): WallNode[] {
  let at = -1;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.kind !== 'straight' || !specById.has(n.pieceId)) continue;
    if (at < 0 || (cut.end === 1 ? n.t > nodes[at].t : n.t < nodes[at].t)) at = i;
  }
  if (at < 0) return nodes;
  const stone = nodes[at];
  const [halfLen, halfThick] = stoneHalves(stone, specById.get(stone.pieceId)!, wallWidth);
  const along = Math.abs(Math.cos(stone.angle) * cut.dx + Math.sin(stone.angle) * cut.dy);
  // How far past the end the end stone already reaches, and how far it has to.
  const reaches = (stone.x - cut.x) * cut.dx + (stone.y - cut.y) * cut.dy + halfLen * along + halfThick * Math.sqrt(Math.max(0, 1 - along * along));
  const short = cut.extend + wallWidth * 0.1 - reaches;
  if (short <= 0) return nodes;
  const step = 2 * halfLen * (1 - DEFAULT_WALL_OVERLAP);
  const copies: WallNode[] = [];
  for (let k = 1; copies.length < 8; k++) {
    const shift = Math.min(k * step, short);
    copies.push({ ...stone, x: stone.x + cut.dx * shift, y: stone.y + cut.dy * shift, clips: undefined });
    if (shift >= short) break;
  }
  const out = [...nodes];
  out.splice(cut.end === 1 ? at + 1 : at, 0, ...(cut.end === 1 ? copies : copies.reverse()));
  return out;
}

/**
 * A drawn wall's art where its ends meet other walls (`findWallMeetings`): near each meeting,
 * what lies outside the cut's `keep` is taken away. Stones are cut exactly on the cut's lines, the
 * half-plane clips `clipDoorGaps` draws, and one with nothing left is left out; nothing is squeezed
 * or moved. A continuous set's run is carried on to fill a corner first (`runOn`).
 */
export function cutAtEnds(nodes: WallNode[], cuts: readonly EndCut[], specById: Map<string, WallPieceSpec>, wallWidth: number, continuous: boolean): WallNode[] {
  let out = nodes;
  for (const cut of cuts) {
    if (continuous && cut.extend > 0) out = runOn(out, cut, specById, wallWidth);
    const next: WallNode[] = [];
    for (const node of out) {
      const spec = specById.get(node.pieceId);
      if (!spec) {
        next.push(node);
        continue;
      }
      const halves = stoneHalves(node, spec, wallWidth);
      if (Math.hypot(node.x - cut.x, node.y - cut.y) > cut.reach + Math.hypot(halves[0], halves[1])) {
        next.push(node);
        continue;
      }
      if (cut.keep.some((k) => boxWithin(node, halves, k))) {
        next.push(node);
        continue;
      }
      const clips = node.clips ?? [];
      for (const k of cut.keep) {
        const kept = [...clips, ...k];
        if (keepsArea(node, halves, kept)) next.push({ ...node, clips: kept });
      }
    }
    out = next;
  }
  return out;
}

/**
 * The end caps either side of each opening (`gaps`) in a wall of a continuous set (`set`) whose
 * doors have no jambs of their own (no door kit for `setId`): the set's own end piece, as a wall
 * wears at a free end, on each side of the opening that still has wall, facing into it. None for
 * a set with no end piece, or one whose doors bring their jambs.
 */
export function gapEndings(gaps: readonly DoorGap[], spine: readonly [number, number][], closed: boolean, set: ResolvedSet, setId: string | undefined, wallWidth: number): WallNode[] {
  if (gaps.length === 0 || !set.continuous || doorKitFor(setId)) return [];
  const ending = set.specs.find((p) => p.role === 'ending');
  if (!ending) return [];
  const n = spine.length;
  const segs = closed ? n : n - 1;
  const out: WallNode[] = [];
  for (const g of gaps) {
    // The wall's way at the opening, off the stretch of spine it lies on.
    let best = { d: Infinity, k: -1, t: 0 };
    for (let k = 0; k < segs; k++) {
      const [a, b] = [spine[k], spine[(k + 1) % n]];
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const L2 = dx * dx + dy * dy;
      if (L2 < 1e-12) continue;
      const t = Math.max(0, Math.min(1, ((g.position[0] - a[0]) * dx + (g.position[1] - a[1]) * dy) / L2));
      const d = Math.hypot(g.position[0] - a[0] - dx * t, g.position[1] - a[1] - dy * t);
      if (d < best.d) best = { d, k, t };
    }
    if (best.k < 0 || best.d > wallWidth) continue;
    const [a, b] = [spine[best.k], spine[(best.k + 1) % n]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const [ux, uy] = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
    const angle = Math.atan2(uy, ux);
    const half = g.width / 2;
    const along = best.t * L;
    // Wall left before the opening, and after it, on this stretch or past its corner.
    const before = along - half > 1e-6 || best.k > 0 || closed;
    const after = along + half < L - 1e-6 || best.k < segs - 1 || closed;
    // Each finished face on an edge of the opening, its stone running back into the wall that side.
    if (before) out.push({ t: 0, x: g.position[0] - ux * half, y: g.position[1] - uy * half, ...endingPose(angle, -1, true, set.faced), pieceId: ending.id, scale: 1, sizeScale: 1, kind: 'ending' });
    if (after) out.push({ t: 0, x: g.position[0] + ux * half, y: g.position[1] + uy * half, ...endingPose(angle, 1, true, set.faced), pieceId: ending.id, scale: 1, sizeScale: 1, kind: 'ending' });
  }
  return out;
}

/** A stone this far off a side, or turned this far from it (sine), does not stand on it. */
const ON_SIDE = 0.5;
const SIDE_SIN = 0.17;

/**
 * For a closed ring: the two corners of the side a stone stands on (its axis along the side,
 * its middle near it), for `withoutDoorGaps` to hold the stone between. A stone on no side (a
 * corner piece turned across one) has none, and slides as it always did.
 */
export function ringSideEnds(poly: Polygon): (node: WallNode) => [[number, number], [number, number]] | undefined {
  return (node) => {
    let best: { d: number; ends: [[number, number], [number, number]] } | undefined;
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k];
      const b = poly[(k + 1) % poly.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (L < 1e-9) continue;
      const t = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      if (Math.abs(t[0] * Math.sin(node.angle) - t[1] * Math.cos(node.angle)) > SIDE_SIN) continue;
      const s = Math.max(0, Math.min(L, (node.x - a[0]) * t[0] + (node.y - a[1]) * t[1]));
      const d = Math.hypot(node.x - a[0] - t[0] * s, node.y - a[1] - t[1] * s);
      if (d <= ON_SIDE && (!best || d < best.d)) best = { d, ends: [[a[0], a[1]], [b[0], b[1]]] };
    }
    return best?.ends;
  };
}

interface ResolvedSet {
  specs: WallPieceSpec[];
  specById: Map<string, WallPieceSpec>;
  /** The art carries its own colour: drawn untinted (see `wallSetHasTag`). */
  colored: boolean;
  /** The wall is one outlined band: odd turns are capped, not fanned (LayoutOptions.continuous). */
  continuous: boolean;
  /** One long side of its wall is decorated: the wall is laid with its floor on the left (`facedRings`). */
  faced: boolean;
  /** A continuous set's joint pieces for where walls meet, scaled like a corner. */
  joints: Map<'tee' | 'cross', WallPieceSpec>;
}

/**
 * A wall set has a trait (`colored`, `continuous`) when any of its straights carries
 * the tag. Read off the straights the specs are built from, the same rule
 * `isColoredSet` applies to a wall set's art.
 */
function wallSetHasTag(setId: string, tag: string): boolean {
  return getWallPieces(setId, 'straight').some((e) => e.tags.includes(tag));
}

/** Whether a wall set is one outlined band (`LayoutOptions.continuous`): what the node handles lay it with. */
export function isContinuousSet(setId: string | undefined): boolean {
  return !!setId && wallSetHasTag(setId, 'continuous');
}

/**
 * Whether one long side of a wall set's wall is decorated (`faced`): plaster or bark outside,
 * plain wood in. Its rings are laid with the floor on the left (`facedRings`); a drawn wall
 * carries the decorated side on the right of the way it was drawn.
 */
export function isFacedSet(setId: string | undefined): boolean {
  return !!setId && wallSetHasTag(setId, 'faced');
}

/**
 * Every ring wound so the floor is on the left of travel: the hand a faced set is laid with, so
 * the decorated side its straights carry on their right faces away from the floor. Found from the
 * floor the ring bounds, never from the order its points were clicked in, so a DM's copy and a
 * player's lay the same faces.
 */
export function facedRings(polygons: Polygon[]): Polygon[] {
  return orientRings(polygons).map((ring) => (ring.length < 3 ? ring : [...ring].reverse()));
}

/** A continuous set's tee and cross pieces, scaled against the set's band like a corner. */
function jointSpecs(setId: string): Map<'tee' | 'cross', WallPieceSpec> {
  const out = new Map<'tee' | 'cross', WallPieceSpec>();
  const bandPx = referenceBandPx(setId);
  for (const e of getWallPieces(setId, 'joint')) {
    for (const kind of ['tee', 'cross'] as const) {
      if (!out.has(kind) && e.tags.includes(kind)) out.set(kind, toSpec({ ...e, contentRect: undefined }, 'joint', bandPx));
    }
  }
  return out;
}

/**
 * A joint piece to lay where two walls meet, in the look of the wall it is found from.
 * `width` is the width across the piece's own x-arm (a tee's bar, the wall ended on; a
 * cross's first wall); `stretch` is the other wall's width over it, so the piece's other
 * arm comes out at that wall's width.
 */
interface LaidJoint {
  spec: WallPieceSpec;
  set: ResolvedSet;
  x: number;
  y: number;
  angle: number;
  width: number;
  stretch: number;
  tint: string;
  /** A tee at a turn of the wall it ends on: only the ending wall's side is laid (`WallJoint.half`). */
  half?: boolean;
}

/** Half tees' textures, by piece and kept width (see `halfTeeTexture`). */
const halfTees = new Map<string, { tex: Texture; src: Texture }>();

/**
 * A tee's texture cut to the part a half tee lays: the rows on the stem's side of the bar's
 * centre line (the tile's middle row; the stem is +y as authored), and `halfPx` either side of
 * the stem's centre along the bar. Anchored at (0.5, 0), it lands where that part of the whole
 * piece does.
 */
function halfTeeTexture(id: string, full: Texture, halfPx: number): Texture {
  const key = `${id}|${Math.round(halfPx * 100)}`;
  const hit = halfTees.get(key);
  if (hit && hit.src === full) return hit.tex;
  const f = full.frame;
  const tex = new Texture({ source: full.source, frame: new Rectangle(f.x + f.width / 2 - halfPx, f.y + f.height / 2, 2 * halfPx, f.height / 2) });
  halfTees.set(key, { tex, src: full });
  return tex;
}

/**
 * A continuous set's cover stones drawn after the rest, so each covers the join of
 * the straights beneath it. Only the draw order: the node list keeps its spine order.
 */
function capsLast(nodes: WallNode[]): WallNode[] {
  return [...nodes.filter((n) => n.kind !== 'fan'), ...nodes.filter((n) => n.kind === 'fan')];
}

/** How light a wall's stones draw in the editor when light passes through it. */
export const WALL_MARK_ALPHA: Record<Exclude<WallTypeGroup, 'solid'>, number> = { window: 0.5, open: 0.22 };
/** The dashed spine an open wall gets in the editor: neutral ink, readable on light and dark floors. */
const MARK_INK = 0x7a7a7a;
const MARK_DASH = 0.3;
const MARK_GAP = 0.2;
const MARK_STROKE = 0.07;

interface MarkParts {
  window: Container;
  open: Container;
  lines: Graphics;
}

/**
 * The editor-only look of walls that let light through, in its own container above the
 * stones: their stones drawn lighter (a window a little, an open wall a lot) and an open
 * wall's spine dashed. Built on first use; `authoredWallMarks` holds it at the authored
 * look for an export.
 */
function markParts(marks: Container): MarkParts {
  if (marks.children.length !== 3) {
    for (const c of marks.removeChildren()) c.destroy({ children: true });
    const window = new Container();
    window.label = 'wall-marks-window';
    const open = new Container();
    open.label = 'wall-marks-open';
    const lines = new Graphics();
    lines.label = 'wall-marks-lines';
    marks.addChild(window, open, lines);
  }
  const [window, open, lines] = marks.children as [Container, Container, Graphics];
  return { window, open, lines };
}

function applyMarkAlpha(parts: MarkParts): void {
  parts.window.alpha = WALL_MARK_ALPHA.window;
  parts.open.alpha = WALL_MARK_ALPHA.open;
  parts.lines.visible = true;
}

/** Puts a layer's wall marks at the authored look (full stones, no dashes) until the undo is called. */
export function authoredWallMarks(marks: Container): () => void {
  if (marks.children.length !== 3) return () => {};
  const parts = markParts(marks);
  parts.window.alpha = 1;
  parts.open.alpha = 1;
  parts.lines.visible = false;
  return () => applyMarkAlpha(parts);
}

/** Dashes along a polyline, the pattern carried across its corners. */
export function dashSpine(g: Graphics, points: [number, number][], dash = MARK_DASH, gap = MARK_GAP): void {
  let on = true;
  let left = dash;
  for (let i = 0; i + 1 < points.length; i++) {
    let [x, y] = points[i];
    const [bx, by] = points[i + 1];
    let seg = Math.hypot(bx - x, by - y);
    if (seg < 1e-9) continue;
    const ux = (bx - x) / seg;
    const uy = (by - y) / seg;
    while (seg > 1e-9) {
      const step = Math.min(left, seg);
      if (on) {
        g.moveTo(x, y);
        g.lineTo(x + ux * step, y + uy * step);
      }
      x += ux * step;
      y += uy * step;
      seg -= step;
      left -= step;
      if (left <= 1e-9) {
        on = !on;
        left = on ? dash : gap;
      }
    }
  }
}

export interface RenderNodeWallsOptions {
  /**
   * The style each floor ring draws with, by ring index (see `ringStyles`): a floor a
   * preset pinned keeps its outline's set, tint and width. The layer style when absent.
   */
  ringStyles?: readonly DungeonStyle[];
  /**
   * The style of each edge of each ring (see `edgeStyles`): null for a ring whose edges
   * all take its ring style, which then lays out exactly as without this option. Set
   * where a room or area pins a wall look on part of the ring.
   */
  edgeStyles?: readonly (readonly DungeonStyle[] | null)[];
  /**
   * The editor's wall-mark container. When given, walls that let light through draw their
   * stones lighter into it, and open walls get a dashed spine. Without it (the table, a
   * host with no editor desk) every wall draws as authored.
   */
  marks?: Container;
  /**
   * The layer's opening regions (`DungeonLayer.caveOpenings`): a band ring's rock stops along
   * the stretches of it inside one (`ringOpeningGaps`), as it does at a door.
   */
  openings?: readonly Polygon[];
  /**
   * The floor a cave band stands on, by ring index (-1 for a drawn wall), for the
   * ground strip behind its rock (see `ringFloorOf`). The ring's floor colour when absent.
   */
  floorOf?: (ring: number) => BandFloor;
  /** Called with each stone's texture id that is not decoded yet, so the host can redraw once it is. */
  waitFor?: (textureId: string) => void;
  /**
   * Called for each floor ring a measured band kit was laid round whole: the ring as the
   * walk took it (void on the left), what it laid, the ring's door gaps and the size. The
   * host fits the floor's paint to that rock (`bandFloorFit`) without walking it again.
   */
  onBandLaid?: (laid: { ring: Polygon; placed: WalkPlacement[]; gaps: DoorGap[]; size: number }) => void;
  /**
   * Called for every ring and run a measured band kit was laid along, floor rings, stretches of
   * a ring's edge and drawn walls alike: what it laid, whether it closes and the size. The host
   * lays the wall's floor shadow along it (wallShadow.ts).
   */
  onRockLaid?: (laid: { placed: WalkPlacement[]; closed: boolean; size: number }) => void;
  /**
   * Called for each stretch of a ring drawn edge by edge (`renderRingEdges`) that a measured band
   * kit was laid along: the stretch as drawn, in ring order (`likeEdgeRuns`), what it laid and the size.
   */
  onRunLaid?: (laid: { edge: [number, number][]; placed: WalkPlacement[]; size: number }) => void;
}

/**
 * Ring `poly` as runs of like edges (edge `e` runs from vertex `e` to `e + 1` and draws with
 * `looks[e]`): one per stretch of edges alike in set, width and tint, in ring order, starting at
 * an edge whose look differs from the one before it so no run straddles a seam. Each run's points
 * go from its first edge's start to its last edge's end.
 */
export function likeEdgeRuns<L extends Pick<WallLook, 'setId' | 'width' | 'tint'>>(poly: Polygon, looks: readonly L[]): { look: L; points: [number, number][] }[] {
  const n = poly.length;
  const key = (e: number): string => `${looks[e].setId ?? ''}|${looks[e].width}|${looks[e].tint}`;
  let start = 0;
  while (start < n && key(start) === key((start + n - 1) % n)) start++;
  if (start === n) start = 0;
  const runs: { look: L; points: [number, number][] }[] = [];
  for (let k = 0; k < n; ) {
    const e0 = (start + k) % n;
    let len = 1;
    while (k + len < n && key((start + k + len) % n) === key(e0)) len++;
    const points: [number, number][] = [];
    for (let j = 0; j <= len; j++) {
      const [x, y] = poly[(e0 + j) % n];
      points.push([x, y]);
    }
    k += len;
    runs.push({ look: looks[e0], points });
  }
  return runs;
}

/** The sets walls are laid with, resolved once each (see `ResolvedSet`): null for no set, or one with no pieces. */
function setResolver(): (id: string | undefined) => ResolvedSet | null {
  const specCache = new Map<string, ResolvedSet | null>();
  return (id) => {
    if (!id) return null;
    const hit = specCache.get(id);
    if (hit !== undefined) return hit;
    const specs = buildPieceSpecs(id);
    const continuous = specs.length > 0 && wallSetHasTag(id, 'continuous');
    const resolved = specs.length
      ? {
          specs,
          specById: new Map(specs.map((s) => [s.id, s])),
          colored: wallSetHasTag(id, 'colored'),
          continuous,
          faced: wallSetHasTag(id, 'faced'),
          joints: continuous ? jointSpecs(id) : new Map<'tee' | 'cross', WallPieceSpec>(),
        }
      : null;
    specCache.set(id, resolved);
    return resolved;
  };
}

/**
 * Render walls as composed sprite nodes.
 * No wallTextureSetId means invisible walls, same as before.
 */
export function renderNodeWalls(
  wallsContainer: Container,
  polygons: Polygon[],
  standaloneWalls: WallSegment[],
  style: DungeonStyle,
  doorGaps: DoorGap[] = [],
  /** Hand edits for floor rings, keyed by ring index. */
  floorEdits: Record<string, WallEdits> = {},
  options: RenderNodeWallsOptions = {},
): void {
  // A standalone wall may pin its own set — see `WallSegment.textureSetId`. It only
  // ever does so to hold the look it already had when a preset moved the layer on,
  // so in practice every run shares one set and this cache is hit every time.
  const specsFor = setResolver();
  const tintOf = (hex: string): number => parseInt(hex.replace('#', ''), 16) || 0xffffff;
  // Art that carries its own colour is drawn as it is: a tint would multiply it dark.
  const stoneTint = (set: ResolvedSet, hex: string): number => (set.colored ? 0xffffff : tintOf(hex));
  const bandTint = (setId: string | undefined, hex: string): number => (isColoredSet(setId) ? 0xffffff : tintOf(hex));
  // A cave band kit is a wall family the walk lays rather than one the layout
  // composes: its rock rides the ring as placed pieces, so stone edits mean
  // nothing to it and it takes the ring, the gaps, the tint and the width as
  // the size its rock is laid at (bandSize).
  // Keyed on the set each run resolves to (a ring's pin, a wall's pin, else the
  // layer's), the same resolution the stones use.
  const bandCache = new Map<string, Map<string, CatalogEntry> | null>();
  const bandFor = (id: string | undefined): Map<string, CatalogEntry> | null => {
    if (!id || !isBandSet(id)) return null;
    let art = bandCache.get(id);
    if (art === undefined) {
      art = bandSetArt(id);
      bandCache.set(id, art);
    }
    return art;
  };
  const floorOf =
    options.floorOf ??
    ((ring: number): BandFloor => ({ floorColor: (options.ringStyles?.[Math.max(0, ring)] ?? style).floorColor }));
  // The walk needs every ring wound floor-right; winding a ring reads the others
  // (a hole winds opposite its outer ring), so it is done once for all of them.
  let oriented: Polygon[] | null = null;
  /** Whether ring `i` as given runs with the floor on the right: a faced set lays it reversed. */
  const floorRight = (i: number): boolean => {
    oriented ??= orientRings(polygons);
    return oriented[i] === polygons[i];
  };
  /** Ring `i` with the floor on the left, as a faced set is laid (see `facedRings`). */
  const floorLeft = (i: number): Polygon => (floorRight(i) ? [...polygons[i]].reverse() : polygons[i]);

  // Drawn cave walls are planned before the rings (planDrawnBand): which side
  // of each is void, and which stretches a banded ring's edge already carries.
  // A door on such a stretch goes to the ring, so it is known before the rings
  // are laid. Only a band layer pays for this; stone walls skip it entirely.
  const drawnPlans = new Map<string, DrawnBandPlan>();
  const ringGaps: DoorGap[] = [];
  if (standaloneWalls.some((w) => bandFor(standaloneWallLook(w, style).setId))) {
    const bandRings: BandRingRef[] = [];
    polygons.forEach((poly, i) => {
      if (poly.length < 3 || !bandFor(styleWallLook(options.ringStyles?.[i] ?? style).setId)) return;
      oriented ??= orientRings(polygons);
      bandRings.push({ ring: i, poly: oriented[i] });
    });
    for (const wall of standaloneWalls) {
      if (wall.points.length < 2 || !bandFor(standaloneWallLook(wall, style).setId)) continue;
      // Only a solid wall gives way to the ring's rock; a window or open wall
      // drawn on a ring edge keeps its own lighter band.
      const carriers = wallTypeGroup(wall.wallType) === 'solid' ? bandRings : [];
      const plan = planDrawnBand(wall.points, polygons, carriers, doorGaps.filter((g) => g.wallId === wall.id));
      drawnPlans.set(wall.id, plan);
      ringGaps.push(...plan.ringGaps);
    }
  }

  // Every door's opening in a wall of a continuous set, worked out once: an opening clears the
  // art of every other wall that reaches into it too, so each wall is handed the others' (clipDoorGaps).
  const openings: DoorBox[] = [];
  if (doorGaps.length > 0) {
    for (const wall of standaloneWalls) {
      if (wall.points.length < 2) continue;
      const look = standaloneWallLook(wall, style);
      if (bandFor(look.setId) || !specsFor(look.setId)?.continuous) continue;
      openings.push(...doorBoxes(doorGaps.filter((g) => g.wallId === wall.id), wall.points, isClosedSpine(wall.points), look.width, wall.id));
    }
    polygons.forEach((poly, i) => {
      if (poly.length < 3) return;
      const edges = options.edgeStyles?.[i];
      for (const g of doorGaps) {
        if (g.ring !== i) continue;
        const look = styleWallLook(edges && edges.length === poly.length ? edges[nearestEdge(poly, g.position[0], g.position[1])] : (options.ringStyles?.[i] ?? style));
        if (bandFor(look.setId) || !specsFor(look.setId)?.continuous) continue;
        openings.push(...doorBoxes([g], poly, true, look.width, `ring:${i}`));
      }
    });
  }
  const othersThan = (host: string): DoorBox[] => (openings.length ? openings.filter((b) => b.host !== host) : openings);

  const parts = options.marks ? markParts(options.marks) : null;
  if (parts) {
    parts.lines.clear();
    applyMarkAlpha(parts);
  }
  const pools = new Map<Container, number>([[wallsContainer, 0]]);
  if (parts) {
    pools.set(parts.window, 0);
    pools.set(parts.open, 0);
  }
  const place = (
    target: Container,
    nodes: WallNode[],
    specById: Map<string, WallPieceSpec>,
    width: number,
    tint: number,
    set?: ResolvedSet,
  ) => {
    const drawn = set?.continuous ? capsLast(nodes) : nodes;
    pools.set(target, placeNodes(target, drawn, specById, width, tint, pools.get(target) ?? 0, options.waitFor));
  };

  /**
   * Where a run of measured cave rock meets a run of stone wall on one ring (`runs` in ring
   * order, each ending where the next starts, the last onto the first; `oriented` whether ring
   * order walks with the floor on the right): the transition piece laid at each such vertex (see
   * caveTransitions.ts). `cuts[r]` is how far run `r` stops short of its start and its end for
   * them, `pieces[r]` the piece at its start and at its end, on a rock run only.
   */
  const ringTransitions = (
    runs: readonly { look: ReturnType<typeof styleWallLook>; points: [number, number][] }[],
    oriented: boolean,
    gaps: readonly DoorGap[],
  ): { cuts: [number, number][]; pieces: [WalkPlacement | null, WalkPlacement | null][] } => {
    const cuts = runs.map((): [number, number] => [0, 0]);
    const pieces = runs.map((): [WalkPlacement | null, WalkPlacement | null] => [null, null]);
    if (runs.length < 2) return { cuts, pieces };
    const rock = (look: ReturnType<typeof styleWallLook>): boolean => !!bandFor(look.setId) && isMeasuredBandSet(look.setId) && kitTransitions(bandPiecesFor(look.setId)).length > 0;
    const stone = (look: ReturnType<typeof styleWallLook>): boolean => !bandFor(look.setId) && !!specsFor(look.setId);
    const length = (pts: readonly [number, number][]): number => pts.reduce((s, p, k) => (k === 0 ? 0 : s + Math.hypot(p[0] - pts[k - 1][0], p[1] - pts[k - 1][1])), 0);
    for (let r = 0; r < runs.length; r++) {
      const s = (r + 1) % runs.length;
      const [a, b] = [runs[r], runs[s]];
      const rockFirst = rock(a.look) && stone(b.look);
      if (!rockFirst && !(rock(b.look) && stone(a.look))) continue;
      const V = a.points[a.points.length - 1];
      const prev = a.points[a.points.length - 2];
      const next = b.points[1];
      const lenIn = Math.hypot(V[0] - prev[0], V[1] - prev[1]);
      const lenOut = Math.hypot(next[0] - V[0], next[1] - V[1]);
      if (lenIn === 0 || lenOut === 0) continue;
      const dIn: [number, number] = [(V[0] - prev[0]) / lenIn, (V[1] - prev[1]) / lenIn];
      const dOut: [number, number] = [(next[0] - V[0]) / lenOut, (next[1] - V[1]) / lenOut];
      const [uIn, uOut]: [number, number][] = oriented ? [dIn, dOut] : [[-dOut[0], -dOut[1]], [-dIn[0], -dIn[1]]];
      const [cave, wall] = rockFirst ? [a.look, b.look] : [b.look, a.look];
      const t = transitionAt(bandPiecesFor(cave.setId), wall.setId ?? '', [V[0], V[1]], uIn, uOut, oriented === rockFirst, rockFirst ? lenIn : lenOut, rockFirst ? lenOut : lenIn, bandSize(cave.setId, cave.width), gaps);
      if (!t) continue;
      const [cutA, cutB] = rockFirst ? [t.cave, t.wall] : [t.wall, t.cave];
      // A run short enough that the pieces at its two ends would meet keeps the join at this end.
      if (cuts[r][0] + cutA > length(a.points) - 0.5 || cuts[s][1] + cutB > length(b.points) - 0.5) continue;
      cuts[r][1] = cutA;
      cuts[s][0] = cutB;
      if (rockFirst) pieces[r][1] = t.pl;
      else pieces[s][0] = t.pl;
    }
    return { cuts, pieces };
  };

  /**
   * A ring whose edges do not all draw alike (a room or area pins a wall look on part
   * of it). Edges that differ only in tint keep the ring's own layout, hand edits and
   * all, and only the stones' tint follows the edge each stands on. Edges that differ
   * in set or width (or a cave band ring) are laid as open runs, one per stretch of
   * like edges, each in its own look; hand edits on such a ring are not applied, since
   * they are keyed on the whole ring's layout.
   */
  const renderRingEdges = (i: number, poly: Polygon, edges: readonly DungeonStyle[]): void => {
    const looks = edges.map((s) => styleWallLook(s));
    const sameShape = looks.every((l) => l.setId === looks[0].setId && l.width === looks[0].width);
    const ringDoorGaps = doorGaps.filter((g) => g.ring === i);

    if (sameShape && !bandFor(looks[0].setId)) {
      const set = specsFor(looks[0].setId);
      if (!set) return;
      const wallWidth = looks[0].width;
      const cornerStyle = looks[0].corner;
      const ring = set.faced ? floorLeft(i) : poly;
      const auto = layoutWall(ring, true, set.specs, {
        wallWidth,
        seed: seedForPoints(ring),
        cornerStyle,
        continuous: set.continuous,
      });
      const edited = applyWallEdits(auto, withoutNodeOffsets(floorEdits[String(i)]), undefined, {
        pieces: set.specs,
        wallWidth,
        cornerStyle,
      });
      const nodes = set.continuous
        ? clipDoorGaps(edited, ringDoorGaps, ring, true, set.specById, wallWidth, othersThan(`ring:${i}`))
        : withoutDoorGaps(edited, ringDoorGaps, set.specById, wallWidth, ringSideEnds(poly));
      const byTint = new Map<string, WallNode[]>();
      for (const node of nodes) {
        const tint = looks[nearestEdge(poly, node.x, node.y)].tint;
        const group = byTint.get(tint);
        if (group) group.push(node);
        else byTint.set(tint, [node]);
      }
      for (const [tint, group] of byTint) place(wallsContainer, group, set.specById, wallWidth, stoneTint(set, tint), set);
      return;
    }

    const isOriented = (() => {
      if (!looks.some((l) => bandFor(l.setId))) return true;
      oriented ??= orientRings(polygons);
      return oriented[i] === poly;
    })();
    const gaps = [...ringDoorGaps, ...ringGaps.filter((g) => g.ring === i), ...ringOpeningGaps(poly, i, options.openings)];
    // Runs of like edges (`likeEdgeRuns`), each laid in its own look.
    const runs = likeEdgeRuns(poly, looks);
    const turns = ringTransitions(runs, isOriented, gaps);
    for (let r = 0; r < runs.length; r++) {
      const look = runs[r].look;
      const cut = turns.cuts[r];
      const points = cut[0] > 0 || cut[1] > 0 ? cutRun(runs[r].points, cut[0], cut[1]) : runs[r].points;
      const band = bandFor(look.setId);
      if (band) {
        // The walk wants the floor on the ring's side: a reversed ring reverses its runs.
        const run = isOriented ? points : [...points].reverse();
        const size = bandSize(look.setId, look.width);
        // A measured kit's rock is drawn to its own floor line: no strip behind it.
        const fill = isMeasuredBandSet(look.setId) ? undefined : { edge: run, closed: false, gaps, color: bandFillColor(floorOf(i)), size };
        const [head, tail] = turns.pieces[r];
        const placed = layBandChain(run, gaps, bandPiecesFor(look.setId), size, false, [false, false], [false, false], isOriented ? [head, tail] : [tail, head]);
        if (!fill) options.onRockLaid?.({ placed, closed: false, size });
        if (!fill) options.onRunLaid?.({ edge: runs[r].points, placed, size });
        const mouths = mouthPieces(run, gaps, bandPiecesFor(look.setId), false, placed);
        pools.set(
          wallsContainer,
          placeBand(
            wallsContainer,
            // A transition is laid over the rock's end as it stands: the run is not bent to meet it.
            [
              ...(head || tail
                ? [...withConnectors(placed.filter((pl) => pl.branch !== 'transition'), bandPiecesFor(look.setId), size, mouthEnds(gaps, size)), ...placed.filter((pl) => pl.branch === 'transition')]
                : withConnectors(placed, bandPiecesFor(look.setId), size, mouthEnds(gaps, size))),
              ...mouths,
            ],
            band,
            bandTint(look.setId, look.tint),
            pools.get(wallsContainer) ?? 0,
            fill,
          ),
        );
        continue;
      }
      const set = specsFor(look.setId);
      if (!set) continue;
      const w = look.width;
      // A faced run is laid with the floor on its left, so a ring wound the other way reverses it.
      const laid = set.faced && floorRight(i) ? [...points].reverse() : points;
      const auto = layoutWall(laid, false, set.specs, {
        wallWidth: w,
        seed: seedForPoints(laid),
        cornerStyle: look.corner,
        continuous: set.continuous,
      });
      place(
        wallsContainer,
        set.continuous
          ? clipDoorGaps(auto, ringDoorGaps, laid, false, set.specById, w, othersThan(`ring:${i}`))
          : withoutDoorGaps(auto, ringDoorGaps, set.specById, w, [points[0], points[points.length - 1]]),
        set.specById,
        w,
        stoneTint(set, look.tint),
        set,
      );
    }
  };

  for (let i = 0; i < polygons.length; i++) {
    const poly = polygons[i];
    if (poly.length < 3) continue;
    const edges = options.edgeStyles?.[i];
    if (edges && edges.length === poly.length) {
      renderRingEdges(i, poly, edges);
      continue;
    }
    const look = styleWallLook(options.ringStyles?.[i] ?? style);
    const band = bandFor(look.setId);
    if (band) {
      oriented ??= orientRings(polygons);
      const gaps = [...[...doorGaps, ...ringGaps].filter((g) => g.ring === i), ...ringOpeningGaps(poly, i, options.openings)];
      const size = bandSize(look.setId, look.width);
      const measured = isMeasuredBandSet(look.setId);
      const fill = measured ? undefined : { edge: oriented[i], closed: true, gaps, color: bandFillColor(floorOf(i)), size };
      const placed = layBandRing(oriented[i], gaps, bandPiecesFor(look.setId), size);
      if (measured) options.onBandLaid?.({ ring: oriented[i], placed, gaps, size });
      if (measured) options.onRockLaid?.({ placed, closed: true, size });
      pools.set(
        wallsContainer,
        placeBand(
          wallsContainer,
          [...withConnectors(placed, bandPiecesFor(look.setId), size, mouthEnds(gaps, size)), ...mouthPieces(oriented[i], gaps, bandPiecesFor(look.setId), true, placed)],
          band,
          bandTint(look.setId, look.tint),
          pools.get(wallsContainer) ?? 0,
          fill,
        ),
      );
      continue;
    }
    const set = specsFor(look.setId);
    if (!set) continue;
    const wallWidth = look.width;
    const cornerStyle = look.corner;
    const ring = set.faced ? floorLeft(i) : poly;
    const auto = layoutWall(ring, true, set.specs, {
      wallWidth,
      seed: seedForPoints(ring),
      cornerStyle,
      continuous: set.continuous,
    });
    // A floor ring's stones are hand-editable too; its edits live on the layer
    // because the ring itself is recomputed from the shapes every time. Only
    // the cosmetic ones: a ring stone is moved by moving the outline it
    // stands on, so an offset here could only be a leftover.
    const nodes = applyWallEdits(auto, withoutNodeOffsets(floorEdits[String(i)]), undefined, {
      pieces: set.specs,
      wallWidth,
      cornerStyle,
    });
    const gaps = doorGaps.filter((g) => g.ring === i);
    place(
      wallsContainer,
      [
        ...(set.continuous
          ? clipDoorGaps(nodes, gaps, ring, true, set.specById, wallWidth, othersThan(`ring:${i}`))
          : withoutDoorGaps(nodes, gaps, set.specById, wallWidth, ringSideEnds(poly))),
        ...gapEndings(gaps, ring, true, set, look.setId, wallWidth),
      ],
      set.specById,
      wallWidth,
      stoneTint(set, look.tint),
      set,
    );
  }

  const joints = planJoints(polygons, standaloneWalls, style, doorGaps, options, specsFor, bandFor);

  for (const wall of standaloneWalls) {
    if (wall.points.length < 2) continue;
    const group = wallTypeGroup(wall.wallType);
    // The dash shows an open wall even on a layer with no stones to lighten.
    if (parts && group === 'open') dashSpine(parts.lines, wall.points);
    const look = standaloneWallLook(wall, style);
    // A drawn wall that loops back onto itself is a ring, not a chain: laid out
    // open it dropped two end caps at the seam and skipped the junction there.
    const closed = isClosedSpine(wall.points);
    const band = bandFor(look.setId);
    if (band) {
      // Laid as planned: the stretches no ring carries, each turned so the
      // floor's side gets the floor side of the rock (planDrawnBand).
      const gaps = doorGaps.filter((g) => g.wallId === wall.id);
      const target = parts && group !== 'solid' ? parts[group] : wallsContainer;
      const color = bandFillColor(floorOf(-1));
      const size = bandSize(look.setId, look.width);
      const strip = !isMeasuredBandSet(look.setId);
      let at = pools.get(target) ?? 0;
      const pieces = bandPiecesFor(look.setId);
      for (const run of drawnPlans.get(wall.id)?.runs ?? []) {
        const laid = run.closed ? layBandRing(run.points, gaps, pieces, size) : layBandChain(run.points, gaps, pieces, size);
        const fill = strip ? { edge: run.points, closed: run.closed, gaps, color, size } : undefined;
        if (!strip) options.onRockLaid?.({ placed: laid, closed: run.closed, size });
        at = placeBand(target, [...withConnectors(laid, pieces, size), ...mouthPieces(run.points, gaps, pieces, run.closed, laid)], band, bandTint(look.setId, look.tint), at, fill);
      }
      pools.set(target, at);
      continue;
    }
    const set = specsFor(look.setId);
    if (!set) continue;
    const w = look.width;
    // Auto-layout first, then the DM's manual adjustments on top. Walls with no
    // edits — the common case — pass straight through. A continuous set's run is
    // edited as its line (`isLineEditedSet`), so an offset stored on one of its
    // stones is left from before that, and its art stays on the line. A wall run on
    // past an end where it meets another (`LongerEnd`) is laid on that longer line,
    // its seed still its own so its stones keep their picks.
    const longer = joints.longer.get(wall.id);
    const own = set.continuous ? withoutNodeOffsets(wall) : wall;
    const { points: line, edits } = longer && !closed ? onLongerLine(wall.points, own, longer) : { points: wall.points, edits: own };
    const auto = layoutWall(line, closed, set.specs, {
      wallWidth: w,
      seed: seedForPoints(wall.points),
      cornerStyle: look.corner,
      continuous: set.continuous,
    });
    const edited = applyWallEdits(auto, edits, undefined, { pieces: set.specs, wallWidth: w, cornerStyle: look.corner });
    // A wall that ends on another, under a tee piece or cut where they meet, draws no cap at that end.
    const capless = joints.capless.get(wall.id);
    const uncapped = capless
      ? edited.filter((n) => !(n.kind === 'ending' && ((capless.has(0) && n.t === 0) || (capless.has(1) && n.t === 1))))
      : edited;
    const cuts = joints.cuts.get(wall.id);
    const nodes = cuts ? cutAtEnds(uncapped, cuts, set.specById, w, set.continuous) : uncapped;
    const gaps = doorGaps.filter((g) => g.wallId === wall.id);
    place(
      parts && group !== 'solid' ? parts[group] : wallsContainer,
      // A ring has no ends to hold a nudged stone inside — both "ends" are the
      // same seam point, so clamping to them would drag it there.
      [
        ...(set.continuous
          ? clipDoorGaps(nodes, gaps, line, closed, set.specById, w, othersThan(wall.id))
          : withoutDoorGaps(
              nodes,
              gaps,
              set.specById,
              w,
              closed ? undefined : [line[0], line[line.length - 1]],
            )),
        ...gapEndings(gaps, line, closed, set, look.setId, w),
      ],
      set.specById,
      w,
      stoneTint(set, look.tint),
      set,
    );
  }

  // Joint pieces go on last, above both walls they join, and so do the corner pieces laid where
  // two walls' ends meet. They are not nodes: nothing edits, drags or swaps them.
  for (const joint of joints.laid) {
    const node: WallNode = {
      t: 0,
      x: joint.x,
      y: joint.y,
      angle: joint.angle,
      pieceId: joint.spec.id,
      scale: joint.stretch,
      sizeScale: 1,
      kind: 'corner',
    };
    const at = pools.get(wallsContainer) ?? 0;
    place(wallsContainer, [node], new Map([[joint.spec.id, joint.spec]]), joint.width, stoneTint(joint.set, joint.tint));
    if (joint.half && (pools.get(wallsContainer) ?? 0) > at) {
      // Cropped in place: the same pose and scales as the whole piece, so the part kept lands
      // where it would have. A pooled sprite takes its texture and anchor afresh wherever it is
      // laid next, so the crop never carries over.
      const sprite = wallsContainer.children[at] as Sprite;
      const [sx] = nodeSpriteScale(node, joint.spec, joint.width);
      const t = joint.width * joint.stretch;
      const T = joint.width;
      const full = sprite.texture;
      const halfPx = Math.min(full.frame.width / 2, (t / 2 + (T - t) / 4) / sx);
      sprite.texture = halfTeeTexture(joint.spec.id, full, halfPx);
      sprite.anchor.set(0.5, 0);
    }
  }

  if (parts) parts.lines.stroke({ color: MARK_INK, width: MARK_STROKE, alpha: 0.9 });
  for (const [target, count] of pools) trimTo(target, count);
}

/**
 * Where solid drawn walls of a continuous set that ships joint pieces meet each other
 * or a floor ring's outline (findWallJoints), and which wall ends lose their cap to a
 * tee. Then where every other solid drawn wall laid in stones meets a wall (findWallMeetings):
 * the cuts its ends take, and the corner pieces laid where two of one look share an end.
 * Nothing to do, and nothing searched, on a layer without such a wall. `longer` names the walls
 * laid on a line run on past an end (`LongerEnd`).
 */
function planJoints(
  polygons: Polygon[],
  standaloneWalls: WallSegment[],
  style: DungeonStyle,
  doorGaps: DoorGap[],
  options: RenderNodeWallsOptions,
  specsFor: (id: string | undefined) => ResolvedSet | null,
  bandFor: (id: string | undefined) => unknown,
): { laid: LaidJoint[]; capless: Map<string, Set<0 | 1>>; cuts: Map<string, EndCut[]>; longer: Map<string, LongerEnd[]> } {
  const none = { laid: [], capless: new Map<string, Set<0 | 1>>(), cuts: new Map<string, EndCut[]>(), longer: new Map<string, LongerEnd[]>() };
  const spines: JointSpine[] = [];
  const owners: { wallId?: string; tint: string }[] = [];
  const meets: JointSpine[] = [];
  const meetOwners: { wallId?: string; tint: string; corner?: CornerStyle }[] = [];
  for (const wall of standaloneWalls) {
    if (wall.points.length < 2 || wallTypeGroup(wall.wallType) !== 'solid') continue;
    const look = standaloneWallLook(wall, style);
    if (!look.setId || bandFor(look.setId)) continue;
    const set = specsFor(look.setId);
    if (!set) continue;
    const spine: JointSpine = { points: wall.points, setId: look.setId, width: look.width, closed: isClosedSpine(wall.points) };
    meets.push(spine);
    meetOwners.push({ wallId: wall.id, tint: look.tint, corner: look.corner });
    if (!set.continuous || set.joints.size === 0) continue;
    spines.push(spine);
    owners.push({ wallId: wall.id, tint: look.tint });
  }
  if (meets.length === 0) return none;
  polygons.forEach((poly, i) => {
    if (poly.length < 3) return;
    const edges = options.edgeStyles?.[i];
    const looks =
      edges && edges.length === poly.length
        ? edges.map((s) => styleWallLook(s))
        : [styleWallLook(options.ringStyles?.[i] ?? style)];
    const stone = (l: WallLook): boolean => !!l.setId && !bandFor(l.setId) && !!specsFor(l.setId);
    // A ring whose edges differ in set or width is laid as separate runs: no one spine for a
    // joint, and a wall ends on the edge it meets at that edge's own width.
    if (!looks.every((l) => l.setId === looks[0].setId && l.width === looks[0].width)) {
      const edgeWidths = looks.map((l) => (stone(l) ? l.width : null));
      if (edgeWidths.some((v) => v !== null)) {
        meets.push({ points: poly, setId: '', width: 0, closed: true, ring: true, edgeWidths });
        meetOwners.push({ tint: '' });
      }
      return;
    }
    const { setId, width, tint } = looks[0];
    if (!setId || bandFor(setId)) return;
    const ring: JointSpine = { points: poly, setId, width, closed: true, ring: true };
    spines.push(ring);
    owners.push({ tint });
    if (!stone(looks[0])) return;
    meets.push(ring);
    meetOwners.push({ tint });
  });

  const laid: LaidJoint[] = [];
  const capless = new Map<string, Set<0 | 1>>();
  for (const joint of spines.some((s) => !s.ring) ? findWallJoints(spines, doorGaps) : []) {
    const { setId } = spines[joint.spine];
    const set = specsFor(setId);
    const spec = set?.joints.get(joint.kind);
    if (!set || !spec) continue;
    // A tee's bar is the wall ended on, its stem the ending wall; a cross lies along its first wall.
    const [bar, stem] = joint.kind === 'tee' ? [joint.other, joint.spine] : [joint.spine, joint.other];
    const width = spines[bar].width;
    const stretch = spines[stem].width / width;
    laid.push({ spec, set, x: joint.x, y: joint.y, angle: joint.angle, width, stretch, tint: owners[joint.spine].tint, half: joint.half });
    const wallId = owners[joint.spine].wallId;
    if (joint.kind === 'tee' && joint.end !== undefined && wallId) {
      const ends = capless.get(wallId) ?? new Set<0 | 1>();
      ends.add(joint.end);
      capless.set(wallId, ends);
    }
  }

  const cuts = new Map<string, EndCut[]>();
  const dropCap = (wallId: string, end: 0 | 1): void => {
    const ends = capless.get(wallId) ?? new Set<0 | 1>();
    ends.add(end);
    capless.set(wallId, ends);
  };
  const longer = new Map<string, LongerEnd[]>();
  const runOnLine = (wallId: string, end: 0 | 1, by: number): void => {
    longer.set(wallId, [...(longer.get(wallId) ?? []), { end, by }]);
  };
  const take = (cut: EndCut): void => {
    const wallId = meetOwners[cut.spine].wallId!;
    if (cut.lengthen) {
      // The thicker of two walls sharing an end runs on as its own line would, its end look at the
      // outer corner, and is cut there only where the thinner one's face slants across it. A
      // hand-set wall cannot run on stone by stone: it stays as it was, without its cap.
      if (!specsFor(meets[cut.spine].setId)?.continuous) {
        dropCap(wallId, cut.end);
        return;
      }
      runOnLine(wallId, cut.end, cut.extend);
      // Square on, the face is the new end itself: cutting there would only thin the end piece's edge.
      const [face] = cut.keep[0];
      if (Math.abs(face.nx * cut.dx + face.ny * cut.dy) < 1 - 1e-9) cuts.set(wallId, [...(cuts.get(wallId) ?? []), { ...cut, extend: 0 }]);
      return;
    }
    cuts.set(wallId, [...(cuts.get(wallId) ?? []), cut]);
    dropCap(wallId, cut.end);
  };
  // An end a tee already took keeps its tee.
  const meetIndex = new Map(meetOwners.map((o, i) => [o.wallId, i]));
  const teed = new Set<string>();
  for (const [wallId, ends] of capless) for (const end of ends) teed.add(`${meetIndex.get(wallId)}:${end}`);
  const meetings = findWallMeetings(meets, doorGaps, teed);
  for (const cut of meetings.cuts) take(cut);

  for (const m of meetings.corners) {
    const set = specsFor(meets[m.a].setId);
    if (!set) continue;
    const width = meets[m.a].width;
    const [ownerA, ownerB] = [meetOwners[m.a], meetOwners[m.b]];
    // Laid as one wall drawn through the point would be: in along the wall that ends there, out
    // along the one that starts there. A faced set's two walls drawn opposite ways carry their
    // decorated sides on opposite sides, so no one wall's corner fits them: they are mitred.
    const aFirst = m.endA === 1 || m.endB === 0;
    const oneWay = m.endA !== m.endB;
    const [wayIn, wayOut] = aFirst ? [m.wayA, m.wayB] : [m.wayB, m.wayA];
    const piece =
      set.faced && !oneWay
        ? null
        : cornerPiece(set, width, junctionCornerStyle(ownerA.corner ?? 'sharp', ownerB.corner ?? 'sharp'), m.x, m.y, wayIn, [-wayOut[0], -wayOut[1]]);
    if (piece) {
      const spec = set.specById.get(piece.pieceId)!;
      laid.push({ spec, set, x: piece.x, y: piece.y, angle: piece.angle, width, stretch: 1, tint: ownerA.tint });
      dropCap(ownerA.wallId!, m.endA);
      dropCap(ownerB.wallId!, m.endB);
      // A corner piece of a continuous set: the runs stop where its arms begin, as one wall's do.
      if (set.continuous && piece.kind === 'corner') {
        const reach = pieceWorldLength(spec, width) / 2;
        for (const [s, end, [dx, dy]] of [[m.a, m.endA, m.wayA], [m.b, m.endB, m.wayB]] as const) {
          take({ spine: s, end, x: m.x, y: m.y, dx, dy, reach: reach + 2 * width, keep: [[{ x: m.x - dx * reach, y: m.y - dy * reach, nx: -dx, ny: -dy }]], extend: 0 });
        }
      }
      continue;
    }
    if (!set.continuous) {
      // Hand-set stones running straight on through the point: no corner stone, only no caps.
      dropCap(ownerA.wallId!, m.endA);
      dropCap(ownerB.wallId!, m.endB);
      continue;
    }
    if (Math.acos(Math.min(1, Math.max(-1, -(m.wayA[0] * m.wayB[0] + m.wayA[1] * m.wayB[1])))) < STRAIGHT_ON) {
      // Straight on: the wall drawn first runs on under the other's first piece by a piece's tuck,
      // as one wall's pieces lap, so the two meet at an ordinary seam rather than butting end to end.
      const shortest = Math.min(...set.specs.filter((p) => p.role === 'straight').map((p) => pieceWorldLength(p, width)));
      runOnLine(ownerA.wallId!, m.endA, shortest * DEFAULT_WALL_OVERLAP);
      dropCap(ownerA.wallId!, m.endA);
      dropCap(ownerB.wallId!, m.endB);
      continue;
    }
    if (m.mitre) for (const cut of m.mitre) take(cut);
  }
  return { laid, capless, cuts, longer };
}

/**
 * Where drawn wall `wallId`'s ends meet other walls, as `renderNodeWalls` lays it with the same
 * arguments: the ends that draw no cap, and the cuts its art takes. For its node handles, so
 * none is shown on a stone that is not drawn.
 */
export function drawnWallEnds(
  polygons: Polygon[],
  standaloneWalls: WallSegment[],
  style: DungeonStyle,
  doorGaps: DoorGap[],
  options: Pick<RenderNodeWallsOptions, 'ringStyles' | 'edgeStyles'>,
  wallId: string,
): { capless?: Set<0 | 1>; cuts?: EndCut[] } {
  const plan = planJoints(polygons, standaloneWalls, style, doorGaps, options, setResolver(), (id) => !!id && isBandSet(id));
  return { capless: plan.capless.get(wallId), cuts: plan.cuts.get(wallId) };
}

/** A turn gentler than this (radians) is a wall running straight on, as wallLayout's STRAIGHT_EPS. */
const STRAIGHT_ON = 20 * (Math.PI / 180);

/** A drawn wall laid on its line run on past end `end` by `by` cells (`planJoints`): its stones, edits and end look go with the line. */
interface LongerEnd {
  end: 0 | 1;
  by: number;
}

/**
 * A wall's points, and its hand edits, on its line run on past its ends (`longer`): the end
 * points moved on along their stretch, and each edit's `t` moved so it stays on its stone.
 */
function onLongerLine(points: [number, number][], edits: WallEdits | undefined, longer: readonly LongerEnd[]): { points: [number, number][]; edits: WallEdits | undefined } {
  const by = (end: 0 | 1) => longer.reduce((s, l) => (l.end === end ? s + l.by : s), 0);
  const [b0, b1] = [by(0), by(1)];
  const out = points.map(([x, y]): [number, number] => [x, y]);
  const on = (i: number, j: number, d: number) => {
    const L = Math.hypot(points[i][0] - points[j][0], points[i][1] - points[j][1]);
    if (L > 1e-9) out[i] = [points[i][0] + ((points[i][0] - points[j][0]) / L) * d, points[i][1] + ((points[i][1] - points[j][1]) / L) * d];
  };
  if (b0 > 0) on(0, 1, b0);
  if (b1 > 0) on(points.length - 1, points.length - 2, b1);
  if (!edits) return { points: out, edits };
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]);
  const t = (v: number) => (total > 0 ? (v * total + b0) / (total + b0 + b1) : v);
  const move = <E extends { t: number }>(list: E[] | undefined) => list?.map((e) => ({ ...e, t: t(e.t) }));
  return { points: out, edits: { nodeEdits: move(edits.nodeEdits), spanEdits: move(edits.spanEdits), nodeInserts: move(edits.nodeInserts) } };
}

/**
 * The piece one wall of `set` lays where it turns through (x, y), coming in along `wayIn` and
 * going out along `wayOut`: an authored corner, or a cover stone. Null where it lays none there,
 * a mitre or a run going straight on. Found by laying such a wall: the same choice, the same pose.
 */
function cornerPiece(set: ResolvedSet, width: number, cornerStyle: CornerStyle, x: number, y: number, wayIn: readonly [number, number], wayOut: readonly [number, number]): WallNode | null {
  const L = 2 * Math.max(width, ...set.specs.map((p) => pieceWorldLength(p, width))) + width;
  const pts: [number, number][] = [[x - wayIn[0] * L, y - wayIn[1] * L], [x, y], [x + wayOut[0] * L, y + wayOut[1] * L]];
  const nodes = layoutWall(pts, false, set.specs, { wallWidth: width, seed: seedForPoints(pts), cornerStyle, continuous: set.continuous });
  return nodes.find((n) => (n.kind === 'corner' || n.kind === 'fan') && Math.abs(n.x - x) < 1e-9 && Math.abs(n.y - y) < 1e-9) ?? null;
}

/** The index of the ring edge (vertex `e` to `e + 1`) nearest the point. */
function nearestEdge(poly: Polygon, x: number, y: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let e = 0; e < poly.length; e++) {
    const [ax, ay] = poly[e];
    const [bx, by] = poly[(e + 1) % poly.length];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const d = Math.hypot(x - (ax + dx * t), y - (ay + dy * t));
    if (d < bestD) {
      bestD = d;
      best = e;
    }
  }
  return best;
}

/** Preload every piece the layout engine can place. */
export function preloadWallTextures(style: DungeonStyle): Promise<boolean> {
  if (!style.wallTextureSetId) return Promise.resolve(false);
  if (isBandSet(style.wallTextureSetId)) {
    return Promise.all(getBandSet(style.wallTextureSetId).map((e) => textureLoader.load(e.id)))
      .then(() => true)
      .catch(() => false);
  }
  const specs = buildPieceSpecs(style.wallTextureSetId);
  if (specs.length === 0) return Promise.resolve(false);
  return Promise.all(specs.map((s) => textureLoader.load(s.id)))
    .then(() => true)
    .catch(() => false);
}
