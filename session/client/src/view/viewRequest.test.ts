import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import { useSessionStore } from '../session/store';

vi.mock('./frameHost', () => ({ answerViewRequest: vi.fn(async () => {}) }));
const { answerViewRequest } = await import('./frameHost');

const seat = (role: PlayerInfo['role']): PlayerInfo => ({ identityId: `${role}-1`, name: role, role, connected: true });
const SESSION = { sessionId: 'sess-1', campaignId: 'camp-1', scenes: [], activeSceneId: null, players: [], modules: {} } as unknown as SessionState;
const REQUEST = { type: 'view-request', requestId: 'req-1', sceneId: 'scene-1', viewToken: 'view-pass' } as const;

/** Until the store's lazy import of the frame host has run. */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  vi.mocked(answerViewRequest).mockClear();
});

describe('a view-request on the table', () => {
  it('is answered by a DM seat with its own session and pass', async () => {
    useSessionStore.setState({ you: seat('dm'), session: SESSION, token: 'dm-pass' });
    useSessionStore.getState().applyServerMessage(REQUEST);
    await settled();
    expect(answerViewRequest).toHaveBeenCalledWith(
      { requestId: 'req-1', sceneId: 'scene-1', viewToken: 'view-pass' },
      { sessionId: 'sess-1', dmToken: 'dm-pass' },
    );
  });

  it('is ignored by a player seat', async () => {
    useSessionStore.setState({ you: seat('player'), session: SESSION, token: 'player-pass' });
    useSessionStore.getState().applyServerMessage(REQUEST);
    await settled();
    expect(answerViewRequest).not.toHaveBeenCalled();
  });
});
