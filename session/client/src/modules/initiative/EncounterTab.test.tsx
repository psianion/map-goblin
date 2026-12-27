import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import { useSessionStore } from '../../session/store';
import { useTokenInteraction } from '../tokens/drag';
import { BRAM, DM, seat, sent, token, tokensState } from '../tokens/playTestSeat';
import { EncounterBody } from './EncounterTab';
import { rollForNpcs } from './combat';
import { useEncounterPick } from './selection';
import { effectEndedText, encounterContext, encounterOnMap } from './encounterDock';
import { combatBarOf } from './useCombatBar';
import { resetScenePrep } from '../triggers/scenePrep';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), error: vi.fn() } }));
const { prep } = vi.hoisted(() => ({ prep: { answer: () => Promise.resolve({ prep: null, resolved: [], resolvedNotes: [] }) as Promise<unknown> } }));
vi.mock('../../session/auth', () => ({ getScenePrep: () => prep.answer() }));

beforeEach(() => {
  resetScenePrep();
  useTokenInteraction.setState({ selectedId: null, selectedIds: [] });
  useEncounterPick.getState().clear();
});
afterEach(cleanup);

const bram = token({ id: 'bram', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 20, max: 24 } });
const ogre = token({ id: 'ogre', name: 'Ogre', x: 6.5, y: 4.5, hp: { current: 59, max: 59 }, effects: [{ name: 'Hold', roundsLeft: 2 }] });

function running(turn = 0): InitiativeState {
  return {
    status: 'running',
    sceneId: 'scene-1',
    round: 3,
    turn,
    entries: [
      { key: 'e1', name: 'Bram', kind: 'pc', tokenId: 'bram', identityId: BRAM.identityId, initiative: 15 },
      { key: 'e2', name: 'Ogre', kind: 'npc', tokenId: 'ogre', initiative: 8 },
    ],
    log: [],
  };
}

/** The tab's zones, in order. */
const zones = () => screen.getAllByRole('region').map((z) => z.getAttribute('aria-label'));

describe('Encounter tab', () => {
  it('has the zones of where the fight stands, and no prepped ones while it runs', () => {
    seat({ tokens: tokensState([bram, ogre]) });
    render(<EncounterBody />);
    expect(zones()).toEqual(['Who fights', 'Start', 'Selected', 'Effects', 'Prepped']);
    const gathering: InitiativeState = { ...running(), status: 'gathering', entries: running().entries.map((e, i) => ({ ...e, initiative: i ? null : 15 })) };
    act(() => void seat({ tokens: tokensState([bram, ogre]), initiative: gathering }));
    expect(zones()).toEqual(['Fight', 'Turn order', 'Selected', 'Effects']);
    expect(screen.getByText('1 of 2 have rolled')).toBeTruthy();
    expect(screen.getAllByTestId('order-row').map((r) => /Not rolled yet|Rolled/.exec(r.textContent ?? '')?.[0])).toEqual(['Rolled', 'Not rolled yet']);
    act(() => void seat({ tokens: tokensState([bram, ogre]), initiative: running() }));
    expect(zones()).toEqual(['Fight', 'Turn order', 'Selected', 'Effects']);
    expect(screen.getByText('2 in the order')).toBeTruthy();
  });

  it('lists every shown token, ticked, and Start encounter starts with the ticked ones', () => {
    const lurker = token({ id: 'lurker', name: 'Lurker', hidden: true });
    const spy = seat({ tokens: tokensState([bram, ogre, lurker]), initiative: { status: 'idle', sceneId: null, round: 0, turn: 0, entries: [], log: [] } });
    render(<EncounterBody />);
    // The hidden one never listed.
    expect(screen.getAllByTestId('encounter-pick-row').map((r) => r.textContent)).toEqual(['Bram', 'Ogre']);
    expect(screen.getByTestId('encounter-start-with').textContent).toBe('With the 2 ticked.');
    fireEvent.click(screen.getByTestId('encounter-start'));
    expect(sent(spy)).toEqual([
      [
        'initiative',
        'start',
        {
          sceneId: 'scene-1',
          entries: [
            { name: 'Bram', kind: 'pc', tokenId: 'bram', identityId: BRAM.identityId },
            { name: 'Ogre', kind: 'npc', tokenId: 'ogre' },
          ],
        },
      ],
    ]);
  });

  it('a marked area lists only who stands in it, and an untick leaves one out', () => {
    const spy = seat({ tokens: tokensState([bram, ogre]), initiative: { status: 'idle', sceneId: null, round: 0, turn: 0, entries: [], log: [] } });
    render(<EncounterBody />);
    act(() => useEncounterPick.setState({ area: { x0: Math.floor(bram.x), y0: Math.floor(bram.y), x1: Math.floor(bram.x), y1: Math.floor(bram.y) }, picked: {} }));
    expect(screen.getAllByTestId('encounter-pick-row').map((r) => r.textContent)).toEqual(['Bram']);
    expect(screen.getByTestId('encounter-mark').textContent).toBe('Mark again');
    // Whole floor lets go of the area and the ticks.
    act(() => useEncounterPick.getState().togglePicked('bram'));
    fireEvent.click(screen.getByTestId('encounter-whole-floor'));
    expect(useEncounterPick.getState()).toMatchObject({ area: null, picked: {} });
    expect(screen.queryByTestId('encounter-whole-floor')).toBeNull();
    fireEvent.click(within(screen.getAllByTestId('encounter-pick-row')[0]).getByRole('checkbox'));
    fireEvent.click(screen.getByTestId('encounter-start'));
    expect(sent(spy)).toEqual([['initiative', 'start', { sceneId: 'scene-1', entries: [{ name: 'Ogre', kind: 'npc', tokenId: 'ogre' }] }]]);
    // Cleared after Start.
    expect(useEncounterPick.getState()).toMatchObject({ area: null, picked: {} });
  });

  it('shows the round, leaves the turns to the turn bar, and End asks first', () => {
    const spy = seat({ tokens: tokensState([bram, ogre]), initiative: running() });
    render(<EncounterBody />);
    expect(screen.getByTestId('encounter-round').textContent).toBe('Round 3');
    expect(screen.queryByRole('button', { name: /Next|Previous/ })).toBeNull();
    fireEvent.click(screen.getByTestId('encounter-end'));
    expect(sent(spy)).toEqual([]);
    fireEvent.click(screen.getByTestId('encounter-end-cancel'));
    expect(screen.queryByTestId('encounter-end-confirm')).toBeNull();
    fireEvent.click(screen.getByTestId('encounter-end'));
    fireEvent.click(screen.getByTestId('encounter-end-confirm'));
    expect(sent(spy)).toEqual([['initiative', 'end', {}]]);
  });

  it('takes the End question back when the tab is put out of sight, and keeps a half-typed effect', () => {
    seat({ tokens: tokensState([bram, ogre]), initiative: running() });
    const tab = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <EncounterBody />
      </Activity>
    );
    const { rerender } = render(tab('visible'));
    fireEvent.click(screen.getByTestId('encounter-end'));
    fireEvent.change(screen.getByTestId('effect-name'), { target: { value: 'Bless' } });
    rerender(tab('hidden'));
    rerender(tab('visible'));
    expect(screen.queryByTestId('encounter-end-confirm')).toBeNull();
    expect((screen.getByTestId('effect-name') as HTMLInputElement).value).toBe('Bless');
  });

  it('Add opens every condition over the dock, the selection’s marked, and leaves the hit points where they are', async () => {
    const spy = seat({ tokens: tokensState([{ ...ogre, conditions: ['prone'] }]) });
    useTokenInteraction.getState().selectMany(['ogre']);
    render(<EncounterBody />);
    const shown = () => [...screen.getByTestId('encounter-conditions').querySelectorAll('[data-testid^="encounter-condition-"]')].map((c) => c.textContent);
    fireEvent.change(screen.getByTestId('encounter-amount'), { target: { value: '6' } });
    expect(shown()).toEqual(['Prone', 'Add']);
    fireEvent.click(screen.getByTestId('encounter-condition-add'));
    const picker = await screen.findByTestId('encounter-condition-picker');
    const all = within(picker).getAllByRole('button');
    expect(all).toHaveLength(11);
    expect(all.filter((c) => c.getAttribute('aria-pressed') === 'true').map((c) => c.textContent)).toEqual(['Prone']);
    fireEvent.click(screen.getByTestId('encounter-pick-condition-stunned'));
    fireEvent.click(screen.getByTestId('encounter-pick-condition-prone'));
    expect(sent(spy)).toEqual([
      ['tokens', 'set-condition', { targets: ['ogre'], name: 'stunned', on: true }],
      ['tokens', 'set-condition', { targets: ['ogre'], name: 'prone', on: false }],
    ]);
    // Open until it is closed, and only itself: the zone keeps its own.
    expect(screen.getByTestId('encounter-condition-picker')).toBeTruthy();
    expect(shown()).toEqual(['Prone', 'Add']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('encounter-condition-picker')).toBeNull());
    expect((screen.getByTestId('encounter-amount') as HTMLInputElement).value).toBe('6');
  });

  it('damages the selection with half on save and adds an effect timer to it', () => {
    const spy = seat({ tokens: tokensState([bram, ogre]), initiative: running() });
    useTokenInteraction.getState().selectMany(['ogre']);
    render(<EncounterBody />);
    fireEvent.change(screen.getByTestId('encounter-amount'), { target: { value: '11' } });
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByTestId('encounter-damage'));
    fireEvent.change(screen.getByTestId('effect-name'), { target: { value: 'Bless' } });
    fireEvent.change(screen.getByTestId('effect-rounds'), { target: { value: '10' } });
    fireEvent.click(screen.getByTestId('effect-add'));
    expect(sent(spy)).toEqual([
      ['tokens', 'damage', { targets: ['ogre'], amount: 11, half: true }],
      ['tokens', 'set-effect', { targets: ['ogre'], name: 'Bless', rounds: 10 }],
    ]);
    expect(screen.getAllByTestId('effect-row')[0].textContent).toBe('HoldOgre2 rd');
  });

  it('keeps the half-made tick list through a tab switch, and says who is left out as hidden', () => {
    const lurker = token({ id: 'lurker', name: 'Lurker', hidden: true });
    seat({ tokens: tokensState([bram, ogre, lurker]) });
    const { unmount } = render(<EncounterBody />);
    fireEvent.click(within(screen.getAllByTestId('encounter-pick-row')[0]).getByRole('checkbox'));
    unmount();
    render(<EncounterBody />);
    expect(screen.getByTestId('encounter-start-with').textContent).toBe('With the 1 ticked.');
    expect(screen.getByTestId('encounter-pick-hidden').textContent).toBe('1 hidden token left out. Add it from its own card.');
    fireEvent.click(within(screen.getAllByTestId('encounter-pick-row')[1]).getByRole('checkbox'));
    expect((screen.getByTestId('encounter-start') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('encounter-start-with').textContent).toBe('Tick at least one to start.');
  });

  it('says why Start is off', () => {
    seat({ tokens: tokensState([]) });
    render(<EncounterBody />);
    expect((screen.getByTestId('encounter-start') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('encounter-start-with').textContent).toBe('Nobody to start with.');
    expect(screen.getByTestId('encounter-pick-none').textContent).toBe('No token stands on this floor. Place one to start.');
    act(() => void seat({ tokens: tokensState([{ ...ogre, hidden: true }]) }));
    expect(screen.getByTestId('encounter-pick-none').textContent).toBe('Every token on this floor is hidden. Show one to start.');
  });

  it('a fight left running on another scene names it, and offers only its end', () => {
    const spy = seat({ tokens: tokensState([bram, ogre]), initiative: { ...running(), sceneId: 'scene-2' } });
    useSessionStore.setState((s) => ({ session: { ...s.session!, scenes: [...s.session!.scenes, { id: 'scene-2', name: 'The Warren', mapId: 'm2' }] } }));
    render(<EncounterBody />);
    expect(screen.getByTestId('order-empty').textContent).toBe('The encounter is still running on The Warren.');
    expect(zones()).toEqual(['Fight', 'Selected', 'Effects', 'Prepped']);
    expect(screen.queryByTestId('encounter-roll-npcs')).toBeNull();
    fireEvent.click(screen.getByTestId('encounter-end'));
    fireEvent.click(screen.getByTestId('encounter-end-confirm'));
    expect(sent(spy)).toEqual([['initiative', 'end', {}]]);
  });

  it('says why an effect cannot be added, and keeps what was typed', () => {
    const spy = seat({ tokens: tokensState([bram, ogre]) });
    render(<EncounterBody />);
    const why = () => screen.queryByTestId('effect-why')?.textContent ?? null;
    const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
    expect(why()).toBe('Select a token first.');
    act(() => useTokenInteraction.getState().selectMany(['bram']));
    type('effect-name', 'Bless');
    for (const bad of ['0', '1000', 'ten']) {
      type('effect-rounds', bad);
      expect(why()).toBe('Rounds from 1 to 999.');
      expect((screen.getByTestId('effect-add') as HTMLButtonElement).disabled).toBe(true);
    }
    type('effect-rounds', '10');
    type('effect-name', 'x'.repeat(41));
    expect(why()).toBe('A name is at most 40 characters.');
    expect(sent(spy)).toEqual([]);
    type('effect-name', 'Bless');
    expect(why()).toBeNull();
    fireEvent.click(screen.getByTestId('effect-add'));
    expect(sent(spy)).toHaveLength(1);
    expect((screen.getByTestId('effect-name') as HTMLInputElement).value).toBe('');
  });

  it('an initiative out of range says the range and stays to be fixed', () => {
    const spy = seat({ tokens: tokensState([bram, ogre]), initiative: running() });
    render(<EncounterBody />);
    const field = screen.getByLabelText("Ogre's initiative") as HTMLInputElement;
    fireEvent.change(field, { target: { value: '1000' } });
    fireEvent.blur(field);
    expect(field.value).toBe('1000');
    expect(screen.getByTestId('order-row-range').textContent).toBe('From -99 to 999');
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    expect(field.value).toBe('8');
    fireEvent.change(field, { target: { value: '-3' } });
    fireEvent.blur(field);
    expect(sent(spy)).toEqual([['initiative', 'set', { key: 'e2', value: -3 }]]);
  });

  it('the prepped row loads, fails with a way to try again, and spawns', async () => {
    prep.answer = () => Promise.reject(new Error('500'));
    const spy = seat({ tokens: tokensState([]) });
    render(<EncounterBody />);
    expect(screen.getByText('Loading…')).toBeTruthy();
    const encounter = { name: 'Hall guards', monsters: [{ id: 'm', name: 'Goblin', count: 2 }] };
    prep.answer = () => Promise.resolve({ prep: { triggers: [], notes: [], rooms: [{ roomId: 'r1', encounter }] }, resolved: [], resolvedRooms: [{ roomId: 'r1' }] });
    fireEvent.click(await screen.findByTestId('prepped-retry'));
    fireEvent.click(await screen.findByTestId('encounter-prepped-spawn'));
    // The room is not on the loaded map: no place is made up for it.
    expect(screen.queryByTestId('encounter-prepped-place')).toBeNull();
    expect(sent(spy)).toEqual([['triggers', 'spawn-encounter', { sceneId: 'scene-1', roomId: 'r1' }]]);
  });

  it('Roll for NPCs gives every unrolled NPC a d20 and leaves PCs to their players', () => {
    const spy = seat({});
    const state: InitiativeState = { ...running(), status: 'gathering', entries: running().entries.map((e) => ({ ...e, initiative: null })) };
    rollForNpcs(state, () => 0.5);
    expect(sent(spy)).toEqual([['initiative', 'set', { key: 'e2', value: 11 }]]);
  });

  it('the order marks whose turn it is, reads hit points low as the rail does, and a card selects its token', () => {
    const hurt = { ...ogre, hp: { current: 9, max: 59 }, conditions: ['prone', 'stunned', 'blinded'] };
    seat({ tokens: tokensState([bram, hurt]), initiative: running(1) });
    render(<EncounterBody />);
    const rows = screen.getAllByTestId('order-row');
    expect(rows.map((r) => r.getAttribute('data-current'))).toEqual([null, 'true']);
    expect(within(rows[0]!).getByText('20/24').className).not.toContain('text-danger');
    expect(within(rows[1]!).getByText('9/59').className).toContain('text-danger');
    expect(within(rows[1]!).getAllByRole('img')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Select Ogre' }));
    expect(useTokenInteraction.getState().selectedIds).toEqual(['ogre']);
    expect(screen.getByTestId('encounter-amount')).toBeTruthy();
  });
});

describe('combat bar data', () => {
  it('orders chips, marks the current, and gives End turn to its player only', () => {
    const tokens = tokensState([bram, ogre]);
    const asBram = combatBarOf(running(0), tokens, 'scene-1', { identityId: BRAM.identityId, role: 'player' });
    expect(asBram).toMatchObject({ active: true, current: 0, round: 3, canAdvance: false, isMyTurn: true });
    expect(asBram.order.map((c) => [c.name, c.current, c.hp])).toEqual([
      ['Bram', true, 20 / 24],
      ['Ogre', false, 1],
    ]);
    expect(combatBarOf(running(1), tokens, 'scene-1', { identityId: BRAM.identityId, role: 'player' }).isMyTurn).toBe(false);
    expect(combatBarOf(running(0), tokens, 'scene-1', { identityId: DM.identityId, role: 'dm' })).toMatchObject({ canAdvance: true, isMyTurn: false });
    expect(combatBarOf(running(0), tokens, 'other-scene', null).active).toBe(false);
    // A combatant the player is not sent has the turn: the order shows, nobody is current.
    const unseenTurn = combatBarOf(running(-1), tokens, 'scene-1', { identityId: BRAM.identityId, role: 'player' });
    expect(unseenTurn).toMatchObject({ active: true, current: -1, isMyTurn: false });
    expect(unseenTurn.order.some((c) => c.current)).toBe(false);
  });

  it('tags a combatant on another floor than the viewed one, and carries the DM’s unseen mark', () => {
    const levels = [{ id: 'up', name: 'Attic' }, { id: 'ground', name: 'Level 1' }];
    const tokens = tokensState([bram, { ...ogre, levelId: 'up' }]);
    const state = running(0);
    state.entries[1] = { ...state.entries[1]!, unseen: true };
    const dm = { identityId: DM.identityId, role: 'dm' as const };
    const bar = combatBarOf(state, tokens, 'scene-1', dm, levels, 'ground');
    expect(bar.order.map((c) => [c.name, c.floor, c.unseen])).toEqual([
      ['Bram', null, false],
      ['Ogre', 'Attic', true],
    ]);
    // One floor, or none viewed: no tags.
    expect(combatBarOf(state, tokens, 'scene-1', dm).order.map((c) => c.floor)).toEqual([null, null]);
  });

  it('next, previous and endTurn send their commands', () => {
    const spy = seat({});
    const bar = combatBarOf(running(), undefined, 'scene-1', null);
    bar.next();
    bar.previous();
    bar.endTurn();
    expect(sent(spy).map((c) => c[1])).toEqual(['next', 'previous', 'end-turn']);
  });
});

describe('encounter dock hooks', () => {
  it('context says the round and whose turn', () => {
    seat({ initiative: running(1) });
    expect(encounterContext()).toBe("Round 3 · Ogre's turn");
  });

  it('toasts each timer the round ran out', async () => {
    const { notify } = await import('@dnd/ui/toast');
    seat({});
    const stop = encounterOnMap();
    useSessionStore.setState({ effectsEnded: { sceneId: 'scene-1', ended: [{ tokenId: 'b', tokenName: 'Bram', name: 'Bless' }], at: 1 } });
    expect(notify.info).toHaveBeenCalledWith(effectEndedText({ tokenName: 'Bram', name: 'Bless' }));
    stop();
  });
});

describe('End turn after a late claim', () => {
  it('goes to the seat holding the token now, not the identity stored on the entry', () => {
    const state = running(0);
    state.entries[0] = { ...state.entries[0], identityId: undefined };
    const unclaimed = tokensState([{ ...bram, ownerId: null }, ogre]);
    expect(combatBarOf(state, unclaimed, 'scene-1', { identityId: BRAM.identityId, role: 'player' }).isMyTurn).toBe(false);
    const claimed = tokensState([bram, ogre]);
    expect(combatBarOf(state, claimed, 'scene-1', { identityId: BRAM.identityId, role: 'player' }).isMyTurn).toBe(true);
  });
});
