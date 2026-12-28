// A patching seat folds each `state-patch` into the module it holds: only the objects on the
// changed paths are new, so every token the move did not touch stays the very object it was,
// and a patch that does not follow on from the last frame is never applied.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type ServerMessage, type SessionState } from '@dnd/core/src/shared/protocol';
import { useSessionStore } from './store';

const SCENE = 'scene-1';

function tokens(n: number) {
  const scene: Record<string, { id: string; x: number; y: number; name: string }> = {};
  for (let i = 0; i < n; i++) scene[`t${i}`] = { id: `t${i}`, x: i, y: 0, name: `Token ${i}` };
  return { library: {}, byScene: { [SCENE]: scene } };
}

const snapshot = (modules: Record<string, unknown>): ServerMessage => ({
  type: 'session-state',
  state: {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: SCENE,
    scenes: [{ id: SCENE, name: 'Cave', mapId: SCENE }],
    players: [],
    modules,
  } as SessionState,
  you: { identityId: 'p1', name: 'Ayla', role: 'player', connected: true },
});

const tokensNow = () => useSessionStore.getState().session!.modules.tokens as ReturnType<typeof tokens>;

let send: ReturnType<typeof vi.fn>;
beforeEach(() => {
  send = vi.fn();
  useSessionStore.setState({ client: { send } as never, session: null, mapData: null, you: null });
});

describe('state patches on the table', () => {
  it('moves one token and keeps every other one the same object, matching the whole update', () => {
    const before = tokens(50);
    useSessionStore.getState().applyServerMessage(snapshot({ tokens: before }));
    const held = tokensNow();
    useSessionStore.getState().applyServerMessage({
      type: 'state-patch',
      module: 'tokens',
      seq: 1,
      changes: [
        { path: ['byScene', SCENE, 't7', 'x'], after: 30 },
        { path: ['byScene', SCENE, 't7', 'y'], after: 4 },
      ],
    });
    const after = tokensNow();
    expect(after).not.toBe(held);
    expect(after.byScene[SCENE]!.t7).not.toBe(held.byScene[SCENE]!.t7);
    for (const [id, token] of Object.entries(after.byScene[SCENE]!)) {
      if (id !== 't7') expect(token).toBe(held.byScene[SCENE]![id]);
    }
    expect(after.library).toBe(held.library);
    const whole = structuredClone(before);
    whole.byScene[SCENE]!.t7 = { ...whole.byScene[SCENE]!.t7!, x: 30, y: 4 };
    expect(after).toEqual(whole);
    expect(send).not.toHaveBeenCalled();
  });

  it('removes what a patch leaves without a value', () => {
    useSessionStore.getState().applyServerMessage(snapshot({ tokens: tokens(3) }));
    useSessionStore.getState().applyServerMessage({ type: 'state-patch', module: 'tokens', seq: 1, changes: [{ path: ['byScene', SCENE, 't1'] }] });
    expect(Object.keys(tokensNow().byScene[SCENE]!)).toEqual(['t0', 't2']);
  });

  it('keeps every module, and its place in the patches, through a snapshot that says they are kept', () => {
    useSessionStore.getState().applyServerMessage(snapshot({ tokens: tokens(3) }));
    const patch = (seq: number, x: number): ServerMessage => ({ type: 'state-patch', module: 'tokens', seq, changes: [{ path: ['byScene', SCENE, 't1', 'x'], after: x }] });
    useSessionStore.getState().applyServerMessage(patch(1, 5));
    const held = tokensNow();
    const snapshots = useSessionStore.getState().snapshots;
    const again = snapshot({}) as Extract<ServerMessage, { type: 'session-state' }>;
    const state = { ...again.state, activeSceneId: 'scene-2', scenes: [{ id: 'scene-2', name: 'Keep', mapId: 'm2' }] };
    useSessionStore.getState().applyServerMessage({ ...again, state, kept: true });
    expect(useSessionStore.getState().session).toEqual({ ...state, modules: { tokens: held } });
    expect(tokensNow()).toBe(held);
    // Not a jump: what is held is still the present, not history told again.
    expect(useSessionStore.getState().snapshots).toBe(snapshots);
    useSessionStore.getState().applyServerMessage(patch(2, 6));
    expect(tokensNow().byScene[SCENE]!.t1!.x).toBe(6);
    expect(send).not.toHaveBeenCalled();
  });

  it('asks once for the module whole when a patch skips a number, and applies nothing until it comes', () => {
    useSessionStore.getState().applyServerMessage(snapshot({ tokens: tokens(3) }));
    const held = tokensNow();
    const skipped: ServerMessage = { type: 'state-patch', module: 'tokens', seq: 2, changes: [{ path: ['byScene', SCENE, 't1', 'x'], after: 9 }] };
    useSessionStore.getState().applyServerMessage(skipped);
    useSessionStore.getState().applyServerMessage({ ...skipped, seq: 3 });
    expect(tokensNow()).toBe(held);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: 'resync', module: 'tokens' });

    const whole = tokens(4);
    useSessionStore.getState().applyServerMessage({ type: 'state-update', module: 'tokens', state: whole, seq: 1 });
    expect(tokensNow()).toBe(whole);
    useSessionStore.getState().applyServerMessage({ type: 'state-patch', module: 'tokens', seq: 2, changes: [{ path: ['byScene', SCENE, 't3', 'x'], after: 8 }] });
    expect(tokensNow().byScene[SCENE]!.t3!.x).toBe(8);
  });
});
