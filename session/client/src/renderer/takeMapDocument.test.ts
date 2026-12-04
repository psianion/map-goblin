// A reveal is folded into the open map, not reloaded: only the layers it changed are new to the
// core store, and the store ends exactly where a full load of the merged document puts it.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { useStore } from '@dnd/core/src/store/store';
import { createDungeonLayer } from '@dnd/core/src/store/factories';
import type { MapDelta } from '@dnd/core/src/shared/protocol';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { mergeMapDelta } from '../session/loadSceneMap';
import { useSessionStore } from '../session/store';
import { takeMapDocument } from './takeMapDocument';

const SCENE = { sceneId: 'scene-1', mapId: 'map-1' };
const PNGS: [null, null, null] = [null, null, null];

const floor = (id: string, x: number) => ({
  id,
  name: 'f',
  childType: 'shape' as const,
  visible: true,
  shapeType: 'rectangle' as const,
  contours: [
    [
      [x, 0],
      [x + 2, 0],
      [x + 2, 2],
      [x, 2],
    ],
  ] as [number, number][][],
  textureScale: 1,
  textureOffsetX: 0,
  textureOffsetY: 0,
  textureFillRotation: 0,
  textureTint: '#ffffff',
});

/** A map with two dungeon layers, each holding one floor, as the server sends it. */
function sentMap(): SerializedMapData {
  const store = useStore.getState();
  store.resetToDefault();
  store.addLayer(createDungeonLayer('Layer 2'));
  for (const [i, layer] of useStore.getState().layers.filter((l) => l.type === 'dungeon').entries()) {
    useStore.getState().addChild(layer.id, floor(`floor-${i}`, i * 4));
  }
  return structuredClone(useStore.getState().getSerializableState());
}

/** A reveal of one more floor on the first dungeon layer, folded in as the store folds it. */
function revealed(doc: SerializedMapData): SerializedMapData {
  const target = doc.layers.find((l) => l.type === 'dungeon')!;
  const delta = {
    sceneId: SCENE.sceneId,
    layers: [{ id: target.id, rooms: [], children: [floor('floor-new', 20)], standaloneWalls: [] }],
  } as unknown as MapDelta;
  return mergeMapDelta(doc, delta, 'player', SCENE.sceneId)!;
}

/** Everything `loadFromFile` installs that a reveal could reach. */
const installed = () => {
  const s = useStore.getState();
  return {
    layers: s.layers,
    levels: s.levels,
    mapSettings: s.mapSettings,
    prep: s.prep,
    grid: { visible: s.grid.visible, snapDivision: s.grid.snapDivision },
    images: s.assets.customImages,
  };
};

/** Counts `loadFromFile` calls while still loading. */
function spyLoads(): { count: () => number; restore: () => void } {
  const real = useStore.getState().loadFromFile;
  let calls = 0;
  useStore.setState({
    loadFromFile: (...args: Parameters<typeof real>) => {
      calls += 1;
      real(...args);
    },
  } as never);
  return { count: () => calls, restore: () => useStore.setState({ loadFromFile: real } as never) };
}

let spy: ReturnType<typeof spyLoads> | null = null;
afterEach(() => {
  spy?.restore();
  spy = null;
  vi.restoreAllMocks();
});

describe('takeMapDocument', () => {
  it('folds a reveal into the open map without reloading it, keeping every untouched layer', () => {
    const doc = sentMap();
    spy = spyLoads();
    const held = takeMapDocument(null, doc, SCENE, PNGS);
    expect(spy.count()).toBe(1);
    const before = useStore.getState().layers;

    const merged = revealed(doc);
    takeMapDocument(held, merged, SCENE, PNGS);
    expect(spy.count()).toBe(1);
    const touched = merged.layers.findIndex((l, i) => l !== doc.layers[i]);
    expect(touched).toBeGreaterThan(-1);
    useStore.getState().layers.forEach((layer, i) => {
      if (i === touched) expect(layer).not.toBe(before[i]);
      else expect(layer).toBe(before[i]);
    });
    // The fog hears the engine holds the new document, which no rev bump says on this path.
    expect(useSessionStore.getState().docShown).toBe(merged);

    const incremental = structuredClone(installed());
    useStore.getState().loadFromFile(structuredClone(merged));
    expect(incremental).toEqual(structuredClone(installed()));
  });

  it('loads whole for another scene or another publish of it', () => {
    const doc = sentMap();
    spy = spyLoads();
    const held = takeMapDocument(null, doc, SCENE, PNGS);
    takeMapDocument(held, revealed(doc), { ...SCENE, mapId: 'map-2' }, PNGS);
    expect(spy.count()).toBe(2);
    takeMapDocument(held, revealed(doc), { ...SCENE, sceneId: 'scene-2' }, PNGS);
    expect(spy.count()).toBe(3);
  });

  it('throws on a malformed reveal, for the caller to turn into a message', () => {
    const doc = sentMap();
    const held = takeMapDocument(null, doc, SCENE, PNGS);
    const broken = { ...doc, layers: doc.layers.map((l, i) => (i === 1 ? ({ ...l, children: null } as never) : l)) };
    expect(() => takeMapDocument(held, broken, SCENE, PNGS)).toThrow();
  });
});
