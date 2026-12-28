// The drawing page's side of the players' view picture (bot step B). It holds the table only as
// the server cuts it for a player: the live state from `GET /api/sessions/:id/view-state` and the
// map from the player route, both with the short pass the DM's tab passed in. It draws one frame by
// hand (the ticker stays stopped, so a background tab's throttled frames never hold it up), reads
// it back off the GPU and encodes it.

import type { Container, Renderer, Texture } from 'pixi.js';
import { getCatalogEntry, lightPropOf, qualifyTextureId } from '@dnd/core/src/assets/packCatalog';
import { isMissingTexture } from '@dnd/core/src/assets/textureLoader';
import { getAssetPackManager } from '@dnd/core/src/engine/assetPackInstance';
import { readPixelsAsync } from '@dnd/core/src/engine/asyncReadback';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { collectMapTextureIds, type MapTextureSource } from '@dnd/core/src/engine/mapTextureRefs';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import { FADE_MS } from '@dnd/core/src/shared/sky';
import { useStore } from '@dnd/core/src/store/store';
import type { Token, TokensState } from '@dnd/mechanics/tokens';
import { sceneTriggersOf, type TriggersState } from '@dnd/mechanics/triggers';
import { initTheme } from '@dnd/ui';
import { endpoints } from '../endpoints';
import { mountDoorLayerWhenReady } from '../modules/doors/DoorRenderer';
import { mountTurnRingWhenReady } from '../modules/initiative/TurnRing';
import { mountOverheadLayerWhenReady } from '../modules/tokens/OverheadLayer';
import { sceneTokens } from '../modules/tokens/play';
import { mountTokenLayerWhenReady, preloadTokenArt } from '../modules/tokens/TokenRenderer';
import { fitMap } from '../renderer/cameraInput';
import { invalidateSceneDocs, swapSceneMap } from '../session/loadSceneMap';
import { useSessionStore } from '../session/store';
import { VIEW_HEIGHT, VIEW_WIDTH, isViewJob, type ViewJob, type ViewReply } from './messages';

/** The upload cap (the server's `MAX_THUMBNAIL_BYTES`). */
export const MAX_PICTURE_BYTES = 300 * 1024;

/** Long enough for a changed sky to finish its fade and the fog to rebuild on its timer. */
const SETTLE_MS = FADE_MS + 100;

/** Stepped down until the picture fits under the cap. */
const QUALITIES = [0.85, 0.7, 0.55, 0.4, 0.25];

/** How long a drawing may wait for the map to land in this page. */
const LOAD_MS = 9_000;

/** How long one picture may take from the ask: inside the table's own 9.5 s wait (`CAPTURE_MS`). */
const JOB_MS = 9_000;

/** Between looks at the drawing for art that has not come in yet. */
const RECHECK_MS = 150;

/** What a picture of the party is drawn of: one level, and a rectangle of its cells. */
export interface PartyView {
  levelId: string;
  frame: { x: number; y: number; w: number; h: number };
}

/** `GET /api/sessions/:id/view-state`. `view`: the picture is of the party; absent, the whole map. */
interface ViewState {
  state: SessionState;
  you: PlayerInfo;
  view?: PartyView;
}

/** The state with this page's seat pinned to a level, as the DM pins a player's: the level it draws. */
export function pinnedTo(state: SessionState, sceneId: string, identityId: string, levelId: string): SessionState {
  const triggers = (state.modules.triggers as TriggersState | undefined) ?? { byScene: {} };
  const scene = sceneTriggersOf(triggers, sceneId);
  const pinned = { ...scene, seatLevel: { ...scene.seatLevel, [identityId]: levelId } };
  return { ...state, modules: { ...state.modules, triggers: { ...triggers, byScene: { ...triggers.byScene, [sceneId]: pinned } } } };
}

/** The camera that fits `frame` in the picture, centred. */
export function cameraOn(frame: PartyView['frame']): { zoom: number; x: number; y: number } {
  const zoom = Math.min(VIEW_WIDTH / frame.w, VIEW_HEIGHT / frame.h);
  return { zoom, x: VIEW_WIDTH / 2 - (frame.x + frame.w / 2) * zoom, y: VIEW_HEIGHT / 2 - (frame.y + frame.h / 2) * zoom };
}

/**
 * Tokens the DM hid. The server's player cut never carries one, so this is the second lock, as
 * `withoutSecretDoors` is for doors: a hidden token never reaches this page's stores.
 */
export function withoutHiddenTokens(state: SessionState): SessionState {
  const tokens = state.modules.tokens as TokensState | undefined;
  if (!tokens?.byScene) return state;
  const byScene = Object.fromEntries(
    Object.entries(tokens.byScene).map(([sceneId, scene]) => [
      sceneId,
      Object.fromEntries(Object.entries(scene).filter(([, token]) => !token.hidden)),
    ]),
  );
  return { ...state, modules: { ...state.modules, tokens: { ...tokens, byScene } } };
}

/** Resolves once `ready` holds after any store write, or rejects after `ms`. */
function until(ready: () => boolean, ms: number, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const check = (): void => {
      if (!ready()) return;
      stop();
      resolve();
    };
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`${what} did not arrive`));
    }, ms);
    const unsubSession = useSessionStore.subscribe(check);
    const unsubCore = useStore.subscribe(check);
    const stop = (): void => {
      clearTimeout(timer);
      unsubSession();
      unsubCore();
    };
    check();
  });
}

/**
 * The table into this page's stores as the server shows it to a player. Resolves once the map
 * the snapshot names is in hand. The same scene is cut again (fog may have opened ground since the
 * last drawing); a new one is swapped in by `GameRenderer`, as on any seat. Answers what the
 * picture is framed on when it is of the party.
 */
export async function loadView(job: ViewJob): Promise<PartyView | undefined> {
  const headers = { Authorization: `Bearer ${job.token}` };
  const res = await fetch(`${endpoints.httpBase}/api/sessions/${encodeURIComponent(job.sessionId)}/view-state`, { headers });
  if (!res.ok) throw new Error(`the table could not be read (${res.status})`);
  const { state, you, view } = (await res.json()) as ViewState;
  // Only ever a player's view: anything else is not drawn at all.
  if (you?.role !== 'player') throw new Error('not a player view');
  const sceneId = state.activeSceneId;
  if (!sceneId) throw new Error('no scene is live');
  // The picture goes up labelled with the scene asked for: another scene is not drawn under it.
  if (sceneId !== job.sceneId) throw new Error('the live scene is not the one asked for');
  const mapId = state.scenes.find((s) => s.id === sceneId)?.mapId ?? sceneId;

  const store = useSessionStore.getState();
  const before = store.mapData;
  const held = store.loadedScene;
  invalidateSceneDocs(sceneId);
  useSessionStore.setState({ token: job.token });
  const shown = withoutHiddenTokens(state);
  store.applyServerMessage({ type: 'session-state', state: view ? pinnedTo(shown, sceneId, you.identityId, view.levelId) : shown, you });
  const landed = until(
    () => {
      const now = useSessionStore.getState();
      return now.loadedScene?.sceneId === sceneId && now.loadedScene.mapId === mapId && now.mapData !== before;
    },
    LOAD_MS,
    'the map',
  );
  if (held?.sceneId === sceneId && held.mapId === mapId) await swapSceneMap(sceneId, mapId, job.token, true);
  await landed;
  return view;
}

let layersMounted = false;

/** The map-side layers a player's seat draws (`useMapLayers`, less the mark tools' input). */
function mountPlayerLayers(): void {
  if (layersMounted) return;
  layersMounted = true;
  mountTokenLayerWhenReady();
  mountOverheadLayerWhenReady();
  mountDoorLayerWhenReady();
  mountTurnRingWhenReady();
}

/** The loaded map, drawn by the engine with its painted ground known. */
function waitDrawn(revBefore: number): Promise<void> {
  return until(
    () =>
      getEngineSingleton() !== null &&
      useStore.getState().terrainSplats.rev !== revBefore &&
      useSessionStore.getState().paintedArea !== null,
    LOAD_MS,
    'the drawing',
  );
}

/**
 * Every pack picture the live scene draws: the map's own art, each light prop's lit and unlit
 * pictures (a prop shows the one its lights say), and the tokens' pack art. Only ids an installed
 * pack knows: one no pack has is missing at every seat, not still on its way.
 */
export function sceneArtIds(map: MapTextureSource, tokens: readonly Token[]): string[] {
  const ids = new Set(collectMapTextureIds(map, tokens.flatMap((t) => (t.packAsset ? [`${t.packAsset.packId}:${t.packAsset.assetId}`] : []))));
  for (const layer of map.layers) {
    if (layer.type !== 'dungeon') continue;
    for (const child of layer.children) {
      if (child.childType !== 'asset') continue;
      for (const id of Object.values(lightPropOf(child.assetId)?.states ?? {})) if (id) ids.add(id);
    }
  }
  return [...new Set([...ids].map(qualifyTextureId))].filter((id) => getCatalogEntry(id) !== undefined);
}

/**
 * Waits until every picture in `ids` is decoded and every token picture in `pictures` is in.
 * Rejects when one has not come in by `deadline`: a picture is never taken with placeholder art.
 */
export async function waitForArt(ids: readonly string[], pictures: readonly string[], deadline: number): Promise<void> {
  const left = (): number => Math.max(0, deadline - performance.now());
  const manager = getAssetPackManager();
  const textures = await Promise.all(ids.map((id) => manager.waitForTexture(id, left())));
  if (textures.some((t) => t === null)) throw new Error('the scene art did not finish loading');
  // A token picture that fails draws the token's own disc, not a square: only the wait is bounded.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the token pictures did not finish loading')), left());
  });
  try {
    await Promise.race([Promise.all(pictures.map((id) => preloadTokenArt(id).catch(() => undefined))), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** How many shown sprites and meshes under `root` still draw the missing-art placeholder. */
export function placeholdersIn(root: Container): number {
  let found = 0;
  const visit = (node: Container): void => {
    if (!node.visible || !node.renderable || node.alpha === 0) return;
    if (isMissingTexture((node as Partial<{ texture: Texture }>).texture)) found++;
    for (const child of node.children) visit(child);
  };
  visit(root);
  return found;
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** RGBA rows to a WebP (JPEG where the browser cannot write WebP) under the cap. */
export async function encodePicture(pixels: Uint8Array, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d canvas');
  const image = ctx.createImageData(width, height);
  image.data.set(pixels.subarray(0, image.data.length));
  // Opaque: the desk is the background, and a premultiplied edge must not read as a hole.
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  ctx.putImageData(image, 0, 0);
  for (const type of ['image/webp', 'image/jpeg']) {
    for (const quality of QUALITIES) {
      const blob = await toBlob(canvas, type, quality);
      if (!blob || blob.type !== type) break;
      if (blob.size <= MAX_PICTURE_BYTES) return blob;
    }
  }
  throw new Error('the picture would not fit under the size cap');
}

/** One frame of the players' view, the whole map or `frame` fitted in, read back and encoded. Refused past `deadline`. */
async function capture(deadline: number, frame?: PartyView['frame']): Promise<Blob> {
  const singleton = getEngineSingleton();
  if (!singleton) throw new Error('no renderer');
  const { engine, sceneGraph } = singleton;
  // Frames are drawn here, by hand, and only when asked.
  engine.stopRenderLoop();
  const aim = (): boolean => {
    if (!frame) return fitMap(engine);
    const { zoom, x, y } = cameraOn(frame);
    engine.stage().scale.set(zoom);
    engine.stage().position.set(x, y);
    return true;
  };
  if (!aim()) throw new Error('nothing to draw yet');
  const ticker = engine.ticker();
  ticker.update(performance.now());
  await settle();
  // Fail closed: no fog layer, no picture.
  if (!sceneGraph.overlayContainer.children.some((child) => child.label === 'playerFog')) {
    throw new Error('the fog is not drawn yet');
  }
  aim();
  ticker.update(performance.now());
  // A layer that drew before its art was decoded redraws once it hears the art came in.
  const root = engine.stage().parent ?? engine.stage();
  while (placeholdersIn(root) > 0) {
    if (performance.now() + RECHECK_MS > deadline) throw new Error('the scene art is still loading');
    await pause(RECHECK_MS);
    ticker.update(performance.now());
  }
  const renderer = engine.renderer() as Renderer;
  const target = engine.createRenderTexture(VIEW_WIDTH, VIEW_HEIGHT, 1);
  try {
    renderer.render({ container: engine.stage().parent!, target, clear: true, clearColor: renderer.background.colorRgba });
    const pixels = await readPixelsAsync(renderer, target, VIEW_WIDTH, VIEW_HEIGHT);
    return await encodePicture(pixels, VIEW_WIDTH, VIEW_HEIGHT);
  } finally {
    target.destroy(true);
  }
}

/** Load, wait for the drawing and all of its art, capture. */
async function draw(job: ViewJob): Promise<Blob> {
  const deadline = performance.now() + JOB_MS;
  // `loadFromFile` bumps it, so a change means the engine has taken this drawing's map.
  const rev = useStore.getState().terrainSplats.rev;
  const view = await loadView(job);
  await waitDrawn(rev);
  mountPlayerLayers();
  const { mapData, session } = useSessionStore.getState();
  const tokens = sceneTokens(session?.modules.tokens as TokensState | undefined, job.sceneId);
  const pictures = [...new Set(tokens.flatMap((t) => (!t.packAsset && t.imageAssetId ? [t.imageAssetId] : [])))];
  await waitForArt(sceneArtIds(mapData as MapTextureSource, tokens), pictures, deadline);
  return capture(deadline, view?.frame);
}

/** Take jobs from the table that framed this page, one at a time, and answer each. */
export function startViewer(): void {
  // The table's own theme, so the desk round the map is the table's background, not white;
  // and again when the DM's tab changes it while this page is warm.
  initTheme();
  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === 'gg-theme') initTheme();
  });
  const parent = window.parent;
  if (parent === window) return;
  let queue: Promise<unknown> = Promise.resolve();
  const reply = (message: ViewReply): void => parent.postMessage(message, window.location.origin);
  window.addEventListener('message', (e: MessageEvent) => {
    if (e.source !== parent || e.origin !== window.location.origin || !isViewJob(e.data)) return;
    const job = e.data;
    queue = queue
      .then(() => draw(job))
      .then(
        (image) => reply({ requestId: job.requestId, image }),
        (err: unknown) => reply({ requestId: job.requestId, error: err instanceof Error ? err.message : String(err) }),
      );
  });
  parent.postMessage({ ready: true }, window.location.origin);
}
