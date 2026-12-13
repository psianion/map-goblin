import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createRollsModule, type RollRequest, type RollsState } from '@dnd/mechanics/rolls';
import { useLogEntries } from '../../shell/logFeed';
import { BRAM, YARA, def, seat, sent, token, tokensState } from '../tokens/playTestSeat';
import { AskCheck, DiceBody, DiceStrip } from './DiceTab';
import { askSeatForRoll, parseTableRows, useAskTargets, useDiceSettings } from './dice';
import { useTableShell } from '../../shell/tableShell';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  useDiceSettings.setState({ mode: 'public', adv: 'none' });
  useAskTargets.setState({ targets: null });
});
afterEach(cleanup);

const request = (over: Partial<RollRequest> = {}): RollRequest => ({
  id: 'q1',
  at: 0,
  label: 'Perception check',
  dc: 14,
  targets: null,
  results: [
    { identityId: BRAM.identityId, playerName: 'Sam', total: 17, at: 1 },
    { identityId: YARA.identityId, playerName: 'Ola', total: 9, at: 2 },
  ],
  shared: false,
  ...over,
});

describe('Dice tab body', () => {
  it('quick dice and the formula roll on the server with the chosen mode and advantage', () => {
    const spy = seat({});
    render(<DiceBody />);
    fireEvent.click(screen.getByTestId('dice-mode-blind'));
    fireEvent.click(screen.getByTestId('dice-adv-adv'));
    fireEvent.click(screen.getByTestId('dice-d20'));
    fireEvent.change(screen.getByTestId('dice-formula'), { target: { value: '2d6 + 3' } });
    fireEvent.click(screen.getByTestId('dice-roll'));
    // B2: advantage goes back to Normal after the roll it was used for.
    expect(sent(spy)).toEqual([
      ['rolls', 'roll', { formula: '1d20', mode: 'blind', adv: 'adv' }],
      ['rolls', 'roll', { formula: '2d6+3', mode: 'blind' }],
    ]);
    expect(useDiceSettings.getState().adv).toBe('none');
  });

  it('lights Adv and Dis only for a formula with one d20, reads the formula back, and rolls a d100 (B1, B2)', () => {
    const spy = seat({});
    render(<DiceBody />);
    const adv = () => screen.getByTestId('dice-adv-adv') as HTMLButtonElement;
    fireEvent.change(screen.getByTestId('dice-formula'), { target: { value: '2d20' } });
    expect(adv().disabled).toBe(true);
    fireEvent.change(screen.getByTestId('dice-formula'), { target: { value: '1d20+1d4+3' } });
    expect(adv().disabled).toBe(false);
    expect(screen.getByTestId('dice-reads').textContent).toBe('Reads as 1d20 + 1d4 + 3');
    fireEvent.click(screen.getByTestId('dice-d100'));
    expect(sent(spy)).toEqual([['rolls', 'roll', { formula: '1d100', mode: 'public' }]]);
  });

  it('asks for a save with the Check or Save switch (C1)', () => {
    const spy = seat({});
    render(<AskCheck />);
    fireEvent.click(screen.getByTestId('ask-kind-save'));
    fireEvent.change(screen.getByTestId('ask-dc'), { target: { value: '13' } });
    fireEvent.click(screen.getByTestId('ask-send'));
    expect(sent(spy)).toEqual([['rolls', 'request', { targets: 'all', label: 'Dexterity save', ability: 'dexterity', kind: 'save', dc: 13 }]]);
  });

  it('a bad formula is not sent', () => {
    const spy = seat({});
    render(<DiceBody />);
    fireEvent.change(screen.getByTestId('dice-formula'), { target: { value: 'banana' } });
    fireEvent.click(screen.getByTestId('dice-roll'));
    expect(spy).not.toHaveBeenCalled();
  });

  it('asks chosen players for a check with a DC', () => {
    const spy = seat({});
    render(<AskCheck />); // F31: the ask block moved to the strip's first column
    fireEvent.click(screen.getByTestId(`ask-target-${BRAM.identityId}`));
    fireEvent.change(screen.getByTestId('ask-dc'), { target: { value: '14' } });
    fireEvent.click(screen.getByTestId('ask-send'));
    expect(sent(spy)).toEqual([
      ['rolls', 'request', { targets: [BRAM.identityId], label: 'Perception check', ability: 'perception', kind: 'check', dc: 14 }],
    ]);
  });

  it('askSeatForRoll opens the Dice tab with that seat as the only target, the open dock never folding', () => {
    const spy = seat({});
    useTableShell.setState({ dockTab: 'dice', lastDockTab: 'dice' });
    askSeatForRoll(YARA.identityId);
    expect(useTableShell.getState().dockTab).toBe('dice');
    useTableShell.setState({ dockTab: 'tokens', lastDockTab: 'tokens' });
    askSeatForRoll(YARA.identityId);
    expect(useTableShell.getState()).toMatchObject({ dockTab: 'dice', lastDockTab: 'dice' });
    render(<AskCheck />);
    expect(screen.getByTestId('ask-target-all').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId(`ask-target-${YARA.identityId}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId(`ask-target-${BRAM.identityId}`).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('ask-send'));
    expect(sent(spy)[0][2]).toMatchObject({ targets: [YARA.identityId] });
  });
});

describe('Dice tab strip', () => {
  it('shows each result with pass or fail, shares them, and applies a condition to a failing PC', () => {
    const yara = token({ id: 'yara', name: 'Yara', kind: 'pc', ownerId: YARA.identityId });
    const spy = seat({ rolls: { log: [], requests: [request()] }, tokens: tokensState([yara]) });
    render(<DiceStrip />);
    const rows = screen.getAllByTestId('request-result').map((r) => r.textContent);
    expect(rows[0]).toContain('pass');
    expect(rows[1]).toContain('fail');
    fireEvent.click(screen.getByTestId('request-apply'));
    expect(screen.getByTestId('request-apply').textContent).toBe('Apply Restrained to Yara');
    fireEvent.click(screen.getByTestId('request-share'));
    expect(sent(spy)).toEqual([
      ['tokens', 'set-condition', { target: 'yara', name: 'restrained', on: true }],
      ['rolls', 'share-request', { requestId: 'q1' }],
    ]);
  });

  it('counts who has answered, lists passes before fails, and names who is still to answer', () => {
    seat({
      rolls: {
        log: [],
        requests: [request({ id: 'q2', results: [{ identityId: YARA.identityId, playerName: 'Ola', total: 9, at: 1 }] })],
      },
    });
    const { unmount } = render(<DiceStrip />);
    expect(screen.getByTestId('request-count').textContent).toBe('1 of 2 answered');
    expect(screen.getByTestId('request-card').textContent).toContain('Sam: waiting');
    unmount();
    seat({
      rolls: {
        log: [],
        requests: [
          request({
            results: [
              { identityId: YARA.identityId, playerName: 'Ola', total: 9, at: 1 },
              { identityId: BRAM.identityId, playerName: 'Sam', total: 17, at: 2 },
            ],
          }),
        ],
      },
    });
    render(<DiceStrip />);
    expect(screen.getByTestId('request-count').textContent).toBe('2 of 2 answered');
    expect(screen.getAllByTestId('request-result').map((r) => r.textContent?.slice(0, 7))).toEqual(['Sam17pa', 'Ola9fai']);
  });

  it('names each row by the seat’s character, and by the player when the seat has none', () => {
    const nettle = def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId });
    seat({
      rolls: { log: [], requests: [request({ results: [{ identityId: YARA.identityId, playerName: 'Ola', total: 9, at: 1 }] })] },
      tokens: tokensState([], [nettle]),
    });
    render(<DiceStrip />);
    // Ola's seat has no character: her own name. Sam's seat has Nettle, and has not answered.
    expect(screen.getAllByTestId('request-result').map((r) => r.textContent?.slice(0, 3))).toEqual(['Ola']);
    expect(screen.getByTestId('request-card').textContent).toContain('Nettle: waiting');
    cleanup();
    seat({ rolls: { log: [], requests: [request()] }, tokens: tokensState([], [nettle]) });
    render(<DiceStrip />);
    expect(screen.getAllByTestId('request-result').map((r) => r.textContent?.slice(0, 7))).toEqual(['Nettle1', 'Ola9fai']);
  });

  it('rolls a table and a saved roll, and adds both', () => {
    const state: RollsState = {
      log: [],
      tables: [{ id: 'tb', name: 'Loot', die: '1d20', rows: [{ range: [1, 20], text: 'Coins' }] }],
      // A player's own saved roll rides the DM's frame but is never shown here (P7).
      saved: [
        { id: 'sv', name: 'Goblin attack', formula: '1d20+4' },
        { id: 'p', name: 'Quarterstaff', formula: '1d20+5', ownerId: BRAM.identityId },
      ],
    };
    const spy = seat({ rolls: state });
    render(<DiceStrip />);
    expect(screen.getAllByTestId('saved-roll')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('roll-table-roll'));
    fireEvent.click(screen.getByTestId('saved-roll-roll'));
    fireEvent.change(screen.getByTestId('saved-name'), { target: { value: 'Ogre club' } });
    fireEvent.change(screen.getByTestId('saved-formula'), { target: { value: '2d8+4' } });
    fireEvent.click(screen.getByTestId('saved-add'));
    fireEvent.click(screen.getByTestId('table-new'));
    fireEvent.change(screen.getByTestId('table-name'), { target: { value: 'Weather' } });
    fireEvent.change(screen.getByTestId('table-rows'), { target: { value: '1-3 Rain\n4-6 Sun' } });
    fireEvent.click(screen.getByTestId('table-save'));
    expect(sent(spy)).toEqual([
      ['rolls', 'roll-table', { id: 'tb', mode: 'public' }],
      ['rolls', 'roll', { formula: '1d20+4', mode: 'public', title: 'Goblin attack' }],
      ['rolls', 'saved-upsert', { name: 'Ogre club', formula: '2d8+4' }],
      ['rolls', 'table-upsert', { name: 'Weather', die: '1d20', rows: [{ range: [1, 3], text: 'Rain' }, { range: [4, 6], text: 'Sun' }] }],
    ]);
  });

  it('parseTableRows reads ranges and single numbers and drops the rest', () => {
    expect(parseTableRows('1-10 Nothing\n11 Ogre\nnonsense\n5-2 Backwards')).toEqual([
      { range: [1, 10], text: 'Nothing' },
      { range: [11, 11], text: 'Ogre' },
    ]);
  });
});

describe('log entries by mode', () => {
  it('a blind roll reaches its roller’s log without a result, GM only not at all', () => {
    const module = createRollsModule({ rng: () => 0.5 });
    let state: RollsState = { log: [] };
    const roll = (mode: string) =>
      module.handler('roll', { formula: '1d20', mode, title: mode }, {
        campaignId: 'c',
        sessionId: 's',
        activeSceneId: null,
        sender: { role: 'player', identityId: BRAM.identityId },
        players: [BRAM],
        state,
        setState: (next) => {
          state = next;
        },
        broadcast: () => {},
      });
    roll('blind');
    roll('gmonly');
    roll('dm');
    const mine = module.redact!(state, { role: 'player', identityId: BRAM.identityId });
    seat({ rolls: mine }, BRAM);
    const { result } = renderHook(() => useLogEntries());
    const rolls = result.current.filter((e) => e.kind === 'roll');
    expect(rolls.map((e) => [e.title, e.total])).toEqual([
      ['blind', undefined],
      ['dm', '11'],
    ]);
  });
});
