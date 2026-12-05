import type { StateCreator } from 'zustand';
import type { Layer, MapBuilderStore, MapMeta, MapSettings, MapsSlice, SerializedMapData, TerrainData } from '../types';
import type { MapDB, MapRecord } from '../mapIO';
import { getMapDBFactory, getMapSerializer } from '../mapIO';
import { computeMapFrame } from '../../shared/mapBounds';
import { migrateToLatest } from '../migration';
import { migrateRooms } from '../roomMigration';
import { isBandSet } from '../../assets/packCatalog';
import { isCaveBandAsset } from '../../assets/caveWallKit';
import { materialFillId, pieceNameOf } from '../../assets/materialKit';
import { assetsBooted } from '../../engine/boot';

/**
 * A reveal folded into the open map without reloading it: the table's rooms arriving as the
 * party explores. `prev` is the document the store was loaded from, and `next` that document
 * with the reveal folded in, sharing by identity every layer the reveal left alone.
 *
 * Answers the layers `loadFromFile(next)` would install — read through the same migrations —
 * except that each layer `next` shares with `prev` is the store's own object from `held`,
 * untouched, so the scene graph redraws only the layers the reveal changed and keeps what it
 * derived for the rest. Null when anything else `loadFromFile` reads differs (settings, grid,
 * levels, prep, images, the list of layers): that is another document, and it loads whole.
 */
export function revealedLayers(prev: SerializedMapData, next: SerializedMapData, held: readonly Layer[]): Layer[] | null {
  if (
    next.version !== prev.version ||
    next.mapSettings !== prev.mapSettings ||
    next.grid !== prev.grid ||
    next.levels !== prev.levels ||
    next.prep !== prev.prep ||
    next.customImages !== prev.customImages ||
    next.layers.length !== prev.layers.length ||
    next.layers.some((layer, i) => layer.id !== prev.layers[i]!.id)
  ) {
    return null;
  }
  // As `loadFromFile` reads a document: the format migration, then the room migration.
  const read = migrateRooms(
    migrateToLatest(next, { isBandSet, isCaveBandAsset, fillOf: materialFillId, nameOf: pieceNameOf, whole: !assetsBooted() }),
  );
  const heldById = new Map(held.map((layer) => [layer.id, layer]));
  if (read.layers.length !== next.layers.length) return null;
  const layers: Layer[] = [];
  for (const [i, layer] of read.layers.entries()) {
    if (layer.id !== next.layers[i]!.id) return null;
    const kept = next.layers[i] === prev.layers[i] ? heldById.get(layer.id) : undefined;
    layers.push(kept ?? layer);
  }
  return layers;
}

// Module-level singleton — opened once on first use.
// Store the opening promise to prevent race conditions (React Strict Mode double-mount).
let mapDB: MapDB | null = null;
let openingPromise: Promise<MapDB> | null = null;

export async function getMapDB(): Promise<MapDB> {
  if (mapDB) return mapDB;
  if (openingPromise) return openingPromise;

  openingPromise = (async () => {
    const db = getMapDBFactory()();
    await db.open();
    mapDB = db;
    return db;
  })();

  return openingPromise;
}

// For testing — allows injecting a mock/reset
export function resetMapDB(): void {
  mapDB = null;
  openingPromise = null;
  lastDeleted = null;
  autoCreatedBlank = null;
}

/**
 * Renders the open map to a small image for its card. Core has no renderer, so the app
 * that does registers one; a save with none registered stores no thumbnail.
 */
type ThumbnailProvider = () => Promise<Blob | null>;
let thumbnailProvider: ThumbnailProvider | null = null;

export function setThumbnailProvider(provider: ThumbnailProvider | null): void {
  thumbnailProvider = provider;
}

/**
 * The map's size in whole cells. Every card used to print a hardcoded 40×40 that meant
 * nothing. A pinned map reports the size it was pinned to, or more where something was
 * drawn past the pin (the pin is a minimum, see `computeMapFrame`); otherwise this measures
 * off what is actually drawn, and a map with nothing on it has no frame at all and measures
 * 0×0 — the card renders that as "Empty" rather than inventing a number.
 *
 * Pass `fixedSize` wherever the answer stands for the map itself. Omit it where the
 * question is genuinely "how big is the content" — settings mode asks that, so switching
 * a pinned map back to Expanding can offer the measured size.
 */
export function measureGridSize(
  layers: readonly Layer[],
  terrainBounds: TerrainData['bounds'] = null,
  fixedSize: MapSettings['fixedSize'] = null,
): { width: number; height: number } {
  const frame = computeMapFrame(layers, terrainBounds, fixedSize);
  if (!frame) return { width: 0, height: 0 };
  return { width: frame.maxX - frame.minX, height: frame.maxY - frame.minY };
}

// The record deleteMap just removed, kept so the delete toast's Undo can put it back.
// ponytail: one in-memory slot, dropped on reload — this is undo-the-last-delete, not a
// trash bin. A real archive would need its own store and a retention rule.
let lastDeleted: MapRecord | null = null;

// The blank map `deleteMap` had to auto-create because the delete took the last one. Kept
// as its just-created meta so Undo can tell "still that untouched blank" from "the user
// has drawn in it since" and only take the former back out.
let autoCreatedBlank: MapMeta | null = null;

/**
 * Re-inserts the most recently deleted map under its original id, or null when there is
 * nothing stashed. The caller puts `meta` back in `mapIndex` — the alternative, reloading
 * the whole index, would also reload the active map from disk and throw away whatever was
 * drawn since the delete — and drops `removedBlankId` from it when it is set.
 *
 * Save the open map before calling this: the blank's stored record is the only evidence of
 * whether anything was drawn in it.
 */
export async function restoreLastDeletedMap(): Promise<
  { meta: MapMeta; removedBlankId: string | null } | null
> {
  const record = lastDeleted;
  const blank = autoCreatedBlank;
  lastDeleted = null;
  autoCreatedBlank = null;
  if (!record) return null;
  const db = await getMapDB();
  await db.restoreMap(record);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { data: _, ...meta } = record;

  // Remove the auto-created blank, but only while it still measures 0×0 under the name and
  // layer count it was created with. gridSize is rewritten from the geometry on every save,
  // so it separates drawn-in from untouched; timestamps cannot — a save bumps updatedAt
  // whether or not anything changed. Anything else and the blank stays: litter is cheaper
  // than deleting a map with work in it.
  let removedBlankId: string | null = null;
  if (blank) {
    const now = await db.getMapRecord(blank.id);
    if (
      now &&
      now.name === blank.name &&
      now.layerCount === blank.layerCount &&
      now.gridSize.width === 0 &&
      now.gridSize.height === 0
    ) {
      await db.deleteMap(blank.id);
      removedBlankId = blank.id;
    }
  }
  return { meta, removedBlankId };
}

export const createMapsSlice: StateCreator<
  MapBuilderStore,
  [['zustand/immer', never]],
  [],
  MapsSlice
> = (set, get) => ({
  mapIndex: [],
  activeMapId: null,
  isMapSwitching: false,

  async loadMapIndex() {
    const db = await getMapDB();
    const metas = await db.getAllMapMeta();
    set((s) => {
      s.mapIndex = metas;
      if (metas.length > 0 && !s.activeMapId) {
        s.activeMapId = metas[0].id; // most recent (sorted desc)
      }
    });

    // Load the active map's content from IDB (restores canvas on reload)
    const activeId = get().activeMapId;
    if (activeId) {
      try {
        await get().loadMap(activeId);
      } catch (err) {
        console.warn('Failed to load active map on startup:', err);
      }
    }
  },

  async saveCurrentMap() {
    const { activeMapId } = get();
    if (!activeMapId) return;

    const db = await getMapDB();
    const state = get();
    const serializable = state.getSerializableState();
    const bytes = await getMapSerializer().serializeToBytes(serializable);
    const layerCount = state.layers.length;

    const gridSize = measureGridSize(
      state.layers,
      state.mapSettings.terrain?.bounds ?? null,
      state.mapSettings.fixedSize ?? null,
    );

    await db.saveMapBlob(activeMapId, bytes, gridSize, layerCount);

    // Update mapIndex entry in store
    set((s) => {
      const entry = s.mapIndex.find((m) => m.id === activeMapId);
      if (entry) {
        entry.updatedAt = Date.now();
        entry.gridSize = gridSize;
        entry.layerCount = layerCount;
      }
    });

    // The card preview, taken off the same save. A map with nothing on it measures 0×0
    // and keeps no picture: its card says "Empty" instead. A drawn map whose render came
    // back empty-handed (no canvas yet, say, because the save ran before the renderer
    // finished starting) keeps the picture it already has: null there means "could not
    // take one", not "there is nothing to show". Never lets a render hiccup fail the
    // save that already happened.
    if (thumbnailProvider && db.saveThumbnail) {
      try {
        const empty = !gridSize.width || !gridSize.height;
        const thumbnail = empty ? null : await thumbnailProvider();
        if (!empty && !thumbnail) return;
        await db.saveThumbnail(activeMapId, thumbnail);
        set((s) => {
          const entry = s.mapIndex.find((m) => m.id === activeMapId);
          if (entry) entry.thumbnail = thumbnail ?? undefined;
        });
      } catch (err) {
        console.warn('[saveCurrentMap] thumbnail failed:', err);
      }
    }
  },

  async loadMap(id: string) {
    const db = await getMapDB();
    const blob = await db.getMapBlob(id);
    if (!blob) throw new Error(`Map ${id} not found in IndexedDB`);

    const parsed = await getMapSerializer().deserializeFromBytes(blob);

    // Hand the document's own images back to the renderer BEFORE the document lands in the
    // store. A sprite resolves its texture when it is created and never looks again, so an
    // image still decoding at that moment draws as the flat magenta fallback for good — a
    // 4096px battlemap loses that race on a busy tab where a small prop never did. Opening a
    // .mapbuilder file (io/saveLoad) and the table already order it this way. Dynamic import
    // keeps Pixi out of this module's static graph — the server imports the store types.
    const customImages = (parsed as { customImages?: Record<string, string> }).customImages;
    if (customImages && Object.keys(customImages).length > 0) {
      try {
        const { restoreCustomImages } = await import('../../assets/textureLoader');
        await restoreCustomImages(customImages);
      } catch (err) {
        console.warn('[loadMap] restoreCustomImages failed:', err);
      }
    }

    get().loadFromFile(parsed);

    // The card list is the name of record. `renameMap` used to write only there, so any map
    // renamed before that was fixed still has the old name inside its document — and that is
    // the one exports use for the filename. Reconcile on the way in, which heals those.
    const indexName = get().mapIndex.find((m) => m.id === id)?.name;
    if (indexName && indexName !== get().mapSettings.name) get().setMapName(indexName);
    set((s) => {
      s.activeMapId = id;
    });
  },

  async createNewMap(name = 'Untitled Map') {
    const { activeMapId } = get();

    // Save current map content before switching away
    if (activeMapId) {
      await get().saveCurrentMap();
    }

    // Reset canvas to blank state (preserves mapIndex/activeMapId), then put the chosen
    // name on the document too — the index entry below is not the only place it lives.
    get().resetToDefault();
    get().setMapName(name);

    // Serialize the now-blank state as the new map's blob
    const serializable = get().getSerializableState();
    const blankBytes = await getMapSerializer().serializeToBytes(serializable);
    // A blank map has nothing drawn on it, so it measures 0×0 and says "Empty" until it
    // does — unless it was pinned to a fixed size, which is a size from the moment it exists.
    const gridSize = measureGridSize(
      get().layers,
      get().mapSettings.terrain?.bounds ?? null,
      get().mapSettings.fixedSize ?? null,
    );

    const db = await getMapDB();
    const id = await db.createMap(name, blankBytes, gridSize, get().layers.length);
    const meta = await db.getMapMeta(id);
    if (meta) {
      set((s) => {
        s.mapIndex.unshift(meta);
        s.activeMapId = id;
      });
    }
    return id;
  },

  async deleteMap(id: string) {
    const db = await getMapDB();
    // Stash the whole record first — after the delete there is nothing left to read, and
    // the toast's Undo (restoreLastDeletedMap) puts exactly this back.
    lastDeleted = await db.getMapRecord(id);
    // A blank from an earlier delete belongs to that delete's Undo, not this one. Left set,
    // this Undo would take it back out too, or, when this delete was of that very blank,
    // delete again the map it had just put back.
    autoCreatedBlank = null;
    await db.deleteMap(id);
    set((s) => {
      s.mapIndex = s.mapIndex.filter((m) => m.id !== id);
    });

    // Deleting the map you were editing used to leave `activeMapId` pointing at a
    // row that no longer exists: no card carried the editing badge, and the next
    // autosave wrote the open canvas back under a deleted id. Move to the next
    // most recent instead, and if that was the last map, start a fresh one —
    // there is no screen in this app that means anything with zero maps.
    if (get().activeMapId !== id) return;

    const next = get().mapIndex[0];
    if (next) {
      await get().loadMap(next.id);
      return;
    }
    // Clear first: createNewMap saves the active map before switching away, and
    // the active map here is the one just deleted.
    set((s) => {
      s.activeMapId = null;
    });
    const blankId = await get().createNewMap();
    autoCreatedBlank = get().mapIndex.find((m) => m.id === blankId) ?? null;
  },

  async renameMap(id: string, name: string) {
    const db = await getMapDB();
    await db.updateMapMeta(id, { name });
    set((s) => {
      const entry = s.mapIndex.find((m) => m.id === id);
      if (entry) entry.name = name;
    });
    // The open document carries its own copy of the name, and that copy is what an export
    // names the file. Renaming only the index left the two disagreeing.
    // ponytail: an unloaded map's document is reconciled by `loadMap` when it next opens —
    // rewriting its blob here would mean deserialize/reserialize on every rename.
    if (get().activeMapId === id) get().setMapName(name);
  },

  async duplicateMap(id: string) {
    // The copy is made from the stored record, so the open map is flushed first — otherwise
    // whatever was drawn since the last autosave is left out of the copy.
    if (get().activeMapId === id) await get().saveCurrentMap();
    const db = await getMapDB();
    const newId = await db.duplicateMap(id);
    const meta = await db.getMapMeta(newId);
    if (meta) {
      set((s) => {
        s.mapIndex.unshift(meta);
      });
    }
    return newId;
  },
});
