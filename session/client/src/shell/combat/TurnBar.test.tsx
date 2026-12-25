import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { TurnBar } from './TurnBar';

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };
const pia: PlayerInfo = { identityId: 'p1', name: 'Pia', role: 'player', connected: true };

function session(status: 'gathering' | 'running' | 'idle', turn = 0, round = 3): SessionState {
  const entries = [
    { key: 'k1', name: 'Pia', kind: 'pc', identityId: 'p1', initiative: 18 },
    { key: 'k2', name: 'Goblin Skirmisher 3', kind: 'npc', initiative: status === 'gathering' ? null : 12 },
  ];
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [{ id: 'a', name: 'A', mapId: 'm' }],
    players: [],
    modules: { initiative: { status, sceneId: status === 'idle' ? null : 'a', round, turn, entries: status === 'idle' ? [] : entries, log: [] } },
  };
}

let actions: string[];
const show = (you: PlayerInfo, s: SessionState) => act(() => useSessionStore.setState({ you, session: s }));

beforeEach(() => {
  cleanup();
  actions = [];
  useSessionStore.setState({ client: { send: (m: { action: string }) => actions.push(m.action) } as unknown as WebSocketClient });
});

describe('TurnBar', () => {
  it('names the round and the turn, a numbered name whole with its number apart, and steps for the DM', () => {
    show(dm, session('running', 1));
    render(<TurnBar />);
    expect(screen.getByTestId('turn-round').textContent).toBe('Round 3');
    expect(screen.getByTestId('turn-name').textContent).toBe("Goblin Skirmisher 3's turn");
    // Cut short, the name gives way before its number and "'s turn".
    expect(screen.getByText('Goblin Skirmisher').className).toContain('truncate');
    fireEvent.click(screen.getByTestId('turn-previous'));
    fireEvent.click(screen.getByTestId('turn-next'));
    expect(actions).toEqual(['previous', 'next']);
    expect(screen.queryByTestId('turn-end-turn')).toBeNull();
    expect(screen.getByTestId('turn-bar').className).toContain('max-sm:hidden');
  });

  it('has Previous off on the first turn, and says so', () => {
    show(dm, session('running', 0, 1));
    render(<TurnBar />);
    expect((screen.getByTestId('turn-previous') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('First turn')).toBeTruthy();
    show(dm, session('running', 1, 1));
    expect((screen.getByTestId('turn-previous') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('First turn')).toBeNull();
  });

  it('asks before it ends the encounter, in place, and forgets the question with the encounter', () => {
    show(dm, session('running', 1));
    render(<TurnBar />);
    fireEvent.click(screen.getByTestId('turn-end'));
    expect(actions).toEqual([]);
    expect(screen.queryByTestId('turn-next')).toBeNull();
    fireEvent.click(screen.getByText('Keep going'));
    expect(screen.getByTestId('turn-next')).toBeTruthy();
    fireEvent.click(screen.getByTestId('turn-end'));
    fireEvent.click(screen.getByText('End it'));
    expect(actions).toEqual(['end']);
    fireEvent.click(screen.getByTestId('turn-end'));
    show(dm, session('idle'));
    expect(screen.queryByTestId('turn-bar')).toBeNull();
    show(dm, session('running', 1));
    expect(screen.getByTestId('turn-end')).toBeTruthy();
  });

  it('says how many have rolled while initiative is rolled, with only End for the DM', () => {
    show(dm, session('gathering', -1));
    render(<TurnBar />);
    expect(screen.getByTestId('turn-round').textContent).toBe('Rolling initiative');
    expect(screen.getByTestId('turn-rolled').textContent).toBe('1 of 2 have rolled');
    expect(screen.queryByTestId('turn-next')).toBeNull();
    expect(screen.queryByTestId('turn-name')).toBeNull();
    expect(screen.getByTestId('turn-end')).toBeTruthy();
    show(pia, session('gathering', -1));
    expect(screen.queryByTestId('turn-end')).toBeNull();
  });

  it('gives a player End turn on their own turn only', () => {
    show(pia, session('running', 0));
    render(<TurnBar />);
    expect(screen.queryByTestId('turn-next')).toBeNull();
    fireEvent.click(screen.getByTestId('turn-end-turn'));
    expect(actions).toEqual(['end-turn']);
    show(pia, session('running', 1));
    expect(screen.queryByTestId('turn-end-turn')).toBeNull();
  });

  it('stands in the middle of the gap between the title card and the top right bar', () => {
    const rects: Record<string, Partial<DOMRect>> = { 'title-card': { right: 163 }, 'top-right': { left: 838 } };
    const spy = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return { left: 0, right: 0, width: 1366, height: 0, ...rects[(this as HTMLElement).dataset.testid ?? ''] } as DOMRect;
    });
    const parent = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
    show(dm, session('running', 1));
    render(
      <>
        <div data-testid="title-card" />
        <div data-testid="top-right" />
        <TurnBar />
      </>,
    );
    expect(screen.getByTestId('turn-bar').style.left).toBe('500.5px');
    expect(screen.getByTestId('turn-bar').style.maxWidth).toBe('651px');
    spy.mockRestore();
    parent.mockRestore();
  });
});
