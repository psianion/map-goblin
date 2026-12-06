// The rock that closes in on a door across a cave passage: from each wall the door's own piece
// meets to the door's frame, laid with that wall's own kit (`layBandChain`), as rock meets a door
// hung on a cave wall. Drawn under the passage's own rock and never past the wall line. It blocks
// nothing and is stored nowhere: read from the map on each rebuild.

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
  /** What was laid, slid along the door's line so its art ends on the door's gap edge. */
  placed: WalkPlacement[];
  /** What is drawn of it: from the wall line back past the gap edge, twice the rock's width across. */
  keep: Polygon;
  /** The door's centre, and the way out along its line toward this end. */
  centre: Vec;
  out: Vec;
  /** How far out from the centre the door's gap edge and the wall line lie, cells. */
  gapEdge: number;
  wallLine: number;
}

const dot = (p: Vec, q: Vec): number => p[0] * q[0] + p[1] * q[1];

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
 * kit, the wall's rock along the door's line from the wall line to the door's gap edge (half its
 * resolved width plus its frame's post; an Opening has none). Laid ending on the gap edge and
 * starting no nearer than one shortest straight back from it, each side's void as a drawn wall's
 * (`planDrawnBand`). A layer with no door on its own piece does no more than look at its doors.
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
      if (wallLine - gapEdge <= 1e-6) return;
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
      const G = at(gapEdge);
      const S = at(gapEdge + Math.max(wallLine - gapEdge, shortest));
      // The void on the side a drawn wall along the stretch would put it.
      const onGap = (p: readonly number[]): boolean => Math.hypot(p[0] - G[0], p[1] - G[1]) < 1e-6;
      const run = planDrawnBand([S, G], layer.mergedFloor ?? [], []).runs.find((r) => onGap(r.points[0]) || onGap(r.points[r.points.length - 1]));
      const toGap = !run || onGap(run.points[run.points.length - 1]);
      const laid = layBandChain(toGap ? [S, G] : [G, S], [], pieces, size);
      const seat = seatLine(laid);
      if (seat.length === 0) return;
      // Slid along the line so the art ends on the gap edge, not overhanging it.
      let near = Infinity;
      for (const p of seat) near = Math.min(near, dot([p[0] - c[0], p[1] - c[1]], e));
      const shift = gapEdge - near;
      const placed = laid.map((pl) => slid(pl, [e[0] * shift, e[1] * shift]));
      const across = kitRockWidth(pieces) * size;
      const n: Vec = [-e[1] * across, e[0] * across];
      const [from, to] = [at(gapEdge - across), at(wallLine)];
      const keep: Polygon = [
        [from[0] + n[0], from[1] + n[1]],
        [to[0] + n[0], to[1] + n[1]],
        [to[0] - n[0], to[1] - n[1]],
        [from[0] - n[0], from[1] - n[1]],
      ];
      out.push({ doorId: d.door.id, setId, tint: look.textureTint, size, placed, keep, centre: [c[0], c[1]], out: e, gapEdge, wallLine });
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
