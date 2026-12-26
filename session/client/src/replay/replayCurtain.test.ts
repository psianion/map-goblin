// The replay plays scene changes through the scene-change clouds the way a live player seat
// does. The real player loads a record and plays it (or jumps in it) into the session store, and
// the real GameRenderer — the replay page's own, engine stood in for since jsdom has no WebGL —
// swaps the map on what it writes: the clouds close, hold and part on it.
import { createElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { Container } from 'pixi.js';
import { useStore } from '@dnd/core/src/store/store';
import { saveDmToken } from '../session/dmTokens';
import { useSessionStore } from '../session/store';
import { curtainState } from '../renderer/curtain/controller';
import { CLOSE_MS } from '../renderer/curtain/machine';
import { GameRenderer } from '../renderer/GameRenderer';
import { beatAt } from './beatFixtures';
import { usePlayer } from './player';
import { PACE } from './storyTime';
import type { RecordRow } from './timeline';

// The engine and everything that needs a GPU or IndexedDB: stood in for, so what runs is the
// page's own logic — the swap, the framing report, the clouds.
vi.mock('@dnd/core/src/engine/PixiRenderEngine', () => ({
  PixiRenderEngine: class {
    private readonly root = new Container();
    async init() {}
    destroy() {}
    startRenderLoop() {}
    onResize() {
      return () => {};
    }
    resize() {}
    stage() {
      return this.root;
    }
    viewport() {
      return { width: 800, height: 600 };
    }
    setMaxResolution() {}
    drawnFrames() {
      return -1;
    }
    ticker() {
      return { add() {}, remove() {} };
    }
  },
}));
vi.mock('clipper2-wasm/dist/es/clipper2z.js', () => ({ default: async () => ({}) }));
vi.mock('@dnd/core/src/geometry/Clipper2Engine', () => ({ setClipperModule: () => {} }));
vi.mock('@dnd/core/src/engine/sceneGraph', () => ({
  buildSceneGraph: () => ({
    lightingRenderer: { setIconsVisible: () => {}, destroy: () => {} },
    toolManager: { destroy: () => {} },
    fogTransition: { resize: () => {}, destroy: () => {} },
    terrainRenderer: { destroy: () => {} },
  }),
}));
vi.mock('@dnd/core/src/engine/renderLoop', () => ({ setupRenderLoop: () => {} }));
vi.mock('@dnd/core/src/engine/subscribeToStore', () => ({ subscribeToStore: () => () => {} }));
vi.mock('@dnd/core/src/engine/subscribeToAssets', () => ({ subscribeToAssets: () => () => {}, setOnlyDrawnAssets: () => {} }));
vi.mock('@dnd/core/src/engine/subscribeToTextLabels', () => ({ subscribeToTextLabels: () => () => {} }));
vi.mock('@dnd/core/src/store/boundLabels', () => ({ installBoundLabelSync: () => () => {} }));
vi.mock('@dnd/core/src/engine/camera', () => ({ listenDprChanges: () => () => {} }));
vi.mock('@dnd/core/src/engine/lighting', () => ({ LightManager: class {} }));
vi.mock('../renderer/cameraInput', () => ({
  attachCameraInput: () => () => {},
  fitMap: () => true,
  followClearArea: () => () => {},
}));
vi.mock('../modules/fog/FogRenderer', () => ({ mountPlayerFogWhenReady: () => () => {} }));
vi.mock('../modules/doors/doorLighting', () => ({ syncDoorsToLighting: () => () => {} }));
vi.mock('../modules/triggers/lightSync', () => ({ syncLightsToScene: () => () => {} }));
vi.mock('../modules/world/worldSync', () => ({ syncWorldToScene: () => () => {} }));
vi.mock('../renderer/desk', () => ({ installTableDesk: () => () => {} }));
vi.mock('../renderer/thumbnail', () => ({ watchSceneThumbnails: () => () => {} }));
vi.mock('@dnd/core/src/assets/textureLoader', () => ({
  restoreCustomImages: vi.fn(async () => {}),
  registerImageBlob: vi.fn(async () => {}),
}));
vi.mock('@dnd/core/src/engine/floorWallRenderer', () => ({ preloadLayerTextures: vi.fn(async () => false) }));
vi.mock('../renderer/assetLoading', async (original) => ({
  ...(await original()),
  startAssetBoot: async () => {},
  ensureSceneAssets: vi.fn(async () => {}),
}));
// The clouds' own canvas, and the art wait (its own concern, `sceneReady.ts`).
/** What the clouds were asked to draw, in order: each look pair set and each frame drawn. */
const drawn: ({ at: number; looks: [number[], number[]] } | { at: number; cover: number; mix: number })[] = [];
vi.mock('../renderer/curtain/gl', () => ({
  createCurtainGL: () => ({
    setLooks: (from: { base: number[] }, to: { base: number[] }) => drawn.push({ at: performance.now(), looks: [from.base, to.base] }),
    draw: (f: { cover: number; mix: number }) => drawn.push({ at: performance.now(), cover: f.cover, mix: f.mix }),
    release: () => {},
    destroy: () => {},
  }),
}));
vi.mock('../renderer/curtain/sceneReady', () => ({ waitSceneDrawn: async () => {} }));

const DAY = 24 * 60 * 60 * 1000;

const ROOMS_LOOK = {
  wind: 3.5,
  base: '#000000',
  glow: 0,
  fade: 2.5,
  layers: [
    { type: 'billow', tint: '#aab2ba', strength: 0, scale: 1.05, speed: 0.009, angle: 20 },
    { type: 'billow', tint: '#d5dade', strength: 0, scale: 2.1, speed: 0.017, angle: 160 },
    { type: 'billow', tint: '#f2f4f6', strength: 0, scale: 3.8, speed: 0.028, angle: 335 },
  ],
};
const token = `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp: Date.now() + 30 * DAY })).replace(/=+$/, '')}.sig`;

/** Rooms, then Warren lighting once the evening's opening has held. */
const SWITCH = PACE.chapter + PACE.gap;
const BEATS = [beatAt('sitting', 0, 3), beatAt('scene', 1, 3, { facts: { name: 'Warren lighting' } }), beatAt('roll', 2, 2)];
function rows(): RecordRow[] {
  return [
    {
      seq: 0,
      at: 10_000,
      kind: 'open',
      seat: null,
      sceneId: 's1',
      body: {
        campaignId: 'c1',
        // The live scenes' own looks: Rooms repro carries the DM's override (black, every layer
        // at strength 0), Warren lighting none, so the shipped look.
        modules: {
          tokens: { byScene: {} },
          fog: { byScene: { s1: { on: true, cleared: {}, look: ROOMS_LOOK } } },
        },
        scenes: [
          { id: 's1', name: 'Rooms', mapId: 'm1' },
          { id: 's2', name: 'Warren lighting', mapId: 'm2' },
        ],
        activeSceneId: 's1',
        players: [],
      },
    },
    { seq: 1, at: 12_000, kind: 'scene', seat: 'dm-1', sceneId: 's2', body: { sceneId: 's2', mapId: 'm2' } },
    { seq: 2, at: 14_000, kind: 'write', seat: 'dm-1', sceneId: 's2', body: { module: 'tokens', action: 'x', role: 'dm', changes: { tokens: [{ path: ['byScene', 's2'], after: {} }] } } },
  ];
}

const docs: Record<string, unknown> = { m1: { version: '3.0', layers: [], name: 'Rooms' }, m2: { version: '3.0', layers: [], name: 'Warren' } };

/** The map in hand: what the engine draws. */
const shown = (): string | undefined => (useSessionStore.getState().mapData as { name?: string } | null)?.name;
const clouds = (): HTMLElement => document.querySelector('[data-testid="scene-curtain"]') as HTMLElement;

/** Time passing in small steps, so React runs the page's effects as it would between frames. */
async function wait(ms: number): Promise<void> {
  for (let t = 0; t < ms; t += 100) await act(() => vi.advanceTimersByTimeAsync(Math.min(100, ms - t)));
}

beforeEach(async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  // The engine is stood in for, so its loader is too: the map in hand is what it would draw.
  useStore.setState({ loadFromFile: () => {} } as never);
  localStorage.clear();
  saveDmToken({ campaignId: 'c1', name: 'Keep', server: 'http://localhost:5620' }, token);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const map = /record\/maps\/(m\d)/.exec(url)?.[1];
      if (map) return new Response(JSON.stringify(docs[map]));
      return new Response(JSON.stringify({ session: { id: 'sess', campaignId: 'c1', createdAt: 0, active: false }, rows: rows(), beats: BEATS }));
    }),
  );
  await usePlayer.getState().load('sess');
  expect(usePlayer.getState().status).toBe('ready');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });

  // The replay page mounts the table: the clouds come up shut, Rooms is drawn, they part.
  render(createElement(GameRenderer));
  expect(curtainState().phase).toBe('shut');
  await wait(6000);
  expect(shown()).toBe('Rooms');
  expect(curtainState().phase).toBe('idle');
  expect(clouds().style.display).toBe('none');
});

afterEach(() => {
  cleanup();
  usePlayer.getState().unload();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('scene changes in a replay go through the clouds', () => {
  it.each(['seek', 'play'])(
    '%s across the switch: closes in the Rooms look (black), blends to the Warren look (white) under full cover, then parts',
    async (how) => {
      // The look the clouds stand in when the switch comes: Rooms', taken up when it was drawn.
      const before = drawn.filter((x) => 'looks' in x).at(-1) as { looks: number[][] };
      expect(before.looks[1]).toEqual([0, 0, 0]);
      drawn.length = 0;
      if (how === 'seek') act(() => usePlayer.getState().seek(SWITCH + 1000));
      else {
        usePlayer.getState().play();
        await wait(SWITCH + 20);
      }
      // Each moment: the cover drawn, the blend, and whether Warren was the map in hand.
      const seen: { cover: number; mix: number; warren: boolean }[] = [];
      for (let i = 0; i < 60; i++) {
        const d = drawn.filter((x) => 'cover' in x).at(-1) as { cover: number; mix: number } | undefined;
        if (d) seen.push({ cover: d.cover, mix: d.mix, warren: shown() === 'Warren' });
        await wait(100);
      }
      // One look change in the run, Rooms' to Warren's.
      const changes = drawn.filter((x) => 'looks' in x) as { looks: number[][] }[];
      expect(changes.map((x) => x.looks)).toEqual([[[0, 0, 0], [1, 1, 1]]]);
      // Warren is never in hand before the cover is full.
      const firstWarren = seen.findIndex((x) => x.warren);
      expect(firstWarren).toBeGreaterThan(0);
      expect(seen.slice(0, firstWarren).every((x) => x.mix === 1)).toBe(true);
      expect(seen[firstWarren - 1]!.cover).toBeGreaterThan(0.99);
      // The blend runs to the end under full cover; the parting starts only after it.
      const firstOpen = seen.findIndex((x) => x.cover < 1 && x.warren);
      expect(seen.slice(firstWarren, firstOpen).some((x) => x.mix > 0 && x.mix < 1)).toBe(true);
      expect(seen.slice(firstOpen).every((x) => x.mix === 1)).toBe(true);
      expect(seen.at(-1)!.cover).toBeLessThan(0.01);
      expect(curtainState().phase).toBe('idle');
    },
  );

  it('playing across a scene change: the clouds close over Rooms, Warren lands only once they are shut, then they part', async () => {
    usePlayer.getState().play();
    // A frame past the switch.
    await wait(SWITCH + 20);
    expect(useSessionStore.getState().session?.activeSceneId).toBe('s2');
    expect(curtainState().phase).toBe('closing');
    expect(clouds().style.display).toBe('');
    expect(shown()).toBe('Rooms');

    // The story waits behind the clouds: none of Warren's hold runs unseen.
    const held = usePlayer.getState().t;
    await wait(CLOSE_MS / 2);
    expect(shown()).toBe('Rooms');
    expect(usePlayer.getState().t).toBe(held);
    await wait(CLOSE_MS / 2 + 100);
    expect(shown()).toBe('Warren');
    await wait(6000);
    expect(curtainState().phase).toBe('idle');
    expect(clouds().style.display).toBe('none');
  });

  it('a seek that lands on another scene goes through shut clouds, not a pop, and back again', async () => {
    act(() => usePlayer.getState().seek(SWITCH + 1000));
    expect(useSessionStore.getState().session?.activeSceneId).toBe('s2');
    expect(curtainState().phase).toBe('closing');
    await wait(CLOSE_MS - 100);
    expect(shown()).toBe('Rooms');
    await wait(200);
    expect(shown()).toBe('Warren');

    await wait(6000);
    expect(curtainState().phase).toBe('idle');
    act(() => usePlayer.getState().seek(0));
    expect(curtainState().phase).toBe('closing');
    await wait(CLOSE_MS - 100);
    expect(shown()).toBe('Warren');
    await wait(200);
    expect(shown()).toBe('Rooms');
  });
});
