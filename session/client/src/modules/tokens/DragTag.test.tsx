import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { DragTag } from './DragTag';
import { useDragPoint } from './drag';
import { BRAM, DM, SCENE, seat, token, tokensState } from './playTestSeat';
import { fieldReach } from './reachTestField';

// 50 pixels a cell, the map's corner in the window's.
vi.mock('../../renderer/camera', () => ({ worldToScreen: (x: number, y: number) => ({ x: x * 50, y: y * 50 }) }));

const reach = fieldReach();
const fight = (you: PlayerInfo, { speedLimit = true, turn = 0 } = {}) =>
  seat(
    {
      table: { ...TABLE_INITIAL, speedLimit },
      initiative: { status: 'running', sceneId: SCENE, round: 1, turn, entries: [{ key: 'a', tokenId: 'nettle' }, { key: 'b', tokenId: 'ogre' }], log: [] },
      tokens: { ...tokensState([token({ id: 'nettle', ownerId: BRAM.identityId, x: 20.5, y: 20.5 }), token({ id: 'ogre' })]), reach: { nettle: reach } },
    },
    you,
  );
const hold = (x: number, y: number, touch = false) =>
  act(() => useDragPoint.setState({ drag: { id: 'nettle', x, y, from: { x: 20.5, y: 20.5 }, pointer: { x: x * 50, y: y * 50 }, touch, held: null } }));
const words = () => [...screen.getByTestId('drag-tag').children].map((c) => c.textContent);
const at = () => screen.getByTestId('drag-tag').style.transform.match(/-?\d+/g)!.map(Number);

beforeEach(() => useDragPoint.setState({ drag: null }));
afterEach(cleanup);

describe('the feet by the pointer', () => {
  it('counts the walk, names the Dash, and says when it is too far', () => {
    fight(BRAM);
    render(<DragTag />);
    expect(screen.queryByTestId('drag-tag')).toBeNull();
    hold(24.5, 20.5);
    expect(words()).toEqual(['20 ft', '10 ft left']);
    hold(28.5, 20.5);
    expect(words()).toEqual(['40 ft', 'Dash']);
    hold(36.5, 20.5);
    expect(words()).toEqual(['Too far', '60 ft with a Dash']);
    expect(screen.getByTestId('drag-tag').dataset.tone).toBe('danger');
    act(() => useDragPoint.setState({ drag: null }));
    expect(screen.queryByTestId('drag-tag')).toBeNull();
  });

  it('is only a guide with the limit off, and for the DM', () => {
    fight(BRAM, { speedLimit: false });
    render(<DragTag />);
    hold(29.5, 20.5);
    expect(words()).toEqual(['45 ft', '15 over']);
    act(() => void fight(DM));
    hold(36.5, 20.5);
    expect(words()).toEqual(['over 60 ft']);
  });

  it('says nothing off the token’s turn', () => {
    fight(BRAM, { speedLimit: false, turn: 1 });
    render(<DragTag />);
    hold(24.5, 20.5);
    expect(screen.queryByTestId('drag-tag')).toBeNull();
  });

  it('sits beside the token for a mouse, over it for a finger', () => {
    fight(BRAM);
    render(<DragTag />);
    hold(8.5, 8.5);
    expect(at()[0]).toBe(9 * 50 + 10);
    hold(8.5, 8.5, true);
    expect(at()[0]).toBe(425);
    expect(at()[1]).toBeLessThan(8 * 50);
  });
});
