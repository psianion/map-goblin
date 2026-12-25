import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { createRollsModule, type RollRequest, type RollsState } from '@dnd/mechanics/rolls';
import { useLogEntries } from '../../shell/logFeed';
import { BRAM, YARA, def, seat, sent, token, tokensState } from '../tokens/playTestSeat';
import { DiceBody } from './DiceTab';
import { ROLL_MODE_KEY, askSeatForRoll, parseTableRows, readRollMode, useAskTargets, useDiceSettings } from './dice';
import { useTableShell } from '../../shell/tableShell';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  useDiceSettings.setState({ mode: 'public', adv: 'none' });
  useAskTargets.setState({ targets: null });
});
afterEach(() => {
  cleanup();
  localStorage.removeItem(ROLL_MODE_KEY);
});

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
    render(<DiceBody />);
    fireEvent.click(screen.getByTestId('ask-kind-save'));
    fireEvent.change(screen.getByTestId('ask-dc'), { target: { value: '13' } });
    fireEvent.click(screen.getByTestId('ask-send'));
    expect(sent(spy)).toEqual([['rolls', 'request', { targets: 'all', label: 'Dexterity save', ability: 'dexterity', kind: 'save', dc: 13 }]]);
  });

  it('a die with no d20 neither sends advantage nor uses it up', () => {
    const spy = seat({});
    useDiceSettings.setState({ adv: 'dis' });
    render(<DiceBody />);
    fireEvent.click(screen.getByTestId('dice-d6'));
    fireEvent.change(screen.getByTestId('dice-formula'), { target: { value: '2d6' } });
    fireEvent.click(screen.getByTestId('dice-roll'));
    expect(useDiceSettings.getState().adv).toBe('dis');
    fireEvent.click(screen.getByTestId('dice-d20'));
    expect(sent(spy).map((c) => c[2].adv)).toEqual([undefined, undefined, 'dis']);
    expect(useDiceSettings.getState().adv).toBe('none');
  });

  it('remembers who sees a roll across a reload, and never advantage', () => {
    seat({});
    render(<DiceBody />);
    fireEvent.click(screen.getByTestId('dice-adv-adv'));
    expect(readRollMode()).toBe('public');
    fireEvent.click(screen.getByTestId('dice-mode-gmonly'));
    expect(readRollMode()).toBe('gmonly');
    localStorage.setItem(ROLL_MODE_KEY, 'toString');
    expect(readRollMode()).toBe('public');
  });

  it('a DC it cannot send says so and Send waits', () => {
    const spy = seat({});
    render(<DiceBody />);
    const send = () => screen.getByTestId('ask-send') as HTMLButtonElement;
    for (const bad of ['0', '100', 'hard']) {
      fireEvent.change(screen.getByTestId('ask-dc'), { target: { value: bad } });
      expect(screen.getByTestId('ask-why').textContent).toBe('A DC is from 1 to 99.');
      expect(send().disabled).toBe(true);
    }
    fireEvent.change(screen.getByTestId('ask-dc'), { target: { value: '' } });
    expect(screen.queryByTestId('ask-why')).toBeNull();
    fireEvent.click(send());
    expect(sent(spy)).toHaveLength(1);
  });

  it('offers a player who rejoined once, and lets go of a target who left', () => {
    const old = { ...BRAM, identityId: 'p-old', connected: false };
    seat({}, undefined, [old, BRAM, YARA]);
    useAskTargets.setState({ targets: ['p-gone', YARA.identityId] });
    render(<DiceBody />);
    expect(screen.queryByTestId('ask-target-p-old')).toBeNull();
    expect(useAskTargets.getState().targets).toEqual([YARA.identityId]);
    act(() => void seat({}, undefined, [BRAM]));
    expect(useAskTargets.getState().targets).toBeNull();
    expect(screen.getByTestId('ask-target-all').getAttribute('aria-pressed')).toBe('true');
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
    render(<DiceBody />);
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
    render(<DiceBody />);
    expect(screen.getByTestId('ask-target-all').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId(`ask-target-${YARA.identityId}`).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId(`ask-target-${BRAM.identityId}`).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByTestId('ask-send'));
    expect(sent(spy)[0][2]).toMatchObject({ targets: [YARA.identityId] });
  });
});

describe('Dice tab requests, tables and saved rolls', () => {
  it('lays out its five zones, and says so while there is nothing in one', () => {
    seat({});
    render(<DiceBody />);
    expect(screen.getAllByRole('region').map((z) => z.getAttribute('aria-label'))).toEqual(['Roll', 'Ask players', 'Requests', 'Tables', 'Saved rolls']);
    expect(screen.getByText(/^No requests\./)).toBeTruthy();
  });

  it('applies the condition from a menu when several failed: everyone, or one, each once, and a later fail again', async () => {
    const [yara, bram, cora] = [YARA, BRAM, { ...BRAM, identityId: 'p-cora', name: 'Cy' }];
    const tokens = tokensState([
      token({ id: 'yara', name: 'Yara', kind: 'pc', ownerId: yara.identityId }),
      token({ id: 'bram', name: 'Bram', kind: 'pc', ownerId: bram.identityId }),
      token({ id: 'cora', name: 'Cora', kind: 'pc', ownerId: cora.identityId }),
    ]);
    const fail = (p: typeof yara, at: number) => ({ identityId: p.identityId, playerName: p.name, total: 3, at });
    const rolls = (...of: (typeof yara)[]) => ({ rolls: { log: [], requests: [request({ results: of.map((p, i) => fail(p, i)) })] }, tokens });
    const spy = seat(rolls(yara, bram), undefined, [yara, bram, cora]);
    render(<DiceBody />);
    const button = () => screen.getByTestId('request-apply') as HTMLButtonElement;
    expect(button().textContent).toBe('Apply to 2 who failed');
    fireEvent.click(button());
    fireEvent.click(await screen.findByTestId(`request-apply-${yara.identityId}`));
    expect(sent(spy)).toEqual([['tokens', 'set-condition', { targets: ['yara'], name: 'restrained', on: true }]]);
    expect(button().textContent).toBe('Apply to 1 who failed');
    await waitFor(() => expect(screen.queryByTestId('request-apply-all')).toBeNull());
    fireEvent.click(button());
    const done = await screen.findByTestId(`request-apply-${yara.identityId}`);
    expect(done.textContent).toBe('YaraApplied');
    expect(done.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByTestId('request-apply-all'));
    expect(sent(spy).at(-1)).toEqual(['tokens', 'set-condition', { targets: ['bram'], name: 'restrained', on: true }]);
    expect(button().textContent).toBe('Applied');
    expect(button().disabled).toBe(true);
    act(() => void seat(rolls(yara, bram, cora), undefined, [yara, bram, cora]));
    expect(button().textContent).toBe('Apply to 1 who failed');
    expect(button().disabled).toBe(false);
  });

  it('shows each result with pass or fail, shares them, and applies a condition to a failing PC', () => {
    const yara = token({ id: 'yara', name: 'Yara', kind: 'pc', ownerId: YARA.identityId });
    const spy = seat({ rolls: { log: [], requests: [request()] }, tokens: tokensState([yara]) });
    render(<DiceBody />);
    const rows = screen.getAllByTestId('request-result').map((r) => r.textContent);
    expect(rows[0]).toContain('pass');
    expect(rows[1]).toContain('fail');
    expect(screen.getByRole('combobox', { name: 'On a fail' }).textContent).toContain('Restrained');
    expect(screen.getByTestId('request-apply').textContent).toBe('Apply to Yara');
    fireEvent.click(screen.getByTestId('request-apply'));
    // Good for this result once, and said so.
    expect(screen.getByTestId('request-apply').textContent).toBe('Applied');
    expect((screen.getByTestId('request-apply') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId('request-share'));
    expect(sent(spy)).toEqual([
      ['tokens', 'set-condition', { targets: ['yara'], name: 'restrained', on: true }],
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
    const { unmount } = render(<DiceBody />);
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
    render(<DiceBody />);
    expect(screen.getByTestId('request-count').textContent).toBe('2 of 2 answered');
    expect(screen.getAllByTestId('request-result').map((r) => r.textContent?.slice(0, 7))).toEqual(['Sam17pa', 'Ola9fai']);
  });

  it('names each row by the seat’s character, and by the player when the seat has none', () => {
    const nettle = def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId });
    seat({
      rolls: { log: [], requests: [request({ results: [{ identityId: YARA.identityId, playerName: 'Ola', total: 9, at: 1 }] })] },
      tokens: tokensState([], [nettle]),
    });
    render(<DiceBody />);
    // Ola's seat has no character: her own name. Sam's seat has Nettle, and has not answered.
    expect(screen.getAllByTestId('request-result').map((r) => r.textContent?.slice(0, 3))).toEqual(['Ola']);
    expect(screen.getByTestId('request-card').textContent).toContain('Nettle: waiting');
    cleanup();
    seat({ rolls: { log: [], requests: [request()] }, tokens: tokensState([], [nettle]) });
    render(<DiceBody />);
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
    render(<DiceBody />);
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

  it('parseTableRows reads ranges and single numbers and names the lines it cannot read', () => {
    const long = `3 ${'x'.repeat(201)}`;
    expect(parseTableRows(`1-10 Nothing\n11 Ogre\n\nnonsense\n 5-2 Backwards\n${long}`)).toEqual({
      rows: [
        { range: [1, 10], text: 'Nothing' },
        { range: [11, 11], text: 'Ogre' },
      ],
      unread: ['nonsense', '5-2 Backwards', long],
    });
  });

  it('a table that cannot be saved says why, keeps its text, and saves once it is fixed', () => {
    const spy = seat({ rolls: { log: [] } });
    render(<DiceBody />);
    fireEvent.click(screen.getByTestId('table-new'));
    const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
    const problem = () => screen.queryByTestId('table-problem')?.textContent ?? null;
    type('table-name', 'Weather');
    type('table-rows', '1-3 Rain\nfog\n6-4 Sun');
    expect(problem()).toBeNull();
    fireEvent.click(screen.getByTestId('table-save'));
    expect(problem()).toContain('2 rows cannot be read: "fog", "6-4 Sun".');
    expect((screen.getByTestId('table-rows') as HTMLTextAreaElement).value).toBe('1-3 Rain\nfog\n6-4 Sun');
    type('table-rows', '1-3 Rain\n4-6 Sun');
    type('table-die', 'banana');
    expect(problem()).toBe('The die is not a roll. Try 1d20.');
    type('table-die', '1d6');
    type('table-name', 'x'.repeat(61));
    expect(problem()).toBe('A name is at most 60 characters.');
    type('table-name', 'Weather');
    expect(problem()).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('table-save'));
    expect(sent(spy)[0][2]).toMatchObject({ name: 'Weather', die: '1d6', rows: [{ range: [1, 3] }, { range: [4, 6] }] });
    expect(screen.queryByTestId('table-rows')).toBeNull();
  });

  it('a saved roll with a formula the server would refuse stays in its fields, with the reason', () => {
    const spy = seat({ rolls: { log: [] } });
    render(<DiceBody />);
    fireEvent.change(screen.getByTestId('saved-name'), { target: { value: 'Club' } });
    fireEvent.change(screen.getByTestId('saved-formula'), { target: { value: '2dd8' } });
    fireEvent.click(screen.getByTestId('saved-add'));
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId('saved-problem').textContent).toContain('That is not a roll.');
    expect((screen.getByTestId('saved-name') as HTMLInputElement).value).toBe('Club');
    fireEvent.change(screen.getByTestId('saved-formula'), { target: { value: '2d8' } });
    fireEvent.click(screen.getByTestId('saved-add'));
    expect(sent(spy)).toEqual([['rolls', 'saved-upsert', { name: 'Club', formula: '2d8' }]]);
    expect(screen.queryByTestId('saved-problem')).toBeNull();
  });

  it('drops a saved roll’s reason once both of its fields are emptied again', () => {
    seat({ rolls: { log: [] } });
    render(<DiceBody />);
    fireEvent.change(screen.getByTestId('saved-formula'), { target: { value: '2dd8' } });
    fireEvent.click(screen.getByTestId('saved-add'));
    expect(screen.getByTestId('saved-problem').textContent).toBe('The roll needs a name.');
    fireEvent.change(screen.getByTestId('saved-formula'), { target: { value: '' } });
    expect(screen.queryByTestId('saved-problem')).toBeNull();
  });

  it('deletes a table after an in-place confirm', () => {
    const spy = seat({ rolls: { log: [], tables: [{ id: 'tb', name: 'Loot', die: '1d20', rows: [{ range: [1, 20], text: 'Coins' }] }] } });
    render(<DiceBody />);
    fireEvent.click(screen.getByTestId('roll-table-delete'));
    expect(screen.getByTestId('roll-table-delete-confirm').textContent).toContain('Delete Loot?');
    fireEvent.click(screen.getByTestId('roll-table-delete-cancel'));
    expect(sent(spy)).toEqual([]);
    fireEvent.click(screen.getByTestId('roll-table-delete'));
    fireEvent.click(screen.getByTestId('roll-table-delete-yes'));
    expect(sent(spy)).toEqual([['rolls', 'table-delete', { id: 'tb' }]]);
  });

  it('a saved roll takes advantage as the typed field does, and one with no d20 leaves it alone', () => {
    const saved = [
      { id: 'a', name: 'Fire', formula: '8d6' },
      { id: 'b', name: 'Bite', formula: '1d20+4' },
    ];
    const spy = seat({ rolls: { log: [], saved } });
    useDiceSettings.setState({ adv: 'adv' });
    render(<DiceBody />);
    const [fire, bite] = screen.getAllByTestId('saved-roll-roll');
    fireEvent.click(fire);
    expect(useDiceSettings.getState().adv).toBe('adv');
    fireEvent.click(bite);
    expect(useDiceSettings.getState().adv).toBe('none');
    expect(sent(spy).map((c) => c[2])).toEqual([
      { formula: '8d6', mode: 'public', title: 'Fire' },
      { formula: '1d20+4', mode: 'public', adv: 'adv', title: 'Bite' },
    ]);
  });

  it('counts a player who rejoined once among those asked', () => {
    const old = { ...BRAM, identityId: 'p-old', connected: false };
    seat({ rolls: { log: [], requests: [request({ targets: ['p-old', BRAM.identityId, YARA.identityId], results: [] })] } }, undefined, [old, BRAM, YARA]);
    render(<DiceBody />);
    expect(screen.getByTestId('request-count').textContent).toBe('0 of 2 answered');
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
