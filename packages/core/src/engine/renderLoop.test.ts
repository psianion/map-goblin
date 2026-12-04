import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Container } from 'pixi.js';
import { drawsSame, setupRenderLoop } from './renderLoop';
import { useStore } from '../store/store';
import { LightManager } from './lighting';
import type { RenderEngine } from './RenderEngine';
import type { SceneGraph } from './sceneGraph';
import type { DungeonLayer } from '../store/types';
import type { AssetChild, LightChild, WallSegment } from '../shared/types';

function light(id: string, x: number, y: number, extra: Partial<LightChild> = {}): LightChild {
  return {
    id,
    name: id,
    childType: 'light',
    visible: true,
    color: '#ffffff',
    radius: 200,
    featherRadius: 0,
    intensity: 1,
    falloff: 'linear',
    position: { x, y },
    ...extra,
  };
}

function prop(id: string): AssetChild {
  return {
    id,
    name: id,
    childType: 'asset',
    visible: true,
    assetId: 'lantern',
    position: { x: 0, y: 0 },
    width: 1,
    height: 1,
    scale: 1,
    rotation: 0,
    flipX: false,
    flipY: false,
    tint: '#ffffff',
  } as AssetChild;
}

function wall(id: string): WallSegment {
  return { id, points: [[0, 0], [5, 0]], wallType: 'normal', direction: 'both', color: '#000000', width: 2, roughness: 0 };
}

/** Change the first dungeon layer in place, through Immer, as every command does. */
function edit(fn: (layer: DungeonLayer) => void): void {
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.type === 'dungeon');
    if (l && l.type === 'dungeon') fn(l);
  });
}

/** The loop over a stood-in engine and scene: what it hands the lighting is what is checked. */
function loop() {
  const world = new Container();
  let tick: () => void = () => {};
  const engine = {
    stage: () => world,
    viewport: () => ({ width: 800, height: 600, dpr: 1 }),
    screenToWorld: (x: number, y: number) => ({ x, y }),
    worldToScreen: (x: number, y: number) => ({ x, y }),
    addTickerCallback: (fn: () => void) => {
      tick = fn;
    },
  } as unknown as RenderEngine;
  const setContent = vi.fn();
  const sceneGraph = {
    backgroundLayer: new Container(),
    layerContainer: new Container(),
    overheadContainer: new Container(),
    mapGround: null,
    mapBoundaryRenderer: null,
    terrainRenderer: { container: new Container(), update: vi.fn(), revision: () => 0 },
    gridRenderer: { update: vi.fn(), setDotColor: vi.fn() },
    toolManager: { updatePreview: vi.fn(), updateGizmo: vi.fn() },
    lightingRenderer: {
      setContent,
      setSky: vi.fn(),
      setFrame: vi.fn(),
      setLiveComposite: vi.fn(),
      setClip: vi.fn(),
      invalidate: vi.fn(),
      updateAndRender: vi.fn(),
    },
  } as unknown as SceneGraph;
  const lightManager = new LightManager();
  const setRegions = vi.spyOn(lightManager, 'setRegions');
  const rebuild = vi.spyOn(lightManager, 'rebuildIfDirty');
  setupRenderLoop(engine, sceneGraph, lightManager);
  const revision = (setContent.mock.calls[0]![0] as { revision: () => string }).revision;
  return { tick: () => tick(), revision, setRegions, rebuild };
}

describe('renderLoop — a moving light is not a change to the drawn map', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  it('adds, moves, changes and removes a light without a new content revision or regions', () => {
    const t = loop();
    t.tick();
    const before = t.revision();
    const regions = t.setRegions.mock.calls.length;

    edit((l) => l.children.push(light('torch', 2, 2)));
    t.tick();
    edit((l) => {
      const c = l.children.find((c) => c.id === 'torch') as LightChild;
      c.position = { x: 3, y: 2 };
    });
    t.tick();
    edit((l) => {
      (l.children.find((c) => c.id === 'torch') as LightChild).radius = 300;
    });
    t.tick();
    // The table's carried-light sync cuts and re-places a torch: a new children array.
    edit((l) => {
      const torch = l.children.find((c) => c.id === 'torch') as LightChild;
      l.children = [...l.children.filter((c) => c.id !== 'torch'), { ...torch, position: { x: 4, y: 2 } }];
    });
    t.tick();
    edit((l) => {
      l.children = l.children.filter((c) => c.id !== 'torch');
    });
    t.tick();

    expect(t.revision()).toBe(before);
    expect(t.setRegions.mock.calls.length).toBe(regions);
    // The lights themselves still saw every one of those layers.
    const seen = t.rebuild.mock.calls.map((c) => c[0]);
    expect(seen.some((layers) => layers.some((l) => l.children.some((c) => c.id === 'torch' && (c as LightChild).radius === 300)))).toBe(true);
    expect(seen.at(-1)!.some((l) => l.children.some((c) => c.id === 'torch'))).toBe(false);
  });

  it('a wall or a prop change still bumps the content revision', () => {
    const t = loop();
    t.tick();
    const before = t.revision();
    edit((l) => {
      l.standaloneWalls.push(wall('w1'));
    });
    t.tick();
    const afterWall = t.revision();
    expect(afterWall).not.toBe(before);

    edit((l) => l.children.push(prop('p1')));
    t.tick();
    const afterProp = t.revision();
    expect(afterProp).not.toBe(afterWall);

    edit((l) => {
      (l.children.find((c) => c.id === 'p1') as AssetChild).position = { x: 4, y: 4 };
    });
    t.tick();
    expect(t.revision()).not.toBe(afterProp);
  });
});

describe('drawsSame', () => {
  const walls: WallSegment[] = [];
  const layer = (children: DungeonLayer['children'], extra: Partial<DungeonLayer> = {}) =>
    ({ id: 'L', type: 'dungeon', visible: true, children, standaloneWalls: walls, ...extra }) as unknown as DungeonLayer;

  it('reads a light moved, added or reordered as the same picture', () => {
    const p = prop('p1');
    const a = [layer([p, light('a', 0, 0)])];
    expect(drawsSame(a, [layer([p, light('a', 1, 0)])])).toBe(true);
    expect(drawsSame(a, [layer([light('b', 0, 0), p])])).toBe(true);
    expect(drawsSame(a, [layer([p])])).toBe(true);
  });

  it('reads any other child, or a layer field, changed as a new picture', () => {
    const p = prop('p1');
    const a = [layer([p, light('a', 0, 0)])];
    expect(drawsSame(a, [layer([{ ...p }, light('a', 0, 0)])])).toBe(false);
    expect(drawsSame(a, [layer([p, prop('p2'), light('a', 0, 0)])])).toBe(false);
    expect(drawsSame(a, [layer([p, light('a', 0, 0)], { visible: false })])).toBe(false);
    expect(drawsSame(a, [layer([p]), layer([])])).toBe(false);
  });

  it('counts a light on a prop being switched, since it picks the prop’s picture', () => {
    const p = prop('p1');
    const on = light('a', 0, 0, { attachedTo: 'p1' });
    const a = [layer([p, on])];
    expect(drawsSame(a, [layer([p, { ...on, radius: 50 }])])).toBe(true);
    expect(drawsSame(a, [layer([p, { ...on, visible: false }])])).toBe(false);
    expect(drawsSame(a, [layer([p, { ...on, embers: true }])])).toBe(false);
  });
});
