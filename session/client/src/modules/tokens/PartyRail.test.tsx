import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { RollEvent, RollsState } from '@dnd/mechanics/rolls';
import { useSessionStore } from '../../session/store';
import { RESULT_MS, ROLLING_MS, resetArrivals } from '../rolls/rollPills';

// How often each seat's pill is read: once per render of that seat.
const pillReads = vi.hoisted(() => new Map<string, number>());
vi.mock('../rolls/rollPills', async (importOriginal) => {
  const real = await importOriginal<typeof import('../rolls/rollPills')>();
  return {
    ...real,
    useSeatPill: (seat: Parameters<typeof real.useSeatPill>[0]) => {
      const key = seat.dm ? 'dm' : seat.ids.join(',');
      pillReads.set(key, (pillReads.get(key) ?? 0) + 1);
      return real.useSeatPill(seat);
    },
  };
});
import { openSheetNow } from '../../shell/sheets/registry';
import { useTableShell } from '../../shell/tableShell';
import { useTokenInteraction } from './drag';
import { PartyRail } from './PartyRail';
import { useTokensTab } from './tokensTabState';
import { BRAM, DM, YARA, def, seat, sent, token, tokensState } from './playTestSeat';
import './sheets';

const CASS: PlayerInfo = { identityId: 'p-cass', name: 'Cass', role: 'player', connected: true };
const PLAYERS = [DM, BRAM, YARA, CASS];
const TABLE = { started: true, paused: false, movementLocked: false, ready: {} };

const stats = {
  abilities: { str: { score: 8, mod: -1 }, dex: { score: 18, mod: 4 } },
  proficiency: 2,
  spellcasting: [{ name: 'Wizard', dc: 13, attack: 5 }],
  seen: { skills: { stealth: 7 }, initiative: 4 },
};
const nettleDef = def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId });
const nettle = token({
  id: 'nettle',
  name: 'Nettle',
  kind: 'pc',
  defId: 'd-nettle',
  ownerId: BRAM.identityId,
  hp: { current: 7, max: 22, temp: 3 },
  ac: 15,
  speed: 25,
  passive: 13,
  conditions: ['poisoned', 'prone', 'frightened'],
  concentration: 'Bless',
  sheet: { name: 'Nettle', id: '4711', url: 'https://www.dndbeyond.com/characters/4711', classes: [{ name: 'Rogue', level: 3 }], syncedAt: Date.now() - 60_000, stats },
});
const yaraDef = def({ id: 'd-yara', name: 'Yara', kind: 'pc', ownerIdentityId: YARA.identityId, hp: { current: 0, max: 17 }, deathSaves: { passed: 1, failed: 2 } });
const rolls = { log: [{ id: 'r1', at: Date.now() - 120_000, identityId: BRAM.identityId, playerName: 'Sam', source: 'dndbeyond', visibility: 'public', subject: 'Stealth', total: 21 }] };

beforeEach(() =>
  useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null, cardOpen: false, railOpen: null, railPeek: null, hoveredId: null }),
);
afterEach(cleanup);

const seats = () => screen.getAllByTestId('rail-seat');
const seatOf = (key: string) => seats().find((s) => s.dataset.key === key)!;

describe('the party rail, for the DM', () => {
  const dmTable = (extra: Record<string, unknown> = {}) =>
    seat({ tokens: tokensState([nettle], [nettleDef, yaraDef]), table: TABLE, rolls, ...extra }, DM, PLAYERS);

  it('is not there before the table starts', () => {
    seat({ tokens: tokensState([nettle], [nettleDef]), table: { ...TABLE, started: false } }, DM, PLAYERS);
    render(<PartyRail />);
    expect(screen.queryByTestId('party-rail')).toBeNull();
  });

  it('has one portrait per seat in roster order, with what each reads without opening anything', () => {
    dmTable();
    render(<PartyRail />);
    expect(seats().map((s) => s.dataset.key)).toEqual([BRAM.identityId, YARA.identityId, CASS.identityId]);
    // Nettle: a third or less is the danger hue, temporary hit points, two marks then "+2".
    const n = seatOf(BRAM.identityId);
    expect(within(n).getByTestId('rail-arc').dataset.danger).toBe('true');
    expect(within(n).getByTestId('rail-temp')).toBeTruthy();
    expect(within(n).getByTestId('rail-marks').textContent).toContain('+2');
    expect(n.textContent).toContain('Nettle, 7 of 22 hit points');
    expect(n.textContent).toContain('Concentrating on Bless');
    // Yara: away, down with her death saves, and not on the map.
    const y = seatOf(YARA.identityId);
    expect(y.dataset.away).toBe('true');
    expect(y.dataset.down).toBe('true');
    expect(y.dataset.offMap).toBe('true');
    expect(within(y).getByTestId('rail-saves')).toBeTruthy();
    expect(y.textContent).toContain('Death saves: 1 passed, 2 failed');
    expect(y.textContent).toContain('Not on the map');
    // Cass has no character.
    expect(seatOf(CASS.identityId).dataset.empty).toBe('true');
    expect(seatOf(CASS.identityId).textContent).toContain('Cass has no character');
  });

  it('hovering a portrait shows its pill and marks its token on the map; leaving clears it', async () => {
    dmTable();
    render(<PartyRail />);
    fireEvent.pointerEnter(seatOf(BRAM.identityId));
    const pill = screen.getByTestId('rail-pill');
    expect(pill.textContent).toContain('Nettle');
    expect(pill.textContent).toContain('Rogue 3');
    expect(pill.textContent).toContain('7/22');
    expect(pill.textContent).toContain('AC15');
    expect(pill.textContent).toContain('Passive13');
    expect(useTokenInteraction.getState().hoveredId).toBe('nettle');
    fireEvent.pointerLeave(seatOf(BRAM.identityId));
    await act(() => new Promise((r) => setTimeout(r, 100)));
    expect(screen.queryByTestId('rail-pill')).toBeNull();
    expect(useTokenInteraction.getState().hoveredId).toBeNull();
  });

  it('a click opens the card under the pill and selects the token with no token card; a second click shuts it', () => {
    dmTable();
    render(<PartyRail />);
    fireEvent.click(seatOf(BRAM.identityId));
    expect(useTokenInteraction.getState()).toMatchObject({ railOpen: BRAM.identityId, selectedId: 'nettle', cardOpen: false });
    const card = screen.getByTestId('rail-card');
    expect(card.textContent).toContain('Sam');
    expect(card.textContent).toContain('Synced');
    // Numbers: AC, Speed, Passive, Prof and the spell numbers; the six abilities.
    for (const word of ['AC', 'Speed', 'Passive', 'Prof', 'Spell DC', 'Spell hit']) expect(within(screen.getByTestId('rail-card-numbers')).getByText(word)).toBeTruthy();
    expect(screen.getByTestId('rail-card-abilities').textContent).toContain('+4');
    // Rolls, and the bonuses seen.
    expect(screen.getByTestId('rail-card-rolls').textContent).toContain('Stealth');
    expect(screen.getByTestId('rail-card-rolls').textContent).toContain('21');
    expect(screen.getByTestId('rail-card-seen').textContent).toContain('Stealth +7, Initiative +4');
    expect(screen.getByTestId('rail-card-concentration').textContent).toContain('Bless');
    fireEvent.click(seatOf(BRAM.identityId));
    expect(useTokenInteraction.getState().railOpen).toBeNull();
    expect(screen.queryByTestId('rail-card')).toBeNull();
  });

  it('runs the card’s actions: damage, ask for a roll, token settings, and puts a character on the map', () => {
    const spy = dmTable();
    render(<PartyRail />);
    fireEvent.click(seatOf(BRAM.identityId));
    fireEvent.change(screen.getByTestId('rail-card-amount'), { target: { value: '4' } });
    fireEvent.click(screen.getByTestId('rail-card-damage'));
    expect(sent(spy)).toContainEqual(['tokens', 'damage', { targets: ['nettle'], amount: 4 }]);
    fireEvent.click(screen.getByTestId('rail-card-settings'));
    expect(useTokensTab.getState()).toMatchObject({ view: 'party', seatId: BRAM.identityId, seatPanel: 'edit' });
    fireEvent.click(screen.getByTestId('rail-card-ask'));
    expect(useTableShell.getState().dockTab).toBe('dice');
    fireEvent.click(seatOf(YARA.identityId));
    expect(screen.queryByTestId('rail-card-find')).toBeNull();
    fireEvent.click(screen.getByTestId('rail-card-place'));
    expect(sent(spy)).toContainEqual(['tokens', 'place-pc', { defId: 'd-yara' }]);
    expect((screen.getByTestId('rail-card-sheet') as HTMLButtonElement).disabled).toBe(true);
  });

  it('says a card without a sheet holds the token’s own numbers', () => {
    seat({ tokens: tokensState([{ ...nettle, sheet: undefined }], [nettleDef]), table: TABLE }, DM, PLAYERS);
    render(<PartyRail />);
    fireEvent.click(seatOf(BRAM.identityId));
    expect(screen.getByTestId('rail-card-numbers').textContent).toContain('No sheet linked. These are the numbers set on the token.');
    expect(screen.queryByTestId('rail-card-abilities')).toBeNull();
    cleanup();
    seat({ tokens: tokensState([{ ...nettle, sheet: undefined, ac: undefined, speed: undefined, passive: undefined }], [nettleDef]), table: TABLE }, DM, PLAYERS);
    render(<PartyRail />);
    expect(screen.getByTestId('rail-card-numbers').textContent).toBe('No sheet linked, and no AC, speed or passive set on this token.');
  });

  it('an empty seat opens the Tokens tab on the Party view with its character picker', () => {
    dmTable();
    render(<PartyRail />);
    fireEvent.pointerEnter(seatOf(CASS.identityId));
    expect(screen.getByTestId('rail-pill').textContent).toContain('No character. Click to choose.');
    fireEvent.click(seatOf(CASS.identityId));
    expect(useTokensTab.getState()).toMatchObject({ view: 'party', seatId: CASS.identityId, seatPanel: 'pick' });
    expect(useTokenInteraction.getState().railOpen).toBeNull();
  });
});

describe('the party rail, for a player', () => {
  const brief = { ...nettle, hp: undefined, ac: undefined };

  it('puts their own entry first marked You, with no ring where the hit points are not sent', () => {
    seat({ tokens: tokensState([brief], [nettleDef, yaraDef]), table: TABLE }, YARA, PLAYERS);
    render(<PartyRail />);
    expect(seats()[0]!.dataset.key).toBe(YARA.identityId);
    expect(within(seats()[0]!).getByTestId('rail-you')).toBeTruthy();
    expect(within(seatOf(BRAM.identityId)).queryByTestId('rail-arc')).toBeNull();
  });

  it('shows a short pill on hover and never a card; a click frames a friend or opens their own Character sheet', () => {
    seat({ tokens: tokensState([brief], [nettleDef, yaraDef]), table: TABLE }, YARA, PLAYERS);
    render(<PartyRail />);
    fireEvent.pointerEnter(seatOf(BRAM.identityId));
    expect(screen.getByTestId('rail-pill').textContent).toContain('Sam');
    fireEvent.click(seatOf(BRAM.identityId));
    expect(screen.queryByTestId('rail-card')).toBeNull();
    fireEvent.click(seatOf(YARA.identityId));
    expect(openSheetNow()?.id).toBe('character');
  });

  it('shows a friend’s pill while the opener peeks at it', () => {
    seat({ tokens: tokensState([brief], [nettleDef, yaraDef]), table: TABLE }, YARA, PLAYERS);
    render(<PartyRail />);
    act(() => useTokenInteraction.getState().setRailPeek(BRAM.identityId));
    expect(screen.getByTestId('rail-pill').textContent).toContain('Nettle');
  });
});

// Dice rolls pass: a roll shows on the roller's portrait (A1, R12, M1, M5, R11) and costs only that seat a render.
describe('roll pills on the rail', () => {
  const rolled = (identityId: string, over: Partial<RollEvent> = {}): RollEvent => ({
    id: `r${Math.random().toString(36).slice(2)}`,
    at: Date.now(),
    identityId,
    playerName: 'Someone',
    source: 'server',
    visibility: 'public',
    mode: 'public',
    title: 'Stealth',
    formula: '1d20+3',
    breakdown: '11 + 3',
    total: 14,
    ...over,
  });
  /** One roll lands, as the server's next frame would bring it. */
  const lands = (event: RollEvent) =>
    act(() =>
      useSessionStore.setState((s) => {
        const rolls = s.session!.modules.rolls as RollsState;
        return { session: { ...s.session!, modules: { ...s.session!.modules, rolls: { ...rolls, log: [...rolls.log, event] } } } };
      }),
    );
  const rollOn = (key: string) => document.querySelector<HTMLElement>(`[data-testid="rail-roll"][data-seat="${key}"]`);

  beforeEach(() => {
    resetArrivals();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('opens on the roller\'s portrait, holds, folds, and leaves the total as a badge until the next roll', () => {
    seat({ tokens: tokensState([nettle], [nettleDef, yaraDef]), table: TABLE, rolls: { log: [] } }, DM, PLAYERS);
    render(<PartyRail />);
    lands(rolled(BRAM.identityId));
    expect(rollOn(BRAM.identityId)?.querySelector('[data-testid="roll-pill"]')?.getAttribute('data-state')).toBe('rolling');
    act(() => void vi.advanceTimersByTime(ROLLING_MS));
    expect(rollOn(BRAM.identityId)?.textContent).toContain('14');
    expect(within(seatOf(BRAM.identityId)).queryByTestId('rail-badge')).toBeNull();
    act(() => void vi.advanceTimersByTime(RESULT_MS));
    expect(rollOn(BRAM.identityId)).toBeNull();
    expect(within(seatOf(BRAM.identityId)).getByTestId('rail-badge').textContent).toBe('14');
    // Still there a minute on: the badge stays until that seat rolls again.
    act(() => void vi.advanceTimersByTime(60_000));
    expect(within(seatOf(BRAM.identityId)).getByTestId('rail-badge').textContent).toBe('14');
  });

  it('M5: hovering a portrait with a roll showing does not swap it for the name pill', () => {
    seat({ tokens: tokensState([nettle], [nettleDef, yaraDef]), table: TABLE, rolls: { log: [] } }, DM, PLAYERS);
    render(<PartyRail />);
    lands(rolled(BRAM.identityId));
    act(() => void vi.advanceTimersByTime(ROLLING_MS));
    fireEvent.pointerEnter(seatOf(BRAM.identityId));
    expect(screen.queryByTestId('rail-pill')).toBeNull();
    expect(rollOn(BRAM.identityId)).not.toBeNull();
    // Once the roll folds, the name pill comes back under the same pointer.
    act(() => void vi.advanceTimersByTime(RESULT_MS));
    expect(screen.getByTestId('rail-pill').textContent).toContain('Nettle');
  });

  it('R11: the DM\'s portrait at the rail\'s foot carries the DM\'s own rolls, for a player too', () => {
    seat({ tokens: tokensState([nettle], [nettleDef, yaraDef]), table: TABLE, rolls: { log: [] } }, BRAM, PLAYERS);
    render(<PartyRail />);
    expect(screen.getByTestId('rail-dm')).toBeTruthy();
    lands(rolled(DM.identityId, { title: 'Scimitar', total: 6 }));
    act(() => void vi.advanceTimersByTime(ROLLING_MS));
    expect(rollOn('dm:')?.textContent).toContain('Scimitar');
    expect(rollOn(BRAM.identityId)).toBeNull();
  });

  it('a roll from before the rail looked shows no pill, only its badge', () => {
    seat({ tokens: tokensState([nettle], [nettleDef, yaraDef]), table: TABLE, rolls: { log: [rolled(BRAM.identityId, { total: 9 })] } }, DM, PLAYERS);
    render(<PartyRail />);
    expect(rollOn(BRAM.identityId)).toBeNull();
    expect(within(seatOf(BRAM.identityId)).getByTestId('rail-badge').textContent).toBe('9');
  });

  it('speed guard: one roll re-renders only the roller\'s seat, in a party of 6', () => {
    const party: PlayerInfo[] = Array.from({ length: 6 }, (_, i) => ({ identityId: `p-${i}`, name: `Player ${i}`, role: 'player', connected: true }));
    seat({ tokens: tokensState([]), table: TABLE, rolls: { log: [] } }, DM, [DM, ...party]);
    render(<PartyRail />);
    pillReads.clear();
    lands(rolled('p-3'));
    expect([...pillReads.keys()]).toEqual(['p-3']);
    // The beat turning into the result is that seat's own timer, not a render of the rest.
    pillReads.clear();
    act(() => void vi.advanceTimersByTime(ROLLING_MS));
    expect([...pillReads.keys()]).toEqual(['p-3']);
  });
});
