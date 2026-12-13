// Copy to level: the selection copied onto other levels at the same map position, so storeys
// line up. Things go through the Duplicate paths (children through `createDuplicateCommand`,
// drawn walls with their doors through `wallCopyCommands`) with no offset and their names
// kept. A selected room brings what makes it that room: the floor under its face (out to the
// centre line of the drawn walls round it), the drawn walls, divide lines and floor-wall doors
// on its edge, what stands in it, and a room record pinned at the same point. Every level
// picked is one undo entry.

import type { AnyChild, Command, DoorChild, DungeonLayer, Layer, Level, Room, ShapeChild, ThresholdSegment, WallSegment } from './types';
import type { Polygon } from '../types/geometry';
import { AddChildCommand, CompositeCommand } from './commands';
import { AcceptRoomsCommand } from './roomCommands';
import { childCentre, createDuplicateCommand } from './propEdits';
import { resolveSelection } from './selectionResolve';
import { wallCopyCommands, type ClipboardWall } from './duplicateSelection';
import { doorsOnWall } from '../shared/wallTransform';
import { levelOf } from '../shared/lookScope';
import { nextRoomNumber, pointInRing, roomFace } from '../shared/roomUtils';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { pieceRegion } from '../engine/tools/eraseShapes';
import { wallCutHalfWidth, wallToRects } from '../engine/roomDetection';
import { floorPieces } from '../shared/floorPieces';
import { tidyRings } from '../shared/tidyRings';
import { patchArea } from '../shared/materialPatch';
import { bakedFades, fadesReaching } from '../shared/pieceFades';

/** The undo entry's name. */
export const COPY_TO_LEVEL_LABEL = 'Copy to level';

/** How far outside a room's face a wall or divide line segment's midpoint may lie and still be the room's, cells. */
const ROOM_EDGE_MARGIN = 0.25;
/** Areas below this, square cells, are rounding: a piece reaching out by less lies wholly inside. */
const MIN_AREA = 1e-4;

type State = { layers: readonly Layer[]; levels: readonly Level[] };

function dungeonLayersOn(state: State, levelId: string): DungeonLayer[] {
  return state.layers.filter((l): l is DungeonLayer => l.type === 'dungeon' && levelOf(state.levels, l).id === levelId);
}

/**
 * The layer on `targetLevelId` a copy from `sourceLayerId` lands on: the one at the same place
 * among its level's dungeon layers (stack order), or the target level's last when it has fewer;
 * when that one is locked, the nearest unlocked one (the lower one first on a tie). Null when
 * the target level has no unlocked dungeon layer.
 */
export function copyTargetLayer(state: State, sourceLayerId: string, targetLevelId: string): DungeonLayer | null {
  const source = state.layers.find((l) => l.id === sourceLayerId);
  if (!source || source.type !== 'dungeon') return null;
  const n = dungeonLayersOn(state, levelOf(state.levels, source).id).findIndex((l) => l.id === sourceLayerId);
  const on = dungeonLayersOn(state, targetLevelId);
  if (on.length === 0) return null;
  const at = Math.min(Math.max(n, 0), on.length - 1);
  for (let d = 0; d < on.length; d++) {
    for (const i of d === 0 ? [at] : [at - d, at + d]) {
      if (i >= 0 && i < on.length && !on[i].locked) return on[i];
    }
  }
  return null;
}

/** Whether a copy can land on `levelId`: it has an unlocked dungeon layer. */
export function levelTakesCopy(state: State, levelId: string): boolean {
  return dungeonLayersOn(state, levelId).some((l) => !l.locked);
}

// ─── What a room brings ──────────────────────────────────

function distToSegment(x: number, y: number, [ax, ay]: [number, number], [bx, by]: [number, number]): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
  return Math.hypot(x - (ax + t * dx), y - (ay + t * dy));
}

function distToRing(x: number, y: number, ring: readonly [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) best = Math.min(best, distToSegment(x, y, ring[i], ring[(i + 1) % ring.length]));
  return best;
}

/**
 * The runs of a polyline's segments that `counts`, each as the segment indices in order. A
 * closed line (last point on the first) whose run crosses its start is one run.
 */
function segmentRuns(points: readonly [number, number][], counts: (a: [number, number], b: [number, number]) => boolean): { all: boolean; runs: number[][] } {
  const n = points.length - 1;
  const inRun = Array.from({ length: Math.max(n, 0) }, (_, i) => counts(points[i], points[i + 1]));
  const runs: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (!inRun[i]) continue;
    if (i > 0 && inRun[i - 1]) runs[runs.length - 1].push(i);
    else runs.push([i]);
  }
  const all = n > 0 && inRun.every(Boolean);
  const [fx, fy] = points[0] ?? [0, 0];
  const closed = n >= 2 && points[n][0] === fx && points[n][1] === fy;
  if (!all && closed && runs.length > 1 && runs[0][0] === 0 && runs[runs.length - 1].includes(n - 1)) {
    const last = runs.pop()!;
    runs[0] = [...last, ...runs[0]];
  }
  return { all, runs };
}

/** The points of a run of segments. */
function runPoints(points: readonly [number, number][], run: readonly number[]): [number, number][] {
  return [points[run[0]], ...run.map((s) => points[s + 1])].map(([x, y]): [number, number] => [x, y]);
}

/** The index of the segment of `points` nearest a point. */
function nearestSegment(points: readonly [number, number][], [x, y]: [number, number]): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const d = distToSegment(x, y, points[i], points[i + 1]);
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return best;
}

/** What the selected rooms of one layer bring along, ready to copy (ids are given per copy). */
interface RoomContents {
  /** Floor pieces in stack order: whole ones as they are, the others cut to the faces. */
  floors: ShapeChild[];
  /** Drawn walls whole, or the runs of them on the rooms' edges, with their doors. */
  walls: ClipboardWall[];
  /** Divide lines (or runs of them) on the rooms' edges or inside, as points. */
  thresholds: [number, number][][];
  /** Children standing in the rooms (not floors, not doors). */
  childIds: string[];
  /** Doors on the floor's own walls (bound by position) on the rooms' edges, ready to copy. */
  doors: DoorChild[];
}

/** A floor piece as a copy: unlocked, out of any group, the id given at copy time. */
function floorCopy(shape: ShapeChild, patch: Partial<ShapeChild> = {}): ShapeChild {
  const copy = { ...structuredClone(shape), ...patch };
  delete copy.locked;
  delete copy.groupId;
  return copy;
}

/**
 * The contents of `rooms` on `layer`, leaving out the children and walls already in the
 * selection (`taken`), so nothing is copied twice.
 */
function roomContents(layer: DungeonLayer, rooms: readonly Room[], taken: ReadonlySet<string>): RoomContents {
  const out: RoomContents = { floors: [], walls: [], thresholds: [], childIds: [], doors: [] };
  const faces: Polygon[] = rooms.map((r) => roomFace(r)).filter((f) => f.length >= 3);
  if (faces.length === 0) return out;
  const inside = (x: number, y: number): boolean => faces.some((f) => pointInRing(x, y, f));
  const nearEdge = (x: number, y: number): boolean => faces.some((f) => distToRing(x, y, f) <= ROOM_EDGE_MARGIN);
  const onEdgeOrIn = (a: [number, number], b: [number, number]): boolean => {
    const mx = (a[0] + b[0]) / 2;
    const my = (a[1] + b[1]) / 2;
    return inside(mx, my) || nearEdge(mx, my);
  };

  // What the floor is cut to: the faces, out to the centre line of the drawn walls bounding
  // them (a face stops at a wall's inner side). The faces grown by the widest bounding wall's
  // half width, with sharp corners, kept to those walls' own strips: the floor gains nothing
  // beyond a divide line or a bare edge. Rooms of one floor come out as one region.
  const layerWidth = layer.style?.wallWidth ?? 0;
  const strips: Polygon[] = [];
  let grow = 0;
  for (const wall of layer.standaloneWalls) {
    for (let i = 0; i + 1 < wall.points.length; i++) {
      if (!onEdgeOrIn(wall.points[i], wall.points[i + 1])) continue;
      strips.push(...wallToRects({ ...wall, points: [wall.points[i], wall.points[i + 1]] }, layerWidth));
      grow = Math.max(grow, wallCutHalfWidth(wall, layerWidth));
    }
  }
  const filled = clipper2Engine.union(faces, []);
  const cutTo = grow > 0 ? clipper2Engine.intersection(clipper2Engine.inflate(filled, grow, 'miter'), clipper2Engine.union(filled, strips)) : filled;

  for (const c of layer.children) {
    if (taken.has(c.id)) continue;
    if (c.childType === 'shape') {
      const region = pieceRegion(c);
      if (region.length === 0) continue;
      const within = clipper2Engine.intersection(region, cutTo);
      if (patchArea(within) <= MIN_AREA) continue;
      if (patchArea(clipper2Engine.difference(region, cutTo)) <= MIN_AREA) {
        out.floors.push(floorCopy(c));
        continue;
      }
      // Cut to the faces, as an erase cuts: the parts flat, each keeping the fades that reach it.
      const fades = bakedFades(c);
      for (const contours of floorPieces(tidyRings(within))) {
        const part = floorCopy(c, { contours });
        delete part.tangents;
        delete part.transform;
        delete part.fades;
        if (fades) {
          const reaching = fadesReaching(fades, clipper2Engine.difference([contours[0]], contours.slice(1)));
          if (reaching.length > 0) part.fades = reaching;
        }
        out.floors.push(part);
      }
      continue;
    }
    if (c.childType === 'door') {
      // A door on the floor's own wall is bound by where it stands; one on the rooms' edge comes along.
      if (!c.wallId && nearEdge(c.position[0], c.position[1])) {
        const door = structuredClone(c);
        delete door.locked;
        delete door.groupId;
        delete door.roomA;
        delete door.roomB;
        out.doors.push(door);
      }
      continue;
    }
    const at = childCentre(c);
    if (at && inside(at.x, at.y)) out.childIds.push(c.id);
  }

  for (const wall of layer.standaloneWalls) {
    if (taken.has(wall.id)) continue;
    const { all, runs } = segmentRuns(wall.points, onEdgeOrIn);
    const doors = doorsOnWall(layer, wall.id);
    if (all) {
      out.walls.push({ wall, doors });
      continue;
    }
    for (const run of runs) {
      // A part of a wall is a new wall of just those points; the hand edits stay with the whole.
      const part: WallSegment = { ...structuredClone(wall), points: runPoints(wall.points, run) };
      delete part.nodeEdits;
      delete part.spanEdits;
      delete part.nodeInserts;
      const segs = new Set(run);
      out.walls.push({ wall: part, doors: doors.filter((d) => segs.has(nearestSegment(wall.points, d.position))) });
    }
  }

  for (const line of layer.thresholds ?? []) {
    const { all, runs } = segmentRuns(line.points, onEdgeOrIn);
    if (all) out.thresholds.push(line.points.map(([x, y]): [number, number] => [x, y]));
    else for (const run of runs) out.thresholds.push(runPoints(line.points, run));
  }
  return out;
}

// ─── The command ─────────────────────────────────────────

/** One source layer's share of the copy. */
interface SourcePlan {
  layer: DungeonLayer;
  childIds: Set<string>;
  walls: ClipboardWall[];
  rooms: Room[];
  contents: RoomContents | null;
}

export interface LevelCopy {
  command: Command | null;
  /** The levels something is copied to, in the order asked. */
  levelIds: string[];
  /** Selected doors left out because their wall was not in the selection. */
  doorsSkipped: number;
}

/**
 * Copies the selection `ids` to each of `targetLevelIds` at the same position, as one undo
 * entry. Each thing lands on its layer's counterpart on the target level (`copyTargetLayer`); a
 * level with no unlocked dungeon layer is left out. Names are kept; locked members come out
 * unlocked; a door without its wall is left out (`doorsSkipped`).
 */
export function createCopyToLevelCommand(state: State, ids: readonly string[], targetLevelIds: readonly string[]): LevelCopy {
  const label = COPY_TO_LEVEL_LABEL;
  const sel = resolveSelection(state, ids);
  const wallIds = new Set(sel.walls.map((w) => w.wall.id));
  const plans = new Map<string, SourcePlan>();
  const planOf = (layer: DungeonLayer): SourcePlan => {
    let plan = plans.get(layer.id);
    if (!plan) plans.set(layer.id, (plan = { layer, childIds: new Set(), walls: [], rooms: [], contents: null }));
    return plan;
  };
  const loneDoors: string[] = [];
  for (const { child, layer } of sel.children) {
    if (child.childType === 'door') {
      // A door with its wall comes along with the wall's copy; alone it stays.
      if (!wallIds.has(child.wallId)) loneDoors.push(child.id);
      continue;
    }
    planOf(layer).childIds.add(child.id);
  }
  for (const { wall, layer } of sel.walls) planOf(layer as DungeonLayer).walls.push({ wall, doors: doorsOnWall(layer as DungeonLayer, wall.id) });
  for (const { room, layer } of sel.rooms) planOf(layer).rooms.push(room);
  for (const plan of plans.values()) {
    if (plan.rooms.length === 0) continue;
    plan.contents = roomContents(plan.layer, plan.rooms, new Set([...plan.childIds, ...wallIds]));
  }
  // A selected door that comes with a selected room is no door left out.
  const roomDoors = new Set([...plans.values()].flatMap((p) => p.contents?.doors.map((d) => d.id) ?? []));
  const doorsSkipped = loneDoors.filter((id) => !roomDoors.has(id)).length;

  const commands: Command[] = [];
  const levelIds: string[] = [];
  for (const levelId of targetLevelIds) {
    const byTarget = new Map<string, { target: DungeonLayer; plans: SourcePlan[] }>();
    let refused = false;
    for (const plan of plans.values()) {
      const target = copyTargetLayer(state, plan.layer.id, levelId);
      if (!target) {
        refused = true;
        break;
      }
      const entry = byTarget.get(target.id) ?? { target, plans: [] };
      entry.plans.push(plan);
      byTarget.set(target.id, entry);
    }
    if (refused) continue;

    const levelCommands: Command[] = [];
    for (const { target, plans: onTarget } of byTarget.values()) {
      // Floors first, in their stack order, so what stands on them lands above.
      for (const plan of onTarget) {
        for (const floor of plan.contents?.floors ?? []) {
          levelCommands.push(new AddChildCommand(label, target.id, { ...structuredClone(floor), id: crypto.randomUUID() } as AnyChild));
        }
        for (const door of plan.contents?.doors ?? []) {
          levelCommands.push(new AddChildCommand(label, target.id, { ...structuredClone(door), id: crypto.randomUUID() } as AnyChild));
        }
      }
      const childIds = [...new Set(onTarget.flatMap((p) => [...p.childIds, ...(p.contents?.childIds ?? [])]))];
      if (childIds.length > 0) {
        const dup = createDuplicateCommand(state.layers, childIds, { offset: { x: 0, y: 0 }, targetLayerId: target.id, label, keepNames: true });
        if (dup.command) levelCommands.push(dup.command);
      }
      const walls = onTarget.flatMap((p) => [...p.walls, ...(p.contents?.walls ?? [])]);
      if (walls.length > 0) levelCommands.push(...wallCopyCommands(label, walls, target.id, 0, 0, true).commands);

      const rooms = onTarget.flatMap((p) => p.rooms);
      const lines = onTarget.flatMap((p) => p.contents?.thresholds ?? []);
      if (rooms.length > 0 || lines.length > 0) {
        const first = nextRoomNumber(target.rooms);
        const records: Room[] = rooms.map((room, k) => {
          const record: Room = { id: crypto.randomUUID(), name: room.name, number: first + k, anchor: [room.anchor[0], room.anchor[1]] };
          if (room.look) record.look = structuredClone(room.look);
          if (room.boundary) record.boundary = structuredClone(room.boundary);
          return record;
        });
        const thresholds: ThresholdSegment[] = lines.map((points) => ({ id: crypto.randomUUID(), points: structuredClone(points) }));
        levelCommands.push(new AcceptRoomsCommand(target.id, records, thresholds));
      }
    }
    if (levelCommands.length === 0) continue;
    commands.push(...levelCommands);
    levelIds.push(levelId);
  }
  return { command: commands.length === 0 ? null : new CompositeCommand(label, commands), levelIds, doorsSkipped };
}
