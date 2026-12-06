// Freestanding doors: a door placed anywhere, on a piece of wall of its own exactly its
// width, turned to its own angle. The piece is an ordinary drawn wall, so rendering, light
// blocking, hit tests and the table all treat the door as they treat any door. Pure: the
// Door tool and the card build their commands from these answers.

import type { DoorChild, DungeonLayer, WallSegment } from '../store/types';
import { doorWallId, polylineLength, projectDoorOnto, resolveDoors, resolveWalls } from './wallResolve';
import { snapToNearestWall } from './wallSnap';
import { isOwnPiece, type DoorwaySeal } from './doorwaySeal';
import { JOIN_REACH, pieceMeets } from './doorwayJoins';
import { clearGap, ROCK_FACE_REACH } from './rockLines';
import { blockingLinesOf } from '../engine/lighting/raycaster';

type Pt = [number, number];

/** How far a freestanding door reaches for a wall when it is anchored: one cell. */
export const ANCHOR_REACH = 1;

/** Whether a door stands free: placed so, or on a piece of its own from before the flag. */
export function isFreestanding(layer: DungeonLayer, door: DoorChild): boolean {
  return door.freestanding === true || isOwnPiece(layer, door.id) !== null;
}

/** On a wall; across a passage, on its own piece with both ends joined; or free-standing. */
export type DoorStanding = 'wall' | 'passage' | 'free';

/**
 * Where each end of `door`'s own piece meets a wall (`pieceMeets`) on the layer's blocking lines
 * (`blockingLinesOf`), the piece and the door passed over. Null when the door is not on its own
 * piece.
 */
function ownPieceMeets(layer: DungeonLayer, door: DoorChild): { piece: WallSegment; ends: [Pt | null, Pt | null] } | null {
  const piece = isOwnPiece(layer, door.id);
  if (!piece) return null;
  const [a, b] = piece.points as Pt[];
  return { piece, ends: pieceMeets(a, b, blockingLinesOf(layer), [piece.id, door.id]) ?? [null, null] };
}

/**
 * Where `door` stands: `passage` when it is on its own piece and both ends meet a wall, joined
 * within a cell or already on it, as the table and the Door tool's preview read it.
 */
export function doorStanding(layer: DungeonLayer, door: DoorChild): DoorStanding {
  const own = ownPieceMeets(layer, door);
  if (!own) return door.freestanding === true ? 'free' : 'wall';
  return own.ends[0] && own.ends[1] ? 'passage' : 'free';
}

/**
 * The passage a door on its own piece stands across, as positions along the piece from its first
 * point: from the wall line each end meets, each side stopped at the rock's face where one is
 * found (`clearGap`, looked for from `origin` out to one cell past that wall line), and the two
 * wall lines themselves. Null unless both ends meet a wall.
 */
function passageAlong(layer: DungeonLayer, own: { piece: WallSegment; ends: [Pt | null, Pt | null] }, origin: Pt): { clear: [number, number]; walls: [number, number] } | null {
  const [lo, hi] = own.ends;
  if (!lo || !hi) return null;
  const [a, b] = own.piece.points as Pt[];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length === 0) return null;
  const dir: Pt = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const along = (p: Pt) => (p[0] - a[0]) * dir[0] + (p[1] - a[1]) * dir[1];
  const [from, to, o] = [along(lo), along(hi), along(origin)];
  const [back, ahead] = clearGap(layer, origin, Math.atan2(dir[1], dir[0]), [o - from + ROCK_FACE_REACH, to - o + ROCK_FACE_REACH]);
  return { clear: [back === null ? from : Math.max(from, o - back), ahead === null ? to : Math.min(to, o + ahead)], walls: [from, to] };
}

/**
 * The passage a door across one stands in along its piece, wall line to wall line, or rock face
 * to rock face where the rock shows them (`passageAlong`): the most it may be (`resizeOwnPiece`).
 * Null for any door not across a passage.
 */
export function passageWidth(layer: DungeonLayer, door: DoorChild): number | null {
  const own = ownPieceMeets(layer, door);
  const span = own && passageAlong(layer, own, doorPlacement(layer, door).position);
  return span ? span.clear[1] - span.clear[0] : null;
}

/**
 * The least a door across a passage may be and still join both its walls: the wall lines' span
 * less a reach (`JOIN_REACH`) at each end (`resizeOwnPiece`). Null for any door not across a passage.
 */
export function passageLeast(layer: DungeonLayer, door: DoorChild): number | null {
  const own = ownPieceMeets(layer, door);
  const span = own && passageAlong(layer, own, doorPlacement(layer, door).position);
  return span ? Math.max(0, span.walls[1] - span.walls[0] - 2 * JOIN_LEEWAY) : null;
}

/** A hair inside the joining reach, so an end the reach away from its wall still joins it. */
const JOIN_LEEWAY = JOIN_REACH - 1e-9;

/**
 * A door on its own piece made `width` wide together with its piece: the piece resized about
 * the door's centre (where the resolver puts it), the door's width and centre with it. A door
 * across a passage is never wider than the passage, wall line to wall line or rock face to rock
 * face (`passageAlong`), and stays inside it; nor narrower, or further off, than keeps both its
 * ends joined to their walls (`passageLeast`). Null when the door is not on its own piece.
 */
export function resizeOwnPiece(layer: DungeonLayer, doorId: string, width: number): DoorwaySeal | null {
  const door = layer.children.find((c): c is DoorChild => c.id === doorId && c.childType === 'door');
  const own = door && ownPieceMeets(layer, door);
  if (!door || !own) return null;
  const [a, b] = own.piece.points as Pt[];
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (length === 0) return null;
  const dir: Pt = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const along = (p: Pt) => (p[0] - a[0]) * dir[0] + (p[1] - a[1]) * dir[1];
  const at = (t: number): Pt => [a[0] + dir[0] * t, a[1] + dir[1] * t];
  const half = Math.min(door.width, length) / 2;
  let centre = Math.min(length - half, Math.max(half, along(door.position)));
  let w = width;
  const span = passageAlong(layer, own, at(centre));
  if (span) {
    const [from, to] = span.clear;
    const [lo, hi] = span.walls;
    w = Math.min(to - from, Math.max(w, hi - lo - 2 * JOIN_LEEWAY));
    // Inside the passage, and each end within its reach of its wall line.
    const least = Math.max(from + w / 2, hi - JOIN_LEEWAY - w / 2);
    const most = Math.min(to - w / 2, lo + JOIN_LEEWAY + w / 2);
    if (least <= most) centre = Math.min(most, Math.max(least, centre));
    else centre = Math.min(to - w / 2, Math.max(from + w / 2, centre));
  }
  // The piece keeps its drawn direction.
  const after: Pt[] = [at(centre - w / 2), at(centre + w / 2)];
  const moved = after.some((p, i) => Math.hypot(p[0] - own.piece.points[i][0], p[1] - own.piece.points[i][1]) >= 1e-9);
  return {
    door: { width: w, position: at(centre) },
    walls: moved ? [{ id: own.piece.id, before: [[...a], [...b]], after }] : [],
  };
}

/**
 * The piece a freestanding door stands on: a straight wall `width` long, centred on `at`,
 * turned to `angle` (radians), drawn as the Wall tool draws it. The id is left empty.
 */
export function freePiece(
  at: [number, number],
  angle: number,
  width: number,
  look: Pick<WallSegment, 'wallType' | 'direction' | 'color'>,
): WallSegment {
  const [hx, hy] = [(Math.cos(angle) * width) / 2, (Math.sin(angle) * width) / 2];
  return {
    id: '',
    points: [
      [at[0] - hx, at[1] - hy],
      [at[0] + hx, at[1] + hy],
    ],
    wallType: look.wallType,
    direction: look.direction,
    color: look.color,
    roughness: 0,
  };
}

/** Where a door is drawn now, and at what angle (radians). */
export function doorPlacement(layer: DungeonLayer, door: DoorChild): { position: [number, number]; angle: number } {
  const r = resolveDoors(layer, resolveWalls(layer)).find((x) => x.door.id === door.id);
  return { position: r?.position ?? door.position, angle: r?.angle ?? door.angle };
}

/** The most a wall may run off a door's own line and still take it when anchored, as a sine: 30°. */
const ANCHOR_TURN = Math.sin(Math.PI / 6);

/**
 * Where anchoring puts a freestanding door: onto the nearest wall within one cell of it,
 * other than its own piece, long enough to take it and running within 30° of the door's own
 * line (a wall across it, as a passage's side walls are, would turn it and cut a hole in
 * itself). Null when there is none.
 */
export function anchorFor(
  layer: DungeonLayer,
  door: DoorChild,
): Pick<DoorChild, 'wallId' | 'position' | 'angle'> | null {
  const own = isOwnPiece(layer, door.id)?.id ?? (door.freestanding ? door.wallId : null);
  const { position: at, angle } = doorPlacement(layer, door);
  const walls = resolveWalls(layer).filter((w) => {
    if (w.id === own || polylineLength(w.points) < door.width - 1e-6) return false;
    const near = snapToNearestWall(at, [w], ANCHOR_REACH);
    return near !== null && Math.abs(Math.sin(near.angle - angle)) <= ANCHOR_TURN;
  });
  const snap = snapToNearestWall(at, walls, ANCHOR_REACH);
  const wall = snap ? walls.find((w) => w.id === snap.wallId) : undefined;
  if (!snap || !wall) return null;
  const placed = projectDoorOnto(door, wall, snap.position);
  return {
    wallId: doorWallId(wall),
    position: placed.position,
    angle: placed.angle,
  };
}
