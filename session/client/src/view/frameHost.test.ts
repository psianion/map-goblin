import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import { endpoints } from '../endpoints';
import { useSessionStore } from '../session/store';
import { CAPTURE_MS, answerViewRequest, closeFrame } from './frameHost';

const DM: PlayerInfo = { identityId: 'dm-1', name: 'Ann', role: 'dm', connected: true };
const SESSION = {
  protocolVersion: 7,
  sessionId: 'sess-1',
  campaignId: 'camp-1',
  scenes: [{ id: 'scene-1', name: 'Crypt', mapId: 'map-1' }],
  activeSceneId: 'scene-1',
  players: [DM],
  modules: { tokens: { library: {}, byScene: { 'scene-1': { hid: { id: 'hid', name: 'Lurker', hidden: true } } } } },
} as unknown as SessionState;
const MAP = { version: '3.0', layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'secret', childType: 'door', isSecret: true }] }] };
const REQUEST = { requestId: 'req-1', sceneId: 'scene-1', viewToken: 'view-pass' };

const frameWindow = (): Window => document.querySelector('iframe')!.contentWindow!;

/** A message as the framed page would send it. */
function fromFrame(data: unknown, origin = window.location.origin): void {
  window.dispatchEvent(new MessageEvent('message', { data, origin, source: frameWindow() }));
}

/** Until the iframe exists and its page has been asked for something. */
async function posted(post: ReturnType<typeof vi.fn>): Promise<void> {
  for (let i = 0; i < 50 && post.mock.calls.length === 0; i++) await Promise.resolve();
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  useSessionStore.setState({
    you: DM,
    session: SESSION,
    token: 'dm-pass',
    mapData: MAP,
    loadedScene: { sceneId: 'scene-1', mapId: 'map-1' },
    connection: 'open',
    sessionEnded: false,
  });
  fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 204 });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  closeFrame();
  vi.unstubAllGlobals();
});

/** Start an answer, say the page is ready, and spy on what it is posted. */
async function startAnswer() {
  const done = answerViewRequest(REQUEST, { sessionId: 'sess-1', dmToken: 'dm-pass' });
  for (let i = 0; i < 50 && !document.querySelector('iframe'); i++) await Promise.resolve();
  const post = vi.spyOn(frameWindow(), 'postMessage').mockImplementation(() => {});
  fromFrame({ ready: true });
  await posted(post);
  return { done, post };
}

describe('the players view frame host', () => {
  it('posts the page the four fields and nothing else, to this origin only', async () => {
    const { done, post } = await startAnswer();
    expect(post).toHaveBeenCalledTimes(1);
    const [message, origin] = post.mock.calls[0]!;
    expect(message).toEqual({ sessionId: 'sess-1', sceneId: 'scene-1', token: 'view-pass', requestId: 'req-1' });
    expect(Object.keys(message as object).sort()).toEqual(['requestId', 'sceneId', 'sessionId', 'token']);
    expect(origin).toBe(window.location.origin);
    fromFrame({ requestId: 'req-1', error: 'test over' });
    await done;
  });

  it('uploads the picture with the DM pass, and leaves the DM store as it was', async () => {
    const before = useSessionStore.getState();
    const held = { you: before.you, session: before.session, token: before.token, mapData: before.mapData, loadedScene: before.loadedScene };
    const { done } = await startAnswer();
    const image = new Blob(['picture'], { type: 'image/webp' });
    fromFrame({ requestId: 'req-1', image });
    await done;

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe(`${endpoints.httpBase}/api/sessions/sess-1/view/req-1`);
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({ Authorization: 'Bearer dm-pass', 'Content-Type': 'image/webp' });
    expect(init.body).toBe(image);

    const after = useSessionStore.getState();
    for (const [key, value] of Object.entries(held)) expect(after[key as keyof typeof held]).toBe(value);
  });

  it('ignores answers from another origin or for another request', async () => {
    const { done } = await startAnswer();
    fromFrame({ requestId: 'req-1', image: new Blob(['forged']) }, 'https://elsewhere.example');
    fromFrame({ requestId: 'req-2', image: new Blob(['other']) });
    window.dispatchEvent(new MessageEvent('message', { data: { requestId: 'req-1', image: new Blob(['no source']) }, origin: window.location.origin }));
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
    fromFrame({ requestId: 'req-1', image: new Blob(['real'], { type: 'image/webp' }) });
    await done;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uploads nothing when the page could not draw', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { done } = await startAnswer();
    fromFrame({ requestId: 'req-1', error: 'the fog is not drawn yet' });
    await done;
    expect(fetchMock).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('takes down a page that never got ready, so the next ask starts fresh', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const done = answerViewRequest(REQUEST, { sessionId: 'sess-1', dmToken: 'dm-pass' });
      for (let i = 0; i < 50 && !document.querySelector('iframe'); i++) await Promise.resolve();
      expect(document.querySelector('iframe')).not.toBeNull();
      await vi.advanceTimersByTimeAsync(CAPTURE_MS);
      await done;
      expect(document.querySelector('iframe')).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('takes the page down when the table ends, the DM leaves or the connection drops', async () => {
    const changes = [
      { sessionEnded: true, connection: 'closed' as const },
      { token: null, connection: 'closed' as const },
      { connection: 'reconnecting' as const },
    ];
    for (const change of changes) {
      useSessionStore.setState({ connection: 'open', sessionEnded: false, token: 'dm-pass' });
      const { done } = await startAnswer();
      fromFrame({ requestId: 'req-1', image: new Blob(['picture'], { type: 'image/webp' }) });
      await done;
      // Kept warm for the next ask while the table goes on…
      useSessionStore.setState({ latencyMs: 12 });
      expect(document.querySelector('iframe')).not.toBeNull();
      // …and gone with it.
      useSessionStore.setState(change);
      expect(document.querySelector('iframe')).toBeNull();
    }
  });
});
