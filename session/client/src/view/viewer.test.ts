import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import { useSessionStore } from '../session/store';
import { isViewJob } from './messages';
import { loadView, withoutHiddenTokens } from './viewer';

// As in loadSceneMap.test: image decoding and texture warm-up need a GPU and IndexedDB, which
// are beside the point of what this page is allowed to hold.
vi.mock('@dnd/core/src/assets/textureLoader', () => ({
  restoreCustomImages: vi.fn(async () => {}),
  registerImageBlob: vi.fn(async () => {}),
}));
vi.mock('@dnd/core/src/engine/floorWallRenderer', () => ({
  preloadLayerTextures: vi.fn(async () => false),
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

function serve(state: SessionState, you: PlayerInfo = BOT) {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
      if (url.includes('/view-state')) return { ok: true, json: async () => ({ state, you }) };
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

  it('keeps a state with no tokens as it is', () => {
    const bare = { ...stateWith(), modules: {} } as SessionState;
    expect(withoutHiddenTokens(bare)).toBe(bare);
  });
});
