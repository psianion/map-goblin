// The map file as the runner reads it: the scene's rooms, its doors, and which room a
// point sits in (§2.3.1, D5). Everything else in this folder asks these questions.
//
// A `.mapbuilder` runs to tens of megabytes, so it is parsed once and kept. A map row is
// immutable — an upload mints a new id and never rewrites one — which makes the row id its
// own version, and the cache needs no invalidation at all.

// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- D3's one waiver: shared/mapBounds is pure bounds math, pixi-free by design (see eslint.config.js)
import { computeMapFrame } from '@dnd/core/src/shared/mapBounds'
import type { WorldBounds } from '@dnd/core/src/shared/mapBounds'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design, same waiver clipperBoot.ts takes (see its header)
import { computeMergedFloor } from '@dnd/core/src/engine/mergedFloor'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design, same waiver clipperBoot.ts takes (see its header)
import { isClipperReady } from '@dnd/core/src/geometry/Clipper2Engine'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the editor's own room migration, pure data
import { migrateRooms } from '@dnd/core/src/store/roomMigration'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: geometry only, the same function the editor and the table run
import { ROOM_GRID_SIZE, syncRooms } from '@dnd/core/src/store/roomSync'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the frame and base ground rooms are cut with
import { roomContextOf } from '@dnd/core/src/shared/roomFloor'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: a cell-bucketed point-in-face lookup
import { buildRoomIndex } from '@dnd/core/src/shared/roomIndex'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: polygon arithmetic
import { faceMetrics } from '@dnd/core/src/shared/roomUtils'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the Lighting pass's level rules, pure
import { levelIdOf } from '@dnd/core/src/shared/visionGate'
import type {
  AnyChild,
  DoorChild,
  LightChild,
  Room,
  WallSegment,
  ZoneChild,
} from '@dnd/core/src/shared/types'
import type { DungeonLayer, Layer, SerializedMapData } from '@dnd/core/src/store/types'
import type { MapRow, Stores } from '../db/stores'
import { validateMapData } from '../mapImport'

/**
 * How far off a wall segment the room test is taken. Room boundaries are detected inset by
 * half a wall width, so a wall's own midpoint lands just *outside* the rooms it encloses —
 * probing perpendicularly is what puts it back inside them, and it finds both rooms of a
 * shared wall. Calibration knob: the value only has to clear the inset, and the dressed
 * gate map assigns 204 of its 206 walls identically anywhere from 0.3 to 0.75.
 */
const WALL_PROBE = 0.5

/** ponytail: two maps is a DM switching scenes; a third is rare and a fourth is a leak. */
export const CACHE_MAX = 3

/**
 * A room as the runner holds it: `boundary` is always the room's face. On an anchored map
 * the face is derived at scene load (`deriveRoomFaces`) and written into `boundary`, which is
 * also what the player's copy carries on the wire; a manual `boundary` (image-only maps) is
 * the face as authored.
 */
export type RunnerRoom = Room & { boundary: [number, number][] }

export interface SceneMap {
  /** The campaign the map belongs to — module state is keyed by it. */
  campaignId: string
  data: SerializedMapData
  /**
   * The map's confining rectangle, cell-snapped. Measured once with the rest of the index
   * because two callers want it per mutation now — the player map's stamped `frame` and the
   * region record's cell origin (S3 P1) — and it is a walk over every polygon on the map.
   * Null while nothing is drawn.
   */
  frame: WorldBounds | null
  /** Every dungeon layer's rooms, corridors included: they are rooms like any other (D6). */
  rooms: readonly RunnerRoom[]
  /** Every door on the map — one graph, one live state. */
  doors: readonly DoorChild[]
  /** DM-authored trigger anchors (M4) — never rendered, never sent to a player (prep.ts). */
  zones: readonly ZoneChild[]
  /** Every authored light, whole (S3 P3 §2): the runner needs where they are and how far they
   *  reach, not just what they are called. Indexed with the doors and zones because it is the
   *  same walk. */
  lights: readonly LightChild[]
  /** Every authored light, id → its display name — how a trigger's `light` action is checked
   *  for staleness, and how M5's narration gets a light's name without a server import into
   *  the (pure) triggers module. */
  lightNames: ReadonlyMap<string, string>
  /** The room whose face contains the point, or null if it is on unzoned map (D6). Answered
   *  off the core room index, so a query tests only the rooms whose bounds touch its cell. */
  roomAt(x: number, y: number): string | null
  /**
   * Fog rework — the same, among the rooms of one level only. `roomAt` takes no level, so
   * where rooms of two levels overlap it can only name one of them.
   */
  roomAtOn(levelId: string, x: number, y: number): string | null
  /** Fog rework — the level each room is on (its layer's). */
  roomLevels: ReadonlyMap<string, string>
  /** The rooms a wall segment borders — both sides of a shared wall. */
  roomsAlong(wall: WallSegment): readonly string[]
}

/** Reads a scene's map, or null when the id is unknown or the stored file will not parse. */
export type SceneMapOf = (sceneId: string) => SceneMap | null

/**
 * #47 — a scene's `map_id` can move (re-publish repoints it without changing the
 * scene's own id), so the row this cache keys on is no longer immutable by
 * construction. `invalidate` is the one door back open: http.ts's publish route calls
 * it the moment `scenes.republish` runs, so nothing here is served stale.
 */
export interface SceneMaps {
  sceneMapOf: SceneMapOf
  invalidate(sceneId: string): void
}

/** One map row as the runner reads it, or null when the stored file will not validate. */
export function sceneMapOfRow(row: MapRow): SceneMap | null {
  const parsed = validateMapData(JSON.parse(row.data) as unknown)
  return parsed.ok ? index(row.campaign_id, parsed.data) : null
}

export function createSceneMaps(stores: Stores): SceneMaps {
  const cache = new Map<string, SceneMap | null>()
  return {
    sceneMapOf: (sceneId) => {
      if (cache.has(sceneId)) return cache.get(sceneId) ?? null
      const scene = stores.scenes.get(sceneId)
      const row = scene ? stores.maps.get(scene.map_id) : undefined
      const result = row ? sceneMapOfRow(row) : null
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string)
      cache.set(sceneId, result)
      return result
    },
    invalidate: (sceneId) => {
      cache.delete(sceneId)
    },
  }
}

export function isDungeon(layer: Layer): layer is DungeonLayer {
  return layer.type === 'dungeon'
}

// A stored map is uploaded JSON: it satisfied `validateMapData`, which checks the envelope
// and not every array inside it. These two are read on every scene, so they read defensively.
export const childrenOf = (layer: DungeonLayer): readonly AnyChild[] => layer.children ?? []

export const wallsOf = (layer: DungeonLayer): readonly WallSegment[] => layer.standaloneWalls ?? []

/**
 * Heals `mergedFloor`, stripped from every persisted map on save (mergedFloor.ts:21-27) — so
 * a floor ring occludes here the same way `resolveWalls` already treats it everywhere else
 * (the editor, and now this). Mutates `data.layers` in place: `data` is this call's own fresh
 * parse, nothing else holds a reference to it yet, and every later reader of `map.data.layers`
 * (`sweep.ts`'s `segmentsOf`, chiefly) picks the healed field up for free.
 *
 * Gated on `isClipperReady()` — `clipperBoot.ts` loads the WASM before `startServer` accepts
 * a single connection, so this is normally true by the time any real request reaches here.
 * If it somehow is not (or in a test that never called `ensureClipperReady`), `mergedFloor`
 * stays null: `clipper2Engine.union` degrades to the identity (rings handed back unmerged)
 * when nothing has loaded Clipper, and welding nothing at two overlapping floor rects can wall
 * a token into the seam between them — a wrong union is worse than the un-healed bug this is
 * fixing, so this only ever heals with the real thing.
 */
function healMergedFloor(data: SerializedMapData): void {
  if (!isClipperReady()) return
  for (const layer of data.layers) {
    if (!isDungeon(layer) || layer.mergedFloor != null) continue
    // `computeMergedFloor` reads `layer.children` unguarded — fine for the editor's own live
    // store, where it is always initialized, but not for uploaded JSON, which only satisfies
    // `validateMapData`'s envelope check (line 96's own note). `childrenOf`'s `?? []` fallback,
    // inlined rather than called: it types the array readonly, computeMergedFloor wants it
    // mutable, and it never mutates what it is handed.
    const merged = computeMergedFloor({ ...layer, children: layer.children ?? [] })
    // A shapeless layer computes back to null — leave the field exactly as it was (`?? []`
    // reads it the same either way) rather than turning an absent key into an explicit null
    // one, which is a byte the DM's own document round-trip (getMap, `api.test.ts`'s "full
    // join flow") never carried before this pass and must not start carrying now.
    if (merged !== null) layer.mergedFloor = merged
  }
}

function index(campaignId: string, stored: SerializedMapData): SceneMap {
  // A map stored before rooms were anchored is read the way the editor now opens it: drawn
  // rooms become anchored rooms (same ids, so fog keyed on them survives), joints and
  // name overrides fold away. Its saved faces are kept aside as the fallback for a room
  // whose face cannot be derived here.
  const legacy = legacyFaces(stored)
  const data = stableLevel(stored, migrateRooms(stored))
  healMergedFloor(data)
  deriveRoomFaces(data, legacy)
  const layers = data.layers.filter(isDungeon)
  const rooms = layers.flatMap((layer) => (layer.rooms ?? []) as RunnerRoom[])
  const roomIndex = buildRoomIndex(rooms)
  const roomLevels = new Map<string, string>()
  const byLevel = new Map<string, RunnerRoom[]>()
  for (const layer of layers) {
    const levelId = levelIdOf(data, layer)
    for (const room of (layer.rooms ?? []) as RunnerRoom[]) {
      roomLevels.set(room.id, levelId)
      byLevel.set(levelId, [...(byLevel.get(levelId) ?? []), room])
    }
  }
  const levelIndex = new Map([...byLevel].map(([levelId, own]) => [levelId, buildRoomIndex(own)]))
  const doors = layers.flatMap((layer) =>
    childrenOf(layer).filter((child): child is DoorChild => child.childType === 'door'),
  )
  const zones = layers.flatMap((layer) =>
    childrenOf(layer).filter((child): child is ZoneChild => child.childType === 'zone'),
  )
  const lights = layers.flatMap((layer) =>
    childrenOf(layer).filter((child): child is LightChild => child.childType === 'light'),
  )
  const lightNames = new Map(lights.map((light): [string, string] => [light.id, light.name]))
  return {
    campaignId,
    data,
    frame: computeMapFrame(
      data.layers,
      data.mapSettings?.terrain?.bounds ?? null,
      data.mapSettings?.fixedSize ?? null,
    ),
    rooms,
    doors,
    zones,
    lights,
    lightNames,
    roomAt: (x, y) => roomIndex.roomAt(x, y)?.id ?? null,
    roomAtOn: (levelId, x, y) => levelIndex.get(levelId)?.roomAt(x, y)?.id ?? null,
    roomLevels,
    // Probed once per cell along the wall, not at its midpoint alone, and at two depths: a
    // wall belongs to every room it runs along, a long one can run past several — or, on a
    // wall that outlasts the rooms it divides, have its midpoint beside none of them — and a
    // room authored a whole cell back from its wall is still that wall's room. A wall that
    // matched nothing shipped to nobody, and a player's own sweep, with nothing to stop it,
    // cleared the whole hall on the far side the moment its door opened.
    roomsAlong: (wall) => {
      const [ax, ay] = wall.points[0]
      const [bx, by] = wall.points[wall.points.length - 1]
      const length = Math.hypot(bx - ax, by - ay) || 1
      const [nx, ny] = [((ay - by) / length) * WALL_PROBE, ((bx - ax) / length) * WALL_PROBE]
      const steps = Math.max(1, Math.ceil(length))
      const along = new Set<string>()
      for (let k = 0; k < steps; k++) {
        const t = (k + 0.5) / steps
        const [px, py] = [ax + (bx - ax) * t, ay + (by - ay) * t]
        for (const room of rooms) {
          for (const d of [1, 2]) {
            if (contains(room, px + nx * d, py + ny * d) || contains(room, px - nx * d, py - ny * d)) {
              along.add(room.id)
            }
          }
        }
      }
      return [...along]
    },
  }
}

/** The one level's id on a map stored before levels existed. */
export const ONLY_LEVEL_ID = 'level-1'

/**
 * A file with no levels gets one from the migration under a fresh random id, so every parse of
 * the same file would name its level differently — and the fog's cleared record is keyed by
 * level id, so a cache eviction or a restart would lose every cleared cell. That level is given
 * one fixed id instead. Mutates the migration's own copies (`withLevels` mints both the level
 * and every layer pointing at it), never `stored`.
 */
function stableLevel(stored: SerializedMapData, data: SerializedMapData): SerializedMapData {
  if ((stored.levels?.length ?? 0) > 0 || data.levels?.length !== 1) return data
  const minted = data.levels[0].id
  data.levels[0] = { ...data.levels[0], id: ONLY_LEVEL_ID }
  data.layers = data.layers.map((layer) => (layer.levelId === minted ? { ...layer, levelId: ONLY_LEVEL_ID } : layer))
  return data
}

/** The room's face as the runner holds it (`RunnerRoom.boundary`), else whatever it carries. */
export function roomRing(room: Room): [number, number][] {
  return room.face ?? room.boundary ?? []
}

/** A point inside the room: its anchor. */
export function roomAnchor(room: Room): { x: number; y: number } {
  return { x: room.anchor[0], y: room.anchor[1] }
}

/**
 * The face each room held in a document saved before rooms were anchored: a detected room's
 * saved `boundary`, or a drawn room child's ring. Keyed by id, which the migration keeps.
 */
function legacyFaces(data: SerializedMapData): Map<string, [number, number][]> {
  const faces = new Map<string, [number, number][]>()
  if (data.mapSettings?.roomsVersion === 2) return faces
  for (const layer of data.layers) {
    if (!isDungeon(layer)) continue
    for (const room of layer.rooms ?? []) {
      if (room.boundary && room.boundary.length >= 3) faces.set(room.id, room.boundary)
    }
    for (const child of (layer.children ?? []) as readonly LegacyRoomChild[]) {
      if (child.childType === 'room') faces.set(child.id, legacyRing(child))
    }
  }
  return faces
}

/** A drawn room child as files before the anchored rooms wrote it. */
interface LegacyRoomChild {
  id: string
  childType: string
  contours?: [number, number][][]
  transform?: { translate: [number, number]; rotate: number; scale: [number, number] }
}

/** A drawn room's outer ring with its transform baked in (the editor baked it the same way). */
function legacyRing(child: LegacyRoomChild): [number, number][] {
  const ring = child.contours?.[0] ?? []
  const t = child.transform
  if (!t) return ring
  const [cos, sin] = [Math.cos(t.rotate), Math.sin(t.rotate)]
  return ring.map(([x, y]): [number, number] => {
    const [sx, sy] = [x * t.scale[0], y * t.scale[1]]
    return [sx * cos - sy * sin + t.translate[0], sx * sin + sy * cos + t.translate[1]]
  })
}

/**
 * §10 — every room's face, derived once at scene load with core's `syncRooms` (the same
 * function the editor and the table run, so all three agree on every face) and written into
 * `boundary`: the ring the sweep, the room tests below and the player's copy all read.
 * `face` itself is dropped once copied (with `doors`, see below), so the wire carries one
 * ring per room, and a client reading the player's copy takes that `boundary` as the room's
 * face without re-deriving it from a floor it was never sent.
 *
 * Mutates `data.layers` for the reason `healMergedFloor` does (this is the index's own copy).
 * Gated on Clipper the same way: without the real engine a face would be cut wrong, and a
 * room that cannot be placed falls back to the face its file saved (`legacy`), else none.
 * Door bindings stay as the editor saved them — it ran this same sync before it saved.
 */
function deriveRoomFaces(data: SerializedMapData, legacy: ReadonlyMap<string, [number, number][]>): void {
  for (const layer of data.layers) {
    if (!isDungeon(layer) || !layer.rooms?.length) continue
    // The frame and base ground the editor syncs with, so a room on enclosed ground or an
    // outlined room gets the face the editor gave it.
    const synced = isClipperReady()
      ? syncRooms(
          { ...layer, children: layer.children ?? [], standaloneWalls: wallsOf(layer) as WallSegment[] },
          ROOM_GRID_SIZE,
          roomContextOf(data, layer),
        ).rooms
      : layer.rooms
    layer.rooms = synced.map((room) => {
      // `doors` lists every door bound to the room, secret ones included, and a player's copy
      // ships the room itself: it must never ride along. `orphaned` is editor chrome.
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructured away on purpose
      const { face, doors: _doors, orphaned: _orphaned, ...rest } = room
      const ring = (face && face.length >= 3 ? face : null) ?? legacy.get(room.id) ?? rest.boundary ?? []
      // A face the sync did not place (a saved one, or no Clipper) comes without the metrics
      // a placed one carries; the wire promises them either way (labels, pathway filters).
      const metrics = rest.area === undefined && ring.length >= 3 ? faceMetrics(ring, 1) : null
      return { ...rest, ...metrics, boundary: ring }
    })
  }
}

/**
 * The point a child is judged by (D5): its centre, and for an outline that is the centre of
 * its bounding box. Doors are excluded on purpose — they sit *on* a wall, between two
 * rooms, so their own `roomA`/`roomB` binding answers this instead.
 *
 * ponytail: a C-shaped outline whose bounding-box centre falls outside its own polygon
 * reads as unzoned. Test the vertices too if a dressed map ever shows it.
 */
export function centreOf(child: AnyChild): [number, number] {
  switch (child.childType) {
    case 'asset':
    case 'light':
    case 'text':
      return [child.position.x, child.position.y]
    case 'door':
      return child.position
    case 'zone':
      // A zone's own centre — rect zones have no contours, and a point zone's
      // position IS the point the DM aimed at a room.
      return child.shape.kind === 'rect'
        ? [child.shape.x + child.shape.width / 2, child.shape.y + child.shape.height / 2]
        : [child.shape.position.x, child.shape.position.y]
    default: {
      let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity]
      for (const [x, y] of child.contours[0] ?? []) {
        minX = Math.min(minX, x)
        minY = Math.min(minY, y)
        maxX = Math.max(maxX, x)
        maxY = Math.max(maxY, y)
      }
      // ponytail: translate only — a rotated or scaled outline is judged by its untransformed
      // centre. Nothing the editor writes today uses those on a floor shape. Applied to every
      // ring child that has one, not shapes alone: `authoredRing` honours a room's or a
      // joint's transform, and the two answering differently is a bug waiting on the first
      // unbaked one.
      const [dx, dy] = ('transform' in child ? child.transform?.translate : null) ?? [0, 0]
      return [(minX + maxX) / 2 + dx, (minY + maxY) / 2 + dy]
    }
  }
}

/** Ray casting, the one geometry primitive this needs — @dnd/core is type-only here (D3). */
export function pointInPoly(poly: readonly [number, number][], x: number, y: number): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

function contains(room: RunnerRoom, x: number, y: number): boolean {
  return pointInPoly(room.boundary, x, y)
}

/** How far a point sits from a polygon's outline — inside or out; the outline is the measure. */
export function distanceToPoly(poly: readonly [number, number][], x: number, y: number): number {
  let best = Infinity
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j]
    const [bx, by] = poly[i]
    const [dx, dy] = [bx - ax, by - ay]
    const len = dx * dx + dy * dy
    const t = len > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0
    best = Math.min(best, Math.hypot(x - (ax + dx * t), y - (ay + dy * t)))
  }
  return best
}
