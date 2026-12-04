import { Graphics, type Container } from 'pixi.js';
import type { RenderEngine } from './RenderEngine';
import type { SceneGraph } from './sceneGraph';
import { getLayerEntries } from './sceneGraph';
import { layerDrawEpoch } from './subscribeToStore';
import { useStore } from '../store/store';
import { isLayerShown, shownLevelId } from '../store/selectors';
import type { DungeonLayer, Layer, UISlice } from '../store/types';
import { LightManager } from './lighting';
import type { GlowProp, RegionFace, Regions } from './lighting/LightManager';
import { renderToolPreview } from './toolPreview';
import { renderRoomHighlight } from './roomHighlight';
import { renderWallNodeHandles } from './wallNodeOverlay';
import { renderShapeNodeHandles } from './shapeNodeOverlay';
import { renderRingNodeHandles } from './ringNodeEdit';
import { renderPathNodeHandles } from './pathNodeEdit';
import { authoredWallMarks } from './wallNodeRenderer';
import { recordFrame } from './fpsMetrics';
import { updateShadows } from './shadowPass';
import {
  setDisplayedSky,
  tableAllLit,
  tableRoomPlaces,
  tableRoomPlacesVersion,
  tableWorld,
  tableWorldSnaps,
  worldFrame,
} from './worldOverride';
import { SkyEaser, type SkyFrame } from '../shared/sky';
import { levelPlace, roomPlace } from '../shared/regionGrade';
import { roomFace } from '../shared/roomUtils';
import { daylightSpill } from '../shared/daylightSpill';
import type { Environment } from '../shared/world';
import { glowOf } from '../shared/propFields';
import { lightsByHost, shownAssetId } from '../shared/propLights';
import { lightPropOf } from '../assets/packCatalog';
import type { LightChild } from '../shared/types';
import { isFrozen } from '../shared/freeze';
import { getEditorDesk, setAuthoredLookHold, sheetColor } from './editorDesk';
import { computeMapFrame, type WorldBounds } from '../shared/mapBounds';
import { lockedFrame } from '../shared/pieces';
import { mapGroundContent, mapGroundRevision, syncMapGround } from './mapGroundRenderer';

/** The canvas clear colour without a desk; matches `PixiRenderEngine`'s init. */
const VOID_COLOR = 0x0f100e;

/**
 * Set up the per-frame render loop via PixiJS Ticker.
 * Order: (1) sync camera, (2) update background, (3) rebuild dirty layers,
 * (4) lighting, (5) overlay updates.
 *
 * Dirty-flag strategy: layers are NOT re-rendered every frame.
 * Camera changes need zero layer redraw.
 */
type StoreState = ReturnType<typeof useStore.getState>;

/**
 * The sky this tick stands under — the campaign's where a surface installed one (the Table),
 * the map's own where none did (the Editor). One reader of `worldFrame`, which is this loop;
 * see `worldOverride`.
 */
const skyNow = (state: StoreState): SkyFrame => worldFrame(state.mapSettings, state.ui.previewTime);

/**
 * A level's regions (its own place, then every room face with the place its look chain
 * resolves to, the table's live room places on top, and the daylight spilling into dark rooms
 * through their open edges) and its glowing props, from `layers`. The
 * render loop feeds the shown level's to the lighting pass; the export, the level it draws.
 */
export function levelLighting(
  state: StoreState,
  layers: DungeonLayer[],
  levelId: string,
): { regions: Regions; glows: GlowProp[]; glowKey: string } {
  const level = (state.levels ?? []).find((l) => l.id === levelId);
  const tint = state.mapSettings.ambientLight;
  const levelLight = { place: levelPlace(state.mapSettings, level), tint };
  const live = tableRoomPlaces();
  const rooms: RegionFace[] = [];
  const parts: string[] = [`${levelLight.place}:${tint}`];
  const glows: GlowProp[] = [];
  const glowParts: string[] = [];
  const places: Record<string, Environment> = {};
  /** Lights by the prop they are on, built on the first light prop that glows. */
  let hosts: Map<string, LightChild[]> | undefined;
  for (const layer of layers) {
    for (const room of layer.rooms ?? []) {
      const face = roomFace(room);
      if (face.length < 3) continue;
      const place = live?.[room.id] ?? roomPlace(state, layer, room);
      places[room.id] = place;
      rooms.push({ id: room.id, face, light: { place, tint } });
      parts.push(`${room.id}:${place}:${face.length}:${face[0]![0]},${face[0]![1]}`);
    }
    for (const child of layer.children) {
      if (child.childType !== 'asset' || !child.visible) continue;
      const glow = glowOf(child);
      if (!glow) continue;
      // A light prop with lights attached glows only while one of them burns, and in the
      // picture it shows (`shownAssetId`) when its picture follows the light.
      const lightProp = lightPropOf(child.assetId);
      let c = child;
      if (lightProp) {
        hosts ??= lightsByHost(state.layers);
        const attached = hosts.get(child.id) ?? [];
        if (attached.length > 0 && attached.every((l) => l.visible === false)) continue;
        const shown = shownAssetId(child, lightProp.states, attached);
        if (shown !== child.assetId) c = { ...child, assetId: shown };
      }
      glows.push({ prop: c, strength: glow.strength, animation: glow.animation });
      glowParts.push(
        `${c.id}|${c.assetId}|${c.position.x}|${c.position.y}|${c.width * c.scale}|${c.height * c.scale}|${c.rotation}|${c.flipX}|${c.flipY}|${glow.strength}|${glow.animation?.kind ?? ''}${glow.animation?.speed ?? ''}`,
      );
    }
  }
  const spills = daylightSpill(state, layers, levelId, places);
  for (const s of spills) {
    const p = s.bands[s.bands.length - 1]?.[0]?.[0];
    parts.push(`spill:${s.roomId}:${s.from}:${s.bands.map((b) => b.reduce((n, r) => n + r.length, 0)).join('/')}:${p ? `${p[0]},${p[1]}` : ''}`);
  }
  return { regions: { level: levelLight, rooms, spills, key: parts.join(',') }, glows, glowKey: glowParts.join(',') };
}

/**
 * Whether `next` draws the same map as `prev`. A light is cast by the lighting pass, never drawn
 * into the map, so a layer that differs only in its lights draws the same: a torch carried across
 * the table, or one switched or faded, is no change to the map. Immer keeps every untouched
 * object, so identity is the test: each layer the same object, or one whose own fields all are
 * and whose children other than its lights are the same objects in the same order. A light
 * glued to a prop is the one exception in part: whether it burns picks the prop's picture
 * (`shownAssetId`), so its being on or off still counts.
 */
export function drawsSame(prev: readonly Layer[], next: readonly Layer[]): boolean {
  if (prev === next) return true;
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i++) {
    const a = prev[i]!;
    const b = next[i]!;
    if (a === b) continue;
    if (a.type !== 'dungeon' || b.type !== 'dungeon') return false;
    const keys = Object.keys(b);
    if (keys.length !== Object.keys(a).length) return false;
    for (const key of keys) {
      if (key === 'children') continue;
      if ((a as unknown as Record<string, unknown>)[key] !== (b as unknown as Record<string, unknown>)[key]) return false;
    }
    if (!childrenDrawSame(a.children, b.children)) return false;
  }
  return true;
}

/** A light that draws nothing at all: one not glued to a prop. */
const castOnly = (c: DungeonLayer['children'][number]): boolean => c.childType === 'light' && !c.attachedTo;

function childrenDrawSame(a: DungeonLayer['children'], b: DungeonLayer['children']): boolean {
  if (a === b) return true;
  let i = 0;
  let j = 0;
  for (;;) {
    while (i < a.length && castOnly(a[i]!)) i++;
    while (j < b.length && castOnly(b[j]!)) j++;
    if (i === a.length || j === b.length) return i === a.length && j === b.length;
    const x = a[i++]!;
    const y = b[j++]!;
    if (x === y) continue;
    if (x.childType !== 'light' || y.childType !== 'light') return false;
    if (x.id !== y.id || x.attachedTo !== y.attachedTo || x.visible !== y.visible || x.embers !== y.embers) return false;
  }
}

/**
 * The shown level's regions and glowing props, for the lighting pass (`levelLighting`).
 * Recomputed only when one of the inputs is a new object.
 */
function regionsFeeder(lightManager: LightManager) {
  let refs: unknown[] = [];
  return (state: StoreState, layers: DungeonLayer[]): void => {
    const next = [
      layers,
      state.levels,
      state.mapSettings.ambientLight,
      state.mapSettings.environment,
      state.ui.activeLevelId,
      tableRoomPlacesVersion(),
    ];
    if (next.length === refs.length && next.every((v, i) => v === refs[i])) return;
    refs = next;
    const { regions, glows, glowKey } = levelLighting(state, layers, shownLevelId(state));
    lightManager.setRegions(regions);
    lightManager.setGlows(glows, glowKey);
  };
}

export function setupRenderLoop(
  engine: RenderEngine,
  sceneGraph: SceneGraph,
  lightManager: LightManager,
): void {
  // Background solid color fill — rendered once, updated when color changes
  const bgFill = new Graphics();
  bgFill.label = 'bgFill';
  sceneGraph.backgroundLayer.addChild(bgFill);

  // What the lighting falls on: everything drawn, never the solid fill under it. A background
  // texture, a textured base ground and painted terrain are drawn ground and take the light; the
  // fill, a plain base ground, the grid and the editing overlays do not. `contentRev` bumps on
  // the store changes that change what is drawn; the deferred layer flush, a background texture
  // landing, the base ground drawn again and the painted ground changing (a stroke, or a map's
  // splats decoding after the load) count as well. The export reads the same list.
  let contentRev = 0;
  sceneGraph.lightingRenderer.setContent({
    root: engine.stage(),
    get content() {
      return [
        sceneGraph.backgroundLayer,
        ...mapGroundContent(sceneGraph.mapGround),
        sceneGraph.terrainRenderer.container,
        sceneGraph.layerContainer,
        sceneGraph.overheadContainer,
      ];
    },
    exclude: [bgFill],
    revision: () =>
      `${contentRev}|${layerDrawEpoch()}|${sceneGraph.backgroundLayer.children.length}|${sceneGraph.terrainRenderer.revision()}|${mapGroundRevision()}`,
  });

  // Expose a way to mark background dirty (called by store subscription)
  (sceneGraph.backgroundLayer as SceneGraph['backgroundLayer'] & { _markDirty: () => void })._markDirty = () => {
    // no-op: background redraws every frame to cover viewport after zoom/pan
  };

  const stage = engine.stage();
  const feedRegions = regionsFeeder(lightManager);
  // Read-only work counter for the e2e speed lane: visibility sweeps run (beside `__ggLighting`).
  (globalThis as { __ggLightSweeps?: { sweeps: number } }).__ggLightSweeps = lightManager.stats;
  const easer = new SkyEaser();

  // The map's frame, for a host that lays the map on its own desk (`editorDesk`).
  let frameLayersRef: Layer[] | null = null;
  let frameTerrainRef: unknown = undefined;
  let frameFixedRef: unknown = undefined;
  let frame: WorldBounds = { minX: -5, minY: -5, maxX: 5, maxY: 5 };
  const mapFrame = (state: ReturnType<typeof useStore.getState>): WorldBounds => {
    const terrain = state.mapSettings.terrain?.bounds ?? null;
    const fixed = state.mapSettings.fixedSize ?? null;
    // A light moved is no change to the frame: it is measured from what is drawn.
    const layersMoved = state.layers !== frameLayersRef && !(frameLayersRef && drawsSame(frameLayersRef, state.layers));
    frameLayersRef = state.layers;
    if (layersMoved || terrain !== frameTerrainRef || fixed !== frameFixedRef) {
      frameTerrainRef = terrain;
      frameFixedRef = fixed;
      frame = computeMapFrame(state.layers, terrain, fixed) ?? { minX: -5, minY: -5, maxX: 5, maxY: 5 };
    }
    return frame;
  };

  // World containers held to a rect while a desk is installed. The sheet (background colour
  // and texture) is held to the map's frame, so the desk's clear colour shows around it. The
  // grid is not held: it runs on across desk and sheet, as it does without a desk. Nothing
  // drawn is held either — the frame always encloses everything drawn (a pinned map's frame
  // grows past the pin to take in whatever crosses it; see `computeMapFrame`), so the sheet
  // is always under all of it and there is nothing to cut. One mask per container, because
  // Pixi restores a mask's render flags when any one holder lets go of it, and a shared mask
  // could then start drawing itself.
  const makeClip = (targets: Container[], label: string) => {
    let masks: Graphics[] | null = null;
    let lastKey = '';
    return (rect: WorldBounds | null): void => {
      const key = rect ? `${rect.minX},${rect.minY},${rect.maxX},${rect.maxY}` : '';
      if (key === lastKey) return;
      lastKey = key;
      if (!rect) {
        for (const target of targets) target.mask = null;
        for (const g of masks ?? []) g.destroy();
        masks = null;
        return;
      }
      if (!masks) {
        masks = targets.map((target) => {
          const g = new Graphics();
          g.label = label;
          stage.addChild(g);
          target.mask = g;
          return g;
        });
      }
      for (const g of masks) {
        g.clear();
        g.rect(rect.minX, rect.minY, rect.maxX - rect.minX, rect.maxY - rect.minY);
        g.fill(0xffffff);
      }
    };
  };
  const applySheetClip = makeClip([sceneGraph.backgroundLayer], 'sheetClip');
  // A sized map's frame: the older terrain paint, every layer and the overhead props are held to it.
  const applyMapClip = makeClip(
    [sceneGraph.terrainRenderer?.container, sceneGraph.layerContainer, sceneGraph.overheadContainer].filter((c): c is Container => !!c),
    'mapClip',
  );

  // What the map looks like as authored, kept up to date by the tick below; the export
  // asks for it back for the length of its render (`holdAuthoredLook`).
  let authoredBgTint = 0x0f100e;
  let liveBgTint = 0x0f100e;
  let liveDotColor: number | null = null;
  let liveClear = VOID_COLOR;
  let deskWasOn = false;
  setAuthoredLookHold(({ lit }) => {
    const renderer = engine.renderer();
    // A file keeps the authored background, lit or not (the lighting leaves it alone); an
    // unlit file keeps the grid dots the unlit editing view shows.
    bgFill.tint = authoredBgTint;
    renderer.background.color = VOID_COLOR;
    sceneGraph.gridRenderer.setDotColor(lit ? null : liveDotColor);
    applySheetClip(null);
    // Walls that let light through are drawn lighter on the desk; the file gets them as authored.
    const wallMarks = [...getLayerEntries().values()].flatMap((e) =>
      e.sublayers ? [authoredWallMarks(e.sublayers.wallMarks)] : [],
    );
    return () => {
      for (const release of wallMarks) release();
      bgFill.tint = liveBgTint;
      renderer.background.color = liveClear;
      sceneGraph.gridRenderer.setDotColor(liveDotColor);
      // The next tick puts the masks back; nothing renders before it does.
    };
  });

  // Background camera-change guard — skip redraw when camera+viewport+color unchanged
  let lastBgCamX = NaN;
  let lastBgCamY = NaN;
  let lastBgZoom = NaN;
  let lastBgW = NaN;
  let lastBgH = NaN;

  // Cached dungeon layer filter — avoids re-allocating array every frame.
  // Keyed on both the layers array and solo: solo toggling never touches
  // `layers` (see ui.ts's `toggleSoloLayer`), so without the second key a
  // solo/un-solo would never bust this cache and occlusion would keep
  // casting against a soloed-away layer's walls.
  let cachedLayersRef: Layer[] | null = null;
  let cachedSoloRef: UISlice['solo'] | null = null;
  let cachedLevelRef: string | null = null;
  let cachedDungeonLayers: DungeonLayer[] = [];
  /** `cachedDungeonLayers` as of the last change to what is drawn: a light moving keeps it. */
  let drawnDungeonLayers: DungeonLayer[] = [];

  // Access the PixiJS Ticker through the app
  // The ticker callback runs before each render
  let lastSplatRev = -1;
  const tickerCallback = () => {
    // (0) Record frame timestamp for FPS metrics
    recordFrame();

    // The sky this whole tick stands under. A table frame eases its darkness, weather and night
    // sky over FADE_MS; the Editor preview, a freeze and the DM slider drag land at once.
    const target = skyNow(useStore.getState());
    const frame = tableWorld()
      ? easer.step(target, performance.now(), isFrozen() || tableWorldSnaps())
      : easer.step(target, performance.now(), true);
    setDisplayedSky(frame);

    // (1) Camera sync — camera state lives on worldContainer directly,
    // mutated by useCanvasInput. Nothing to sync here.

    // (2) Update background — skip redraw when the camera is unchanged; the colour is a tint
    {
      const vp = engine.viewport();
      const zoom = stage.scale.x;
      const camX = stage.position.x;
      const camY = stage.position.y;
      const currentState = useStore.getState();
      const bgLayer = currentState.layers.find((l) => l.type === 'background');
      const desk = getEditorDesk();
      const unlit = desk !== null && !desk.lit;

      const authoredBg =
        bgLayer && bgLayer.type === 'background' ? bgLayer.backgroundColor : '#0f100e';
      // The solid fill is the map's empty ground: never lit, darkened or tinted by the hour.
      // The lighting composite leaves it alone (`setContent` below), so it shows as authored
      // at every hour, and on a desk as the desk's paper unless it is textured (`sheetColor`).
      authoredBgTint = parseInt(authoredBg.replace('#', ''), 16);
      liveBgTint = parseInt(sheetColor(currentState.layers, desk).replace('#', ''), 16);
      bgFill.tint = liveBgTint;

      if (
        camX !== lastBgCamX ||
        camY !== lastBgCamY ||
        zoom !== lastBgZoom ||
        vp.width !== lastBgW ||
        vp.height !== lastBgH
      ) {
        const worldLeft = -camX / zoom;
        const worldTop = -camY / zoom;
        const worldWidth = vp.width / zoom;
        const worldHeight = vp.height / zoom;

        // Over-size by 2x to handle panning without immediate redraws
        const pad = Math.max(worldWidth, worldHeight);
        bgFill.clear();
        bgFill.rect(
          worldLeft - pad,
          worldTop - pad,
          worldWidth + pad * 2,
          worldHeight + pad * 2,
        );
        // White, tinted above, so a colour change needs no redraw.
        bgFill.fill(0xffffff);

        lastBgCamX = camX;
        lastBgCamY = camY;
        lastBgZoom = zoom;
        lastBgW = vp.width;
        lastBgH = vp.height;
      }

      // (2a) On a desk: the canvas clears to the desk colour, the sheet is held to the map's
      // frame, the one grid takes the desk's dot colour everywhere, and the grade is held to
      // the frame too, or skipped while the sheet is unlit. The frame encloses everything
      // drawn, so neither hold ever cuts or unlights a stroke of the map.
      if (desk) {
        const renderer = engine.renderer();
        liveClear = parseInt(desk.desk.replace('#', ''), 16);
        if (renderer.background.color.toNumber() !== liveClear) renderer.background.color = liveClear;
        deskWasOn = true;
        const f = mapFrame(currentState);
        applySheetClip(f);
        liveDotColor = parseInt(desk.dot.replace('#', ''), 16);
        sceneGraph.gridRenderer.setDotColor(liveDotColor);
        sceneGraph.lightingRenderer.setLiveComposite(!unlit);
        const tl = engine.worldToScreen(f.minX, f.minY);
        const br = engine.worldToScreen(f.maxX, f.maxY);
        sceneGraph.lightingRenderer.setClip({
          x: Math.round(tl.x),
          y: Math.round(tl.y),
          width: Math.round(br.x) - Math.round(tl.x),
          height: Math.round(br.y) - Math.round(tl.y),
        });
      } else if (deskWasOn) {
        deskWasOn = false;
        liveClear = VOID_COLOR;
        engine.renderer().background.color = VOID_COLOR;
        applySheetClip(null);
        liveDotColor = null;
        sceneGraph.gridRenderer.setDotColor(null);
        sceneGraph.lightingRenderer.setLiveComposite(true);
        sceneGraph.lightingRenderer.setClip(null);
      }
    }

    // (3) Clear dirty flags on layer entries
    // RenderTexture pipeline deferred to Sprint 4+ — layers render directly
    const entries = getLayerEntries();
    for (const entry of entries.values()) {
      entry.dirtyFlag = false;
    }

    // (4) Grid update — redraws only when viewport range changes
    sceneGraph.gridRenderer.update(engine);

    // (4a) Fixed-size map boundary — editor-only (null at the table), and
    // no-ops unless the frame moved on screen. It traces the measured frame, not the
    // pinned size, so it moves out with anything drawn past the pin.
    if (sceneGraph.mapBoundaryRenderer) {
      sceneGraph.mapBoundaryRenderer.update(engine, mapFrame(useStore.getState()));
    }

    // (4a') The base ground over the frame, and a sized map's edge: nothing drawn past it
    // shows (shrinking a map hides what falls outside, it deletes nothing). Both no-op
    // unless the ground or the frame changed.
    {
      const state = useStore.getState();
      const grounded = !!state.mapSettings.ground || state.levels.some((l) => l.ground);
      if (sceneGraph.mapGround) syncMapGround(sceneGraph.mapGround, grounded ? mapFrame(state) : null);
      applyMapClip(lockedFrame(state.mapSettings));
    }

    // (4b) Terrain crisp-window settle check — re-bakes the viewport window
    // only once the camera (or a paint stroke) has been still for a beat.
    sceneGraph.terrainRenderer.update(engine);

    // (5) Tool preview update
    sceneGraph.toolManager.updatePreview();

    // (5b) Tool settings preview — ghost shape from popover edits
    {
      const vp = engine.viewport();
      const previewZoom = stage.scale.x;
      const previewCx = (-stage.position.x + vp.width / 2) / previewZoom;
      const previewCy = (-stage.position.y + vp.height / 2) / previewZoom;
      renderToolPreview(previewCx, previewCy, previewZoom);
    }

    // (5c) Room highlight — no-ops unless the highlighted room changed
    renderRoomHighlight();

    // (5d) Wall node handles — no-ops unless the edited wall, selection, zoom
    // or camera changed. Zoom matters: handles are drawn at a constant screen
    // size. Camera matters: edit mode dims the rest of the view with a quad
    // covering the camera's world rect.
    const nodeVp = engine.viewport();
    const nodeZoom = stage.scale.x;
    const nodeView = {
      x: -stage.position.x / nodeZoom,
      y: -stage.position.y / nodeZoom,
      width: nodeVp.width / nodeZoom,
      height: nodeVp.height / nodeZoom,
    };
    renderWallNodeHandles(nodeZoom, nodeView);
    renderShapeNodeHandles(nodeZoom, nodeView);
    renderRingNodeHandles(nodeZoom);
    renderPathNodeHandles(nodeZoom);

    // (6) Lighting — rebuild wall segments if dirty, update FBO
    const storeState = useStore.getState();
    // Shown layers only: visible, narrowed by solo and by the shown level — another level's
    // walls, lights, props and shadows are not this level's.
    // The lights always see the new layers; the content mask and the regions only when what is
    // drawn changed (`drawsSame`), so a carried torch re-renders neither.
    if (
      storeState.layers !== cachedLayersRef ||
      storeState.ui.solo !== cachedSoloRef ||
      storeState.ui.activeLevelId !== cachedLevelRef
    ) {
      const redrawn =
        cachedLayersRef === null ||
        storeState.ui.solo !== cachedSoloRef ||
        storeState.ui.activeLevelId !== cachedLevelRef ||
        !drawsSame(cachedLayersRef, storeState.layers);
      cachedLayersRef = storeState.layers;
      cachedSoloRef = storeState.ui.solo;
      cachedLevelRef = storeState.ui.activeLevelId;
      cachedDungeonLayers = storeState.layers.filter(
        (l): l is DungeonLayer => l.type === 'dungeon' && isLayerShown(storeState, l),
      );
      if (redrawn) {
        contentRev++;
        drawnDungeonLayers = cachedDungeonLayers;
      }
    }
    lightManager.rebuildIfDirty(cachedDungeonLayers);
    feedRegions(storeState, drawnDungeonLayers);

    // (6b) Directional shadows (P3a) — the sun's own pass, over the same wall set the sweep
    // above was just rebuilt from. Memoized on (wall epoch, sun step, orientation, sky): an
    // unedited map under a paused clock costs one string compare per layer here.
    updateShadows(cachedDungeonLayers, lightManager.getWallEpoch(), frame);

    // Get camera state for UV → world transform in shader
    const zoom = stage.scale.x;
    const camX = -stage.position.x / zoom;
    const camY = -stage.position.y / zoom;

    // The sky: the renderer composes the per-region grade mask from it. Both surfaces come
    // through here — the Table by installing its campaign sky (`setTableWorld`), the Editor by
    // installing nothing and falling through to the scrub head. One writer.
    sceneGraph.lightingRenderer.setSky(frame, { allLit: tableAllLit() });
    // The static lighting buffers lie over the map's frame, so a pan or a zoom redraws none of them.
    sceneGraph.lightingRenderer.setFrame(mapFrame(storeState));

    // A map load must force one recomposite even when the loaded ambient and
    // light list coincide with the pre-load defaults the first frames were
    // drawn from — terrainSplats.rev bumps on every loadFromFile (and on
    // splat edits, whose recomposite is wanted anyway).
    if (storeState.terrainSplats.rev !== lastSplatRev) {
      lastSplatRev = storeState.terrainSplats.rev;
      sceneGraph.lightingRenderer.invalidate();
    }

    sceneGraph.lightingRenderer.updateAndRender(
      lightManager,
      camX,
      camY,
      zoom,
      storeState.mapSettings.ambientLight,
    );

    // (7) Overlay updates — sync transform gizmo screen position
    sceneGraph.toolManager.updateGizmo();
  };

  engine.addTickerCallback(tickerCallback);
}
