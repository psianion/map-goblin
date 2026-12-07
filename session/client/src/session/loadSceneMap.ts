import type { SerializedMapData } from '@dnd/core/src/store/types';
import type { TokensState } from '@dnd/mechanics/tokens';
import { restoreCustomImages, registerImageBlob } from '@dnd/core/src/assets/textureLoader';
import { preloadLayerTextures } from '@dnd/core/src/engine/floorWallRenderer';
import { SPLAT_IMAGE_KEYS } from '@dnd/core/src/engine/terrain/terrainShared';
import { ensureSceneAssets } from '../renderer/assetLoading';
import { curtainGate } from '../renderer/curtain/controller';
import { sceneTokens } from '../modules/tokens/play';
import { endpoints } from '../endpoints';
import { cachePut, cachedSceneDoc, clearSceneDocs, docKey, forViewer, invalidateSceneDocs, provideSceneSwap, type SceneDoc } from './sceneDocs';
import { useSessionStore } from './store';

// The merge of a reveal into the held map, the secret-door lock and the document cache live in
// `sceneDocs.ts`, where the store reaches them without the renderer; these stay importable here.
export { invalidateSceneDocs, mergeMapDelta, withoutSecretDoors } from './sceneDocs';

/** Where one scene's document and its images are fetched from. */
export type SceneUrls = (sceneId: string, mapId: string) => { doc: string; image: (key: string) => string };

/**
 * The live table's: `images=external` asks the server to leave the images out of the JSON and
 * list their keys instead — megabytes of base64 stop riding the document. `rooms=derived` asks
 * for the document as the referee reads it: rooms migrated and every face derived (a player's
 * copy always is), so the fog draws the faces the server fogs by.
 */
const liveUrls: SceneUrls = (sceneId) => {
  const base = `${endpoints.httpBase}/api/maps/${encodeURIComponent(sceneId)}`;
  return { doc: `${base}?images=external&rooms=derived`, image: (key) => `${base}/images/${encodeURIComponent(key)}` };
};

let sceneUrls: SceneUrls = liveUrls;

/**
 * A replay reads its maps from the record's routes (session-replay plan §5.3); null puts the
 * live routes back. Every cached document came from the other source, so the cache goes.
 */
export function setSceneUrls(next: SceneUrls | null): void {
  sceneUrls = next ?? liveUrls;
  clearSceneDocs();
}

/**
 * §2.3 — `GET /api/maps/:id` with the session token. The server redacts the document for
 * players from S3; `withoutSecretDoors` (applied at commit time) is the second lock.
 */
async function fetchSceneDoc(sceneId: string, mapId: string, token: string): Promise<SceneDoc> {
  const headers = { Authorization: `Bearer ${token}` };
  const urls = sceneUrls(sceneId, mapId);
  const res = await fetch(urls.doc, { headers });
  if (!res.ok) throw new Error(`Map fetch failed: ${res.status} ${res.statusText}`);
  const data = (await res.json()) as SerializedMapData;

  const splatPngs: [Blob | null, Blob | null, Blob | null] = [null, null, null];
  if (data.imageKeys?.length) {
    // Binary, in parallel: splat bitmaps become Blobs for core's terrainSplats;
    // imported pictures register with Pixi so the document resolves them as it
    // builds (deltas reuse the initial document's images — once is enough).
    // Per-image failures cost that image, not the map.
    await Promise.all(
      data.imageKeys.map(async (key) => {
        const r = await fetch(urls.image(key), { headers });
        if (!r.ok) {
          console.warn('[loadSceneMap] image fetch failed:', key, r.status);
          return;
        }
        const blob = await r.blob();
        const splatIndex = SPLAT_IMAGE_KEYS.indexOf(key as (typeof SPLAT_IMAGE_KEYS)[number]);
        if (splatIndex >= 0) splatPngs[splatIndex as 0 | 1 | 2] = blob;
        else await registerImageBlob(key, blob);
      }),
    );
  } else {
    // A server still answering with inline data URLs (or a map with none).
    await restoreCustomImages(data.customImages);
  }

  return { data, splatPngs };
}
/** Cache-hit or fetch-and-cache — the one place either caller decides which. */
async function getOrFetchSceneDoc(sceneId: string, mapId: string, token: string): Promise<SceneDoc> {
  const key = docKey(sceneId, mapId);
  let doc = cachedSceneDoc(key);
  if (!doc) {
    doc = await fetchSceneDoc(sceneId, mapId, token);
    // A fresh fetch is the newest truth for this scene — older cached copies are stale.
    invalidateSceneDocs(sceneId);
    cachePut(key, doc);
  }
  return doc;
}

/** The pack art of the scene's tokens, which the map document does not name. */
function tokenPackAssetIds(sceneId: string): string[] {
  const tokens = sceneTokens(useSessionStore.getState().session?.modules?.tokens as TokensState | undefined, sceneId);
  return tokens.flatMap((t) => (t.packAsset ? [`${t.packAsset.packId}:${t.packAsset.assetId}`] : []));
}

/**
 * Warm everything a rebuild will ask for: the pack asset sets the scene uses that are not
 * stored yet (network, per map, progress on the loading screen or the pill), then the
 * floor/wall textures (decode, per layer). Both failure modes are soft: a missing texture
 * degrades to the fallback, and this must never be the reason a table fails to load.
 */
async function warmSceneTextures(doc: SceneDoc, sceneId: string): Promise<void> {
  // Pack sets first: preloadLayerTextures resolves legacy ids against the
  // installed pack, so installing after preloading raced the loader straight
  // onto its dead-path fallback.
  await ensureSceneAssets(doc.data, tokenPackAssetIds(sceneId));
  try {
    await Promise.all(
      doc.data.layers
        .filter((layer) => layer.type === 'dungeon')
        .map((layer) => preloadLayerTextures(layer)),
    );
  } catch {
    /* textures load lazily during rebuild instead */
  }
}

// A later swap supersedes an earlier one wholesale — whichever fetch resolves last must
// not clobber the scene the table actually moved to.
let swapGen = 0;

/**
 * Move the table to `sceneId` without ever rendering nothing (F1/F3's client half).
 *
 * The held document stays in the store — and on screen — until the replacement is fully
 * in hand: fetched (or cache-hit), images registered, floor/wall textures preloaded, any
 * missing pack asset sets installed. Only then does one `setMapData` swap it, so the
 * engine rebuilds straight into drawable layers instead of empty containers waiting on
 * textures. The outgoing document is stashed in the cache as-held (merged reveals
 * included), which is what makes switching back instant; re-applying `forViewer` on
 * re-entry is idempotent.
 *
 * `recut` re-runs the same swap on the scene already in hand, because the server would now
 * cut it differently (fog switched, or ground was fogged again — see the `state-update` case
 * in `store.ts`).
 * The held document is neither stashed nor served from cache in that case: it *is* the
 * stale answer, so keeping it would defeat the fetch.
 */
export async function swapSceneMap(
  sceneId: string,
  mapId: string,
  token: string,
  recut = false,
): Promise<void> {
  const gen = ++swapGen;
  const store = useSessionStore.getState();

  // Stash the outgoing document before anything can replace it.
  if (!recut && store.loadedScene && store.mapData) {
    cachePut(docKey(store.loadedScene.sceneId, store.loadedScene.mapId), {
      data: store.mapData as SerializedMapData,
      splatPngs: store.splatPngs,
    });
  }
  if (recut) invalidateSceneDocs(sceneId);

  const doc = await getOrFetchSceneDoc(sceneId, mapId, token);
  await warmSceneTextures(doc, sceneId);

  if (gen !== swapGen) return; // superseded by a newer switch mid-flight

  // On a seat with scene-change clouds, a new scene's map waits for them to shut: nothing of it
  // is drawn before then. A table that has moved on meanwhile drops it unseen.
  const gate = curtainGate(sceneId);
  if (gate && (!(await gate) || gen !== swapGen)) return;

  const fresh = useSessionStore.getState();
  fresh.setMapData(forViewer(doc.data, fresh.you?.role, sceneId), doc.splatPngs, {
    sceneId,
    mapId,
  });
}

// The store re-cuts a held scene through this, without importing the renderer (`sceneDocs.ts`).
provideSceneSwap(swapSceneMap);

/**
 * The join screen's optimization: warm the doc cache and its textures for the table's
 * active scene before `/table` ever mounts `GameRenderer`, so the `swapSceneMap` it runs
 * on mount is a cache hit with textures already resident instead of a cold fetch. Commits
 * nothing to the store — `swapSceneMap` still does that, once the table is actually up.
 */
export async function prefetchSceneMap(sceneId: string, mapId: string, token: string): Promise<void> {
  const doc = await getOrFetchSceneDoc(sceneId, mapId, token);
  await warmSceneTextures(doc, sceneId);
}
