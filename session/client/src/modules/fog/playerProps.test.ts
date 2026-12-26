import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { setOnlyDrawnAssets, getPlayerChildren } = vi.hoisted(() => ({ setOnlyDrawnAssets: vi.fn(), getPlayerChildren: vi.fn() }));
vi.mock('@dnd/core/src/engine/subscribeToAssets', () => ({ setOnlyDrawnAssets }));
vi.mock('../../session/auth', () => ({ getPlayerChildren }));

import { useSessionStore } from '../../session/store';
import { setReplaying } from '../../replay/replaying';
import { useAsPlayers } from './asPlayers';
import { syncPlayerProps } from './playerProps';

const table = (role: 'dm' | 'player', fog: object = {}) =>
  useSessionStore.setState({
    token: 'tok',
    you: { identityId: 'me', name: 'Me', role, connected: true },
    loadedScene: { sceneId: 's1', mapId: 'm1' },
    session: { activeSceneId: 's1', modules: { fog } },
  } as never);
const settle = () => vi.advanceTimersByTimeAsync(200);

describe('the props drawn in "As players see it"', () => {
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    setOnlyDrawnAssets.mockClear();
    getPlayerChildren.mockReset().mockResolvedValue({ ids: ['bed'] });
    table('dm');
    stop = syncPlayerProps();
  });
  afterEach(() => {
    stop();
    useAsPlayers.getState().set(false);
    setReplaying(false);
    vi.useRealTimers();
  });

  it('draws what a player holds while the view is on, and every prop once it is off', async () => {
    await settle();
    expect(getPlayerChildren).not.toHaveBeenCalled();

    useAsPlayers.getState().set(true);
    await settle();
    expect(setOnlyDrawnAssets).toHaveBeenLastCalledWith(new Set(['bed']));

    useAsPlayers.getState().set(false);
    expect(setOnlyDrawnAssets).toHaveBeenLastCalledWith(null);
  });

  it('asks again when the fog moves', async () => {
    useAsPlayers.getState().set(true);
    await settle();
    getPlayerChildren.mockResolvedValue({ ids: ['bed', 'stair'] });
    table('dm', { cleared: 1 });
    await settle();
    expect(getPlayerChildren).toHaveBeenCalledTimes(2);
    expect(setOnlyDrawnAssets).toHaveBeenLastCalledWith(new Set(['bed', 'stair']));
  });

  it('drops an answer that lands after the view is off', async () => {
    let land = (_: { ids: string[] }): void => {};
    getPlayerChildren.mockReturnValue(new Promise((r) => { land = r; }));
    useAsPlayers.getState().set(true);
    await settle();
    useAsPlayers.getState().set(false);
    land({ ids: ['bed'] });
    await settle();
    expect(setOnlyDrawnAssets).not.toHaveBeenCalledWith(new Set(['bed']));
  });

  it("asks nothing for a player's seat, or in a replay", async () => {
    setReplaying(true);
    useAsPlayers.getState().set(true);
    await settle();
    setReplaying(false);
    table('player', { cleared: 2 });
    await settle();
    expect(getPlayerChildren).not.toHaveBeenCalled();
  });
});
