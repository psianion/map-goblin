import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSessionStore } from '../../session/store';
import { setReplaying } from '../../replay/replaying';
import { useTokenInteraction } from '../../modules/tokens/drag';
import { CombatBar } from './CombatBar';

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };
const pia: PlayerInfo = { identityId: 'p1', name: 'Pia', role: 'player', connected: true };

function session(status: 'gathering' | 'running', turn = 0): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [{ id: 'a', name: 'A', mapId: 'm' }],
    players: [],
    modules: {
      initiative: {
        status,
        sceneId: 'a',
        round: 3,
        turn,
        entries: [
          { key: 'k1', name: 'Pia', kind: 'pc', identityId: 'p1', tokenId: 'tok-pia', initiative: 18 },
          { key: 'k2', name: 'Goblin', kind: 'npc', initiative: 12, hp: { current: 0, max: 7 } },
        ],
        log: [],
      },
    },
  };
}

interface Sent {
  action: string;
}
function capture(): Sent[] {
  const sent: Sent[] = [];
  useSessionStore.setState({ client: { send: (m: Sent) => sent.push(m) } as unknown as WebSocketClient });
  return sent;
}

beforeEach(cleanup);

describe('CombatBar', () => {
  it('marks, for the DM only, a combatant no player is sent, named for hover and focus', () => {
    const marked = session('running');
    const initiative = marked.modules.initiative as { entries: { unseen?: true }[] };
    initiative.entries[1]!.unseen = true;
    useSessionStore.setState({ you: dm, session: marked });
    render(<CombatBar />);
    const mark = screen.getByTestId('combat-chip-unseen');
    expect(mark.getAttribute('aria-label')).toBe('Not shown to players');
    expect(mark.tabIndex).toBe(0);
    cleanup();
    useSessionStore.setState({ you: pia, session: marked });
    render(<CombatBar />);
    expect(screen.queryByTestId('combat-chip-unseen')).toBeNull();
  });

  it('says initiative is being rolled while gathering, with no Next yet', () => {
    useSessionStore.setState({ you: dm, session: session('gathering') });
    render(<CombatBar />);
    expect(screen.getByTestId('combat-round').textContent).toBe('Rolling initiative');
    expect(screen.queryByTestId('combat-next')).toBeNull();
  });

  it('shows the order with the current chip marked, the round, previous and Next for the DM', () => {
    const sent = capture();
    useSessionStore.setState({ you: dm, session: session('running', 1) });
    render(<CombatBar />);
    const chips = screen.getAllByTestId('combat-chip');
    expect(chips.map((c) => c.getAttribute('data-current'))).toEqual([null, 'true']);
    expect(screen.getByTestId('combat-round').textContent).toBe('Round 3');
    fireEvent.click(screen.getByTestId('combat-previous'));
    fireEvent.click(screen.getByTestId('combat-next'));
    expect(sent.map((m) => m.action)).toEqual(['previous', 'next']);
    expect(screen.queryByTestId('combat-end-turn')).toBeNull();
  });

  it('has Previous off on the first turn, and says so', () => {
    const first = session('running', 0);
    (first.modules.initiative as { round: number }).round = 1;
    useSessionStore.setState({ you: dm, session: first });
    render(<CombatBar />);
    expect((screen.getByTestId('combat-previous') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('combat-bar').textContent).toContain('First turn');
    act(() => useSessionStore.setState({ session: session('running', 0) }));
    expect((screen.getByTestId('combat-previous') as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId('combat-bar').textContent).not.toContain('First turn');
  });

  it('selects a combatant token when the DM picks its chip, and not for a player', () => {
    useSessionStore.setState({ you: dm, session: session('running', 0) });
    const { unmount } = render(<CombatBar />);
    fireEvent.click(screen.getByLabelText('Select Pia'));
    expect(useTokenInteraction.getState().selectedId).toBe('tok-pia');
    unmount();
    useSessionStore.setState({ you: pia });
    render(<CombatBar />);
    expect(screen.queryByLabelText('Select Pia')).toBeNull();
  });

  it('opens what a click on the token would: the token card for a monster, the rail card for a PC', () => {
    const base = session('running', 0);
    const tok = (id: string, kind: 'pc' | 'monster', ownerId: string | null) => ({
      id, name: id, kind, ownerId, defId: null, x: 1.5, y: 1.5, elevation: 0, z: 0, hidden: false,
      imageAssetId: null, size: 'medium', disposition: 'hostile', sight: null, light: null,
    });
    const initiative = base.modules.initiative as { entries: { tokenId?: string }[] };
    initiative.entries[1]!.tokenId = 'tok-gob';
    useTokenInteraction.setState({ selectedId: null, selectedIds: [], cardOpen: false, railOpen: null });
    useSessionStore.setState({
      you: dm,
      session: {
        ...base,
        players: [dm, pia],
        modules: { ...base.modules, tokens: { library: {}, byScene: { a: { 'tok-gob': tok('tok-gob', 'monster', null), 'tok-pia': tok('tok-pia', 'pc', 'p1') } } } },
      },
    });
    render(<CombatBar />);
    fireEvent.click(screen.getByLabelText('Select Goblin'));
    expect(useTokenInteraction.getState()).toMatchObject({ selectedId: 'tok-gob', cardOpen: true });
    fireEvent.click(screen.getByLabelText('Select Pia'));
    expect(useTokenInteraction.getState()).toMatchObject({ selectedId: 'tok-pia', cardOpen: false, railOpen: 'p1' });
  });

  it('gives End turn to the player whose turn it is, and only then', () => {
    const sent = capture();
    useSessionStore.setState({ you: pia, session: session('running', 0) });
    const { rerender } = render(<CombatBar />);
    expect(screen.queryByTestId('combat-next')).toBeNull();
    fireEvent.click(screen.getByTestId('combat-end-turn'));
    expect(sent.map((m) => m.action)).toEqual(['end-turn']);
    useSessionStore.setState({ session: session('running', 1) });
    rerender(<CombatBar />);
    expect(screen.queryByTestId('combat-end-turn')).toBeNull();
  });
});

describe('CombatBar in a replay', () => {
  afterEach(() => {
    setReplaying(false);
    vi.restoreAllMocks();
  });
  /** A row 100 px wide starting at 10, its chips 80 px apart and 40 wide. */
  const lay = () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) {
      return this.tagName === 'LI' ? 10 + 80 * [...this.parentElement!.children].indexOf(this) : 10;
    });
  };
  const scrolled = () => screen.getByRole('list', { name: 'Turn order' }).scrollLeft;
  const show = (status: 'gathering' | 'running', turn = 0) => act(() => useSessionStore.setState({ you: dm, session: session(status, turn) }));

  it('stands at its start while initiative is rolled, then keeps whoever has the turn in view', () => {
    lay();
    setReplaying(true);
    show('gathering');
    render(<CombatBar />);
    expect(scrolled()).toBe(0);
    show('running', 1);
    expect(scrolled()).toBe(50);
    show('gathering');
    expect(scrolled()).toBe(0);
  });

  it('never moves the row at the live table', () => {
    lay();
    show('running', 1);
    render(<CombatBar />);
    expect(scrolled()).toBe(0);
  });

  it('keeps the status words whole, outside the row that scrolls', () => {
    setReplaying(true);
    for (const status of ['gathering', 'running'] as const) {
      show(status);
      render(<CombatBar />);
      const words = screen.getByTestId('combat-round');
      expect(words.className.split(' ')).toEqual(expect.arrayContaining(['shrink-0', 'whitespace-nowrap']));
      expect(words.closest('ol')).toBeNull();
      expect(screen.getByRole('list', { name: 'Turn order' }).className).toContain('overflow-x-auto');
      cleanup();
    }
  });
});

// Turn-rail plan 5: on the table the rail is the turn order once the table has started.
describe('CombatBar beside the rail', () => {
  const at = (started: boolean) => {
    const s = session('running');
    useSessionStore.setState({ you: dm, session: { ...s, modules: { ...s.modules, table: { started } } } });
  };
  const bar = () => screen.getByTestId('combat-bar');

  it('on the started table shows only on a phone, where the rail is hidden', () => {
    at(true);
    render(<CombatBar railed />);
    expect(bar().className).toContain('sm:hidden');
  });

  it('before Start shows at every width, so Next is never lost', () => {
    at(false);
    render(<CombatBar railed />);
    expect(bar().className).not.toContain('sm:hidden');
  });

  it('on the replay page stays as it was', () => {
    at(true);
    render(<CombatBar />);
    expect(bar().className).not.toContain('sm:hidden');
  });
});
