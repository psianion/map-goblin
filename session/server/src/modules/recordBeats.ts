// The moments of a recorded session (@dnd/mechanics/record/beats), read with what its own maps
// know: which rooms a fog record holds, and the names and places of rooms, doors and levels.

import { seedDoor } from '@dnd/mechanics/doors'
import { rebaseRegion, toBytes, type RegionMask, type SceneFog } from '@dnd/mechanics/fog'
import { beatsOf, type Beat, type BeatGeo, type BeatRow, type GeoRoom } from '@dnd/mechanics/record/beats'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the level rules every reader shares
import { levelIdOf, tokenLevelId } from '@dnd/core/src/shared/visionGate'
import type { Stores } from '../db/stores'
import { childrenOf, isDungeon, sceneMapOfRow, type SceneMap } from '../fog/sceneMap'

/** A room counts as found once this much of its floor is cleared: a glimpse past a door is not it. */
const FOUND_SHARE = 0.1

interface LevelCells {
  /** Per cell of the scene frame, the room it is in: an index into `rooms`, or -1. */
  at: Int32Array
  rooms: string[]
  total: number[]
}

interface MapFacts {
  scene: SceneMap
  rooms: Map<string, GeoRoom>
  doors: Map<string, NonNullable<ReturnType<BeatGeo['door']>>>
  cells: Map<string, LevelCells>
  /** The last answer per level, by its cleared bits. */
  held: Map<string, { mask: RegionMask; rooms: string[] }>
}

function factsOf(scene: SceneMap): MapFacts {
  const rooms = new Map<string, GeoRoom>()
  for (const room of scene.rooms) {
    if (room.boundary.length === 0) continue
    const xs = room.boundary.map(([x]) => x)
    const ys = room.boundary.map(([, y]) => y)
    const [x, y] = [Math.min(...xs), Math.min(...ys)]
    rooms.set(room.id, {
      name: room.name ?? '',
      ...(room.number !== undefined ? { number: room.number } : {}),
      bounds: { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y },
      levelId: scene.roomLevels.get(room.id) ?? '',
    })
  }
  const doors: MapFacts['doors'] = new Map()
  for (const layer of scene.data.layers.filter(isDungeon)) {
    const levelId = levelIdOf(scene.data, layer)
    for (const child of childrenOf(layer)) {
      if (child.childType !== 'door') continue
      const [x, y] = child.position
      doors.set(child.id, { name: child.name ?? '', x, y, levelId, secret: child.isSecret, startsOpen: seedDoor(child).open })
    }
  }
  return { scene, rooms, doors, cells: new Map(), held: new Map() }
}

function cellsOf(map: MapFacts, levelId: string, region: RegionMask): LevelCells {
  let cells = map.cells.get(levelId)
  if (!cells) {
    cells = { at: new Int32Array(region.cols * region.rows).fill(-1), rooms: [], total: [] }
    const index = new Map<string, number>()
    for (let bit = 0; bit < cells.at.length; bit++) {
      const col = bit % region.cols
      const room = map.scene.roomAtOn(levelId, region.minX + col + 0.5, region.minY + (bit - col) / region.cols + 0.5)
      if (room === null) continue
      let i = index.get(room)
      if (i === undefined) {
        i = cells.rooms.length
        index.set(room, i)
        cells.rooms.push(room)
        cells.total.push(0)
      }
      cells.at[bit] = i
      cells.total[i]++
    }
    map.cells.set(levelId, cells)
  }
  return cells
}

function heldOn(map: MapFacts, levelId: string, stored: RegionMask): string[] {
  const last = map.held.get(levelId)
  if (last?.mask === stored) return last.rooms
  const region = map.scene.frame ? rebaseRegion(stored, map.scene.frame) : undefined
  if (!region) return []
  const { at, rooms, total } = cellsOf(map, levelId, region)
  const bytes = toBytes(region.bits)
  const cleared = new Array<number>(rooms.length).fill(0)
  for (let bit = 0; bit < at.length; bit++) if (at[bit] >= 0 && (bytes[bit >>> 3] & (1 << (bit & 7))) !== 0) cleared[at[bit]]++
  const held = rooms.filter((_, i) => cleared[i] >= total[i] * FOUND_SHARE)
  map.held.set(levelId, { mask: stored, rooms: held })
  return held
}

/** What a record's maps know. A map that is gone or will not parse answers null to everything. */
export function geoOf(sceneOf: (mapId: string) => SceneMap | null): BeatGeo {
  const maps = new Map<string, MapFacts | null>()
  const mapOf = (mapId: string): MapFacts | null => {
    let map = maps.get(mapId)
    if (map === undefined) {
      let scene: SceneMap | null = null
      try {
        scene = sceneOf(mapId)
      } catch {
        /* a stored file that will not parse: the beats go without its names */
      }
      maps.set(mapId, (map = scene && factsOf(scene)))
    }
    return map
  }
  return {
    roomsHeld: (mapId, fog: SceneFog) => {
      const map = mapOf(mapId)
      return map ? Object.entries(fog.cleared ?? {}).flatMap(([levelId, mask]) => heldOn(map, levelId, mask)) : []
    },
    room: (mapId, roomId) => mapOf(mapId)?.rooms.get(roomId) ?? null,
    roomAt: (mapId, levelId, x, y) => {
      const map = mapOf(mapId)
      return map ? map.scene.roomAtOn(tokenLevelId(map.scene.data, levelId), x, y) : null
    },
    door: (mapId, doorId) => mapOf(mapId)?.doors.get(doorId) ?? null,
    level: (mapId, levelId) => {
      const data = mapOf(mapId)?.scene.data
      if (!data) return null
      const id = tokenLevelId(data, levelId)
      const levels = data.levels ?? []
      const index = levels.findIndex((l) => l.id === id)
      return index < 0 ? null : { id, name: levels[index].name, order: levels.length - index }
    },
  }
}

/** Sessions whose beats are kept: the one being watched, and a few looked at before it. */
const KEPT = 4
const kept = new WeakMap<Stores, Map<string, { rows: number; beats: Beat[] }>>()

/** The session's beats, worked out once for as many rows as it has. */
export function recordBeats(stores: Stores, sessionId: string, rows: readonly BeatRow[]): Beat[] {
  let sessions = kept.get(stores)
  if (!sessions) kept.set(stores, (sessions = new Map()))
  const known = sessions.get(sessionId)
  if (known?.rows === rows.length) return known.beats
  const geo = geoOf((mapId) => {
    const row = stores.journal.pinned(sessionId, mapId) ? stores.maps.get(mapId) : undefined
    return row ? sceneMapOfRow(row) : null
  })
  const beats = beatsOf(rows, geo)
  sessions.delete(sessionId)
  sessions.set(sessionId, { rows: rows.length, beats })
  if (sessions.size > KEPT) sessions.delete(sessions.keys().next().value as string)
  return beats
}
