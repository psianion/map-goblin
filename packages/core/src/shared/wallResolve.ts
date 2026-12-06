import type { DungeonLayer } from '../store/types';
import type { DoorChild, WallSegment } from './types';
import { snapToNearestWall } from './wallSnap';
import { clearGap, hasRockFaces, ROCK_FACE_REACH } from './rockLines';
import { pieceMeets } from './doorwayJoins';
import { LONGEST_PLACED_PIECE } from './doorwaySeal';
import { caveEdges, caveSeams, caveWallId, caveWallRuns, floorEdgeOpenSpans, onCaveEdge, seamBridgeAt } from './caveFloor';
import {
  authoredBoundaries,
  authoredRing,
  connectorChildren,
  connectorToDoor,
  spansInside,
} from './authoredRooms';

/**
 * A wall the rest of the engine can consume: a standalone `WallSegment` or one
 * edge of a `mergedFloor` ring, promoted to a real wall. Resolved in one place so
 * occlusion, lighting, the door tool and the renderers all agree on what a wall
 * is instead of each extracting edges its own way. Rooms are places, not walls:
 * nothing about a room occludes. A painted cave's outline is a `cave` wall, one
 * closed polyline per ring (shared/caveFloor.ts): it blocks and takes doors, but it
 * is the cave's own edge, never drawn, picked or edited as a drawn wall.
 */
export interface ResolvedWall extends WallSegment {
  kind: 'standalone' | 'floor' | 'cave';
  /** Index into `mergedFloor`. Floor kind only — the ring's stone edits key on it. */
  ring?: number;
  /** Index of this edge within its ring. Floor kind only. */
  edge?: number;
  /** The rock width its cave's floors pin, cells. Cave kind only; absent = the layer's wall width. */
  bandWidth?: number;
  /** The floor ring edge whose look a door on this wall takes. A seam bridge's only (`seamBridgeWall`). */
  doorLook?: { ring: number; edge: number };
}

/**
 * A door resolved onto a wall. `position` and `angle` are derived from the
 * projection on every resolve — the copies stored on the child are authored
 * intent, never the truth about where the door is now.
 */
export interface ResolvedDoor {
  door: DoorChild;
  /** `null` when nothing was in range: the door is detached. */
  wall: ResolvedWall | null;
  /** Parametric position along `wall` by arc length. */
  t: number;
  position: [number, number];
  angle: number;
  /** Detached doors stay listed everywhere but are excluded from occlusion. */
  detached: boolean;
  /**
   * A door on its own piece held inside the rock's faces (`onOwnPiece`): where it stood and how
   * wide it was before, which is what it blocks along (`toOcclusionDoors`) and cuts out of its
   * walls (`doorOpeningCuts`). Walking, sight and light keep to the door and its joins, wall line
   * to wall line, whatever is drawn.
   */
  blocks?: { position: [number, number]; width: number };
}

/**
 * `wallId` of a door anchored to the floor outline. Floor rings are recomputed
 * from the shapes on every change, so there is no stable id to point at — the
 * anchor is the authored position plus projection, nothing more.
 */
export const FLOOR_ANCHORED = '';

/** Re-anchoring range for a door with no usable hint: its own width, min one cell. */
const MIN_ANCHOR_RANGE = 1;

/**
 * Ring edges are named `floor:{ring}:{edge}`, following the `floor:` convention
 * the node-edit overlay already uses for whole rings. Nothing persists these —
 * they are rebuilt every resolve. That is also why the separator differs from
 * the legacy `floor-{ring}-{edge}` wallIds old saves carry: those miss the
 * lookup and re-anchor by projection, which is exactly what they should do.
 */
function floorEdgeId(ring: number, edge: number): string {
  return `floor:${ring}:${edge}`;
}

/**
 * The `wallId` a door on `wall` stores. Floor edges and cave edges are rebuilt on
 * every change (a re-union or a repaint renumbers them), so a door on one keeps no
 * id and re-anchors by projection.
 */
export function doorWallId(wall: Pick<ResolvedWall, 'id' | 'kind'>): string {
  return wall.kind === 'floor' || wall.kind === 'cave' ? FLOOR_ANCHORED : wall.id;
}


type Memo<T> = Map<string, { keys: readonly unknown[]; out: T }>;
const wallMemo: Memo<ResolvedWall[]> = new Map();
const doorMemo: Memo<ResolvedDoor[]> = new Map();

/**
 * Per-layer memo keyed on input identity. The store is immer-backed, so a
 * changed reference *is* "the geometry changed" — cheaper than a dirty set
 * because no call site has to remember to invalidate.
 */
function memo<T>(
  store: Memo<T>,
  layerId: string,
  keys: readonly unknown[],
  compute: () => T,
): T {
  const hit = store.get(layerId);
  if (hit && hit.keys.length === keys.length && hit.keys.every((k, i) => k === keys[i])) {
    return hit.out;
  }
  const out = compute();
  store.set(layerId, { keys, out });
  return out;
}

/**
 * Every wall on a layer: standalone segments and one wall per floor-ring edge.
 * Promoting the ring edges here rather than at either sweep is what makes the
 * referee's sweep and the table's mask occlude on the same union: both read
 * `extractWallSegments`, which reads this.
 */
export function resolveWalls(layer: DungeonLayer): ResolvedWall[] {
  return memo(wallMemo, layer.id, [layer.standaloneWalls, layer.mergedFloor, layer.children, layer.caveOpenings], () => {
    const walls: ResolvedWall[] = layer.standaloneWalls.map((w) => ({
      ...w,
      kind: 'standalone',
    }));
    const caves = caveEdges(layer);
    const rings = layer.mergedFloor ?? [];
    for (let ring = 0; ring < rings.length; ring++) {
      const poly = rings[ring];
      if (poly.length < 2) continue;
      for (let edge = 0; edge < poly.length; edge++) {
        const [a, b] = [poly[edge], poly[(edge + 1) % poly.length]];
        // Along a cave's outline the cave's own wall stands (below): one wall there, not two.
        if (caves.length > 0 && onCaveEdge([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], caves)) continue;
        walls.push({
          id: floorEdgeId(ring, edge),
          points: [poly[edge], poly[(edge + 1) % poly.length]],
          // Floor rings occlude like any solid wall — that is what makes light
          // through an open floor door fall out of the existing split logic.
          wallType: 'normal',
          direction: 'both',
          color: '#000000',
          width: 1,
          roughness: 0,
          kind: 'floor',
          ring,
          edge,
        });
      }
    }
    // A painted cave owns its edge: one closed wall per ring of its outline, wherever it
    // runs, so a cave inside another floor still blocks and takes doors. Where the rock was
    // erased open (`caveOpenings`) the ring stands as the runs between the openings, and the
    // open edges are no wall at all: the floor edge along them was passed over above. Nor is
    // a stretch that lies in another floor (`caveSeams`): the two floors open to each other.
    const seams = caves.length > 0 ? caveSeams(layer) : [];
    caves.forEach((cave, c) => {
      cave.rings.forEach((ring, i) => {
        const ringSeams = seams[c]?.[i];
        let runs = caveWallRuns(ring, layer.caveOpenings, ringSeams);
        // At a seam a run ends where the floor wall it meets ends, on the same point, so no
        // hairline is left between the two.
        if (ringSeams?.some((s) => s.length > 0)) runs = runs.map((run) => (sameEnds(run) ? run : endsOnFloor(run, rings)));
        runs.forEach((points, k) => {
          walls.push({
            id: runs.length === 1 ? caveWallId(cave, i) : `${caveWallId(cave, i)}:${k}`,
            points,
            wallType: 'normal',
            direction: 'both',
            color: '#000000',
            width: 1,
            roughness: 0,
            // The door kit follows the cave's band, as a door on a banded floor ring's does.
            textureSetId: cave.material,
            kind: 'cave',
            ...(cave.width === undefined ? {} : { bandWidth: cave.width }),
          });
        });
      });
    });
    // A door saved on the floor outline (no wall of its own) across a cave's opening into another
    // floor hangs on the line across it, a piece from one wall end to the other: it shuts the
    // opening the rock left there. Its rock and walk follow the cave's; its door kit the wall it
    // stands in (`seamBridgeWall`).
    if (caves.length > 0) {
      for (const door of layer.children) {
        if (door.childType !== 'door' || door.wallId !== FLOOR_ANCHORED || door.placed) continue;
        const piece = seamBridgeWall(layer, door.position, bridgeWallId(door), walls);
        if (piece) walls.push(piece);
      }
    }
    return walls;
  });
}

/** How near a wall's end at a seam must lie to a merged floor vertex to end on it, cells: the union rounds its rings. */
const SEAM_END_SNAP = 0.02;

const sameEnds = (run: readonly [number, number][]): boolean => {
  const [a, b] = [run[0], run[run.length - 1]];
  return a[0] === b[0] && a[1] === b[1];
};

/** `line` with each end moved onto the merged floor's vertex within SEAM_END_SNAP of it, where there is one. */
function endsOnFloor(line: readonly [number, number][], rings: readonly [number, number][][]): [number, number][] {
  const onFloor = (p: [number, number]): [number, number] => {
    let best: [number, number] = p;
    let near = SEAM_END_SNAP;
    for (const ring of rings) {
      for (const v of ring) {
        const d = Math.hypot(v[0] - p[0], v[1] - p[1]);
        if (d <= near) {
          near = d;
          best = v;
        }
      }
    }
    return [best[0], best[1]];
  };
  const out = line.map((p): [number, number] => [p[0], p[1]]);
  out[0] = onFloor(out[0]);
  out[out.length - 1] = onFloor(out[out.length - 1]);
  return out;
}

/** The id of the piece a floor-anchored door across a seam's opening hangs on. */
const bridgeWallId = (door: Pick<DoorChild, 'id'>): string => `bridge:${door.id}`;

/**
 * The seam bridge within reach of `at` (`seamBridgeAt`) as the wall a door across it hangs on,
 * named `id`: the whole opening, from one wall end exactly to the other, so a shut door leaves
 * nothing open beside it. A door on it takes the look of the floor wall it meets at an end
 * (`doorLook`): the opening is a gap in that wall. Where it meets none (another cave's rock), it
 * takes the cave's. Null where there is none. The Door tool places a door across it with this,
 * as a saved door resolves onto it. `walls` are the layer's floor walls (`resolveWalls`).
 */
export function seamBridgeWall(layer: DungeonLayer, at: [number, number], id: string, walls: readonly ResolvedWall[] = resolveWalls(layer)): ResolvedWall | null {
  const hit = seamBridgeAt(layer, at);
  if (!hit) return null;
  const [a, b] = hit.line;
  if (Math.hypot(b[0] - a[0], b[1] - a[1]) < APERTURE_MIN_SPAN) return null;
  const points = endsOnFloor([a, b], layer.mergedFloor ?? []);
  const meets = walls.find(
    (w) => w.kind === 'floor' && w.ring !== undefined && w.edge !== undefined && w.points.some((p) => points.some((q) => p[0] === q[0] && p[1] === q[1])),
  );
  return {
    id,
    points,
    ...(meets ? { doorLook: { ring: meets.ring!, edge: meets.edge! } } : {}),
    wallType: 'normal',
    direction: 'both',
    color: '#000000',
    width: 1,
    roughness: 0,
    textureSetId: hit.cave.material,
    kind: 'cave',
    ...(hit.cave.width === undefined ? {} : { bandWidth: hit.cave.width }),
  };
}

/**
 * The doorways connectors cut in the room boundaries they cross, in the shape
 * `buildOcclusionSegments` splits a wall with.
 *
 * The blob∩wall span replaces a wall door's `position`/`width` — same machinery, a
 * truer span, and it needs no re-anchoring at all: a connector cuts every edge it
 * actually swallows, in *both* the rooms it joins, rather than the one wall a
 * projection found nearest. Two boundaries that only touch are pierced by nothing
 * and stay mutually opaque (O4), because a span the blob does not cover simply is
 * not returned.
 *
 * Every wall, not only a drawn room's: a blob is the opening, so a real wall or a
 * floor ring lying across the doorway is part of that doorway exactly as it is for
 * a wall door's aperture (O3). Anything the blob does not swallow is untouched.
 *
 * State gating is the door's own, untouched: `getDoorOcclusion` reads the twin,
 * so an arch is always open and a door-kind joint opens and shuts with the state
 * the table wrote onto the child.
 */
export function connectorApertures(
  layer: DungeonLayer,
  walls: readonly ResolvedWall[],
): DoorChild[] {
  const children = layer.children ?? [];
  const joints = connectorChildren(children).filter((c) => c.visible !== false);
  if (joints.length === 0) return [];
  const boundaries = authoredBoundaries(children);
  const doors: DoorChild[] = [];
  for (const connector of joints) {
    const blob = authoredRing(connector);
    if (blob.length < 3) continue;
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of blob) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    const twin = connectorToDoor(connector, boundaries);
    for (const wall of walls) {
      const a = wall.points[0];
      const b = wall.points[wall.points.length - 1];
      // ponytail: box reject first. A cave layer carries thousands of ring edges and a
      // blob touches a handful; without this the clip runs against every one of them.
      if (Math.max(a[0], b[0]) < minX || Math.min(a[0], b[0]) > maxX) continue;
      if (Math.max(a[1], b[1]) < minY || Math.min(a[1], b[1]) > maxY) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < APERTURE_MIN_SPAN) continue;
      const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      for (const [t0, t1] of spansInside(a, b, blob)) {
        const width = (t1 - t0) * len;
        if (width < APERTURE_MIN_SPAN) continue;
        const m = (t0 + t1) / 2;
        doors.push({
          ...twin,
          wallId: wall.id,
          position: [a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m],
          angle,
          width,
        });
      }
    }
  }
  return doors;
}

/**
 * Where a floor ring runs through a region erased open (`caveOpenings`): each stretch of its
 * edges inside one (`floorEdgeOpenSpans`) as an aperture in the shape `buildOcclusionSegments`
 * splits a wall with, a bare archway, so light, sight and tokens pass. Floor edges only: a
 * painted cave's wall is already cut into its runs (`caveWallRuns`), and a drawn wall is
 * never opened.
 */
export function openingApertures(layer: DungeonLayer, walls: readonly ResolvedWall[]): DoorChild[] {
  const openings = layer.caveOpenings;
  if (!openings || openings.length === 0) return [];
  const doors: DoorChild[] = [];
  for (const wall of walls) {
    if (wall.kind !== 'floor') continue;
    const [a, b] = wall.points;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < APERTURE_MIN_SPAN) continue;
    floorEdgeOpenSpans(a, b, openings).forEach(([t0, t1], k) => {
      const m = (t0 + t1) / 2;
      doors.push({
        id: `opening:${wall.id}:${k}`,
        name: '',
        childType: 'door',
        visible: true,
        wallId: wall.id,
        position: [a[0] + (b[0] - a[0]) * m, a[1] + (b[1] - a[1]) * m],
        angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
        width: (t1 - t0) * len,
        style: 'archway',
        state: 'open',
        isSecret: false,
        bare: true,
      });
    });
  }
  return doors;
}

/** Every door on a layer, projected onto the wall it currently sits on. */
export function resolveDoors(
  layer: DungeonLayer,
  resolvedWalls: ResolvedWall[],
): ResolvedDoor[] {
  return memo(doorMemo, layer.id, [layer.children, resolvedWalls, layer.rockLines], () => {
    const byId = new Map(resolvedWalls.map((w) => [w.id, w]));
    // A door on its own piece is held inside the rock's faces, where the lines record them.
    const faces = hasRockFaces(layer.rockLines) ? { layer, walls: resolvedWalls } : undefined;
    return layer.children
      .filter((c): c is DoorChild => c.childType === 'door')
      .map((door) => resolveDoor(door, resolvedWalls, byId, faces));
  });
}

/** What the rock faces a door on its own piece is held inside are read from: the layer's rock lines and walls. */
interface FacesFrom {
  layer: Pick<DungeonLayer, 'rockLines'>;
  walls: ResolvedWall[];
  /** `walls` as the segments an end of a piece meets (`pieceMeets`), made on first use. */
  segs?: { points: [number, number][]; sourceId: string }[];
}

/**
 * How far *sideways* off the door another wall may stand and still be searched
 * as part of the same doorway: half the door's width, plus half a cell of slack.
 * This is the perpendicular reach only — how much of a wall it finds gets cut is
 * decided by `apertureOnWall`, which clips to the door's own span.
 *
 * ponytail: the slack is the calibration knob. It exists because a hand-drawn map
 * leaves a gap between where a floor shape stops and the wall its door sits in —
 * `vision-two-rooms` leaves exactly one cell — and the `mergedFloor` ring edge in
 * that gap is a solid occluder like any other. Widening it costs nothing along
 * the wall now; it only reaches further across the gap.
 */
const APERTURE_SLACK = 0.5;

/** Past this much sine between them, two walls are not the same doorway. ~14°. */
const APERTURE_PARALLEL = 0.25;

/** Shorter than this, an overlap is float noise at an abutment, not a doorway. */
const APERTURE_MIN_SPAN = 1e-6;

/** Shorter than this, a door's span only grazes another wall: no cut, so no hairline hole nothing draws or controls. */
const APERTURE_MIN_CUT = 0.05;

/**
 * The stretch of `wall` the door's own span covers, expressed as the door
 * `buildOcclusionSegments` would cut it out with — centre and width of the
 * overlap between the door's span projected onto the wall's chord and the chord
 * itself. `null` when the two only abut or overlap by less than `APERTURE_MIN_CUT`.
 *
 * This is what stops the aperture from being a whole-wall toggle. The occlusion
 * split projects the door centre onto the wall *clamped to its ends*, so a jamb
 * that merely starts where the door stops would take a full door's width of hole
 * anchored at that end — the entire flanking segment swinging transparent with
 * the door. Clipped to the span, a jamb overlaps by nothing and stays solid,
 * while a ring edge running past the doorway gets a hole exactly the doorway
 * wide and stays solid either side of it.
 */
function apertureOnWall(
  r: ResolvedDoor,
  wall: ResolvedWall,
): { position: [number, number]; width: number } | null {
  const a = wall.points[0];
  const b = wall.points[wall.points.length - 1];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < APERTURE_MIN_SPAN) return null;
  const ux = (b[0] - a[0]) / len;
  const uy = (b[1] - a[1]) / len;
  const half = r.door.width / 2;
  const dx = Math.cos(r.angle) * half;
  const dy = Math.sin(r.angle) * half;
  const along = (x: number, y: number) => (x - a[0]) * ux + (y - a[1]) * uy;
  const s1 = along(r.position[0] - dx, r.position[1] - dy);
  const s2 = along(r.position[0] + dx, r.position[1] + dy);
  const lo = Math.max(0, Math.min(s1, s2));
  const hi = Math.min(len, Math.max(s1, s2));
  if (hi - lo < APERTURE_MIN_CUT) return null;
  const mid = (lo + hi) / 2;
  return { position: [a[0] + ux * mid, a[1] + uy * mid], width: hi - lo };
}

/** `r` as it blocks and opens its walls: a door held inside the rock's faces as it stood before (`ResolvedDoor.blocks`). */
function asBlocking(r: ResolvedDoor): ResolvedDoor {
  return r.blocks ? { ...r, door: { ...r.door, width: r.blocks.width }, position: r.blocks.position } : r;
}

/**
 * Resolved doors in the shape `buildOcclusionSegments` groups by: `wallId` is
 * the resolved wall's, `position` is the projected one. Detached doors are
 * dropped so a door with no wall never blocks light from nowhere.
 *
 * `walls` opts a caller into the *aperture* rule, and only the occlusion path
 * wants it: a doorway is a gap in the geometry, not a gap in one wall. A door
 * resolves onto exactly one wall, so on a map whose floor stops short of the wall
 * its door is in, the ring edges either side of that wall stayed solid and the
 * door opened onto nothing — the referee's sweep and the table's mask both
 * stopped at the floor's edge no matter what the DM did with the door. Every wall
 * running the same way as the door and inside its aperture is pierced by it, so
 * they open and shut together — but only across the door's own span, never along
 * their whole length. A wall crossing the jamb at an angle is a different wall
 * and is left alone.
 */
export function toOcclusionDoors(
  resolved: ResolvedDoor[],
  walls: ResolvedWall[] = [],
): DoorChild[] {
  const doors: DoorChild[] = [];
  for (const drawn of resolved) {
    if (drawn.detached) continue;
    const r = asBlocking(drawn);
    doors.push({ ...r.door, wallId: r.wall!.id, position: r.position, angle: r.angle });
    const reach = r.door.width / 2 + APERTURE_SLACK;
    for (const wall of walls) {
      if (wall.id === r.wall!.id) continue;
      const snap = snapToNearestWall(r.position, [wall], reach);
      if (!snap || Math.abs(Math.sin(snap.angle - r.angle)) > APERTURE_PARALLEL) continue;
      const cut = apertureOnWall(r, wall);
      if (!cut) continue;
      doors.push({ ...r.door, wallId: wall.id, ...cut, angle: snap.angle });
    }
  }
  return doors;
}

/** How far off a door's line another wall may lie and still be part of the same run. */
const RUN_LINE_SLACK = 0.05;
/** Past this much sine between them, two walls do not run the same way. ~1°. */
const RUN_PARALLEL = 0.02;

/** A 2-point wall lying on the door's own line, as its span along that line. */
function onDoorLine(
  wall: ResolvedWall,
  origin: [number, number],
  angle: number,
): [number, number] | null {
  if (wall.points.length !== 2) return null;
  const [a, b] = wall.points;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < APERTURE_MIN_SPAN) return null;
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  if (Math.abs((ux * (b[1] - a[1]) - uy * (b[0] - a[0])) / len) > RUN_PARALLEL) return null;
  const off = (p: [number, number]) => ux * (p[1] - origin[1]) - uy * (p[0] - origin[0]);
  if (Math.abs(off(a)) > RUN_LINE_SLACK || Math.abs(off(b)) > RUN_LINE_SLACK) return null;
  const along = (p: [number, number]) => (p[0] - origin[0]) * ux + (p[1] - origin[1]) * uy;
  const s = along(a);
  const e = along(b);
  return [Math.min(s, e), Math.max(s, e)];
}

/**
 * The widest a door may be where it sits, cells.
 *
 * A door no wider than its own wall slides along it to fit, so the wall's length
 * is always room enough. Past that the door sits centred on its wall (see
 * `resolveDoor`), and it may keep growing over every wall that carries on along
 * the same line without a break: a doorway drawn as its own short piece between
 * two longer ones (fieldstone-keep, emberhold-crypt) opens into them, and they
 * are cut to match (`doorOpeningCuts`). The run is measured both ways from the
 * wall's middle and the nearer end wins, so the door never hangs past either.
 * A bent wall keeps its own length. Infinity for a detached door.
 */
export function doorOpeningLimit(resolved: ResolvedDoor, walls: ResolvedWall[]): number {
  const host = resolved.wall;
  if (!host) return Infinity;
  const own = polylineLength(host.points);
  if (host.points.length !== 2) return own;
  const [a, b] = host.points;
  const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const spans = walls
    .map((w) => onDoorLine(w, mid, angle))
    .filter((s): s is [number, number] => s !== null);
  let lo = -own / 2;
  let hi = own / 2;
  for (let grew = true; grew; ) {
    grew = false;
    for (const [s, e] of spans) {
      if (s <= hi + RUN_LINE_SLACK && e > hi + APERTURE_MIN_SPAN) {
        hi = e;
        grew = true;
      }
      if (e >= lo - RUN_LINE_SLACK && s < lo - APERTURE_MIN_SPAN) {
        lo = s;
        grew = true;
      }
    }
  }
  return Math.max(own, 2 * Math.min(-lo, hi));
}

/**
 * The widest the door `doorId` on `layer` may be (see `doorOpeningLimit`);
 * Infinity when it is not a wall door or has no wall.
 */
export function doorOpeningLimitOn(layer: DungeonLayer, doorId: string): number {
  const walls = resolveWalls(layer);
  const r = resolveDoors(layer, walls).find((d) => d.door.id === doorId);
  return r ? doorOpeningLimit(r, walls) : Infinity;
}

/**
 * Every stretch of wall a door's opening takes out of the drawn walls: its own
 * wall across the door's whole width, and each wall lying on the same line that
 * the opening reaches into, clipped to the part it covers. A door wider than its
 * own short wall therefore cuts its neighbours too, and a floor edge running
 * under a drawn wall opens with it. Same shape `buildOcclusionSegments` takes,
 * with `ring` set on floor-ring edges. Empty for a detached door.
 */
export function doorOpeningCuts(
  resolved: ResolvedDoor,
  walls: ResolvedWall[],
): { wallId: string; position: [number, number]; width: number; ring?: number }[] {
  const host = resolved.wall;
  if (!host) return [];
  // A door held inside the rock's faces opens its piece as it stood before: the rock closing in on
  // it is laid on its own (doorRock.ts), and none of the piece is drawn beside it.
  resolved = asBlocking(resolved);
  const cuts: { wallId: string; position: [number, number]; width: number; ring?: number }[] = [
    { wallId: host.id, position: resolved.position, width: resolved.door.width, ring: host.ring },
  ];
  for (const wall of walls) {
    if (wall.id === host.id || !onDoorLine(wall, resolved.position, resolved.angle)) continue;
    const cut = apertureOnWall(resolved, wall);
    if (cut) cuts.push({ wallId: wall.id, ...cut, ring: wall.ring });
  }
  return cuts;
}

/**
 * Where `door` lands when dragged to `point` on `wall` — the same projection and
 * end clamp a resolve applies, so what a drag commits is what the next render
 * draws. The door tool's drag is the only caller; everything else resolves.
 */
export function projectDoorOnto(
  door: DoorChild,
  wall: ResolvedWall,
  point: [number, number],
): ResolvedDoor {
  return resolveDoor(
    { ...door, position: point, wallId: wall.id },
    [wall],
    new Map([[wall.id, wall]]),
  );
}

function resolveDoor(
  door: DoorChild,
  walls: ResolvedWall[],
  byId: Map<string, ResolvedWall>,
  faces?: FacesFrom,
): ResolvedDoor {
  if (door.placed) return placedDoor(door, walls, byId, faces);
  // A hinted wall wins while it exists — that is what makes a door follow a node
  // edit for free. Floor doors and legacy `floor-*` ids never hit, so they
  // re-project onto whichever wall is nearest, hence self-heal across re-unions.
  // A floor door across a seam's opening has its own piece of the line across it (`bridgePiece`).
  const wall = byId.get(door.wallId) ?? (door.wallId === FLOOR_ANCHORED ? byId.get(bridgeWallId(door)) : undefined) ?? nearestWall(door, walls);
  const snap = wall ? snapToNearestWall(door.position, [wall], Infinity) : null;
  if (!wall || !snap) {
    return {
      door,
      wall: null,
      t: 0,
      position: door.position,
      angle: door.angle,
      detached: true,
    };
  }
  // Keep the whole door on the wall; one wider than its wall sits centred.
  const length = polylineLength(wall.points);
  const half = length > 0 ? Math.min(0.5, door.width / 2 / length) : 0;
  const t = Math.min(1 - half, Math.max(half, snap.t));
  const at = pointAt(wall.points, t);
  return onOwnPiece({ door, wall, t, position: at.position, angle: at.angle, detached: false }, faces);
}

/**
 * `r` (a door resolved onto `r.wall`) as it stands: a door flagged free-standing on its own piece
 * (a two-point drawn wall) is never wider than the piece, whatever width it stores, so its art,
 * its cut and its blocking line stay on the piece. Where the layer's rock lines show the rock's
 * faces (`faces`, `clearGap`), it is never wider than its clear gap either: narrowed, and moved
 * along the piece only as far as it must to lie between the faces. Any other door as it is: a
 * door saved before the flag on a short doorway piece between two walls on its line opens into
 * them (`doorOpeningCuts`).
 */
function onOwnPiece(r: ResolvedDoor, faces?: FacesFrom): ResolvedDoor {
  const { door, wall } = r;
  if (!wall || door.freestanding !== true || wall.kind !== 'standalone' || wall.id !== door.wallId || wall.points.length !== 2) return r;
  const [a, b] = wall.points;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const capped = door.width > length ? { ...r, door: { ...door, width: length } } : r;
  return faces && length > 0 && length <= LONGEST_PLACED_PIECE + 1e-6 ? withinFaces(capped, a, b, length, faces) : capped;
}

/**
 * `r`, on its own piece from `a` to `b` (`length` long), held between the rock's faces either side
 * of it (`clearGap`, looked for out to one cell past the wall each end of the piece meets) and on
 * the piece: as it is when it already lies inside.
 */
function withinFaces(r: ResolvedDoor, a: [number, number], b: [number, number], length: number, faces: FacesFrom): ResolvedDoor {
  faces.segs ??= faces.walls.map((w) => ({ points: w.points, sourceId: w.id }));
  const meets = pieceMeets(a, b, faces.segs, [r.wall!.id, r.door.id]);
  if (!meets || (!meets[0] && !meets[1])) return r;
  const c = r.position;
  const u: [number, number] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
  const reachTo = (p: [number, number] | null): number | null => (p ? Math.hypot(p[0] - c[0], p[1] - c[1]) + ROCK_FACE_REACH : null);
  const [back, ahead] = clearGap(faces.layer, c, Math.atan2(u[1], u[0]), [reachTo(meets[0]), reachTo(meets[1])]);
  if (back === null && ahead === null) return r;
  // Along the piece (from `a`) about the door's centre: where it may lie, the piece's ends and the faces.
  const s = (c[0] - a[0]) * u[0] + (c[1] - a[1]) * u[1];
  const lo = -Math.min(s, back ?? Infinity);
  const hi = Math.min(length - s, ahead ?? Infinity);
  const half = r.door.width / 2;
  if (-half >= lo - 1e-9 && half <= hi + 1e-9) return r;
  const width = Math.min(r.door.width, hi - lo);
  const shift = Math.min(hi - width / 2, Math.max(lo + width / 2, 0));
  return {
    ...r,
    door: { ...r.door, width },
    t: (s + shift) / length,
    position: [c[0] + u[0] * shift, c[1] + u[1] * shift],
    blocks: { position: c, width: r.door.width },
  };
}

/** How near a placed door's pose must lie to a wall to be standing on it, cells. */
const PLACED_ON = 1e-3;

/**
 * A door the server resolved on the full map (`DoorChild.placed`): drawn at its baked pose, never
 * re-snapped. It is hosted on the wall it stands on where this copy holds one (so the stones and
 * rock there open for it), else on a piece of its own exactly its width, which cuts nothing.
 */
function placedDoor(door: DoorChild, walls: ResolvedWall[], byId: Map<string, ResolvedWall>, faces?: FacesFrom): ResolvedDoor {
  const placed = door.placed!;
  const pose = { door, position: door.position, angle: door.angle };
  if (placed.detached) return { ...pose, wall: null, t: 0, detached: true };
  const along = (wall: ResolvedWall | undefined) => {
    const snap = wall ? snapToNearestWall(door.position, [wall], PLACED_ON) : null;
    return snap && Math.abs(Math.sin(snap.angle - door.angle)) < PLACED_ON ? snap : null;
  };
  const hinted = placed.wallId ? byId.get(placed.wallId) : undefined;
  const hit = along(hinted) ? hinted : walls.find((w) => along(w));
  if (hit) return onOwnPiece({ ...pose, wall: hit, t: along(hit)!.t, detached: false }, faces);
  const [hx, hy] = [(Math.cos(door.angle) * door.width) / 2, (Math.sin(door.angle) * door.width) / 2];
  const own: ResolvedWall = {
    id: placed.wallId || `placed:${door.id}`,
    points: [
      [door.position[0] - hx, door.position[1] - hy],
      [door.position[0] + hx, door.position[1] + hy],
    ],
    wallType: 'normal',
    direction: 'both',
    color: '#000000',
    roughness: 0,
    kind: 'standalone',
  };
  return { ...pose, wall: own, t: 0.5, detached: false };
}

function nearestWall(door: DoorChild, walls: ResolvedWall[]): ResolvedWall | null {
  const snap = snapToNearestWall(
    door.position,
    walls,
    Math.max(door.width, MIN_ANCHOR_RANGE),
  );
  return snap ? walls.find((w) => w.id === snap.wallId) ?? null : null;
}

/**
 * Total arc length of a wall's polyline. Exported because "how long is this
 * wall" is the door tool's auto-fit and too-wide question too, and measuring it
 * end-to-end there would cut the corners off a chained wall.
 */
export function polylineLength(points: [number, number][]): number {
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    total += Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
  }
  return total;
}

/** Position and direction at parametric `t` (arc length) along a polyline. */
function pointAt(
  points: [number, number][],
  t: number,
): { position: [number, number]; angle: number } {
  const lengths: number[] = [];
  let total = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const len = Math.hypot(points[i + 1][0] - points[i][0], points[i + 1][1] - points[i][1]);
    lengths.push(len);
    total += len;
  }
  let want = t * total;
  for (let i = 0; i < lengths.length; i++) {
    if (want <= lengths[i] || i === lengths.length - 1) {
      const [ax, ay] = points[i];
      const [bx, by] = points[i + 1];
      const f = lengths[i] > 0 ? Math.min(1, want / lengths[i]) : 0;
      return {
        position: [ax + (bx - ax) * f, ay + (by - ay) * f],
        angle: Math.atan2(by - ay, bx - ax),
      };
    }
    want -= lengths[i];
  }
  return { position: [...points[0]], angle: 0 };
}
