import { useEffect, useRef, useState } from 'react';
import type { Clipper2ZFactoryFunction, MainModule } from 'clipper2-wasm/dist/clipper2z';
import clipper2WasmUrl from 'clipper2-wasm/dist/es/clipper2z.wasm?url';
import { PixiRenderEngine } from '@dnd/core/src/engine/PixiRenderEngine';
import { buildSceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { setupRenderLoop } from '@dnd/core/src/engine/renderLoop';
import { subscribeToStore } from '@dnd/core/src/engine/subscribeToStore';
import { subscribeToAssets } from '@dnd/core/src/engine/subscribeToAssets';
import { subscribeToTextLabels } from '@dnd/core/src/engine/subscribeToTextLabels';
import { installBoundLabelSync } from '@dnd/core/src/store/boundLabels';
import { setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { listenDprChanges } from '@dnd/core/src/engine/camera';
import { setEditorDesk } from '@dnd/core/src/engine/editorDesk';
import { LightManager } from '@dnd/core/src/engine/lighting';
import { setTerrainRenderer } from '@dnd/core/src/engine/terrain/TerrainRenderer';
import { setClipperModule } from '@dnd/core/src/geometry/Clipper2Engine';
import { useStore } from '@dnd/core/src/store/store';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { LoadingScreen } from '@dnd/ui';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { TokensState } from '@dnd/mechanics/tokens';
import { attachCameraInput, fitMap, followClearArea } from './cameraInput';
import { clearCentre } from './clearArea';
import { watchSceneThumbnails } from './thumbnail';
import { watchLobbyBackdrop } from '../shell/lobby/backdropUpload';
import { seatRole, useSessionStore } from '../session/store';
import { swapSceneMap } from '../session/loadSceneMap';
import { syncDoorsToLighting } from '../modules/doors/doorLighting';
import { syncLightsToScene } from '../modules/triggers/lightSync';
import { syncWorldToScene } from '../modules/world/worldSync';
import { mountPlayerFogWhenReady } from '../modules/fog/FogRenderer';
import { syncPlayerProps } from '../modules/fog/playerProps';
import { releaseEngine } from './overlayLayer';
import { installTableDesk } from './desk';
import { markFirstSceneDone, startAssetBoot, useTableAssets } from './assetLoading';
import { useReplaying } from '../replay/replaying';
import { Curtain } from './curtain/Curtain';
import { curtainEngineHolds, curtainSeat, useCurtain } from './curtain/controller';
import { capFor, mountPictureQuality, readPictureChoice } from './pictureQuality';
import { takeMapDocument, type HeldDocument } from './takeMapDocument';

const FIRST_SCENE_STEPS = ['Waiting for the DM', 'Loading map', 'Map textures'];

// ponytail: copied from canvas/src/geometry/initClipper.ts (12 lines). It cannot
// live in @dnd/core — the `?url` import is a Vite-bundler feature and core is
// plain TS consumed by a Node server too. Two consumers, two four-line loaders.
async function initClipper(): Promise<void> {
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  const factory = mod.default as Clipper2ZFactoryFunction;
  const clipper: MainModule = await factory({
    locateFile: (path: string) => (path.endsWith('.wasm') ? clipper2WasmUrl : path),
  });
  setClipperModule(clipper);
}

/**
 * Read-only mount of the `@dnd/core` engine (§2.6).
 *
 * Identical boot sequence to canvas's CanvasHost — same PixiRenderEngine, same
 * scene graph, same render loop, same store subscriptions — minus everything
 * that mutates: no `registerAllTools`, no snap middleware, no ToolManager input,
 * no drag-drop/paste import. Local pan/zoom only, and it never writes to the
 * core store except to hand it the map (`takeMapDocument`).
 *
 * D9: sizes to its parent element via ResizeObserver. No `100vw/100vh` anywhere.
 */
/**
 * The opening view of a scene (table fix pass F16, F18): the map fitted in the clear area, and on
 * a player's seat their own token in the middle of it, at the same zoom. False with nothing to
 * frame yet.
 */
function frame(engine: RenderEngine): boolean {
  if (!fitMap(engine)) return false;
  const { session, you } = useSessionStore.getState();
  if (!you || you.role === 'dm' || !session?.activeSceneId) return true;
  const tokens = (session.modules.tokens as TokensState | undefined)?.byScene?.[session.activeSceneId];
  const mine = tokens ? Object.values(tokens).find((t) => t.ownerId === you.identityId) : undefined;
  if (!mine) return true;
  const middle = clearCentre(engine);
  const stage = engine.stage();
  const zoom = stage.scale.x;
  stage.position.set(middle.x - mine.x * zoom, middle.y - mine.y * zoom);
  return true;
}

/** `manualFrames`: the ticker never runs on its own; something else draws each frame by hand (the players' view page). */
export function GameRenderer({ manualFrames = false }: { manualFrames?: boolean } = {}) {
  const containerRef = useRef<HTMLDivElement>(null);
  // Read once, at boot: the engine is never restarted for it.
  const manual = useRef(manualFrames);
  const framedScene = useRef<string | null>(null);
  /** The document the core store last took, so a reveal can be folded into it. */
  const heldDoc = useRef<HeldDocument | null>(null);
  const [engine, setEngine] = useState<PixiRenderEngine | null>(null);
  const [initFailed, setInitFailed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  // Which publish of the scene to load; falls back to the scene id itself for a server
  // that predates `mapId` on the wire (upload mints the first scene with the map row's id).
  const mapId = useSessionStore((s) => {
    const id = s.session?.activeSceneId;
    if (!id) return null;
    return s.session?.scenes.find((scene) => scene.id === id)?.mapId ?? id;
  });
  const loadedScene = useSessionStore((s) => s.loadedScene);
  const framedId = loadedScene?.sceneId ?? null;
  const mapData = useSessionStore((s) => s.mapData);
  const token = useSessionStore((s) => s.token);
  const firstSceneDone = useTableAssets((s) => s.firstSceneDone);
  const textures = useTableAssets((s) => (s.map?.mode === 'screen' ? s.map.progress : null));
  // Read off the seat's pass until the snapshot names it, so a refreshed player seat opens on
  // shut clouds and a DM's never shows them.
  const role = useSessionStore(seatRole);
  const replaying = useReplaying();
  const joining = useCurtain((s) => s.joining);

  // ── Engine boot ───────────────────────────────────────────────────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const pixiEngine = new PixiRenderEngine();
    let destroyed = false;
    let teardown: (() => void) | null = null;

    const setup = async () => {
      // Yield one tick so React Strict Mode's immediate cleanup lands before the
      // expensive Application is created (same trick as CanvasHost).
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (destroyed) return;

      // Pack metadata and the bundled index load beside Pixi and Clipper. Failure is soft:
      // geometry and lighting still render, textures fall back to empty.
      const assetBoot = startAssetBoot();
      try {
        // Frames only on change, with the map kept as a picture under the fog and tokens: a
        // table at rest draws nothing, and a drifting fog redraws only the layers over the map.
        // Sharpness starts at the saved View → Picture choice's cap (pictureQuality.ts).
        await Promise.all([
          pixiEngine.init(container, {
            autoStart: !manual.current,
            frames: 'on-change',
            maxResolution: capFor(readPictureChoice()),
          }),
          initClipper(),
        ]);
      } catch (err) {
        console.error('[GameRenderer] engine/Clipper2 init failed:', err);
        if (!destroyed) setInitFailed(true);
        return;
      }
      if (destroyed) {
        pixiEngine.destroy();
        return;
      }

      await assetBoot;
      if (destroyed) {
        pixiEngine.destroy();
        return;
      }

      // No `editorGuides`: the fixed-map boundary hairline is an authoring aid and
      // never gets built here, so no seat at the table can see where the DM's canvas ends.
      const sceneGraph = buildSceneGraph(pixiEngine);
      // Off for every seat at boot; the DM's own light overlay (`LightEditor.ts`, mounted from
      // the DM-only Lights panel) turns them back on. A player seat leaves them off — the map
      // is the stage, and a light icon is the DM's handle on it.
      sceneGraph.lightingRenderer.setIconsVisible(false);
      const lightManager = new LightManager();
      setupRenderLoop(pixiEngine, sceneGraph, lightManager);
      const unsubStore = subscribeToStore(pixiEngine, sceneGraph, lightManager);
      const unsubAssets = subscribeToAssets();
      // Labels: the server sends a player seat only those marked visible to players.
      const unsubLabels = subscribeToTextLabels();
      const unsubBoundLabels = installBoundLabelSync();
      setEngineSingleton(pixiEngine, sceneGraph);
      if (!manual.current) pixiEngine.startRenderLoop();

      const unregFogResize = pixiEngine.onResize((w, h) => sceneGraph.fogTransition.resize(w, h));
      const cleanupDpr = listenDprChanges(pixiEngine);
      // The players' view page draws by hand, so its tick count says nothing: no Auto rule there.
      const unmountPicture = mountPictureQuality(pixiEngine, { watch: !manual.current });

      teardown = () => {
        unmountPicture();
        sceneGraph.toolManager.destroy();
        sceneGraph.lightingRenderer.destroy();
        sceneGraph.fogTransition.destroy();
        // Same as CanvasHost's teardown: the terrain renderer keeps two live store
        // subscriptions that outlive the engine.
        sceneGraph.terrainRenderer.destroy();
        setTerrainRenderer(null);
        unsubStore();
        unsubAssets();
        unsubLabels();
        unsubBoundLabels();
        unregFogResize();
        cleanupDpr();
      };

      setEngine(pixiEngine);
    };

    void setup();

    return () => {
      destroyed = true;
      // The next engine has drawn nothing yet: the clouds wait for it to say so itself.
      curtainEngineHolds(null);
      // The overlays mounted on this engine come off before any of it is torn down.
      releaseEngine(() => {
        teardown?.();
        pixiEngine.destroy();
      });
      setEngine(null);
    };
  }, []);

  // ── Fog + door sight (S3) ─────────────────────────────────────────────────
  // Both live here rather than in a module panel: the player fog has no panel to hang off
  // (the fog *tool* is the DM's), and the door→lighting feed is D3 layer 1, which is always
  // on for both roles. Each waits for the engine on its own and is role-aware inside.
  useEffect(() => mountPlayerFogWhenReady(), []);
  useEffect(() => syncPlayerProps(), []);
  useEffect(() => syncDoorsToLighting(), []);
  // A trigger's `light` action is the same live-relight shape as a door: always on, both
  // roles, no panel of its own (M5).
  useEffect(() => syncLightsToScene(), []);
  // P2/P3a — and the clock the engine composes its grade and its sun at: the campaign's, not
  // the map's own. The render loop is the only writer of either; this just states the hour.
  useEffect(() => syncWorldToScene(), []);
  // The v2 desk around the map, in the theme's colours and dot grid; never the black void.
  useEffect(() => installTableDesk(setEditorDesk), []);
  // F20: the DM's table pictures a loaded scene that has no thumbnail yet. Never from a replay: its
  // map may be an old one, or the players' cut of it.
  useEffect(() => (replaying ? undefined : watchSceneThumbnails()), [replaying]);
  // The players' lobby backdrop, made from the thumbnail once the DM's map is drawn.
  useEffect(() => (replaying ? undefined : watchLobbyBackdrop()), [replaying]);

  // ── Container-relative sizing (D9) ────────────────────────────────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !engine) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) engine.resize(width, height);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [engine]);

  // ── Local pan/zoom ────────────────────────────────────────────────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !engine) return;
    return attachCameraInput(engine, container);
  }, [engine]);
  // The dock opening or folding, and the window resized. A replay's camera is its director's.
  useEffect(() => (engine && !replaying ? followClearArea(engine) : undefined), [engine, replaying]);

  // ── Map data flow ─────────────────────────────────────────────────────────
  // Runs whenever the scene the table should show differs from the one in hand — first
  // load (nothing loaded yet), a scene switch, or a republish of the active scene (same
  // sceneId, new mapId). The held document stays on screen for the whole swap (F1);
  // `swapSceneMap` itself drops a stale result if a newer switch supersedes it.
  useEffect(() => {
    if (!sceneId || !mapId || !token) return;
    if (loadedScene?.sceneId === sceneId && loadedScene.mapId === mapId) return;
    let cancelled = false;
    swapSceneMap(sceneId, mapId, token).then(
      () => {
        if (!cancelled) setFetchError(null);
      },
      (err: unknown) => {
        if (!cancelled) setFetchError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [sceneId, mapId, token, loadedScene]);

  // Deserialized document → core store → scene graph, via core's own loader, or for a reveal
  // folded into the open map, only the layers it changed (`takeMapDocument`).
  // Guarded: either path runs the scene-graph subscribers synchronously, so a
  // malformed document from the server would otherwise throw through React and
  // blank the page. The map is a trust boundary — degrade to a message instead.
  useEffect(() => {
    if (!engine || !mapData) return;
    try {
      // splatPngs and loadedScene travel beside mapData (set in the same store pass by
      // loadSceneMap) — read here, not subscribed, so the effect keys stay.
      const { splatPngs, loadedScene: scene } = useSessionStore.getState();
      heldDoc.current = takeMapDocument(heldDoc.current, mapData as SerializedMapData, scene, splatPngs);
    } catch (err) {
      heldDoc.current = null;
      console.error('[GameRenderer] map document rejected by the engine:', err);
      // Terminal error path — one extra render, versus a blank page.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLoadFailed(true);
      return;
    }
    // From here on a scene swap keeps this one on screen and shows its download in the pill.
    markFirstSceneDone();

    // Nobody at this table chose a camera: the editor's was never sent. Without framing, a
    // map drawn away from the origin opens mostly off-screen — the default camera is zoom 20
    // on the origin — and the player has to go looking for it.
    //
    // Once per scene, though: from S3 the map grows as rooms are revealed (D5), and
    // re-framing on a reveal would yank the camera out from under whoever is looking at it.
    // The opening view is an opening view, not a response to every delta.
    //
    // Table fix pass F17: keyed on the scene whose document this is, not the scene the table
    // just switched to. The old map is still held when the switch lands, so keying on the
    // active scene marked the new one framed before its map had arrived to frame.
    //
    // Every load tells the scene-change clouds what the engine now holds and whether its
    // opening view is framed: they part on nothing less.
    if (!framedId) return;
    if (framedScene.current === framedId) {
      curtainEngineHolds(framedId, mapData);
      return;
    }
    if (frame(engine)) {
      framedScene.current = framedId;
      curtainEngineHolds(framedId, mapData);
      return;
    }
    curtainEngineHolds(framedId, mapData, false);
    // Nothing to frame yet. A player seat is handed a document stripped to what it has
    // revealed, and the floor union the bounds are measured from is rebuilt a beat after the
    // document lands — so keep watching rather than leaving the seat parked over empty space
    // with a click on a door row as its only way back.
    const stop = useStore.subscribe(() => {
      if (framedScene.current === framedId || !frame(engine)) return;
      framedScene.current = framedId;
      curtainEngineHolds(framedId, mapData);
      stop();
    });
    return stop;
  }, [engine, mapData, framedId]);

  const failure = initFailed
    ? 'Renderer failed to start — WebGL may be unavailable.'
    : loadFailed
      ? 'This map could not be rendered — it may be corrupt.'
      : fetchError
        ? `Could not load the map: ${fetchError}`
        : null;
  // A player's seat and the replay get the scene-change clouds; with a failure to show, nothing
  // is left to wait for, so they come down and the message shows instead.
  const curtainOn = !failure && curtainSeat({ manualFrames, role, replaying });
  // The first scene loads behind the loading screen, its steps standing in for the status
  // lines; later scenes swap with the old map on screen. The map can be in hand before the
  // engine is, so the screen stays until both are. Under the clouds, the steps sit on them for
  // as long as they are shut on a first join, and every later swap happens behind them.
  const loading = !failure && (curtainOn ? joining : !firstSceneDone && (!sceneId || !mapData || !engine));
  const status =
    failure ??
    (firstSceneDone && !sceneId ? 'Waiting for the DM to pick a scene…' : firstSceneDone && !mapData && !curtainOn ? 'Loading map…' : null);
  const step = !sceneId ? 0 : textures || mapData ? 2 : 1;

  return (
    <div className="relative h-full w-full overflow-hidden bg-bg">
      {/* Hidden until the engine is up: Pixi clears to black before the desk is installed. */}
      <div ref={containerRef} className={`h-full w-full touch-none ${engine ? "" : "opacity-0"}`} data-testid="game-canvas" />
      <Curtain enabled={curtainOn} />
      {loading && (
        // Under the chrome and the waiting card: the DM keeps the table's controls while it loads.
        <LoadingScreen
          className={curtainOn ? 'z-0 bg-transparent' : 'z-0'}
          title="Joining the table"
          steps={FIRST_SCENE_STEPS}
          current={step}
          progress={step === 2 ? textures : null}
        />
      )}
      {status && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <p className="rounded-float border border-line bg-panel px-4 py-2 text-sm text-text-2 shadow-e">
            {status}
          </p>
        </div>
      )}
    </div>
  );
}
