import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import { useSessionStore } from '../session/store';
import { viewedLevel, type TriggersState } from '@dnd/mechanics/triggers';
import { VIEW_HEIGHT, VIEW_WIDTH, isViewJob } from './messages';
import { cameraOn, loadView, pinnedTo, placeholdersIn, sceneArtIds, startViewer, waitForArt, withoutHiddenTokens } from './viewer';

// As in loadSceneMap.test: image decoding and texture warm-up need a GPU and IndexedDB, which
// are beside the point of what this page is allowed to hold.
const MAGENTA = { label: 'missing' };
vi.mock('@dnd/core/src/assets/textureLoader', () => ({
  restoreCustomImages: vi.fn(async () => {}),
  registerImageBlob: vi.fn(async () => {}),
  isMissingTexture: (t: unknown) => t === MAGENTA,
}));
vi.mock('@dnd/core/src/engine/floorWallRenderer', () => ({
  preloadLayerTextures: vi.fn(async () => false),
}));
// The pack catalog as an install that knows a torch (with a lit and an unlit picture) and a goblin.
const KNOWN = new Set(['gg-demo:torch', 'gg-demo:torch-off', 'gg-demo:torch-on', 'gg-forge:goblin']);
vi.mock('@dnd/core/src/assets/packCatalog', async (original) => ({
  ...(await original<typeof import('@dnd/core/src/assets/packCatalog')>()),
  getCatalogEntry: (id: string) => (KNOWN.has(id) ? { id } : undefined),
  lightPropOf: (id: string) => (id === 'gg-demo:torch' ? { preset: 'torch', states: { off: 'gg-demo:torch-off', on: 'gg-demo:torch-on' } } : undefined),
  qualifyTextureId: (id: string) => id,
}));
const waitForTexture = vi.hoisted(() => vi.fn());
vi.mock('@dnd/core/src/engine/assetPackInstance', () => ({ getAssetPackManager: () => ({ waitForTexture }) }));
const preloadTokenArt = vi.hoisted(() => vi.fn());
vi.mock('../modules/tokens/TokenRenderer', async (original) => ({
  ...(await original<typeof import('../modules/tokens/TokenRenderer')>()),
  preloadTokenArt,
}));

const BOT: PlayerInfo = { identityId: 'bot-player', name: 'Goblin Bot', role: 'player', connected: false, service: true };
const JOB = { sessionId: 'sess-1', sceneId: 'scene-1', token: 'view-pass', requestId: 'req-1' };

const token = (id: string, name: string, hidden: boolean) => ({ id, name, hidden, x: 1.5, y: 1.5, size: 'medium', ownerId: null });

/** The live table as `view-state` answers it, with `extra` tokens on the scene. */
function stateWith(extra: Record<string, unknown> = {}): SessionState {
  return {
    protocolVersion: 7,
    sessionId: 'sess-1',
    campaignId: 'camp-1',
    scenes: [{ id: 'scene-1', name: 'Crypt', mapId: 'map-1' }],
    activeSceneId: 'scene-1',
    players: [],
    modules: {
      tokens: { library: {}, byScene: { 'scene-1': { guard: token('guard', 'Goblin Guard', false), ...extra } } },
      doors: { byScene: {} },
    },
  } as unknown as SessionState;
}

/** The player map, with a secret door that has not been found beside an ordinary one. */
const MAP = {
  version: '3.0',
  layers: [
    {
      id: 'l1',
      type: 'dungeon',
      children: [
        { id: 'secret', childType: 'door', isSecret: true, name: 'Hidden 1' },
        { id: 'plain', childType: 'door', isSecret: false, name: 'Single 1' },
      ],
    },
  ],
};

let calls: { url: string; auth: string | undefined }[] = [];

function serve(state: SessionState, you: PlayerInfo = BOT, view?: object) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      if (url.includes('/view-state')) return { ok: true, json: async () => ({ state, you, view }) };
      if (url.includes('/api/maps/scene-1')) return { ok: true, json: async () => structuredClone(MAP) };
      return { ok: false, status: 404, statusText: 'Not Found' };
    }),
  );
}

const childIds = (): string[] =>
  ((useSessionStore.getState().mapData as typeof MAP | null)?.layers ?? []).flatMap((l) => l.children.map((c) => c.id));

beforeEach(() => {
  // A warm page holding an older cut of the same scene, so the drawing cuts it again.
  useSessionStore.setState({
    you: null,
    session: null,
    token: null,
    mapData: { version: '3.0', layers: [] },
    loadedScene: { sceneId: 'scene-1', mapId: 'map-1' },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the players view page', () => {
  it('holds no hidden token and no unfound secret door', async () => {
    // A hidden token the server would never send, sent anyway: the page's own lock drops it.
    serve(stateWith({ lurker: token('lurker', 'Lurking Canary', true) }));
    await loadView(JOB);
    const held = useSessionStore.getState();
    expect(held.you).toEqual(BOT);
    expect(JSON.stringify(held.session)).not.toContain('Lurking Canary');
    expect(JSON.stringify(held.session)).toContain('Goblin Guard');
    expect(childIds()).toEqual(['plain']);
  });

  it('reads only the view state and the player map, with the drawing pass', async () => {
    serve(stateWith());
    await loadView(JOB);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.auth).toBe('Bearer view-pass');
      expect(call.url.endsWith('/api/sessions/sess-1/view-state') || call.url.includes('/api/maps/scene-1')).toBe(true);
    }
  });

  it('draws nothing from anything but a player seat', async () => {
    serve(stateWith(), { ...BOT, role: 'dm' });
    await expect(loadView(JOB)).rejects.toThrow('not a player view');
    expect(useSessionStore.getState().session).toBeNull();
  });

  it('refuses to draw when the live scene is not the one asked for', async () => {
    serve({ ...stateWith(), activeSceneId: 'scene-2', scenes: [{ id: 'scene-2', name: 'Vault', mapId: 'map-2' }] } as SessionState);
    await expect(loadView(JOB)).rejects.toThrow('the live scene is not the one asked for');
    expect(useSessionStore.getState().session).toBeNull();
  });

  it('takes exactly a job: four non-empty strings', () => {
    expect(isViewJob(JOB)).toBe(true);
    expect(isViewJob({ ...JOB, extra: 'x' })).toBe(false);
    expect(isViewJob({ ...JOB, token: '' })).toBe(false);
    expect(isViewJob({ sessionId: 'a', sceneId: 'b', token: 'c' })).toBe(false);
    expect(isViewJob(null)).toBe(false);
  });

  it('a picture of the party looks at its level and answers what to frame; the next of the whole map looks where any seat does', async () => {
    const view = { levelId: 'attic', frame: { x: 0, y: 0, w: 9, h: 9 } };
    const pinned = () => (useSessionStore.getState().session!.modules.triggers as TriggersState | undefined)?.byScene['scene-1']?.seatLevel;
    serve(stateWith(), BOT, view);
    expect(await loadView(JOB)).toEqual(view);
    expect(pinned()).toEqual({ 'bot-player': 'attic' });
    serve(stateWith());
    expect(await loadView(JOB)).toBeUndefined();
    expect(pinned()).toBeUndefined();
  });

  it('pins its own seat only, over the scene’s start level, and keeps the rest of the state', () => {
    const state = stateWith();
    state.modules.triggers = { byScene: { 'scene-1': { startLevelId: 'hall', seatLevel: { pim: 'cellar' }, lightEdits: {}, lightOverrides: {} }, 'scene-2': { lightEdits: {} } } };
    const next = pinnedTo(state, 'scene-1', 'bot-player', 'attic').modules.triggers as TriggersState;
    const looks = (identityId: string) => viewedLevel(next.byScene['scene-1']!, [], { role: 'player', identityId }, 'ground');
    expect([looks('bot-player'), looks('pim'), looks('aino')]).toEqual(['attic', 'cellar', 'hall']);
    expect(next.byScene['scene-2']).toEqual({ lightEdits: {} });
  });

  it('fits the frame in the picture, whichever side is the tighter, with its middle in the middle', () => {
    for (const frame of [{ x: 10, y: 4, w: 9, h: 9 }, { x: -6, y: 2, w: 40, h: 9 }]) {
      const { zoom, x, y } = cameraOn(frame);
      expect(zoom).toBe(Math.min(VIEW_WIDTH / frame.w, VIEW_HEIGHT / frame.h));
      expect(x + (frame.x + frame.w / 2) * zoom).toBeCloseTo(VIEW_WIDTH / 2);
      expect(y + (frame.y + frame.h / 2) * zoom).toBeCloseTo(VIEW_HEIGHT / 2);
    }
    expect(cameraOn({ x: 10, y: 4, w: 9, h: 9 }).zoom).toBe(80);
  });

  it('keeps a state with no tokens as it is', () => {
    const bare = { ...stateWith(), modules: {} } as SessionState;
    expect(withoutHiddenTokens(bare)).toBe(bare);
  });
});

// W5: the picture is taken only once every piece of art the scene uses has come in.
describe('the players view picture waits for its art', () => {
  const node = (texture: unknown, children: unknown[] = [], extra: Record<string, unknown> = {}) => ({ visible: true, renderable: true, alpha: 1, texture, children, ...extra });

  it('asks for the map art, each light prop’s lit and unlit pictures and the tokens’ pack art, never an id no pack has', () => {
    const map = {
      mapSettings: {},
      layers: [
        {
          type: 'dungeon',
          style: {},
          standaloneWalls: [],
          children: [
            { id: 'a', childType: 'asset', assetId: 'gg-demo:torch' },
            { id: 'b', childType: 'asset', assetId: 'gg-demo:gone' },
          ],
        },
      ],
    };
    const goblin = { id: 't', packAsset: { packId: 'gg-forge', assetId: 'goblin' } };
    expect(sceneArtIds(map as never, [goblin as never]).sort()).toEqual(['gg-demo:torch', 'gg-demo:torch-off', 'gg-demo:torch-on', 'gg-forge:goblin']);
  });

  it('goes on once every picture is in', async () => {
    waitForTexture.mockReset().mockResolvedValue({});
    preloadTokenArt.mockReset().mockResolvedValue(undefined);
    await waitForArt(['gg-demo:torch', 'gg-forge:goblin'], ['asset-1'], performance.now() + 1000);
    expect(waitForTexture.mock.calls.map((c) => c[0])).toEqual(['gg-demo:torch', 'gg-forge:goblin']);
    expect(preloadTokenArt).toHaveBeenCalledWith('asset-1');
  });

  it('refuses when a piece of art does not come in by the deadline', async () => {
    waitForTexture.mockReset().mockImplementation(async (id: string) => (id === 'gg-demo:torch-on' ? null : {}));
    preloadTokenArt.mockReset().mockResolvedValue(undefined);
    await expect(waitForArt(['gg-demo:torch', 'gg-demo:torch-on'], [], performance.now() + 50)).rejects.toThrow('did not finish loading');
  });

  it('refuses when a token picture is still loading at the deadline, and lets a broken one draw its disc', async () => {
    waitForTexture.mockReset().mockResolvedValue({});
    preloadTokenArt.mockReset().mockReturnValue(new Promise(() => {}));
    await expect(waitForArt([], ['slow'], performance.now() + 30)).rejects.toThrow('token pictures did not finish loading');
    preloadTokenArt.mockReset().mockRejectedValue(new Error('gone'));
    await expect(waitForArt([], ['broken'], performance.now() + 30)).resolves.toBeUndefined();
  });

  it('counts the placeholder squares still shown, and not hidden ones', () => {
    const stage = node(null, [node(MAGENTA), node({}, [node(MAGENTA)]), node(MAGENTA, [], { visible: false }), node(MAGENTA, [], { alpha: 0 })]);
    expect(placeholdersIn(stage as never)).toBe(2);
    expect(placeholdersIn(node(null, [node({})]) as never)).toBe(0);
  });
});

// W6: the picture's background is the table's own, in the table's theme.
describe('the players view page theme', () => {
  afterEach(() => {
    localStorage.removeItem('gg-theme');
    document.documentElement.classList.remove('dark');
  });

  it('takes the table’s saved theme, so the desk round the map is the table’s background', () => {
    localStorage.setItem('gg-theme', 'dark');
    startViewer();
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
