// The rock that closes in on a door across a cave passage: from each wall the door's own piece
// meets to the door's frame, laid with that wall's own kit (`layBandChain`), as rock meets a door
// hung on a cave wall. Drawn under the passage's own rock and never past the centre of that rock.
// It blocks nothing and is stored nowhere: read from the map on each rebuild.

import { Container, Graphics } from 'pixi.js';
import type { DungeonLayer, WallSegment } from '../store/types';
import type { Polygon } from '../types/geometry';
import { resolveWalls, type ResolvedDoor, type ResolvedWall } from '../shared/wallResolve';
import { isOwnPiece } from '../shared/doorwaySeal';
import { pieceMeets } from '../shared/doorwayJoins';
import { isOpening } from '../shared/doorSpan';
import type { OcclusionSegment } from '../shared/occlusion';
import { doorWallLook, edgeStyles, ringStyles, wallWidthOf } from '../shared/wallLook';
import { bandSetArt, bandSize, isColoredSet, isMeasuredBandSet } from '../assets/packCatalog';
import { bandPiecesFor, kitRockWidth } from '../assets/caveWallKit';
import { doorPostDepth } from '../assets/doorKits';
import { blockingLinesOf, passesThrough } from './lighting/raycaster';
import { layBandChain, placeBand, planDrawnBand, seatLine, withConnectors } from './caveBandRenderer';
import { kitOverlap, type WalkPlacement } from './caveWalk';
import { layerDrawStyle, layerLevelLook, wallSetOf } from './levelLook';
import { rockCrossing, ROCK_FACE_REACH } from '../shared/rockLines';
import { wallShadowRamp } from './wallShadow';
import type { Ramp } from './rampMask';

type Vec = [number, number];

/** The label of the walls sublayer's first child when it holds the closing rock. */
export const CLOSING_ROCK = 'closing-rock';

/** One end of a door across a passage closed in by the rock of the wall it meets. */
export interface ClosingRock {
  doorId: string;
  /** The wall met: its set, tint and the size its rock is laid at. */
  setId: string;
  tint: string | undefined;
  size: number;
  /** What was laid, its rock's centre slid onto the door's line, starting inside the gap. */
  placed: WalkPlacement[];
  /** What is drawn of it: from the gap edge out to `reach`, twice the rock's width either side, so its sides and any shadow painted on its art are never cut. */
  keep: Polygon;
  /** The door's centre, and the way out along its line toward this end. */
  centre: Vec;
  out: Vec;
  /**
   * How far out from the centre lie the door's gap edge, the wall line, and where the rock is kept
   * to: the centre of the wall's own rock where the line crosses its saved rock line, else the
   * wall line. Cells.
   */
  gapEdge: number;
  wallLine: number;
  reach: number;
  /** The rock's width across as laid, cells. */
  across: number;
}

const dot = (p: Vec, q: Vec): number => p[0] * q[0] + p[1] * q[1];

/** The box along a door's line (`at`, `side` across it) from `from` to `to` out from its centre, `across` either side. */
function band(at: (s: number) => Vec, side: Vec, from: number, to: number, across: number): Polygon {
  const [a, b] = [at(from), at(to)];
  const n: Vec = [side[0] * across, side[1] * across];
  return [
    [a[0] + n[0], a[1] + n[1]],
    [b[0] + n[0], b[1] + n[1]],
    [b[0] - n[0], b[1] - n[1]],
    [a[0] - n[0], a[1] - n[1]],
  ];
}

/**
 * The floor shadow of `rocks` (`wallShadowRamp`), shown only along what each keeps: from its gap
 * edge out to its reach, so none falls in the door's gap or past the wall's rock. Null for none.
 */
export function closingShadow(rocks: readonly ClosingRock[]): Ramp | null {
  if (rocks.length === 0) return null;
  const ramp = wallShadowRamp(rocks.map((r) => ({ placed: r.placed, closed: false, size: r.size })));
  if (!ramp) return null;
  const clip = rocks.map((r) => band((s) => [r.centre[0] + r.out[0] * s, r.centre[1] + r.out[1] * s], [-r.out[1], r.out[0]], r.gapEdge, r.reach, 2 * r.across + 1));
  return { ...ramp, clip };
}

/** `pl` moved by `d`, its bends with it. */
function slid(pl: WalkPlacement, d: Vec): WalkPlacement {
  const mv = (p: Vec): Vec => [p[0] + d[0], p[1] + d[1]];
  const bend = pl.bend && {
    ...pl.bend,
    ...(pl.bend.a && { a: { ...pl.bend.a, at: mv(pl.bend.a.at) } }),
    ...(pl.bend.b && { b: { ...pl.bend.b, at: mv(pl.bend.b.at) } }),
  };
  return { ...pl, P: mv(pl.P), Q: mv(pl.Q), at: { ...pl.at, position: { x: pl.at.position.x + d[0], y: pl.at.position.y + d[1] } }, ...(bend && { bend }) };
}

/** The piece resolved door `d` stands on when it is its own (`isOwnPiece`): only a door on a straight drawn wall can be. */
export function ownPieceOf(layer: DungeonLayer, d: ResolvedDoor): WallSegment | null {
  if (!d.wall || d.detached || d.wall.kind !== 'standalone' || d.wall.points.length !== 2) return null;
  return isOwnPiece(layer, d.door.id);
}

/**
 * The rock closing in on each shown door on its own piece (`doors`, as resolved): at each end of
 * its piece that meets a wall (`pieceMeets` on `blockingLinesOf`) whose set is a measured band
 * kit, the wall's rock along the door's line from the door's gap edge (half its resolved width
 * plus its frame's post; an Opening has none) out to the centre of the wall's own rock where the
 * line crosses its saved rock line (`rockCrossing`), else to the wall line. Laid from half its
 * width inside the gap, at least one shortest straight long, each side's void as a drawn wall's
 * (`planDrawnBand`), and kept from the gap edge out. A layer with no door on its own piece does
 * no more than look at its doors.
 */
export function closingRocks(layer: DungeonLayer, doors: readonly ResolvedDoor[]): ClosingRock[] {
  const out: ClosingRock[] = [];
  let lines: OcclusionSegment[] | undefined;
  let walls: ResolvedWall[] | undefined;
  let doorSetOf: ((d: ResolvedDoor) => string | undefined) | undefined;
  for (const d of doors) {
    const piece = ownPieceOf(layer, d);
    if (!piece) continue;
    const [a, b] = piece.points as Vec[];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    lines ??= blockingLinesOf(layer);
    const meets = length > 0 ? pieceMeets(a, b, lines, [piece.id, d.door.id]) : null;
    if (!meets || (!meets[0] && !meets[1])) continue;
    if (!doorSetOf) {
      const level = layerLevelLook(layer);
      const [style, rings, edges] = [layerDrawStyle(layer), ringStyles(layer, level), edgeStyles(layer, level)];
      doorSetOf = (r) => doorWallLook(r, style, rings, edges).setId;
    }
    const gapEdge = d.door.width / 2 + (isOpening(d.door) ? 0 : doorPostDepth(d.door, doorSetOf(d)));
    const dir: Vec = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const c = d.position;
    meets.forEach((M, k) => {
      if (!M) return;
      const e: Vec = k === 0 ? [-dir[0], -dir[1]] : dir;
      const wallLine = dot([M[0] - c[0], M[1] - c[1]], e);
      // Out to the centre of the wall's own rock where the line crosses it, which may lie in from
      // the wall line or out past it; the wall line where no rock line is crossed.
      const rock = rockCrossing(layer, c, Math.atan2(e[1], e[0]), wallLine + ROCK_FACE_REACH);
      const reach = rock ? rock.at : wallLine;
      if (reach - gapEdge <= 1e-6) return;
      // The wall met: the blocking line through the meeting point, a wall's own and not a door's.
      const seg = lines!.find((s) => s.sourceType === 'wall' && s.sourceId !== piece.id && passesThrough(s.points, M));
      walls ??= resolveWalls(layer);
      const wall = seg && walls.find((w) => w.id === seg.sourceId);
      if (!wall) return;
      const look = wallSetOf(wall, layer);
      const setId = look.textureSetId;
      if (!setId || !isMeasuredBandSet(setId)) return;
      const size = bandSize(setId, wallWidthOf(look, layerDrawStyle(layer).wallWidth));
      const pieces = bandPiecesFor(setId);
      // The shortest straight's art: its chord less the lap its joints share with a neighbour.
      const shortest = (Math.min(...pieces.filter((p) => p.turnDeg === 0).map((p) => p.chordCells)) - kitOverlap(pieces)) * size;
      const at = (s: number): Vec => [c[0] + e[0] * s, c[1] + e[1] * s];
      const across = kitRockWidth(pieces) * size;
      // Laid from half its own width inside the gap, so its body, not its end, meets the gap edge.
      const start = gapEdge - across / 2;
      const G = at(start);
      const S = at(start + Math.max(reach - start, shortest));
      // The void on the side a drawn wall along the stretch would put it.
      const onGap = (p: readonly number[]): boolean => Math.hypot(p[0] - G[0], p[1] - G[1]) < 1e-6;
      const run = planDrawnBand([S, G], layer.mergedFloor ?? [], []).runs.find((r) => onGap(r.points[0]) || onGap(r.points[r.points.length - 1]));
      const toGap = !run || onGap(run.points[run.points.length - 1]);
      const laid = layBandChain(toGap ? [S, G] : [G, S], [], pieces, size);
      const seat = seatLine(laid);
      if (seat.length === 0) return;
      // Slid along the line so its rock starts where it was asked to, and across it so the rock's
      // centre (its seat) runs on the door's line: a kit lays its rock out to the void side of a
      // drawn line, which would leave only the rock's floor-side edge on the door's line.
      const side: Vec = [-e[1], e[0]];
      let near = Infinity;
      let off = 0;
      for (const p of seat) {
        const v: Vec = [p[0] - c[0], p[1] - c[1]];
        near = Math.min(near, dot(v, e));
        off += dot(v, side) / seat.length;
      }
      const shift = start - near;
      const placed = laid.map((pl) => slid(pl, [e[0] * shift - side[0] * off, e[1] * shift - side[1] * off]));
      const keep = band(at, side, gapEdge, reach, 2 * across);
      out.push({ doorId: d.door.id, setId, tint: look.textureTint, size, placed, keep, centre: [c[0], c[1]], out: e, gapEdge, wallLine, reach, across });
    });
  }
  return out;
}

/** Takes the closing rock a rebuild left out of the walls sublayer `walls`, so its pool is its own again. */
export function clearClosingRocks(walls: Container): void {
  if (walls.children[0]?.label === CLOSING_ROCK) walls.removeChildAt(0).destroy({ children: true });
}

/** Draws `rocks` as the first child of the walls sublayer `walls`, under every wall's own rock, each kept to its `keep`. */
export function drawClosingRocks(walls: Container, rocks: readonly ClosingRock[]): void {
  const host = new Container();
  host.label = CLOSING_ROCK;
  for (const r of rocks) {
    const art = bandSetArt(r.setId);
    const held = new Container();
    const tint = isColoredSet(r.setId) ? 0xffffff : parseInt((r.tint ?? '#ffffff').replace('#', ''), 16) || 0xffffff;
    placeBand(held, withConnectors(r.placed, bandPiecesFor(r.setId), r.size), art, tint, 0);
    const mask = new Graphics().poly(r.keep.flat()).fill({ color: 0xffffff });
    held.addChild(mask);
    held.mask = mask;
    host.addChild(held);
  }
  walls.addChildAt(host, 0);
}
