import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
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
