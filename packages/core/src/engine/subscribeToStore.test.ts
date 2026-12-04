import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';

// Clipper2 is WASM that never loads in unit tests. Stubbed to a counting
// concat so "did the union run?" is answerable — the whole point of #18.
vi.mock('../geometry/Clipper2Engine', () => ({
  clipper2Engine: {
    union: vi.fn((a: [number, number][][], b: [number, number][][]) => [...a, ...b]),
    difference: vi.fn((a: [number, number][][]) => a),
  },
}));

vi.mock('pixi.js', () => ({
  Assets: { load: vi.fn(() => Promise.resolve(null)) },
  Texture: class {},
  TilingSprite: class {},
}));

vi.mock('./floorWallRenderer', () => ({
  rebuildDungeonLayer: vi.fn(),
  redrawDoors: vi.fn(),
  redrawRoomFills: vi.fn(),
  preloadLayerTextures: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('./wallNodeRenderer', () => ({
  preloadWallTextures: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('./renderCache', () => ({ markDirty: vi.fn() }));

vi.mock('./sceneGraph', () => {
  const entry = {
    container: { visible: true, alpha: 1 },
    textureSprite: null,
    sublayers: {
      ground: { visible: true },
      floor: { visible: true },
      materials: { visible: true },
      water: { visible: true },
      paths: { visible: true },
      plateauTops: { visible: true },
      plateauEdges: { visible: true },
      shadows: { visible: true },
      grid: { visible: true },
      walls: { visible: true },
      wallMarks: { visible: true },
      doors: { visible: true },
      objects: { visible: true },
      imageGrid: { visible: true },
      labels: { visible: true },
    },
  };
  return {
    addLayerToScene: vi.fn(),
    clearAllLayers: vi.fn(),
    removeLayerFromScene: vi.fn(),
    reorderLayers: vi.fn(),
    getLayerEntries: vi.fn(() => new Map([['*', entry]])),
    getLayerEntry: vi.fn(() => entry),
  };
});

vi.mock('../store/roomRefresh', () => ({ scheduleRoomSync: vi.fn() }));

vi.mock('../shared/notify', () => ({
  notify: { subtle: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import { subscribeToStore, flushLayerDraws, layerDrawEpoch, plateauLookKey } from './subscribeToStore';
import { useStore } from '../store/store';
import { LightManager, extractWallSegments } from './lighting';
import { clipper2Engine } from '../geometry/Clipper2Engine';
import { rebuildDungeonLayer, redrawDoors, redrawRoomFills } from './floorWallRenderer';
import { getLayerEntries, getLayerEntry } from './sceneGraph';
import { scheduleRoomSync } from '../store/roomRefresh';
import { preloadWallTextures } from './wallNodeRenderer';
import { CloneLevelCommand } from '../store/layerCommands';
import type { RenderEngine } from './RenderEngine';
import type { SceneGraph } from './sceneGraph';
import type { DungeonLayer, PlateauChild } from '../store/types';
import type { DoorChild, LightChild, ShapeChild, WallSegment } from '../shared/types';

function shape(id: string, x: number, y: number, size = 40): ShapeChild {
  return {
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'rectangle',
    contours: [[[x, y], [x + size, y], [x + size, y + size], [x, y + size]]],
    roughnessEnabled: false,
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
  };
}

function wall(id: string, x1: number, y1: number, x2: number, y2: number): WallSegment {
  return {
    id,
    points: [[x1, y1], [x2, y2]],
    wallType: 'normal',
    direction: 'both',
    color: '#000000',
    width: 2,
    roughness: 0,
  };
}

function door(id: string, wallId: string, x: number, y: number): DoorChild {
  return {
    id,
    name: id,
    childType: 'door',
    visible: true,
    wallId,
    position: [x, y],
    angle: 0,
    width: 20,
    style: 'single',
    state: 'closed',
    isSecret: false,
  };
}


function light(id: string, x: number, y: number, radius = 200): LightChild {
  return {
    id,
    name: id,
    childType: 'light',
    visible: true,
    color: '#ffffff',
    radius,
    featherRadius: 0,
    intensity: 1,
    falloff: 'linear',
    position: { x, y },
  };
}

const engine = {} as RenderEngine;
const sceneGraph = {
  gridRenderer: { markDirty: vi.fn() },
  backgroundLayer: { addChild: vi.fn(), removeChild: vi.fn() },
  terrainRenderer: { setAppearance: vi.fn() },
} as unknown as SceneGraph;

function dungeon(): DungeonLayer {
  const layer = useStore.getState().layers.find((l) => l.type === 'dungeon');
  if (!layer || layer.type !== 'dungeon') throw new Error('no dungeon layer');
  return layer;
}

/** Seed the active dungeon layer without going through a tool. */
function seed(patch: Partial<DungeonLayer>): string {
  const id = dungeon().id;
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === id);
    if (l && l.type === 'dungeon') Object.assign(l, patch);
  });
  return id;
}

function patchDoor(layerId: string, doorId: string, patch: Partial<DoorChild>): void {
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === layerId);
    if (!l || l.type !== 'dungeon') return;
    const d = l.children.find((c) => c.id === doorId) as DoorChild | undefined;
    if (d) Object.assign(d, patch);
  });
}

describe('subscribeToStore — door state toggles never touch geometry (#18)', () => {
  let unsub: () => void;
  let lightManager: LightManager;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
    lightManager = new LightManager();
  });

  afterEach(() => {
    unsub?.();
    // Layer draws are queued for the next frame; drain them here so a pending
    // one cannot land mid-way through the next test.
    flushLayerDraws();
  });

  /**
   * Subscribe and draw the initial pass. Rebuilds are coalesced to a frame, so a
   * test that asserts on them has to say when the frame is.
   */
  function start(): () => void {
    const stop = subscribeToStore(engine, sceneGraph, lightManager);
    flushLayerDraws();
    return stop;
  }

  it('a state-only toggle skips the mergedFloor union and the room resync', () => {
    // Two shapes so the union has real work; a wall + door far from them.
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();

    // fireImmediately did the first union.
    expect(vi.mocked(clipper2Engine.union).mock.calls.length).toBeGreaterThan(0);
    const floorBefore = dungeon().mergedFloor;
    expect(floorBefore).not.toBeNull();

    vi.clearAllMocks();
    patchDoor(layerId, 'd1', { state: 'open' });
    flushLayerDraws();

    // The handler ran, but only the doors sublayer redrew...
    expect(redrawDoors).toHaveBeenCalled();
    // ...no wall-stone re-layout, and nothing geometric moved.
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(clipper2Engine.difference).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    // Same array identity, so the wall resolver memo survives too.
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  it('a shape edit still rebuilds the union and resyncs rooms', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();

    useStore.setState((s) => {
      const l = s.layers.find((la) => la.id === layerId);
      if (!l || l.type !== 'dungeon') return;
      (l.children[0] as ShapeChild).contours[0][2] = [600, 600];
    });

    expect(clipper2Engine.union).toHaveBeenCalled();
    expect(scheduleRoomSync).toHaveBeenCalled();
    expect(dungeon().mergedFloor).not.toBe(floorBefore);
  });

  it('a wall edit still resyncs rooms without rebuilding the union', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    vi.clearAllMocks();

    useStore.setState((s) => {
      const l = s.layers.find((la) => la.id === layerId);
      if (l && l.type === 'dungeon') l.standaloneWalls[0].wallType = 'terrain';
    });

    expect(scheduleRoomSync).toHaveBeenCalled();
    expect(clipper2Engine.union).not.toHaveBeenCalled();
  });

  it('base ground and the map size resync the rooms on ground', () => {
    seed({
      children: [shape('s1', 500, 500)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
      rooms: [{ id: 'r1', name: 'Yard', anchor: [50, 50] }],
    });
    unsub = start();
    vi.clearAllMocks();

    useStore.setState((s) => {
      s.mapSettings.ground = { color: '#556b2f' };
    });
    expect(scheduleRoomSync).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    useStore.setState((s) => {
      s.mapSettings.fixedSize = { width: 2000, height: 2000, locked: true };
    });
    expect(scheduleRoomSync).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    // A look-only edit of the ground moves no face.
    useStore.setState((s) => {
      s.mapSettings.ground = { color: '#223344' };
    });
    expect(scheduleRoomSync).not.toHaveBeenCalled();
  });

  // The signature used to be id/type/direction, so a wall whose points moved
  // matched its own previous key: nothing redrew, no room was re-detected, and
  // a door anchored to that wall kept drawing where the wall used to be.
  it('moving a wall point re-lays the stones, the rooms and the lights', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    useStore.getState().updateWall(layerId, 'w1', { points: [[0, 40], [100, 40]] });
    flushLayerDraws();

    expect(rebuildDungeonLayer).toHaveBeenCalled();
    expect(scheduleRoomSync).toHaveBeenCalled();
    expect(invalidateAll).toHaveBeenCalled();
    // A wall is not a floor shape, so #18's union skip still holds.
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  // Hand stone edits reached no selector key at all. `renderNodeWalls` consumes a wall's
  // nodeEdits/spanEdits/nodeInserts and the layer's floorWallEdits, but nothing carried
  // them, so nudging a stone wrote the store and redrew nothing — the same hole the wall's
  // own points had, and for the same reason: it only ever worked through the accidental
  // universal rebuild the perf pass removed.
  //
  // They belong in renderKey and nowhere else. A stone is cosmetic layout: it moves no room
  // boundary (roomKey) and casts no new shadow (lightingKey), so a drag that re-detected
  // rooms or re-swept every light would undo the perf pass to fix a redraw.
  it('a node edit on a standalone wall re-lays the stones and nothing else', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), light('l1', 50, -30)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    useStore.getState().updateWall(layerId, 'w1', { nodeEdits: [{ t: 0.5, dx: 0.3, dy: -0.2 }] });
    flushLayerDraws();

    expect(rebuildDungeonLayer).toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(invalidateAll).not.toHaveBeenCalled();
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(clipper2Engine.difference).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  it('a floor-ring edit re-lays the stones and nothing else', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), light('l1', 50, -30)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    // A floor ring has no wall object to hang edits on, so they live on the layer.
    useStore.getState().setFloorWallEdits(layerId, '0', { nodeEdits: [{ t: 0.25, rotate: 0.4 }] });
    flushLayerDraws();

    expect(rebuildDungeonLayer).toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(invalidateAll).not.toHaveBeenCalled();
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(clipper2Engine.difference).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);

    // Clearing it is an edit too — the undo has to redraw as surely as the drag did.
    vi.clearAllMocks();
    useStore.getState().setFloorWallEdits(layerId, '0', undefined);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalled();
  });

  // The unrelated-write half of the pin above: a wall write that is not an edit and not
  // geometry must still draw nothing, or the new digest is just the old universal rebuild
  // wearing a hash.
  it('a wall colour edit moves no geometry and draws nothing', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    // Colour is not an input to the stone layout — `renderNodeWalls` tints from
    // the layer style — so the digest must not see it.
    useStore.getState().updateWall(layerId, 'w1', { color: '#ff0000' });
    flushLayerDraws();

    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
    expect(redrawDoors).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(invalidateAll).not.toHaveBeenCalled();
  });

  // A texture that lands after the bake asks for a repaint through the layer's epoch, and
  // nothing else in the document changes with it.
  it('a floor texture epoch bump alone redraws the layer', () => {
    const layerId = seed({ children: [shape('s1', 500, 500)] });

    unsub = start();
    vi.clearAllMocks();

    useStore.getState().bumpFloorTextureEpoch(layerId);
    flushLayerDraws();

    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    expect(scheduleRoomSync).not.toHaveBeenCalled();
  });

  it('occlusion and the light polygon do update on a toggle', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), door('d1', 'w1', 50, 0), light('l1', 50, -30)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();

    lightManager.rebuildIfDirty([dungeon()]);
    const segsClosed = extractWallSegments([dungeon()]).length;
    const polyClosed = lightManager.getOrComputePolygon(light('l1', 50, -30));

    patchDoor(layerId, 'd1', { state: 'open' });

    expect(lightManager.isWallsDirty()).toBe(true);
    expect(lightManager.getDirtyCount()).toBeGreaterThan(0);

    lightManager.rebuildIfDirty([dungeon()]);
    const segsOpen = extractWallSegments([dungeon()]).length;
    const polyOpen = lightManager.getOrComputePolygon(light('l1', 50, -30));

    // Closed door = wall halves + the door itself; open = halves only.
    expect(segsOpen).toBe(segsClosed - 1);
    expect(polyOpen).not.toEqual(polyClosed);
  });

  it('toggling on a dressed map does not regress into a geometry rebuild', () => {
    // ~40 rooms of floor, 60 standalone walls, 25 doors, 12 lights.
    const shapes = Array.from({ length: 40 }, (_, i) =>
      shape(`s${i}`, (i % 8) * 60, Math.floor(i / 8) * 60),
    );
    const walls = Array.from({ length: 60 }, (_, i) =>
      wall(`w${i}`, i * 9, 400, i * 9 + 80, 400),
    );
    const doors = Array.from({ length: 25 }, (_, i) => door(`d${i}`, `w${i}`, i * 9 + 40, 400));
    const lights = Array.from({ length: 12 }, (_, i) => light(`l${i}`, i * 40, 380, 250));

    const layerId = seed({
      children: [...shapes, ...doors, ...lights],
      standaloneWalls: walls,
    });

    unsub = start();
    lightManager.rebuildIfDirty([dungeon()]);
    for (const l of lights) lightManager.getOrComputePolygon(l);

    const samples: number[] = [];
    for (let i = 0; i < 11; i++) {
      const t0 = performance.now();
      patchDoor(layerId, 'd7', { state: i % 2 === 0 ? 'open' : 'closed' });
      // The invalidation the store change queues, drained the way the render
      // loop drains it: resolver + occlusion + every dirty light's sweep.
      lightManager.rebuildIfDirty([dungeon()]);
      for (const l of lights) lightManager.getOrComputePolygon(l);
      samples.push(performance.now() - t0);
    }
    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(samples.length / 2)];

    // A load-immune tripwire, not the product bar: this runs alongside other
    // suites, where a clean ~17-20ms median drifts past 50ms on contention
    // alone. 150ms still catches the regression it exists for — Clipper2 back
    // on the toggle path was ~280ms. The <50ms product bar is verified by the
    // P7 e2e browser timing row, which also covers the GPU redraw this cannot.
    expect(median).toBeLessThan(150);
  });

  // A threshold cuts room faces and draws nothing: it refreshes the rooms and
  // must not drag the layer through a stone re-layout.
  it('a threshold change resyncs the rooms and re-lays nothing', () => {
    const layerId = seed({
      children: [shape('s1', 0, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();

    useStore.getState().setThresholds(layerId, [{ id: 't1', points: [[0, 20], [40, 20]] }]);
    flushLayerDraws();

    expect(scheduleRoomSync).toHaveBeenCalled();
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  // A room's look (and later its mood) is lighting input, so a new rooms array
  // re-sweeps the lights — but the rooms are the refresh's own output, so they
  // must never re-arm it.
  it('a rooms edit re-sweeps the lights without resyncing the rooms', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });

    unsub = start();
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    useStore.getState().setRooms(layerId, [{ id: 'r1', name: 'Hall', anchor: [10, 10] }]);
    flushLayerDraws();

    expect(invalidateAll).toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
  });

  // A floor look on a room redraws the room fills alone; a wall look re-lays the
  // stones, since the edges it touches change kit. No pin anywhere: no rebuild.
  it('a room look edit redraws the fills, a wall pin rebuilds the layer', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });
    unsub = start();
    vi.clearAllMocks();

    useStore.getState().setRooms(layerId, [{ id: 'r1', name: 'Hall', anchor: [10, 10], look: { floorTint: '#ff0000' } }]);
    flushLayerDraws();
    expect(redrawRoomFills).toHaveBeenCalledTimes(1);
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();

    vi.clearAllMocks();
    useStore.getState().setRooms(layerId, [{ id: 'r1', name: 'Hall', anchor: [10, 10], look: { wallTextureTint: '#00ff00' } }]);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);

    // Dropping the last wall pin re-lays them once more, back to the ring's own look.
    vi.clearAllMocks();
    useStore.getState().setRooms(layerId, [{ id: 'r1', name: 'Hall', anchor: [10, 10] }]);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
  });

  // A floor's edge band is what its outline is walled with: picking one redraws at once, with
  // no union or room work, since no outline moved. A floor with none keeps its key as it was.
  it("a floor's edge band pick rebuilds the layer once, and re-runs no union", () => {
    const layerId = seed({ children: [shape('s1', 0, 0), shape('s2', 100, 0)] });
    unsub = start();
    vi.clearAllMocks();

    const setBand = (band: string | null | undefined) =>
      useStore.setState((s) => {
        const l = s.layers.find((x) => x.id === layerId);
        const c = l?.type === 'dungeon' ? (l.children.find((x) => x.id === 's1') as ShapeChild | undefined) : undefined;
        if (c) c.edgeBand = band;
      });
    setBand('Band_A');
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();

    vi.clearAllMocks();
    setBand(null);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    setBand(undefined);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
  });

  it('a level look edit: a floor tint redraws the fills, wall keys rebuild with the level folded in', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });
    unsub = start();
    const levelId = useStore.getState().levels[0].id;
    vi.clearAllMocks();

    useStore.getState().updateLevel(levelId, { look: { floorTint: '#ff0000' } });
    flushLayerDraws();
    expect(redrawRoomFills).toHaveBeenCalledTimes(1);
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();

    vi.clearAllMocks();
    useStore.getState().updateLevel(levelId, { look: { floorTint: '#ff0000', wallTextureTint: '#00ff00', wallWidth: 0.9 } });
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    // The set is loaded for the style the walls will actually draw with.
    const drawn = vi.mocked(preloadWallTextures).mock.calls.at(-1)?.[0];
    expect(drawn).toMatchObject({ wallTextureTint: '#00ff00', wallWidth: 0.9 });

    // Moving the layer to a level with another look re-lays it too.
    vi.clearAllMocks();
    useStore.setState((s) => {
      s.levels.push({ id: 'other', name: 'Other', look: { wallTextureSetId: 'GG_Fieldstone' } });
      const l = s.layers.find((x) => x.id === layerId);
      if (l) l.levelId = 'other';
    });
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
  });

  // A door can be dragged now, so its authored position is live data. The
  // signature used to omit it: the commit wrote the store and nothing redrew.
  //
  // Position/width/wallId is door GEOMETRY: withoutDoorGaps (wallNodeRenderer)
  // cuts stone gaps from it, so it still needs the full rebuild. isSecret is
  // door STATE — it changes occlusion and the glyph, not where the stones
  // sit, so it takes the doors-only path instead (this is #22, layered on
  // top of #18's floor/room split above).
  it('a position-only door change still forces the full rebuild (stone gaps depend on it)', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    patchDoor(layerId, 'd1', { position: [70, 0] });
    flushLayerDraws();

    expect(rebuildDungeonLayer).toHaveBeenCalled();
    expect(redrawDoors).not.toHaveBeenCalled();
    expect(invalidateAll).toHaveBeenCalled();
    // Neither is floor or wall geometry, so #18 still applies.
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(clipper2Engine.difference).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  it('an isSecret-only door change redraws just the doors sublayer and re-lights', () => {
    const layerId = seed({
      children: [shape('s1', 500, 500), shape('s2', 560, 500), door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    patchDoor(layerId, 'd1', { isSecret: true });
    flushLayerDraws();

    expect(redrawDoors).toHaveBeenCalled();
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
    expect(invalidateAll).toHaveBeenCalled();
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(clipper2Engine.difference).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  it('a style-only door change also skips the rebuild', () => {
    const layerId = seed({
      children: [door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    vi.clearAllMocks();

    patchDoor(layerId, 'd1', { style: 'archway' });
    flushLayerDraws();

    expect(redrawDoors).toHaveBeenCalled();
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
  });

  it('every plateau field redraws the layer and re-lights it, and none of it re-unions the floor', () => {
    const plateau: PlateauChild = {
      id: 'p1', name: 'Mesa', childType: 'plateau', visible: true,
      contours: [[[2, 2], [10, 2], [10, 10], [2, 10]]], height: 1, edge: 'cliff',
    };
    const layerId = seed({ children: [shape('s1', 0, 0), plateau] });
    unsub = start();
    const patches: Partial<PlateauChild>[] = [
      { height: 2 },
      { edge: 'slope' },
      { edgeArt: 'gg-forge:GG_Cave_Ink' },
      { faceArt: 'gg-forge:face_stone_4x4_floor_A' },
      { faceDir: 90 },
      { topArt: 'gg-forge:grass_A' },
      { contourLines: false },
      { sightOverride: 'hide' },
      { crossingId: 'impassable' },
      { visible: false },
      { visible: true },
      { contours: [[[2, 2], [12, 2], [12, 10], [2, 10]]] },
      { tangents: [[null, { tin: [11, 1], tout: [13, 3] }, null, null]] },
      { transform: { translate: [1, 0], rotate: 0, scale: [1, 1] } },
      // Laying, resizing, re-kitting, sliding and removing stairs.
      { stairs: [{ id: 'st1', ring: 0, from: 1, to: 2 }] },
      { stairs: [{ id: 'st1', ring: 0, from: 1, to: 3 }] },
      { stairs: [{ id: 'st1', ring: 0, from: 1, to: 3, kit: 'stone-earthy' }] },
      { stairs: [{ id: 'st1', ring: 0, from: 2, to: 4, kit: 'stone-earthy' }] },
      { stairs: undefined },
    ];
    for (const patch of patches) {
      vi.clearAllMocks();
      const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');
      const key = plateauLookKey(dungeon().children);
      useStore.getState().updateChild(layerId, 'p1', patch);
      flushLayerDraws();
      expect(plateauLookKey(dungeon().children), JSON.stringify(patch)).not.toBe(key);
      expect(rebuildDungeonLayer, JSON.stringify(patch)).toHaveBeenCalled();
      expect(invalidateAll, JSON.stringify(patch)).toHaveBeenCalled();
      expect(clipper2Engine.union, JSON.stringify(patch)).not.toHaveBeenCalled();
      invalidateAll.mockRestore();
    }
  });

  it('redraws the plateaus when the map’s stored face direction changes or a piece moves in front of one', () => {
    const plateau: PlateauChild = {
      id: 'p1', name: 'Mesa', childType: 'plateau', visible: true,
      contours: [[[2, 2], [10, 2], [10, 10], [2, 10]]], height: 1, edge: 'slope',
    };
    seed({ children: [shape('s1', 0, 0), plateau] });
    unsub = start();
    vi.clearAllMocks();
    // Nothing in the editor writes it any more; a loaded map brings its own.
    useStore.setState((s) => {
      s.mapSettings.faceDirection = 90;
    });
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalled();
    // The face texture is drawn at the plateau's place among the pieces.
    const before = plateauLookKey([shape('s1', 0, 0), plateau]);
    expect(plateauLookKey([plateau, shape('s1', 0, 0)])).not.toBe(before);
  });

  // ── W4 smoothness pass ────────────────────────────────────────────────
  // Each of these pins one of the audited fixes, by the thing that breaks if
  // the optimisation is undone.

  it('unions every shape in one Clipper2 call, not one per shape', () => {
    seed({ children: [shape('s1', 0, 0), shape('s2', 20, 0), shape('s3', 40, 0)] });

    unsub = start();

    // Three overlapping shapes used to be two folded unions; the merged output
    // is the same set of rings either way.
    expect(vi.mocked(clipper2Engine.union).mock.calls).toHaveLength(1);
    expect(vi.mocked(clipper2Engine.union).mock.calls[0][0]).toHaveLength(3);
    expect(dungeon().mergedFloor).toHaveLength(3);
  });

  it('a texture-only edit re-renders without re-unioning, re-detecting or re-lighting', () => {
    const layerId = seed({
      children: [shape('s1', 0, 0), shape('s2', 20, 0), light('l1', 10, 10)],
    });

    unsub = start();
    const floorBefore = dungeon().mergedFloor;
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    useStore.setState((s) => {
      const l = s.layers.find((la) => la.id === layerId);
      if (!l || l.type !== 'dungeon') return;
      (l.children[0] as ShapeChild).textureTint = '#884422';
    });
    flushLayerDraws();

    // The floor still has to redraw — the tint is what changed.
    expect(rebuildDungeonLayer).toHaveBeenCalled();
    // Nothing under it moved, so none of the expensive passes may run.
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(invalidateAll).not.toHaveBeenCalled();
    expect(dungeon().mergedFloor).toBe(floorBefore);
  });

  it('a per-shape floor colour re-bakes the floor, and clearing it re-bakes again', () => {
    const layerId = seed({ children: [shape('s1', 0, 0), shape('s2', 20, 0)] });
    unsub = start();
    vi.clearAllMocks();

    const setOverrides = (overrides: ShapeChild['styleOverrides']) => {
      useStore.getState().updateChild(layerId, 's1', { styleOverrides: overrides });
      flushLayerDraws();
    };

    setOverrides({ floorColor: '#ff0000' });
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    // Paint only: the union and the rooms stay put.
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();

    setOverrides({ floorColor: '#00ff00' });
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(2);

    setOverrides(undefined);
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(3);
  });

  // Opacity was missing from the shape keys: the slider wrote the store and the
  // floor kept its old bake, so nothing on screen moved.
  it('a floor opacity edit re-bakes the floor without re-unioning or re-lighting', () => {
    const layerId = seed({ children: [shape('s1', 0, 0), shape('s2', 20, 0)] });
    unsub = start();
    vi.clearAllMocks();
    const invalidateAll = vi.spyOn(lightManager, 'invalidateAll');

    useStore.getState().updateChild(layerId, 's1', { opacity: 0.5 });
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    expect(clipper2Engine.union).not.toHaveBeenCalled();
    expect(scheduleRoomSync).not.toHaveBeenCalled();
    expect(invalidateAll).not.toHaveBeenCalled();

    useStore.getState().updateChild(layerId, 's1', { opacity: 0 });
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(2);

    // Back to full, which the card stores as nothing.
    useStore.getState().updateChild(layerId, 's1', { opacity: undefined });
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(3);
  });

  // Fades were missing from the shape keys: an erase below full strength cuts nothing, so it
  // stored its fade on the piece and the floor kept its old bake, with nothing faded on screen.
  it('a fade added or cleared on its own re-bakes the floor without re-unioning', () => {
    const layerId = seed({ children: [shape('s1', 0, 0), shape('s2', 20, 0)] });
    unsub = start();
    vi.clearAllMocks();

    const fade = { rings: [[[1, 1], [4, 1], [4, 4], [1, 4]] as [number, number][]], feather: 1, depth: 0.5 };
    useStore.getState().updateChild(layerId, 's1', { fades: [fade] } as Partial<ShapeChild>);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    expect(clipper2Engine.union).not.toHaveBeenCalled();

    useStore.getState().updateChild(layerId, 's1', { fades: undefined } as Partial<ShapeChild>);
    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(2);
  });

  // The clone baked its floor at 0%, and setting it back to 100% re-baked nothing,
  // so the copied floor stayed empty for good.
  it('a cloned level at 0% floor opacity re-bakes when the copy is set back to full', () => {
    const layerId = seed({ children: [{ ...shape('s1', 0, 0), opacity: 0 }] });
    unsub = start();
    const levelId = dungeon().levelId!;
    new CloneLevelCommand(levelId).execute();
    flushLayerDraws();
    const copy = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon' && l.id !== layerId)!;
    vi.clearAllMocks();

    useStore.getState().updateChild(copy.id, copy.children[0].id, { opacity: undefined });
    flushLayerDraws();
    expect(vi.mocked(rebuildDungeonLayer).mock.calls.map(([l]) => l.id)).toEqual([copy.id]);
  });

  it('several writes before the frame draw once, and a rebuild beats a redraw', () => {
    const layerId = seed({
      children: [shape('s1', 0, 0), door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    vi.clearAllMocks();

    // What a drag delivers between two frames.
    patchDoor(layerId, 'd1', { state: 'open' });
    patchDoor(layerId, 'd1', { position: [60, 0] });
    patchDoor(layerId, 'd1', { position: [70, 0] });
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();

    flushLayerDraws();
    expect(rebuildDungeonLayer).toHaveBeenCalledTimes(1);
    // rebuildDungeonLayer draws the doors too, so the queued redraw is dropped.
    expect(redrawDoors).not.toHaveBeenCalled();
    // The last write is the one drawn.
    const drawn = vi.mocked(rebuildDungeonLayer).mock.calls[0][0] as DungeonLayer;
    const drawnDoor = drawn.children.find((c) => c.id === 'd1') as DoorChild;
    expect(drawnDoor.position).toEqual([70, 0]);
  });

  it('a deleted layer stops holding a geometry key', () => {
    const layerId = seed({ children: [shape('s1', 500, 500), shape('s2', 560, 500)] });

    unsub = start();
    const snapshot = structuredClone(dungeon());

    useStore.setState((s) => {
      s.layers = s.layers.filter((l) => l.id !== layerId);
    });
    vi.clearAllMocks();

    // Same id, same shapes. A key left behind by the delete would read as
    // "unchanged" and skip the union, so the layer would come back floorless.
    useStore.setState((s) => {
      s.layers.push(snapshot);
    });

    expect(clipper2Engine.union).toHaveBeenCalled();
  });

  /**
   * The session client folds a reveal into its map and hands the whole document back
   * through `loadFromFile`, which replaces `state.layers` outright — and a player's copy
   * ships `mergedFloor: null`, because one union across a layer cannot be cut per room.
   * `reveal-secret` carries a door child and no floor geometry at all, so the floor key is
   * byte-identical to the pass before and used to answer "nothing to do" while the store
   * sat on a null union: the player's floors and walls vanished mid-session, and the doors
   * glued to floor-ring walls drew adrift of the rooms with them.
   */
  it('rebuilds the union when a document arrives with the floor stripped out', () => {
    const shapes = [shape('s1', 500, 500), shape('s2', 560, 500)];
    const layerId = seed({
      children: [...shapes, door('d1', 'w1', 50, 0)],
      standaloneWalls: [wall('w1', 0, 0, 100, 0)],
    });

    unsub = start();
    expect(dungeon().mergedFloor).not.toBeNull();
    vi.clearAllMocks();

    // The reveal: the same floor shapes, one more door, and no union — exactly the shape
    // of the document the server sends and `loadFromFile` writes.
    seed({
      mergedFloor: null,
      children: [...shapes, door('d1', 'w1', 50, 0), door('d2', 'w1', 70, 0)],
    });
    flushLayerDraws();

    expect(clipper2Engine.union, 'the floor is recomputed rather than left empty').toHaveBeenCalled();
    expect(dungeon().mergedFloor, 'so the layer has rings to draw and resolve walls from').not.toBeNull();
    expect(layerId).toBe(dungeon().id);
  });
});

describe('subscribeToStore — lights respect layer visibility', () => {
  let unsub: () => void;
  let lightManager: LightManager;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
    lightManager = new LightManager();
  });

  afterEach(() => {
    unsub?.();
    flushLayerDraws();
  });

  function start(): () => void {
    const stop = subscribeToStore(engine, sceneGraph, lightManager);
    flushLayerDraws();
    return stop;
  }

  it('excludes lights on a hidden dungeon layer, and re-includes them once shown', () => {
    const layerId = seed({ children: [light('l1', 10, 10)] });

    unsub = start();
    expect(lightManager.getLights().map((l) => l.id)).toEqual(['l1']);

    useStore.getState().updateLayer(layerId, { visible: false });
    expect(lightManager.getLights()).toHaveLength(0);

    useStore.getState().updateLayer(layerId, { visible: true });
    expect(lightManager.getLights().map((l) => l.id)).toEqual(['l1']);
  });

  // F1 (HIGH-1/2): solo is a render-only override — it never writes
  // `layer.visible` — so the light sync has to key off effective visibility
  // (isLayerEffectivelyVisible), or soloing one layer would leave every
  // other layer's lights (and their glow) lit.
  it('excludes lights of non-soloed layers while soloed, without touching layer.visible', () => {
    const layerId = seed({ children: [light('l1', 10, 10)] });
    const otherLayer = { ...dungeon(), id: 'other', name: 'Other', children: [light('l2', 20, 20)] };
    useStore.setState((s) => {
      s.layers.push(otherLayer);
    });

    unsub = start();
    expect(lightManager.getLights().map((l) => l.id).sort()).toEqual(['l1', 'l2']);

    useStore.getState().toggleSoloLayer(otherLayer.id);
    expect(useStore.getState().layers.find((l) => l.id === layerId)?.visible).toBe(true);
    expect(lightManager.getLights().map((l) => l.id)).toEqual(['l2']);

    useStore.getState().toggleSoloLayer(otherLayer.id); // un-solo
    expect(lightManager.getLights().map((l) => l.id).sort()).toEqual(['l1', 'l2']);
  });
});

describe('subscribeToStore — grid visibility is a container flip, not a rebuild', () => {
  let unsub: () => void;
  let lightManager: LightManager;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
    lightManager = new LightManager();
  });

  afterEach(() => {
    unsub?.();
    flushLayerDraws();
  });

  function start(): () => void {
    const stop = subscribeToStore(engine, sceneGraph, lightManager);
    flushLayerDraws();
    return stop;
  }

  it('toggling the global grid flag flips the sublayer flag without a floor rebuild', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });
    useStore.getState().setSublayerVisibility(layerId, 'grid', true);
    useStore.getState().setGridVisible(true);

    unsub = start();
    const entry = getLayerEntry(layerId)!;
    expect(entry.sublayers!.grid.visible).toBe(true);
    vi.clearAllMocks();

    useStore.getState().setGridVisible(false);
    expect(entry.sublayers!.grid.visible).toBe(false);

    useStore.getState().setGridVisible(true);
    expect(entry.sublayers!.grid.visible).toBe(true);

    // No geometry re-layout — the toggle is a flag flip, nothing else.
    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
  });

  it('effective visibility is global AND per-layer', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });
    unsub = start();
    const entry = getLayerEntry(layerId)!;

    useStore.getState().setGridVisible(true);
    useStore.getState().setSublayerVisibility(layerId, 'grid', false);
    expect(entry.sublayers!.grid.visible).toBe(false);

    useStore.getState().setSublayerVisibility(layerId, 'grid', true);
    expect(entry.sublayers!.grid.visible).toBe(true);

    useStore.getState().setGridVisible(false);
    expect(entry.sublayers!.grid.visible).toBe(false);
  });
});

describe('subscribeToStore — terrain appearance mirrors mapSettings.terrain', () => {
  let unsub: () => void;
  let lightManager: LightManager;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
    lightManager = new LightManager();
  });

  afterEach(() => {
    unsub?.();
    flushLayerDraws();
  });

  function start(): () => void {
    const stop = subscribeToStore(engine, sceneGraph, lightManager);
    flushLayerDraws();
    return stop;
  }

  it('defaults to visible=true, opacity=1 when mapSettings.terrain is absent', () => {
    expect(useStore.getState().mapSettings.terrain).toBeUndefined();
    unsub = start();
    expect(sceneGraph.terrainRenderer.setAppearance).toHaveBeenCalledWith(true, 1);
  });

  it('hiding terrain flips the renderer invisible immediately, showing it again restores it', () => {
    unsub = start();
    (sceneGraph.terrainRenderer.setAppearance as import('vitest').Mock).mockClear();

    useStore.getState().setTerrainData({ visible: false });
    expect(sceneGraph.terrainRenderer.setAppearance).toHaveBeenLastCalledWith(false, 1);

    useStore.getState().setTerrainData({ visible: true });
    expect(sceneGraph.terrainRenderer.setAppearance).toHaveBeenLastCalledWith(true, 1);
  });

  it('opacity changes are mirrored to the renderer', () => {
    unsub = start();
    useStore.getState().setTerrainData({ opacity: 0.4 });
    expect(sceneGraph.terrainRenderer.setAppearance).toHaveBeenLastCalledWith(true, 0.4);
  });
});

// F2 (MEDIUM-3): background pixels render via bgFill/bgTilingSprite under
// sceneGraph.backgroundLayer, not the background layer's own entry
// container — the layer-visibility/opacity subscriptions used to only touch
// the (unused, for background) entry, so the panel's toggle and slider did
// nothing.
describe('subscribeToStore — background layer visibility/opacity reach sceneGraph.backgroundLayer', () => {
  let unsub: () => void;
  let lightManager: LightManager;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
    lightManager = new LightManager();
  });

  afterEach(() => {
    unsub?.();
    flushLayerDraws();
  });

  function start(): () => void {
    const stop = subscribeToStore(engine, sceneGraph, lightManager);
    flushLayerDraws();
    return stop;
  }

  function bgLayerId(): string {
    return useStore.getState().layers.find((l) => l.type === 'background')!.id;
  }

  it('hiding/showing the background layer flips sceneGraph.backgroundLayer.visible', () => {
    unsub = start();
    expect(sceneGraph.backgroundLayer.visible).toBe(true);

    useStore.getState().updateLayer(bgLayerId(), { visible: false });
    expect(sceneGraph.backgroundLayer.visible).toBe(false);

    useStore.getState().updateLayer(bgLayerId(), { visible: true });
    expect(sceneGraph.backgroundLayer.visible).toBe(true);
  });

  it('the background opacity slider reaches sceneGraph.backgroundLayer.alpha', () => {
    unsub = start();
    useStore.getState().updateLayer(bgLayerId(), { opacity: 0.42 });
    expect(sceneGraph.backgroundLayer.alpha).toBe(0.42);
  });
});

describe('subscribeToStore — the labels show row', () => {
  let unsub: () => void;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
  });

  afterEach(() => {
    unsub?.();
    flushLayerDraws();
  });

  it('hides and shows the labels sublayer with sublayerVisibility.labels', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });
    unsub = subscribeToStore(engine, sceneGraph, new LightManager());
    flushLayerDraws();
    const entry = getLayerEntry(layerId)!;
    useStore.getState().setSublayerVisibility(layerId, 'labels', false);
    expect(entry.sublayers!.labels.visible).toBe(false);
    useStore.getState().setSublayerVisibility(layerId, 'labels', true);
    expect(entry.sublayers!.labels.visible).toBe(true);
  });

  it('shows labels on a layer saved before the row existed', () => {
    const layerId = seed({ sublayerVisibility: { floor: true, grid: true, walls: true } });
    getLayerEntry(layerId)!.sublayers!.labels.visible = false;
    unsub = subscribeToStore(engine, sceneGraph, new LightManager());
    flushLayerDraws();
    expect(getLayerEntry(layerId)!.sublayers!.labels.visible).toBe(true);
  });
});

describe('subscribeToStore — a moving light queues no layer draw', () => {
  let unsub: () => void;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    flushLayerDraws();
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  });

  afterEach(() => {
    unsub?.();
    flushLayerDraws();
    vi.useRealTimers();
  });

  it('leaves the draw epoch alone for a light added, moved and removed, and moves it for a wall', () => {
    const layerId = seed({ children: [shape('s1', 0, 0)] });
    // The scene holds exactly the store's layers, as it does once booted: the shared stand-in
    // entry under '*' would read as a layer to take down on every change.
    const entries = vi.mocked(getLayerEntries).getMockImplementation()!;
    vi.mocked(getLayerEntries).mockImplementation(
      () => new Map(useStore.getState().layers.map((l) => [l.id, getLayerEntry(l.id)!])) as ReturnType<typeof getLayerEntries>,
    );
    onTestFinished(() => {
      vi.mocked(getLayerEntries).mockImplementation(entries);
    });
    unsub = subscribeToStore(engine, sceneGraph, new LightManager());
    flushLayerDraws();
    vi.clearAllMocks();
    const epoch = layerDrawEpoch();

    const move = (fn: (children: DungeonLayer['children']) => DungeonLayer['children']) =>
      useStore.setState((s) => {
        const l = s.layers.find((la) => la.id === layerId);
        if (l && l.type === 'dungeon') l.children = fn(l.children);
      });
    move((c) => [...c, light('torch', 10, 10)]);
    vi.advanceTimersByTime(100);
    move((c) => c.map((x) => (x.id === 'torch' ? light('torch', 20, 10) : x)));
    vi.advanceTimersByTime(100);
    move((c) => c.filter((x) => x.id !== 'torch'));
    vi.advanceTimersByTime(100);

    expect(rebuildDungeonLayer).not.toHaveBeenCalled();
    expect(redrawDoors).not.toHaveBeenCalled();
    expect(redrawRoomFills).not.toHaveBeenCalled();
    expect(layerDrawEpoch()).toBe(epoch);

    seed({ standaloneWalls: [wall('w1', 0, 0, 100, 0)] });
    vi.advanceTimersByTime(100);
    expect(layerDrawEpoch()).toBeGreaterThan(epoch);
  });
});
