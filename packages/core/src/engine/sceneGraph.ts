import { Container, Graphics, RenderTexture, Sprite } from 'pixi.js';
import type { RenderEngine } from './RenderEngine';
import type { LayerType } from '../store/types';
import { GridRenderer } from './grid/GridRenderer';
import { MapBoundaryRenderer } from './grid/MapBoundaryRenderer';
import { ToolManager } from './tools/ToolManager';
import { LightingRenderer } from './lighting';
import { FogTransition } from './fogTransition';
import { initToolPreview } from './toolPreview';
import { initRoomHighlight } from './roomHighlight';
import { initWallNodeOverlay } from './wallNodeOverlay';
import { initShapeNodeOverlay } from './shapeNodeOverlay';
import { initRingNodeOverlay } from './ringNodeEdit';
import { initPathNodeOverlay } from './pathNodeEdit';
import { TerrainRenderer, setTerrainRenderer } from './terrain/TerrainRenderer';
import { dropSoftMasks, setSoftPieceEngine } from './softPiece';
import { useStore } from '../store/store';

export interface SceneGraph {
  worldContainer: Container;
  overlayContainer: Container;
  backgroundLayer: Container;
  /** The map's base ground, drawn over its frame under everything else on the map. */
  mapGround: Container;
  layerContainer: Container;
  /**
   * Overhead props (canopies, webs, beams) of every layer, above all of them: they hang
   * over the map, not on a layer of it. Sorted by `zIndex` (layer order, then each
   * layer's own order); `subscribeToAssets` fills it. The table lifts it into its
   * token screen layer, so it also draws over tokens.
   */
  overheadContainer: Container;
  previewContainer: Container;
  gridRenderer: GridRenderer;
  /** Null unless the scene graph was built with `editorGuides` — see SceneGraphOptions. */
  mapBoundaryRenderer: MapBoundaryRenderer | null;
  toolManager: ToolManager;
  lightingRenderer: LightingRenderer;
  fogTransition: FogTransition;
  terrainRenderer: TerrainRenderer;
}

export interface SceneGraphOptions {
  /**
   * Build the authoring guides that belong to the editor and to nobody else —
   * today just the fixed-map boundary hairline.
   *
   * Defaults to false: the session table builds this same scene graph, and a
   * caller that forgets the flag should get the players' view, not the DM's.
   */
  editorGuides?: boolean;
}

export interface DungeonSublayers {
  /** The layer's ground patches (Material brush strokes begun off every floor), under its floors. */
  ground: Container;
  floor: Container;
  /** The layer's Material brush patches (engine/material/materialRenderer.ts), on its floors. */
  materials: Container;
  /**
   * The layer's clear water (clearWaterRenderer.ts): over every floor piece, the paths and the
   * plateau tops and edges, so it tints the pits and slope faces under it; under the shadows.
   */
  water: Container;
  /** The layer's paths (engine/path/pathRenderer.ts): units laid along a line, over the floors. */
  paths: Container;
  /** Plateau tops (plateauRenderer.ts): each band's translucent lift, over the floor. */
  plateauTops: Container;
  /**
   * Plateau edges (plateauRenderer.ts): each band's slopes, cliff rock and foot, lowest
   * band first, over the tops and under the shadows on them.
   */
  plateauEdges: Container;
  /**
   * Sun/moon cast shadows (P3a) — on the ground, under everything that casts one. Below the
   * per-layer grid as well as the walls, because a shadow falls on the floor and the grid is
   * drawn over the floor, not under it.
   */
  shadows: Container;
  grid: Container;
  walls: Container;
  /**
   * The editor's look for walls that let light through (lighter stones, a dashed spine),
   * above the stones. Only filled while an editor desk is installed; see `renderNodeWalls`.
   */
  wallMarks: Container;
  /**
   * Doors draw here, not into `walls`. A door state flip (open/closed,
   * locked, secret, style) redraws only this container — no wall-stone
   * re-layout. Door GEOMETRY changes still need the full rebuild because
   * `withoutDoorGaps` (wallNodeRenderer.ts) cuts stone gaps from it.
   */
  doors: Container;
  /** Asset sprites. Codifies the pre-existing draw order (assets always drew above walls/doors). */
  objects: Container;
  /**
   * The grid lines over each imported picture's footprint (imageGridRenderer.ts): a
   * battlemap is opaque and has no floor, so the floor grid never shows on it. Shown and
   * hidden with `grid`.
   */
  imageGrid: Container;
  /** Text labels — always the topmost sublayer. */
  labels: Container;
}

export interface LayerEntry {
  id: string;
  type: LayerType;
  container: Container;
  sublayers: DungeonSublayers | null;
  /** RenderTexture for blend-mode isolation (dungeon layers only) */
  renderTexture: RenderTexture | null;
  /** Sprite that displays the RenderTexture result */
  textureSprite: Sprite | null;
  dirtyFlag: boolean;
}

const layerEntries = new Map<string, LayerEntry>();

let overheadContainerRef: Container | null = null;

/** The scene graph's overhead container, once one is built; the sprite sync reaches it here. */
export function getOverheadContainer(): Container | null {
  return overheadContainerRef;
}

export function getLayerEntries(): Map<string, LayerEntry> {
  return layerEntries;
}

export function getLayerEntry(id: string): LayerEntry | undefined {
  return layerEntries.get(id);
}

/**
 * Build the initial scene graph hierarchy.
 * Called once during engine initialization.
 *
 * Hierarchy:
 *   app.stage
 *     ├── worldContainer (camera-transformed)
 *     │     ├── backgroundLayer
 *     │     ├── layerContainer
 *     │     │     └── (per-layer containers added dynamically)
 *     │     ├── overheadContainer (overhead props of every layer)
 *     └── overlayContainer (screen-space, not camera-transformed)
 *           └── lightingComposite (LightingRenderer FBO sprite)
 */
export function buildSceneGraph(
  engine: RenderEngine,
  options: SceneGraphOptions = {},
): SceneGraph {
  const worldContainer = engine.stage();
  worldContainer.label = 'worldContainer';

  const overlayContainer = engine.overlay();
  overlayContainer.label = 'overlayContainer';

  const backgroundLayer = new Container();
  backgroundLayer.label = 'backgroundLayer';
  worldContainer.addChild(backgroundLayer);

  // The base ground: over the map's frame, above the background, under the older terrain
  // paint and every layer (mapGroundRenderer.ts fills it).
  const mapGround = new Container();
  mapGround.label = 'mapGround';
  worldContainer.addChild(mapGround);

  // Soft pieces render their edge masks with this engine; when the GL context comes back
  // every floor is baked again, since the masks went with it.
  setSoftPieceEngine(engine, () => {
    const store = useStore.getState();
    for (const layer of store.layers) if (layer.type === 'dungeon') store.bumpFloorTextureEpoch(layer.id);
  });

  // Terrain splatmap — painted ground, above background / below grid+layers
  const terrainRenderer = new TerrainRenderer(engine);
  setTerrainRenderer(terrainRenderer);
  worldContainer.addChild(terrainRenderer.container);

  // Grid renderer — persistent background grid behind all layers
  const gridRenderer = new GridRenderer();
  worldContainer.addChild(gridRenderer.container);

  const layerContainer = new Container();
  layerContainer.label = 'layerContainer';
  worldContainer.addChild(layerContainer);

  const overheadContainer = new Container();
  overheadContainer.label = 'overheadContainer';
  overheadContainer.sortableChildren = true;
  worldContainer.addChild(overheadContainer);
  overheadContainerRef = overheadContainer;

  // Preview container — stamp/scatter tool preview sprites rendered here
  const previewContainer = new Container();
  previewContainer.label = 'previewContainer';
  worldContainer.addChild(previewContainer);

  // Tool manager — handles drawing tools and preview rendering
  const toolManager = new ToolManager(worldContainer, overlayContainer, previewContainer);

  // Tool settings preview — ghost shape shown while editing tool popover
  const settingsPreview = new Graphics();
  worldContainer.addChild(settingsPreview);
  initToolPreview(settingsPreview);

  // Room highlight — boundary outline driven by RoomPanel hover/selection
  const roomHighlight = new Graphics();
  worldContainer.addChild(roomHighlight);
  initRoomHighlight(roomHighlight);

  // Wall node handles — shown only while a wall is in node-edit mode
  const wallNodeOverlay = new Graphics();
  worldContainer.addChild(wallNodeOverlay);
  initWallNodeOverlay(wallNodeOverlay);

  const shapeNodeOverlay = new Graphics();
  worldContainer.addChild(shapeNodeOverlay);
  initShapeNodeOverlay(shapeNodeOverlay);

  const ringNodeOverlay = new Graphics();
  worldContainer.addChild(ringNodeOverlay);
  initRingNodeOverlay(ringNodeOverlay);

  const pathNodeOverlay = new Graphics();
  worldContainer.addChild(pathNodeOverlay);
  initPathNodeOverlay(pathNodeOverlay);

  // Lighting renderer — FBO-based compositing pass
  const vp = engine.viewport();
  const lightingRenderer = new LightingRenderer(engine, vp.width, vp.height);
  // LightingRenderer constructor adds compositingSprite to engine.overlay() internally

  // Fixed-size map boundary — screen-space hairline, above the lighting
  // composite (chrome shouldn't dim with the scene) and below the fog fade.
  // In the overlay, so the export (worldContainer only) can never bake it in.
  // Editor only: it marks where the DM's canvas ends, which is not a thing
  // players at the table have any use for.
  const mapBoundaryRenderer = options.editorGuides ? new MapBoundaryRenderer() : null;
  if (mapBoundaryRenderer) overlayContainer.addChild(mapBoundaryRenderer.container);

  // Fog transition overlay — screen-space black fade for map switching
  const fogTransition = new FogTransition(overlayContainer, engine.ticker(), vp.width, vp.height);

  return {
    worldContainer,
    overlayContainer,
    backgroundLayer,
    mapGround,
    layerContainer,
    overheadContainer,
    previewContainer,
    gridRenderer,
    mapBoundaryRenderer,
    toolManager,
    lightingRenderer,
    fogTransition,
    terrainRenderer,
  };
}

/**
 * Add a layer to the scene graph.
 * Dungeon layers get RenderTexture wrapping for blend-mode isolation.
 */
export function addLayerToScene(
  _engine: RenderEngine,
  sceneGraph: SceneGraph,
  layerId: string,
  layerType: LayerType,
  index?: number,
): LayerEntry {
  const container = new Container();
  container.label = `layer-${layerId}`;

  let sublayers: DungeonSublayers | null = null;
  if (layerType === 'dungeon') {
    const ground = new Container(); ground.label = 'sublayer-ground';
    const floor = new Container(); floor.label = 'sublayer-floor';
    const materials = new Container(); materials.label = 'sublayer-materials';
    const water = new Container(); water.label = 'sublayer-water';
    const paths = new Container(); paths.label = 'sublayer-paths';
    const plateauTops = new Container(); plateauTops.label = 'sublayer-plateau-tops';
    const plateauEdges = new Container(); plateauEdges.label = 'sublayer-plateau-edges';
    const shadows = new Container(); shadows.label = 'sublayer-shadows';
    const grid = new Container(); grid.label = 'sublayer-grid';
    const walls = new Container(); walls.label = 'sublayer-walls';
    const wallMarks = new Container(); wallMarks.label = 'sublayer-wall-marks';
    const doors = new Container(); doors.label = 'sublayer-doors';
    const objects = new Container(); objects.label = 'sublayer-objects';
    const imageGrid = new Container(); imageGrid.label = 'sublayer-image-grid';
    const labels = new Container(); labels.label = 'sublayer-labels';
    // Per-child draw order only means anything within objects/labels — see
    // subscribeToAssets.ts / subscribeToTextLabels.ts, which assign zIndex.
    objects.sortableChildren = true;
    labels.sortableChildren = true;
    container.addChild(ground, floor, materials, paths, plateauTops, plateauEdges, water, shadows, grid, walls, wallMarks, doors, objects, imageGrid, labels);
    sublayers = { ground, floor, materials, water, paths, plateauTops, plateauEdges, shadows, grid, walls, wallMarks, doors, objects, imageGrid, labels };
  }

  const renderTexture: RenderTexture | null = null;
  const textureSprite: Sprite | null = null;

  // Add container directly to layerContainer.
  // RenderTexture wrapping for blend-mode isolation is deferred to Sprint 4+.
  if (index !== undefined) {
    sceneGraph.layerContainer.addChildAt(container, index);
  } else {
    sceneGraph.layerContainer.addChild(container);
  }

  const entry: LayerEntry = {
    id: layerId,
    type: layerType,
    container,
    sublayers,
    renderTexture,
    textureSprite,
    dirtyFlag: true,
  };

  layerEntries.set(layerId, entry);
  return entry;
}

/**
 * Remove a layer from the scene graph.
 */
export function removeLayerFromScene(
  sceneGraph: SceneGraph,
  layerId: string,
): void {
  const entry = layerEntries.get(layerId);
  if (!entry) return;

  if (entry.textureSprite) {
    sceneGraph.layerContainer.removeChild(entry.textureSprite);
    entry.textureSprite.destroy();
  } else {
    sceneGraph.layerContainer.removeChild(entry.container);
  }

  entry.renderTexture?.destroy(true);
  entry.container.destroy({ children: true });
  layerEntries.delete(layerId);
  dropSoftMasks(layerId);
}

/**
 * Reorder layer containers to match the given ID order.
 */
export function reorderLayers(
  sceneGraph: SceneGraph,
  layerIds: string[],
): void {
  for (let i = 0; i < layerIds.length; i++) {
    const entry = layerEntries.get(layerIds[i]);
    if (!entry) continue;
    const displayObj = entry.textureSprite ?? entry.container;
    if (displayObj.parent === sceneGraph.layerContainer) {
      sceneGraph.layerContainer.setChildIndex(displayObj, i);
    }
  }
}

/**
 * Clear all layer entries (for full state reset).
 */
export function clearAllLayers(sceneGraph: SceneGraph): void {
  for (const [id] of layerEntries) {
    removeLayerFromScene(sceneGraph, id);
  }
}
