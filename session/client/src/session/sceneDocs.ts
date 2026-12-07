// The scene documents a seat holds, as plain data: a reveal's geometry folded into the loaded
// map, secret doors kept off a player's copy, and the small cache of documents already
// fetched. Nothing here draws or loads textures, so the session store can merge a delta in
// its message handler without the renderer, which comes with the table (`loadSceneMap.ts`).

import type { AnyChild, DoorChild, Room } from '@dnd/core/src/shared/types';
import type { MapDelta, Role } from '@dnd/core/src/shared/protocol';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import type { DoorsState } from '@dnd/mechanics/doors';
import { useSessionStore } from './store';

/**
 * Secret doors are the DM's authoring state, and the session client renders scenes with the
 * *editor's* doorRenderer — so an `isSecret` door arriving in the payload does not merely sit
 * in devtools, it draws its ghosted sprite / secret glyph onto a player's screen. Dropping
 * those children before the store ever sees them is the visual half of the fix.
 *
 * S3's server-side redaction now strips them before the wire, so this is defence in depth
 * rather than the fix: a payload that ever regains one is caught one layer before the canvas.
 * Both the initial load and every reveal delta go through it.
 *
 * `revealed` is the door D2 has to leave open. Once the DM lets the party in on a secret
 * door the server sends its child *deliberately*, and an unconditional filter on the
 * authored `isSecret` flag throws it away again — which is why a revealed secret door used
 * to reach the player's door state and never their map, on a broadcast, a reload or a
 * restart alike. The set is read off this seat's own `doors` slice, which the server has
 * already cut to `revealed && explored`, so this stays a second lock rather than a hole: a
 * door the server never admitted is not in the set and is still dropped here.
 */
export function withoutSecretDoors(
  data: SerializedMapData,
  revealed: ReadonlySet<string> = new Set(),
): SerializedMapData {
  return {
    ...data,
    // A layer with nothing to drop stays the object it was, so a reveal folded in after this
    // leaves every layer it did not touch as the engine already holds it (`revealedLayers`).
    layers: data.layers.map((layer) => {
      if (!('children' in layer)) return layer;
      const children = layer.children.filter(
        (child) => !(child.childType === 'door' && (child as DoorChild).isSecret && !revealed.has(child.id)),
      );
      return children.length === layer.children.length ? layer : { ...layer, children };
    }),
  };
}

/** The secret doors this seat has been let in on, off its own (already redacted) slice. */
function revealedDoors(sceneId: string | null | undefined): Set<string> {
  const doors = useSessionStore.getState().session?.modules?.doors as DoorsState | undefined;
  const scene = (sceneId && doors?.byScene?.[sceneId]) || {};
  const ids = new Set<string>();
  for (const [id, live] of Object.entries(scene)) if (live.revealed) ids.add(id);
  return ids;
}

/** The map as this seat is allowed to hold it. Unknown role is treated as a player. */
export const forViewer = (
  data: SerializedMapData,
  role: Role | undefined,
  sceneId: string | null | undefined,
): SerializedMapData =>
  role === 'dm' ? data : withoutSecretDoors(data, revealedDoors(sceneId));

/**
 * Merge by id, keeping the order the map already had. Upsert rather than append: a door or
 * a wall on the boundary between two rooms arrives with *both* of them, so a reveal that
 * opens the second one re-sends geometry the client already holds (§2.3.3).
 */
function upsertById<T extends { id: string }>(
  current: readonly T[],
  incoming: readonly T[],
  merge: (existing: T, next: T) => T = (_existing, next) => next,
  keyOf: (item: T) => string = (item) => item.id,
): T[] {
  if (incoming.length === 0) return current as T[];
  const byKey = new Map(incoming.map((item) => [keyOf(item), item]));
  const merged = current.map((item) => {
    const next = byKey.get(keyOf(item));
    return next ? merge(item, next) : item;
  });
  const held = new Set(current.map(keyOf));
  for (const item of incoming) {
    if (!held.has(keyOf(item))) merged.push(item);
  }
  return merged;
}

/**
 * A door that was open stays open across a reveal.
 *
 * Live door state travels on the `doors` module slice, and the lighting lane writes it back
 * onto the map's own door children so ClockwiseSweep can treat a shut door as a wall (D12,
 * `doorLighting`). The server's delta carries the *authored* child — `redactMap` never
 * stamps the live state onto it — so replacing the child wholesale reset `state` to whatever
 * the map was saved with. A fog reveal whose delta happened to carry an already-open door
 * therefore swung it shut, occlusion and all, with nobody touching it: the portcullis the
 * gate walk saw close on its own. `syncDoorsToLighting` repairs the drift on the next store
 * pass, which is why it normally reads as a flash and only sometimes sticks.
 */
function keepLiveDoorState(existing: AnyChild, next: AnyChild): AnyChild {
  if (existing.childType !== 'door' || next.childType !== 'door') return next;
  return { ...next, state: (existing as DoorChild).state };
}

/**
 * R1 — a stand-in (`Room.standIn`) travels under an opaque id, so the room that later replaces it
 * (the real one, once earned, or a fresh stand-in) is matched by its face: any held stand-in whose
 * face an incoming room carries is dropped before the incoming rooms are folded in.
 */
function withoutReplacedStandIns(current: readonly Room[], incoming: readonly Room[]): Room[] {
  const faces = new Set(incoming.map((room) => JSON.stringify(room.boundary ?? room.face ?? [])));
  const kept = current.filter((room) => !room.standIn || !faces.has(JSON.stringify(room.boundary ?? room.face ?? [])));
  return kept.length === current.length ? (current as Room[]) : kept;
}

/**
 * §2.4.5 / D5 — fold a reveal's geometry into the loaded map.
 *
 * The result goes back through `setMapData`, so it lands in the engine down the same
 * `loadFromFile` path the initial load takes: the delta decides *what* is added, never
 * *how* it is drawn. `mergedFloor` is deliberately left as the server sent it (null for
 * players) — core recomputes it from the shape children on the next store pass, which is
 * also what invalidates the lighting, so a revealed room is torchlit before it is shown.
 *
 * A delta for a scene that is no longer active is dropped; a layer the client does not hold
 * is dropped too, rather than synthesised from a shape that has no style to draw with.
 */
export function mergeMapDelta(
  current: SerializedMapData | null,
  delta: MapDelta,
  role: Role | undefined,
  loadedSceneId: string | null | undefined,
): SerializedMapData | null {
  // Table fix pass §2.7: the first outdoor cell a seat knows arrives as a delta with open ground
  // and no layers, so an empty layer list is not "nothing to merge" when it carries that.
  if (!current || (!delta?.layers?.length && !delta?.openGround)) return current;
  if (loadedSceneId && delta.sceneId !== loadedSceneId) return current;

  const byId = new Map(delta.layers.map((layer) => [layer.id, layer]));
  const merged: SerializedMapData = {
    ...current,
    ...(delta.openGround ? { openGround: delta.openGround } : {}),
    layers: current.layers.map((layer) => {
      const patch = byId.get(layer.id);
      if (!patch || layer.type !== 'dungeon') return layer;
      return {
        ...layer,
        rooms: upsertById(withoutReplacedStandIns(layer.rooms ?? [], patch.rooms ?? []), patch.rooms ?? []),
        children: upsertById(layer.children, patch.children ?? [], keepLiveDoorState),
        standaloneWalls: upsertById(layer.standaloneWalls, patch.standaloneWalls ?? []),
        // A reveal carries the seat's whole list of rock lines, so the newest replaces the last.
        ...(patch.rockLines ? { rockLines: patch.rockLines } : {}),
      };
    }),
  };
  return forViewer(merged, role, loadedSceneId ?? delta.sceneId);
}

type SceneSwap = (sceneId: string, mapId: string, token: string, recut?: boolean) => Promise<void>;

let sceneSwap: SceneSwap | null = null;

/**
 * `loadSceneMap.ts` hands over its `swapSceneMap` as it loads. Only that module puts a scene in
 * hand, so whenever the store has one to re-cut it calls the swap here at once, in the same
 * turn of the message handler, without importing the renderer itself.
 */
export function provideSceneSwap(swap: SceneSwap): void {
  sceneSwap = swap;
}

export function heldSceneSwap(): SceneSwap | null {
  return sceneSwap;
}

export interface SceneDoc {
  data: SerializedMapData;
  splatPngs: [Blob | null, Blob | null, Blob | null];
}

// ── Scene document cache ─────────────────────────────────────────────────────
// Switching back to a scene the table already visited should not cost a refetch. Keyed on
// `sceneId:mapId` so a republish is naturally a miss. Small on purpose: documents are
// megabytes, and a table rarely bounces between more than a couple of scenes.
const DOC_CACHE_MAX = 4;
const docCache = new Map<string, SceneDoc>();
export const docKey = (sceneId: string, mapId: string): string => `${sceneId}:${mapId}`;

export function cachedSceneDoc(key: string): SceneDoc | undefined {
  return docCache.get(key);
}

export function cachePut(key: string, doc: SceneDoc): void {
  docCache.delete(key);
  docCache.set(key, doc);
  for (const oldest of docCache.keys()) {
    if (docCache.size <= DOC_CACHE_MAX) break;
    docCache.delete(oldest);
  }
}

/** Every cached document goes (a replay reads its maps from another source). */
export function clearSceneDocs(): void {
  docCache.clear();
}

/**
 * Drop every cached document of a scene. Called when fog state moves under a scene the
 * client is not currently holding (its cached copy no longer matches what a fetch would
 * answer) and when a swap lands a fresh fetch.
 */
export function invalidateSceneDocs(sceneId: string): void {
  for (const key of docCache.keys()) {
    if (key.startsWith(`${sceneId}:`)) docCache.delete(key);
  }
}
