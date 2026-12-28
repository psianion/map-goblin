import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { useDragPoint } from '../../modules/tokens/drag';
import { BRAM, DM, SCENE, YARA, seat, token, tokensState } from '../../modules/tokens/playTestSeat';
import { fieldReach } from '../../modules/tokens/reachTestField';
import { useSessionStore } from '../../session/store';
import { CombatBar } from './CombatBar';
import { TurnBar } from './TurnBar';

const reach = fieldReach();
const fight = (you: PlayerInfo, x = 20.5, over: Record<string, unknown> = {}) =>
  act(
    () =>
      void seat(
        {
          initiative: {
            status: 'running',
            sceneId: SCENE,
            round: 1,
            turn: 0,
            entries: [{ key: 'a', name: 'Nettle', kind: 'pc', tokenId: 'nettle', identityId: BRAM.identityId, initiative: 12 }],
            log: [],
            ...over,
          },
          // Nobody but the owner and the DM is sent a reach.
          tokens: { ...tokensState([token({ id: 'nettle', ownerId: BRAM.identityId, x, y: 20.5 })]), ...(you === YARA ? {} : { reach: { nettle: reach } }) },
        },
        you,
      ),
  );
const chip = () => screen.queryByTestId('feet-left')?.textContent ?? null;

afterEach(() => {
  cleanup();
  useDragPoint.setState({ drag: null });
});

describe('the feet left', () => {
  it('stands by the turn bar for the token’s owner and the DM, and counts down and back', () => {
    fight(BRAM);
    render(<TurnBar />);
    expect(chip()).toBe('30 ft left');
    expect(screen.getByTestId('turn-bar').contains(screen.getByTestId('feet-left'))).toBe(true);
    fight(BRAM, 24.5);
    expect(chip()).toBe('10 ft left');
    fight(BRAM, 21.5);
    expect(chip()).toBe('25 ft left');
    fight(BRAM, 29.5);
    expect(chip()).toBe('0 ft left');
    fight(DM, 24.5);
    expect(chip()).toBe('10 ft left');
    fight(YARA, 24.5);
    expect(chip()).toBeNull();
  });

  it('is not there for a token at 0 hit points', () => {
    const at = (current: number) =>
      act(() => {
        const s = useSessionStore.getState().session!;
        const downed = tokensState([token({ id: 'nettle', ownerId: BRAM.identityId, x: 20.5, y: 20.5, hp: { current, max: 12 } })]);
        useSessionStore.setState({ session: { ...s, modules: { ...s.modules, tokens: { ...downed, reach: { nettle: reach } } } } });
      });
    fight(BRAM);
    render(<TurnBar />);
    at(0);
    expect(chip()).toBeNull();
    at(3);
    expect(chip()).toBe('30 ft left');
  });

  it('is not there while initiative is rolled', () => {
    fight(BRAM, 20.5, { status: 'gathering', turn: -1 });
    render(<TurnBar />);
    expect(chip()).toBeNull();
  });

  it('stands still through the seat’s own drag, whose steps the table already has', () => {
    fight(BRAM);
    render(<TurnBar />);
    act(() => useDragPoint.setState({ drag: { id: 'nettle', x: 24.5, y: 20.5, from: { x: 20.5, y: 20.5 }, pointer: { x: 0, y: 0 }, touch: false, held: null } }));
    fight(BRAM, 23.5);
    expect(chip()).toBe('30 ft left');
    act(() => useDragPoint.setState({ drag: null }));
    expect(chip()).toBe('15 ft left');
  });

  it('goes under the combat bar on a phone at the table, and not on the replay page', () => {
    fight(BRAM);
    const { unmount } = render(<CombatBar railed />);
    expect(screen.getByTestId('feet-left').className).toContain('sm:hidden');
    unmount();
    render(<CombatBar />);
    expect(chip()).toBeNull();
  });
});
