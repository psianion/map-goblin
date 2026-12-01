import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RollsState } from '@dnd/mechanics/rolls';
import { useDetectedSheet } from '../../session/detectedSheet';
import { closeSheet, openSheet } from '../../shell/sheets/registry';
import { BRAM, DM, def, seat, sent, token, tokensState } from '../tokens/playTestSeat';
import { CharacterSheet } from './CharacterSheet';
import { PlayOverlays } from './PlayOverlays';
import { InitiativePromptCard, PlayerRollBar, RollChips, RollPromptCard } from './PlayerRolls';
import { beyond20State, owedRequests, useSheetAnswer } from './dice';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), error: vi.fn() } }));
vi.mock('../../shell/findMyToken', () => ({ findMyToken: vi.fn(() => true) }));

afterEach(cleanup);

const asked: RollsState = {
  log: [],
  requests: [{ id: 'q1', at: 0, label: 'Perception check', dc: 14, targets: [BRAM.identityId], results: [], shared: false }],
};

describe('player roll bar', () => {
  it('rolls dice and a formula with the chosen privacy', () => {
    const spy = seat({}, BRAM);
    render(<PlayerRollBar />);
    fireEvent.click(screen.getByTestId('roll-bar-mode-dm'));
    fireEvent.click(screen.getByTestId('roll-bar-d6'));
    fireEvent.change(screen.getByTestId('roll-bar-formula'), { target: { value: '1d20+5' } });
    fireEvent.keyDown(screen.getByTestId('roll-bar-formula'), { key: 'Enter' });
    expect(sent(spy)).toEqual([
      ['rolls', 'roll', { formula: '1d6', mode: 'dm' }],
      ['rolls', 'roll', { formula: '1d20+5', mode: 'dm' }],
    ]);
  });

  it('fits a phone inside the gutters and wraps, and keeps one centred row from sm up', () => {
    seat({}, BRAM);
    render(<PlayerRollBar />);
    const bar = screen.getByTestId('player-roll-bar').className.split(' ');
    for (const c of ['inset-x-3', 'w-fit', 'flex-wrap']) expect(bar).toContain(c);
    for (const c of ['sm:left-1/2', 'sm:right-auto', 'sm:-translate-x-1/2', 'sm:flex-nowrap']) expect(bar).toContain(c);
    expect(bar).not.toContain('-translate-x-1/2');
  });

  it('only players get the bar and the prompt', () => {
    seat({ rolls: asked }, DM);
    render(<PlayOverlays />);
    expect(screen.queryByTestId('player-roll-bar')).toBeNull();
  });
});

describe('roll prompt card', () => {
  it('shows the DM’s request and sends the answer with the modifier', () => {
    const spy = seat({ rolls: asked }, BRAM);
    render(<RollPromptCard />);
    expect(screen.getByTestId('roll-prompt-title').textContent).toBe('Perception check, DC 14');
    fireEvent.change(screen.getByTestId('roll-prompt-mod'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('roll-prompt-roll'));
    expect(sent(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q1', formula: '1d20+3' }]]);
  });

  it('goes once this seat has answered', () => {
    const answered: RollsState = {
      ...asked,
      requests: [{ ...asked.requests![0], results: [{ identityId: BRAM.identityId, playerName: 'Sam', total: 12, at: 1 }] }],
    };
    expect(owedRequests(answered, BRAM.identityId)).toEqual([]);
    seat({ rolls: answered }, BRAM);
    render(<RollPromptCard />);
    expect(screen.queryByTestId('roll-prompt')).toBeNull();
  });
});

describe('roll prompt card for a seat that follows a sheet', () => {
  const linked = def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId, sheet: { name: 'Nettle', id: 'k1' } });

  it('tells the sheet is the first way to answer, and keeps the typed modifier as the fallback', () => {
    const spy = seat({ rolls: { ...asked, requests: [{ ...asked.requests![0], ability: 'perception' }] }, tokens: tokensState([], [linked]) }, BRAM);
    render(<RollPromptCard />);
    expect(screen.getByTestId('roll-prompt-sheet').textContent).toBe('Roll Perception on your sheet. It lands here.');
    expect(screen.getByText('or roll here')).toBeTruthy();
    fireEvent.click(screen.getByTestId('roll-prompt-roll'));
    expect(sent(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q1', formula: '1d20' }]]);
  });

  it('is the card it always was for a seat with no sheet', () => {
    seat({ rolls: asked, tokens: tokensState([], [def({ id: 'd2', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId })]) }, BRAM);
    render(<RollPromptCard />);
    expect(screen.queryByTestId('roll-prompt-sheet')).toBeNull();
    expect(screen.queryByText('or roll here')).toBeNull();
  });

  it('shows the total the sheet sent, then closes a moment later', () => {
    vi.useFakeTimers();
    try {
      const answered: RollsState = {
        ...asked,
        requests: [{ ...asked.requests![0], results: [{ identityId: BRAM.identityId, playerName: 'Sam', total: 16, at: 1 }] }],
      };
      seat({ rolls: answered, tokens: tokensState([], [linked]) }, BRAM);
      act(() => useSheetAnswer.getState().set({ requestId: 'q1', total: 16, formula: '1d20 + 5' }));
      render(<RollPromptCard />);
      expect(screen.getByTestId('roll-prompt-answer').textContent).toBe('16');
      expect(screen.getByTestId('roll-prompt-answered').textContent).toContain('from your sheet');
      expect(screen.getByTestId('roll-prompt-answered').textContent).toContain('Sent to the DM');
      expect(screen.getByTestId('roll-prompt-answered').textContent).toContain('1d20 + 5');
      act(() => {
        vi.advanceTimersByTime(2300);
      });
      expect(screen.queryByTestId('roll-prompt-answered')).toBeNull();
      expect(useSheetAnswer.getState().answer).toBeNull();
    } finally {
      vi.useRealTimers();
      useSheetAnswer.setState({ answer: null });
    }
  });
});

describe('result chips', () => {
  it('stand by the roller’s token for a fresh roll with a total', () => {
    const now = Date.now();
    seat({
      tokens: tokensState([token({ id: 'b', ownerId: BRAM.identityId, kind: 'pc' })]),
      rolls: {
        log: [
          { id: 'r1', at: now, identityId: BRAM.identityId, playerName: 'Sam', source: 'server', visibility: 'public', mode: 'public', total: 17, formula: '1d20' },
          { id: 'r2', at: now - 60_000, identityId: BRAM.identityId, playerName: 'Sam', source: 'server', visibility: 'public', total: 3 },
        ],
      },
    });
    render(<RollChips />);
    expect(screen.getAllByTestId('roll-chip').map((c) => c.textContent)).toEqual(['17']);
  });
});

describe('Character sheet', () => {
  it('shows the PC’s HP, AC, speed, passive and conditions, and heals with the quick buttons', () => {
    const spy = seat(
      {
        tokens: tokensState([
          token({ id: 'b', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 9, max: 24 }, ac: 16, speed: 30, passive: 14, conditions: ['poisoned'] }),
        ]),
      },
      BRAM,
    );
    render(<CharacterSheet />);
    expect(screen.getByTestId('character-hp').textContent).toBe('9 / 24 HP');
    expect(screen.getByTestId('character-sheet').textContent).toContain('30 ft');
    expect(screen.getByTestId('character-sheet').textContent).toContain('14');
    expect(screen.getByTestId('character-conditions').textContent).toBe('Poisoned');
    fireEvent.change(screen.getByTestId('character-amount'), { target: { value: '5' } });
    fireEvent.click(screen.getByTestId('character-heal'));
    expect(sent(spy)).toEqual([['tokens', 'heal', { targets: ['b'], amount: 5 }]]);
  });

  it('says how Beyond20 stands and finds the token', async () => {
    seat({ tokens: tokensState([token({ id: 'b', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId })]) }, BRAM);
    useDetectedSheet.setState({ sheet: { name: 'Bram the Bold' } });
    render(<CharacterSheet />);
    expect(screen.getByTestId('character-beyond20').textContent).toContain('Beyond20 sees Bram the Bold');
    fireEvent.click(screen.getByTestId('character-find'));
    const { findMyToken } = await import('../../shell/findMyToken');
    expect(findMyToken).toHaveBeenCalled();
    useDetectedSheet.setState({ sheet: null });
  });

  it('beyond20State: linked, seen, or not connected', () => {
    expect(beyond20State('Bram', 'x', true).label).toBe('Beyond20: Bram');
    expect(beyond20State(undefined, 'x', true).label).toBe('Beyond20 sees x');
    expect(beyond20State(undefined, undefined, false)).toEqual({ label: 'Beyond20 not connected', live: false });
  });

  it('beyond20State: a linked sheet this browser is not hearing is said as it is, not shown live', () => {
    expect(beyond20State('Bram', undefined, false)).toEqual({
      label: 'Linked to Bram, but Beyond20 is not connected in this browser',
      live: false,
      wide: true,
    });
  });

  it('tells a linked player whether Beyond20 is connected in this tab: a hollow dot when it is not', () => {
    seat({ tokens: tokensState([token({ id: 'b', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, sheet: { name: 'Thalia', id: '4711' } })]) }, BRAM);
    useDetectedSheet.setState({ sheet: null, connected: false });
    const { unmount } = render(<CharacterSheet />);
    const chip = screen.getByTestId('character-beyond20');
    expect(chip.textContent).toBe('Linked to Thalia, but Beyond20 is not connected in this browser');
    expect(chip.getAttribute('data-live')).toBeNull();
    expect(chip.querySelector('span')?.className).not.toContain('bg-text-2');
    unmount();
    act(() => useDetectedSheet.setState({ connected: true }));
    render(<CharacterSheet />);
    expect(screen.getByTestId('character-beyond20').textContent).toBe('Beyond20: Thalia');
    expect(screen.getByTestId('character-beyond20').getAttribute('data-live')).toBe('true');
    expect(screen.getByTestId('character-beyond20').querySelector('span')?.className).toContain('bg-text-2');
    useDetectedSheet.setState({ connected: false });
  });
});

describe('initiative prompt card', () => {
  const gathering = {
    status: 'gathering',
    sceneId: 'scene-1',
    round: 0,
    turn: 0,
    entries: [{ key: 'e1', name: 'Bram', kind: 'pc', identityId: BRAM.identityId, initiative: null }],
    log: [],
  };

  it('asks the player for their number and sets it, typed or from the last roll', () => {
    const spy = seat(
      {
        initiative: gathering,
        rolls: { log: [{ id: 'r', at: 1, identityId: BRAM.identityId, playerName: 'Sam', source: 'server', visibility: 'public', total: 15, title: 'Initiative' }] },
      },
      BRAM,
    );
    render(<InitiativePromptCard />);
    fireEvent.click(screen.getByTestId('initiative-prompt-last'));
    fireEvent.change(screen.getByTestId('initiative-prompt-value'), { target: { value: '12' } });
    fireEvent.keyDown(screen.getByTestId('initiative-prompt-value'), { key: 'Enter' });
    expect(sent(spy)).toEqual([
      ['initiative', 'set', { key: 'e1', value: 15 }],
      ['initiative', 'set', { key: 'e1', value: 12 }],
    ]);
  });

  it('is gone once the entry has a number, and never shows for someone else’s', () => {
    seat({ initiative: { ...gathering, entries: [{ ...gathering.entries[0], initiative: 9 }] } }, BRAM);
    render(<InitiativePromptCard />);
    expect(screen.queryByTestId('initiative-prompt')).toBeNull();
    cleanup();
    seat({ initiative: gathering }, DM);
    render(<InitiativePromptCard />);
    expect(screen.queryByTestId('initiative-prompt')).toBeNull();
  });
});

// F23: the initiative prompt sat on top of the check card. Prompts now share one stack,
// bottom-right on a player's seat, newest on top (initiative first: it is the one that waits on
// the whole table).
describe('the prompt stack (F23)', () => {
  it('stacks a check request and the initiative prompt in one column, without overlap', () => {
    seat(
      {
        rolls: asked,
        initiative: {
          status: 'gathering',
          sceneId: 'scene-1',
          round: 0,
          turn: 0,
          entries: [{ key: 'e1', name: 'Bram', kind: 'pc', identityId: BRAM.identityId, initiative: null }],
          log: [],
        },
      },
      BRAM,
    );
    render(<PlayOverlays />);
    const stack = screen.getByTestId('prompt-stack');
    const cards = [...stack.querySelectorAll('[role="dialog"]')].map((c) => c.getAttribute('data-testid'));
    expect(cards).toEqual(['initiative-prompt', 'roll-prompt']);
    // Neither card places itself: the stack does, so they cannot land on each other.
    for (const card of stack.querySelectorAll('[role="dialog"]')) expect(card.className).not.toMatch(/\babsolute\b/);
  });

  it('stands clear of the open right-hand sheet, and comes back to the corner when it closes', () => {
    seat({ rolls: asked }, BRAM);
    render(<PlayOverlays />);
    const stack = screen.getByTestId('prompt-stack');
    expect(stack.className).toContain('right-3');
    act(() => openSheet('character'));
    // The sheet's frame is 20rem wide with the 4rem tab column beside it: the stack sits left of both.
    expect(stack.className).toContain('right-[24.75rem]');
    expect(stack.className).not.toMatch(/(^|\s)right-3(\s|$)/);
    expect(screen.getByTestId('roll-prompt')).toBeTruthy();
    act(() => closeSheet());
    expect(stack.className).toContain('right-3');
  });
});
