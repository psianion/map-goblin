// The scene-change clouds' controller against the real session store and the real map swap:
// the new scene's map never reaches the store before the clouds are shut, they part only once
// the engine holds it, and idle clouds ask for no frames at all. jsdom has no WebGL, so the
// curtain's own GL is a stand-in here; what it would draw is the machine's business
// (machine.test.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionState } from '@dnd/core/src/shared/protocol';
import { DEFAULT_FOG_LOOK } from '@dnd/core/src/shared/fogLook';
import { seatRole, useSessionStore } from '../../session/store';
import { invalidateSceneDocs, swapSceneMap } from '../../session/loadSceneMap';
import { attachCurtain, curtainEngineHolds, curtainGate, curtainProbe, curtainSeat, curtainState, useCurtain, LOOK_BLEND_MS } from './controller';
import { CLOSE_MS, OPEN_MS, PLAIN_CLOSE_MS } from './machine';

// The map swap's own loaders reach for a GPU and IndexedDB; this seam only needs them to finish.
vi.mock('@dnd/core/src/assets/textureLoader', () => ({
  restoreCustomImages: vi.fn(async () => {}),
  registerImageBlob: vi.fn(async () => {}),
}));
vi.mock('@dnd/core/src/engine/floorWallRenderer', () => ({ preloadLayerTextures: vi.fn(async () => false) }));
vi.mock('../assetLoading', async (original) => ({ ...(await original()), ensureSceneAssets: vi.fn(async () => {}) }));

const gl = { setLooks: vi.fn(), draw: vi.fn(), release: vi.fn(), destroy: vi.fn() };
let hasGL = true;
vi.mock('./gl', () => ({ createCurtainGL: () => (hasGL ? gl : null) }));

const docA = { version: '3.0', layers: [], name: 'A' };
const docB = { version: '3.0', layers: [], name: 'B', mapSettings: { fogLook: { ...DEFAULT_FOG_LOOK, base: '#203040' } } };

function table(active: string): SessionState {
  return {
    activeSceneId: active,
    scenes: [
      { id: 'a', mapId: 'a', name: 'A' },
      { id: 'b', mapId: 'b', name: 'B' },
    ],
    modules: {},
  } as unknown as SessionState;
}

const moveTo = (active: string): void => useSessionStore.setState({ session: table(active) });

let reduced = false;
let settle = vi.fn(async (_sceneId: string) => {});
let detach: (() => void) | null = null;
let root: HTMLDivElement;
let plain: HTMLDivElement;

function attach(): void {
  root = document.createElement('div');
  const canvas = document.createElement('canvas');
  plain = document.createElement('div');
  root.append(canvas, plain);
  detach = attachCurtain(root, canvas, plain, settle);
}

/** A's map is in hand and framed, and the clouds have parted on it. */
async function seatedOnA(): Promise<void> {
  useSessionStore.setState({
    you: { identityId: 'p1', name: 'P', role: 'player', connected: true },
    session: table('a'),
    mapData: docA,
    loadedScene: { sceneId: 'a', mapId: 'a' },
  });
  attach();
  curtainEngineHolds('a', docA);
  await vi.advanceTimersByTimeAsync(LOOK_BLEND_MS + OPEN_MS + 50);
  expect(curtainState().phase).toBe('idle');
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
  hasGL = true;
  reduced = false;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('reduce') }));
  settle = vi.fn(async (_sceneId: string) => {});
  gl.draw.mockClear();
  useSessionStore.setState({ mapData: null, loadedScene: null, you: null, session: null });
  for (const id of ['a', 'b', 'c']) invalidateSceneDocs(id);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({ ok: true, json: async () => (url.includes('/b?') ? docB : docA) })),
  );
});

afterEach(() => {
  detach?.();
  detach = null;
  curtainEngineHolds(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('who gets the clouds', () => {
  it("a player's seat does; the DM's seat does not", () => {
    expect(curtainSeat({ manualFrames: false, role: 'player', replaying: false })).toBe(true);
    expect(curtainSeat({ manualFrames: false, role: 'dm', replaying: false })).toBe(false);
    // Before the seat is known: no clouds, so a DM never sees them come and go.
    expect(curtainSeat({ manualFrames: false, role: undefined, replaying: false })).toBe(false);
  });

  it('the replay does, though it plays from the DM seat', () => {
    expect(curtainSeat({ manualFrames: false, role: 'dm', replaying: true })).toBe(true);
  });

  it("the hidden page that draws the players' picture never does", () => {
    expect(curtainSeat({ manualFrames: true, role: 'player', replaying: false })).toBe(false);
    expect(curtainSeat({ manualFrames: true, role: 'dm', replaying: true })).toBe(false);
  });

  it('a refreshed seat is known from its saved pass before the join snapshot: a player gets clouds from the first frame, a DM never', () => {
    const pass = (role: string): string => `${btoa(JSON.stringify({ identityId: 'i1', campaignId: 'c1', role, exp: 9e12 }))}.sig`;
    const seat = (role: string): string => JSON.stringify({ token: pass(role), inviteCode: null });
    const before = { you: null, token: null };
    try {
      sessionStorage.setItem('mg-seat', seat('player'));
      expect(seatRole(before)).toBe('player');
      expect(curtainSeat({ manualFrames: false, role: seatRole(before), replaying: false })).toBe(true);
      // Even then, never in the hidden picture page.
      expect(curtainSeat({ manualFrames: true, role: seatRole(before), replaying: false })).toBe(false);

      sessionStorage.setItem('mg-seat', seat('dm'));
      expect(seatRole(before)).toBe('dm');
      expect(curtainSeat({ manualFrames: false, role: seatRole(before), replaying: false })).toBe(false);

      // A pass already in hand (a fresh join, before the snapshot) says the same.
      sessionStorage.removeItem('mg-seat');
      expect(seatRole({ you: null, token: pass('player') })).toBe('player');
      expect(seatRole({ you: null, token: pass('dm') })).toBe('dm');
      // The snapshot's word wins once it lands.
      expect(seatRole({ you: { identityId: 'i1', name: 'D', role: 'dm', connected: true }, token: pass('player') })).toBe('dm');

      // Nothing saved, or nothing readable: no clouds, as before.
      expect(seatRole(before)).toBeUndefined();
      sessionStorage.setItem('mg-seat', '{not json');
      expect(seatRole(before)).toBeUndefined();
      sessionStorage.setItem('mg-seat', JSON.stringify({ token: 'garbage', inviteCode: null }));
      expect(seatRole(before)).toBeUndefined();
    } finally {
      sessionStorage.removeItem('mg-seat');
    }
  });

  it('with no clouds on the seat, a swap goes straight through', async () => {
    useSessionStore.setState({ session: table('b'), mapData: docA, loadedScene: { sceneId: 'a', mapId: 'a' } });
    expect(curtainGate('b')).toBeNull();
    await swapSceneMap('b', 'b', 'tok');
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('b');
  });
});

describe('scene-change clouds', () => {
  it('a first join starts shut, with the loading steps on top, and parts once the scene is drawn', async () => {
    useSessionStore.setState({ you: { identityId: 'p1', name: 'P', role: 'player', connected: true }, session: table('a') });
    attach();
    expect(curtainState().phase).toBe('shut');
    expect(useCurtain.getState().joining).toBe(true);
    expect(root.style.display).toBe('');

    await swapSceneMap('a', 'a', 'tok');
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('a');
    await vi.advanceTimersByTimeAsync(5000);
    // The map is in hand, but the engine has not drawn it: still shut.
    expect(curtainState().phase).toBe('shut');
    expect(settle).not.toHaveBeenCalled();

    curtainEngineHolds('a', useSessionStore.getState().mapData);
    await vi.advanceTimersByTimeAsync(0);
    expect(settle).toHaveBeenCalledWith('a');
    expect(curtainState().phase).toBe('opening');
    expect(useCurtain.getState().joining).toBe(false);
    await vi.advanceTimersByTimeAsync(OPEN_MS + 50);
    expect(curtainState().phase).toBe('idle');
  });

  it("the new scene's map never reaches the store before the clouds are shut", async () => {
    await seatedOnA();
    moveTo('b');
    expect(curtainState().phase).toBe('closing');

    const swap = swapSceneMap('b', 'b', 'tok');
    await vi.advanceTimersByTimeAsync(0);
    // Fetched and warmed, and held: A is still the map in hand.
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('a');
    await vi.advanceTimersByTimeAsync(CLOSE_MS - 50);
    expect(useSessionStore.getState().mapData).toBe(docA);

    await vi.advanceTimersByTimeAsync(60);
    await swap;
    expect(curtainState().phase).toBe('shut');
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('b');

    // In the store, not yet drawn: the clouds wait for the engine.
    await vi.advanceTimersByTimeAsync(4000);
    expect(curtainState().phase).toBe('shut');
    curtainEngineHolds('b', useSessionStore.getState().mapData);
    await vi.advanceTimersByTimeAsync(0);
    expect(curtainState().phase).toBe('opening');
    await vi.advanceTimersByTimeAsync(LOOK_BLEND_MS + OPEN_MS + 50);
    expect(curtainState().phase).toBe('idle');
  });

  it('parts only when the settle says the scene is drawn', async () => {
    await seatedOnA();
    let release = (): void => {};
    settle = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    detach?.();
    attach();
    curtainEngineHolds('a', docA);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(curtainState().phase).toBe('shut');
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(curtainState().phase).toBe('opening');
  });

  it('parts on a map that cannot be framed, after a grace, rather than stay shut for good', async () => {
    useSessionStore.setState({ session: table('a'), mapData: docA, loadedScene: { sceneId: 'a', mapId: 'a' } });
    attach();
    curtainEngineHolds('a', docA, false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(settle).toHaveBeenCalledWith('a');
  });

  it('a switch back to the scene on screen while closing drops the other map unseen and parts on the old one', async () => {
    await seatedOnA();
    moveTo('b');
    const swap = swapSceneMap('b', 'b', 'tok');
    await vi.advanceTimersByTimeAsync(300);
    moveTo('a');
    await vi.advanceTimersByTimeAsync(CLOSE_MS);
    await swap;
    expect(useSessionStore.getState().mapData).toBe(docA);
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('a');
    await vi.advanceTimersByTimeAsync(0);
    expect(curtainState().phase).toBe('opening');
  });

  it('a second switch while shut waits on the newer scene', async () => {
    await seatedOnA();
    moveTo('b');
    await vi.advanceTimersByTimeAsync(CLOSE_MS + 10);
    expect(curtainState().phase).toBe('shut');
    moveTo('c');
    expect(curtainState().target).toBe('c');
    // B landing now is no longer the scene the table is on: dropped.
    await swapSceneMap('b', 'b', 'tok');
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('a');
    expect(curtainState().phase).toBe('shut');
  });

  it('a second switch while opening closes again before the next map is handed over', async () => {
    await seatedOnA();
    moveTo('b');
    await vi.advanceTimersByTimeAsync(CLOSE_MS + 10);
    await swapSceneMap('b', 'b', 'tok');
    curtainEngineHolds('b', useSessionStore.getState().mapData);
    await vi.advanceTimersByTimeAsync(LOOK_BLEND_MS + OPEN_MS / 2);
    expect(curtainState().phase).toBe('opening');

    moveTo('a');
    expect(curtainState().phase).toBe('closing');
    const swap = swapSceneMap('a', 'a', 'tok');
    await vi.advanceTimersByTimeAsync(0);
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('b');
    await vi.advanceTimersByTimeAsync(CLOSE_MS);
    await swap;
    expect(useSessionStore.getState().loadedScene?.sceneId).toBe('a');
  });

  it('a new cut of the scene on screen is not held', async () => {
    await seatedOnA();
    expect(curtainGate('a')).toBeNull();
  });

  it('asks for no frames while idle, and draws nothing', async () => {
    await seatedOnA();
    const frames = curtainProbe.frames;
    const draws = gl.draw.mock.calls.length;
    // Session traffic that is not a scene switch moves nothing.
    useSessionStore.setState({ session: { ...table('a') } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(curtainProbe.frames).toBe(frames);
    expect(gl.draw.mock.calls.length).toBe(draws);
    expect(root.style.display).toBe('none');
    expect(gl.release).toHaveBeenCalled();
  });

  it('blends from the old look to the new one while shut', async () => {
    await seatedOnA();
    moveTo('b');
    await vi.advanceTimersByTimeAsync(CLOSE_MS + 10);
    gl.setLooks.mockClear();
    await swapSceneMap('b', 'b', 'tok');
    expect(gl.setLooks).toHaveBeenCalledTimes(1);
    const [from, to] = gl.setLooks.mock.calls[0]!;
    expect(from.base).toEqual([1, 1, 1]);
    expect(to.base[0]).toBeCloseTo(0x20 / 255, 5);
    gl.draw.mockClear();
    await vi.advanceTimersByTimeAsync(LOOK_BLEND_MS / 2);
    const mixes = gl.draw.mock.calls.map(([f]) => f.mix as number);
    expect(mixes.at(-1)).toBeGreaterThan(0);
    expect(mixes.at(-1)).toBeLessThan(1);
    expect(gl.draw.mock.calls.every(([f]) => f.cover === 1)).toBe(true);
  });

  it('reduced motion fades flat to the look colour, on the short timings', async () => {
    reduced = true;
    await seatedOnA();
    moveTo('b');
    expect(curtainState().plain).toBe(true);
    await vi.advanceTimersByTimeAsync(PLAIN_CLOSE_MS / 2);
    expect(Number(plain.style.opacity)).toBeGreaterThan(0);
    expect(Number(plain.style.opacity)).toBeLessThan(1);
    expect(plain.style.backgroundColor).toBe('rgb(255, 255, 255)');
    await vi.advanceTimersByTimeAsync(PLAIN_CLOSE_MS / 2 + 10);
    expect(curtainState().phase).toBe('shut');
    expect(plain.style.opacity).toBe('1');
  });

  it('with no WebGL2, fades flat as reduced motion does', async () => {
    hasGL = false;
    await seatedOnA();
    moveTo('b');
    expect(curtainState().plain).toBe(true);
  });
});
