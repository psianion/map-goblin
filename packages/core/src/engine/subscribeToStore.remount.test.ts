// A second engine on the same page: the table's lobby takes the map view down and Start sets
// a new engine up over the map still in the store. The scene graph here is the real one, so
// the layer registry it keeps is the one the next engine reads.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'pixi.js';

vi.mock('../geometry/Clipper2Engine', () => ({
  clipper2Engine: {
    union: vi.fn((a: [number, number][][], b: [number, number][][]) => [...a, ...b]),
    difference: vi.fn((a: [number, number][][]) => a),
  },
}));
vi.mock('./floorWallRenderer', () => ({
  rebuildDungeonLayer: vi.fn(),
  redrawDoors: vi.fn(),
  redrawRoomFills: vi.fn(),
  preloadLayerTextures: vi.fn(() => Promise.resolve(false)),
}));
vi.mock('./wallNodeRenderer', () => ({ preloadWallTextures: vi.fn(() => Promise.resolve(false)) }));
vi.mock('./renderCache', () => ({ markDirty: vi.fn() }));
vi.mock('../store/roomRefresh', () => ({ scheduleRoomSync: vi.fn() }));
vi.mock('../shared/notify', () => ({
  notify: { subtle: vi.fn(), info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import { subscribeToStore, flushLayerDraws } from './subscribeToStore';
import { getLayerEntry } from './sceneGraph';
import { rebuildDungeonLayer } from './floorWallRenderer';
import { LightManager } from './lighting';
import { useStore } from '../store/store';
import type { RenderEngine } from './RenderEngine';
import type { SceneGraph } from './sceneGraph';

const engine = {} as RenderEngine;
const sceneGraphOf = (): SceneGraph =>
  ({
    layerContainer: new Container(),
    gridRenderer: { markDirty: vi.fn() },
    backgroundLayer: { addChild: vi.fn(), removeChild: vi.fn() },
    terrainRenderer: { setAppearance: vi.fn() },
  }) as unknown as SceneGraph;

describe('subscribeToStore — a second engine on the same page', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    vi.clearAllMocks();
  });

  it('builds its layers into the new engine, with the map still loaded', () => {
    const id = useStore.getState().layers.find((l) => l.type === 'dungeon')!.id;

    const first = sceneGraphOf();
    const stop = subscribeToStore(engine, first, new LightManager());
    flushLayerDraws();
    expect(getLayerEntry(id)?.container.parent).toBe(first.layerContainer);

    // Teardown: the subscriptions go, then the engine destroys its stage and everything on it.
    stop();
    first.layerContainer.destroy({ children: true });

    const second = sceneGraphOf();
    const stopSecond = subscribeToStore(engine, second, new LightManager());
    flushLayerDraws();
    const entry = getLayerEntry(id);
    expect(entry?.container.destroyed).toBe(false);
    expect(entry?.container.parent).toBe(second.layerContainer);
    // And the layer's floors and walls are drawn into that live entry.
    expect(vi.mocked(rebuildDungeonLayer).mock.calls.at(-1)?.[1]).toBe(entry);
    stopSecond();
  });
});
