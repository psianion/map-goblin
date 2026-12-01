import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CharacterSheet } from '../rolls/CharacterSheet';
import { useTokenInteraction } from './drag';
import { PartySheet } from './PartySheet';
import { ConditionMarks, DeathDots, LinkMark, Mark, TempStrip } from './SheetMarks';
import { TokenCards } from './TokenCard';
import { BRAM, DM, seat, sent, token, tokensState } from './playTestSeat';

beforeEach(() => useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null }));
afterEach(cleanup);

const sheet = { name: 'Nettle', id: '4711', race: 'Halfling', classes: [{ name: 'Rogue', level: 3 }], level: 3 };
const nettle = token({
  id: 'nettle',
  name: 'Nettle',
  kind: 'pc',
  defId: 'd-nettle',
  ownerId: BRAM.identityId,
  hp: { current: 17, max: 22, temp: 5 },
  ac: 15,
  conditions: ['poisoned', 'prone', 'exhaustion'],
  concentration: 'Bless',
  sheet: { ...sheet, exhaustion: 2 },
});
const willow = token({
  id: 'willow',
  name: 'Willow',
  kind: 'pc',
  ownerId: BRAM.identityId,
  hp: { current: 0, max: 17 },
  conditions: ['unconscious'],
  deathSaves: { passed: 1, failed: 1 },
  sheet: { name: 'Willow', id: '9' },
});

describe('a mark and its words', () => {
  it('names itself on hover and on keyboard focus, in the same words as its accessible name', async () => {
    render(
      <Mark words="Death saves: 1 passed, 1 failed">
        <span>dots</span>
      </Mark>,
    );
    const mark = screen.getByRole('img', { name: 'Death saves: 1 passed, 1 failed' });
    expect(mark.getAttribute('tabindex')).toBe('0');
    expect(screen.queryByText('Death saves: 1 passed, 1 failed', { selector: '[data-slot="tooltip-content"]' })).toBeNull();
    await act(async () => {
      mark.focus();
      fireEvent.focus(mark);
    });
    expect((await screen.findAllByText('Death saves: 1 passed, 1 failed')).some((el) => el.getAttribute('data-slot') === 'tooltip-content')).toBe(true);
    cleanup();
    render(
      <Mark words="Private roll">
        <span>lock</span>
      </Mark>,
    );
    const lock = screen.getByRole('img', { name: 'Private roll' });
    await act(async () => {
      fireEvent.pointerEnter(lock);
      fireEvent.mouseEnter(lock);
      fireEvent.mouseMove(lock);
    });
    expect((await screen.findAllByText('Private roll')).some((el) => el.getAttribute('data-slot') === 'tooltip-content')).toBe(true);
  });

  it('gives every condition icon, the link, the temporary strip and the death dots their words', () => {
    render(
      <>
        <ConditionMarks token={nettle} />
        <LinkMark sheet={{ ...nettle.sheet!, syncedAt: Date.now() - 120_000 }} />
        <TempStrip token={nettle} />
        <DeathDots token={willow} />
      </>,
    );
    const names = screen.getAllByRole('img').map((el) => el.getAttribute('aria-label'));
    expect(names).toEqual([
      "Poisoned · from Nettle's sheet",
      "Prone · from Nettle's sheet",
      'Concentrating on Bless',
      "Exhaustion 2 · from Nettle's sheet",
      "Follows Nettle's D&D Beyond sheet · updated 2 minutes ago",
      '5 temporary hit points',
      'Death saves: 1 passed, 1 failed',
    ].sort((a, b) => names.indexOf(a) - names.indexOf(b)));
    expect(names).toContain('Concentrating on Bless');
    expect(names.indexOf('Concentrating on Bless')).toBeLessThan(names.indexOf("Prone · from Nettle's sheet"));
  });
});

describe('where a link and a condition came from, on every surface', () => {
  const synced = token({
    id: 'nettle',
    name: 'Nettle',
    kind: 'pc',
    defId: 'd-nettle',
    ownerId: BRAM.identityId,
    hp: { current: 17, max: 22 },
    conditions: ['poisoned', 'prone'],
    sheet: { ...sheet, conditions: ['poisoned'], syncedAt: Date.now() - 120_000 },
  });

  it('reads the age of the link and each condition’s source on the character sheet', () => {
    seat({ tokens: tokensState([synced]) }, BRAM);
    render(<CharacterSheet />);
    expect(screen.getByRole('img', { name: "Follows Nettle's D&D Beyond sheet · updated 2 minutes ago" })).toBeTruthy();
    expect(screen.getByRole('img', { name: "Poisoned · from Nettle's sheet" })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Prone · set by the DM' })).toBeTruthy();
  });

  it('reads the age of the link on the token card, and as before without one', () => {
    seat({ tokens: tokensState([synced]) }, DM);
    useTokenInteraction.getState().select('nettle');
    render(<TokenCards />);
    expect(screen.getByLabelText("Follows Nettle's D&D Beyond sheet · updated 2 minutes ago")).toBeTruthy();
    cleanup();
    seat({ tokens: tokensState([{ ...synced, sheet: { ...sheet } }]) }, DM);
    render(<TokenCards />);
    expect(screen.getByLabelText("Follows Nettle's D&D Beyond sheet")).toBeTruthy();
  });
});

describe('the token card, for a character that follows a sheet', () => {
  it('says which sheet it follows, shows temporary hit points, exhaustion level and the death saves', () => {
    seat({ tokens: tokensState([nettle, willow]) }, DM);
    useTokenInteraction.getState().select('nettle');
    render(<TokenCards />);
    expect(screen.getByTestId('token-card-hp').textContent).toBe('17 / 22 HP +5 temp');
    expect(screen.getByTestId('token-card-sheet').textContent).toContain("Follows Nettle's sheet, Halfling Rogue 3");
    expect(screen.getByTestId('token-card-condition-exhaustion').textContent).toContain('Exhaustion 2');
    expect(screen.getByTestId('token-card').textContent).toContain('From the sheet. A change made here lasts until its next update.');
    cleanup();
    useTokenInteraction.getState().select('willow');
    render(<TokenCards />);
    // The card sits hidden until the camera places it beside its token.
    expect(screen.getByLabelText('Death saves: 1 passed, 1 failed')).toBeTruthy();
  });

  it('lets the DM clear concentration from the mark', () => {
    const spy = seat({ tokens: tokensState([nettle]) }, DM);
    useTokenInteraction.getState().select('nettle');
    render(<TokenCards />);
    expect(screen.getByTestId('token-card-concentration').textContent).toContain('Concentrating on Bless');
    fireEvent.click(screen.getByTestId('token-card-concentration-end'));
    expect(sent(spy)).toContainEqual(['tokens', 'clear-concentration', { defId: 'd-nettle' }]);
  });

  it('is exactly the old card for a token saved before the sheet link', () => {
    seat({ tokens: tokensState([token({ id: 'ogre', name: 'Ogre', hp: { current: 40, max: 59 }, ac: 11, conditions: ['prone'] })]) }, DM);
    useTokenInteraction.getState().select('ogre');
    render(<TokenCards />);
    expect(screen.getByTestId('token-card-hp').textContent).toBe('40 / 59 HP');
    for (const id of ['token-card-sheet', 'token-card-concentration', 'token-card-temp']) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.getByTestId('token-card').textContent).not.toContain('From the sheet');
  });
});

describe('the party', () => {
  it('gives each character its class and level, the link, temporary hit points and condition icons', () => {
    seat({ tokens: tokensState([nettle]) }, DM);
    render(<PartySheet />);
    const row = screen.getByTestId('party-row');
    expect(screen.getByTestId('party-class').textContent).toBe('Rogue 3');
    expect(row.textContent).toContain('AC 15');
    expect(row.textContent).toContain('17/22');
    expect(row.textContent).toContain('+5');
    expect(row.textContent).toContain('Concentrating, Poisoned, Prone, Exhaustion 2');
    // The row is one button: its marks are not tab stops of their own and their words are in its name.
    expect(row.querySelector('[role="img"], [tabindex]')).toBeNull();
    expect(screen.getByRole('button', { name: /Follows Nettle's D&D Beyond sheet/ })).toBe(row);
    expect(screen.getByRole('button', { name: /Poisoned · from Nettle's sheet/ })).toBe(row);
    expect(screen.getByRole('button', { name: /5 temporary hit points/ })).toBe(row);
  });

  it('still names a mark in the party row on hover', async () => {
    seat({ tokens: tokensState([nettle]) }, DM);
    render(<PartySheet />);
    const link = screen.getByTestId('party-row').querySelector('[data-mark^="Follows"]') as HTMLElement;
    await act(async () => {
      fireEvent.pointerEnter(link);
      fireEvent.mouseEnter(link);
      fireEvent.mouseMove(link);
    });
    await waitFor(() => expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toBe("Follows Nettle's D&D Beyond sheet"));
  });

  it('puts the death saves in place of the conditions of a downed character', () => {
    seat({ tokens: tokensState([willow]) }, DM);
    render(<PartySheet />);
    expect(screen.getByTestId('party-down').textContent).toContain('Down');
    const row = screen.getByTestId('party-row');
    expect(row.querySelector('[role="img"], [tabindex]')).toBeNull();
    expect(screen.getByRole('button', { name: /Death saves: 1 passed, 1 failed/ })).toBe(row);
    expect(screen.getByRole('button', { name: /Down/ })).toBe(row);
  });

  it('is the old row for a character saved before the sheet link', () => {
    seat({ tokens: tokensState([token({ id: 'bram', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 9, max: 24 }, ac: 14, conditions: ['prone'] })]) }, DM);
    render(<PartySheet />);
    const row = screen.getByTestId('party-row');
    expect(screen.queryByTestId('party-class')).toBeNull();
    expect(row.textContent).toContain('Bram');
    expect(row.textContent).toContain('9/24');
    expect(row.textContent).toContain('Prone');
    expect(within(row).queryByRole('img', { name: /Follows/ })).toBeNull();
  });
});

describe('the character sheet of a player whose character follows a sheet', () => {
  it('shows what the sheet gives, and the player ends concentration from the mark', () => {
    const spy = seat({ tokens: tokensState([nettle]) }, BRAM);
    render(<CharacterSheet />);
    expect(screen.getByTestId('character-hp').textContent).toBe('17 / 22 HP +5 temp');
    expect(screen.getByTestId('character-class').textContent).toBe('Halfling Rogue 3');
    expect(screen.getByTestId('character-conditions').textContent).toBe('Poisoned, Prone, Exhaustion 2');
    expect(screen.getByRole('img', { name: "Follows Nettle's D&D Beyond sheet" })).toBeTruthy();
    fireEvent.click(screen.getByTestId('character-concentration-end'));
    expect(sent(spy)).toContainEqual(['tokens', 'pc-sync-sheet', { sheetId: '4711', concentration: null }]);
  });

  it('shows the death saves of a downed character', () => {
    seat({ tokens: tokensState([willow]) }, BRAM);
    render(<CharacterSheet />);
    expect(screen.getByRole('img', { name: 'Death saves: 1 passed, 1 failed' })).toBeTruthy();
  });

  it('is the old sheet for a character saved before the sheet link', () => {
    seat({ tokens: tokensState([token({ id: 'bram', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 9, max: 24 }, conditions: ['prone'] })]) }, BRAM);
    render(<CharacterSheet />);
    expect(screen.getByTestId('character-hp').textContent).toBe('9 / 24 HP');
    expect(screen.getByTestId('character-conditions').textContent).toBe('Prone');
    expect(screen.queryByTestId('character-class')).toBeNull();
    expect(screen.queryByTestId('character-concentration')).toBeNull();
  });
});
