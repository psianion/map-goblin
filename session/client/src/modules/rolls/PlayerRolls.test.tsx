import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { RollsState } from '@dnd/mechanics/rolls';
import { useDetectedSheet } from '../../session/detectedSheet';
import { BRAM, DM, seat, sent, token, tokensState } from '../tokens/playTestSeat';
import { CharacterSheet } from './CharacterSheet';
import { PlayOverlays } from './PlayOverlays';
import { PlayerRollBar, RollChips } from './PlayerRolls';
import { beyond20State } from './dice';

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
    for (const c of ['inset-x-3', 'w-fit']) expect(bar).toContain(c);
    for (const c of ['sm:left-1/2', 'sm:right-auto', 'sm:-translate-x-1/2']) expect(bar).toContain(c);
    expect(bar).not.toContain('-translate-x-1/2');
    const row = screen.getByTestId('roll-bar-d20').parentElement!.className.split(' ');
    for (const c of ['flex-wrap', 'sm:flex-nowrap']) expect(row).toContain(c);
  });

  it('only players get the bar', () => {
    seat({ rolls: asked }, DM);
    render(<PlayOverlays />);
    expect(screen.queryByTestId('player-roll-bar')).toBeNull();
  });

  it('lights Adv and Dis only for a roll with one d20, and goes back to Normal after a roll (B2)', () => {
    const spy = seat({}, BRAM);
    render(<PlayerRollBar />);
    const field = screen.getByTestId('roll-bar-formula');
    const adv = () => screen.getByTestId('roll-bar-adv') as HTMLButtonElement;
    expect(adv().disabled).toBe(false);
    fireEvent.change(field, { target: { value: '2d6+3' } });
    expect(adv().disabled).toBe(true);
    fireEvent.change(field, { target: { value: '1d20+1d4+3' } });
    expect(adv().disabled).toBe(false);
    fireEvent.click(adv());
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(sent(spy).at(-1)).toEqual(['rolls', 'roll', { formula: '1d20+1d4+3', mode: 'public', adv: 'adv' }]);
    expect(adv().getAttribute('aria-pressed')).not.toBe('true');
    expect(screen.getByTestId('roll-bar-normal').getAttribute('aria-pressed')).toBe('true');
  });

  it('says how it reads a formula, and offers a d100 (B1)', () => {
    const spy = seat({}, BRAM);
    render(<PlayerRollBar />);
    fireEvent.change(screen.getByTestId('roll-bar-formula'), { target: { value: '1d20+1d4+3' } });
    expect(screen.getByTestId('roll-bar-reads').textContent).toBe('Reads as 1d20 + 1d4 + 3');
    fireEvent.change(screen.getByTestId('roll-bar-formula'), { target: { value: '1d20+' } });
    expect(screen.getByTestId('roll-bar-reads').textContent).toBe('Not a roll yet');
    fireEvent.click(screen.getByTestId('roll-bar-d100'));
    expect(sent(spy)).toEqual([['rolls', 'roll', { formula: '1d100', mode: 'public' }]]);
  });

  it('keeps the player\'s own saved rolls: roll one, add one, take one away (B5)', () => {
    const rolls: RollsState = { log: [], saved: [{ id: 's1', name: 'Quarterstaff', formula: '1d20+5', ownerId: BRAM.identityId }] };
    const spy = seat({ rolls }, BRAM);
    render(<PlayerRollBar />);
    fireEvent.click(screen.getByTestId('roll-bar-saved'));
    fireEvent.click(screen.getByLabelText('Save a roll with a name'));
    fireEvent.change(screen.getByTestId('roll-bar-saved-name'), { target: { value: 'Moonbeam' } });
    fireEvent.change(screen.getByTestId('roll-bar-saved-formula'), { target: { value: '2d10' } });
    fireEvent.click(screen.getByTestId('roll-bar-saved-add'));
    expect(sent(spy)).toEqual([
      ['rolls', 'roll', { formula: '1d20+5', mode: 'public', title: 'Quarterstaff' }],
      ['rolls', 'saved-upsert', { name: 'Moonbeam', formula: '2d10' }],
    ]);
    fireEvent.click(screen.getByLabelText('Save a roll with a name'));
    fireEvent.click(screen.getByLabelText('Delete Quarterstaff'));
    expect(sent(spy).at(-1)).toEqual(['rolls', 'saved-delete', { id: 's1' }]);
  });
});

// M6: a request, a trap save and initiative are answered on the rail's pill; the old cards are gone.
describe('the old prompt cards', () => {
  it('no longer render, whatever the seat owes', () => {
    seat(
      {
        rolls: asked,
        initiative: { status: 'gathering', sceneId: 'scene-1', round: 0, turn: 0, entries: [{ key: 'e1', name: 'Bram', kind: 'pc', identityId: BRAM.identityId, initiative: null }], log: [] },
        triggers: { byScene: { 'scene-1': { fired: {}, armed: {}, disabled: {}, lightOverrides: {}, lightEdits: {}, log: [], prompts: [{ id: 'p1', triggerId: 't', kind: 'trap', targetIdentityId: BRAM.identityId, text: 'Spikes', ability: 'dex', dc: 13, at: 1 }] } } },
      },
      BRAM,
    );
    render(<PlayOverlays />);
    for (const id of ['prompt-stack', 'roll-prompt', 'initiative-prompt', 'trigger-prompt']) expect(screen.queryByTestId(id)).toBeNull();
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

  it('say what was rolled and read the server\'s natural die, not the dice text (M4, A2, A3)', () => {
    const now = Date.now();
    seat({
      tokens: tokensState([token({ id: 'b', ownerId: BRAM.identityId, kind: 'pc' })]),
      rolls: {
        log: [
          { id: 'r1', at: now, identityId: BRAM.identityId, playerName: 'Sam', source: 'server', visibility: 'public', mode: 'public', total: 25, formula: '1d20+5', breakdown: '20 + 5', title: 'Longsword', nat: 20 },
          { id: 'r2', at: now, identityId: BRAM.identityId, playerName: 'Sam', source: 'server', visibility: 'public', mode: 'public', total: 21, formula: '1d20+1', breakdown: '20 + 1' },
        ],
      },
    });
    render(<RollChips />);
    const [nat, plain] = screen.getAllByTestId('roll-chip');
    expect(nat!.textContent).toBe('25Longsword');
    expect(nat!.getAttribute('data-nat')).toBe('20');
    expect(plain!.getAttribute('data-nat')).toBeNull();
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
