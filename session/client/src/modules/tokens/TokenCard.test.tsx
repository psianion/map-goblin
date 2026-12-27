import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { notify } from '@dnd/ui/toast';
import { useTableShell } from '../../shell/tableShell';
import { useTokenInteraction } from './drag';
import { TokenCards } from './TokenCard';
import { DEFAULT_LIGHT } from './sight';
import { useTokensTab } from './tokensTabState';
import { BRAM, DM, YARA, def, seat, sent, token, tokensState } from './playTestSeat';

beforeEach(() => useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null, cardOpen: false, railOpen: null }));
afterEach(cleanup);

const ogre = token({ id: 'ogre', name: 'Ogre', hp: { current: 40, max: 59 }, ac: 11 });
const bram = token({ id: 'bram', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 9, max: 24 }, conditions: ['prone'] });
const yara = token({ id: 'yara', name: 'Yara', kind: 'pc', ownerId: YARA.identityId });

describe('token card', () => {
  it('shows nothing until a token is opened, and nothing for a token only selected', () => {
    seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().select('ogre');
    render(<TokenCards />);
    expect(screen.queryByTestId('token-card')).toBeNull();
  });

  it('shows name, kind, HP and AC in the pill, and damages and heals the token', () => {
    const spy = seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    expect(screen.getByTestId('token-card-kind').textContent).toBe('Monster');
    expect(screen.getByTestId('token-card').textContent).toContain('40/59');
    expect(screen.getByTestId('token-card').textContent).toContain('AC11');
    expect(screen.getByTestId('token-card-hp').textContent).toBe('40 / 59');
    fireEvent.change(screen.getByTestId('token-card-amount'), { target: { value: '7' } });
    fireEvent.click(screen.getByTestId('token-card-damage'));
    fireEvent.change(screen.getByTestId('token-card-amount'), { target: { value: '3' } });
    fireEvent.click(screen.getByTestId('token-card-heal'));
    expect(sent(spy)).toEqual([
      ['tokens', 'damage', { targets: ['ogre'], amount: 7 }],
      ['tokens', 'heal', { targets: ['ogre'], amount: 3 }],
    ]);
  });

  it('adds a condition from the catalogue, hides, adds to the fight and deletes', () => {
    const spy = seat({ tokens: tokensState([ogre]), initiative: { status: 'idle', sceneId: null, round: 0, turn: 0, entries: [], log: [] } });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    fireEvent.click(screen.getByTestId('token-card-condition-add'));
    fireEvent.click(screen.getByTestId('token-card-condition-restrained'));
    fireEvent.click(screen.getByTestId('token-card-hide'));
    expect(screen.getByTestId('token-card-add-combat').textContent).toBe('Add to the fight');
    fireEvent.click(screen.getByTestId('token-card-add-combat'));
    fireEvent.click(screen.getByTestId('token-card-delete'));
    expect(sent(spy)).toEqual([
      ['tokens', 'set-condition', { targets: ['ogre'], name: 'restrained', on: true }],
      ['tokens', 'hide', { id: 'ogre', hidden: true }],
      ['initiative', 'start', { sceneId: 'scene-1', entries: [{ name: 'Ogre', kind: 'npc', tokenId: 'ogre' }] }],
      ['tokens', 'delete', { id: 'ogre' }],
    ]);
    expect(useTokenInteraction.getState().selectedId).toBeNull();
  });

  it('turns the light a monster carries on and off, on the token itself', () => {
    const spy = seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    const light = () => screen.getByTestId('token-card-light');
    expect(document.getElementById(light().getAttribute('aria-labelledby')!)?.textContent).toBe('Carries a light');
    expect(light().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(light());
    act(() => void seat({ tokens: tokensState([{ ...ogre, light: DEFAULT_LIGHT }]) }).mockImplementation(spy));
    expect(light().getAttribute('aria-checked')).toBe('true');
    fireEvent.click(light());
    expect(sent(spy)).toEqual([
      ['tokens', 'update', { id: 'ogre', light: DEFAULT_LIGHT }],
      ['tokens', 'update', { id: 'ogre', light: null }],
    ]);
  });

  it('a token with no type takes a picture on its own card; one with a type is left to the type editor', async () => {
    const spy = seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    fireEvent.click(screen.getByTestId('token-card-picture'));
    // The same card, its actions gone while the picture is open.
    expect(screen.getByTestId('token-card').contains(screen.getByTestId('token-art-editor'))).toBe(true);
    expect(screen.queryByTestId('token-card-delete')).toBeNull();
    fireEvent.click(screen.getByTestId('token-art-cancel'));
    expect(screen.queryByTestId('token-art-editor')).toBeNull();
    fireEvent.click(screen.getByTestId('token-card-picture'));
    fireEvent.click(screen.getByTestId('token-art-save'));
    // A ring nobody touched is not written.
    await waitFor(() => expect(sent(spy)).toEqual([['tokens', 'update', { id: 'ogre', imageAssetId: null }]]));
    expect(screen.queryByTestId('token-art-editor')).toBeNull();
    fireEvent.click(screen.getByTestId('token-card-picture'));
    fireEvent.click(screen.getByTestId('token-art-ring-none'));
    fireEvent.click(screen.getByTestId('token-art-save'));
    await waitFor(() => expect(sent(spy)[1]).toEqual(['tokens', 'update', { id: 'ogre', imageAssetId: null, ring: 'none' }]));

    const typed = token({ id: 'gob', name: 'Goblin', defId: 'goblin' });
    act(() => void seat({ tokens: tokensState([typed], [def({ id: 'goblin', name: 'Goblin' })]) }));
    act(() => useTokenInteraction.getState().openCard('gob'));
    expect(screen.getByTestId('token-card').textContent).toContain('Goblin');
    expect(screen.queryByTestId('token-card-picture')).toBeNull();
    // Its type deleted since: it has none to take one from either.
    act(() => void seat({ tokens: tokensState([typed]) }));
    expect(screen.getByTestId('token-card-picture')).toBeTruthy();
  });

  it('keeps play actions only: no Owner, Nameplate, HP bar, Level or Frame', () => {
    seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    const card = screen.getByTestId('token-card');
    for (const gone of ['Owner', 'Nameplate', 'HP bar', 'Level', 'Frame', 'Edit token type']) {
      expect(card.textContent).not.toContain(gone);
      expect(screen.queryByLabelText(gone)).toBeNull();
    }
  });

  it('Token settings opens the Tokens tab on the map view with this token picked; Close shuts the card', () => {
    seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    fireEvent.click(screen.getByTestId('token-card-settings'));
    expect(useTokensTab.getState().view).toBe('map');
    expect(useTableShell.getState().dockTab).toBe('tokens');
    expect(useTokenInteraction.getState()).toMatchObject({ selectedId: 'ogre', cardOpen: false });
    cleanup();
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    fireEvent.click(screen.getByTestId('token-card-close'));
    expect(useTokenInteraction.getState().cardOpen).toBe(false);
  });

  it('a condition already on shows as a chip and a click takes it off', () => {
    const spy = seat({ tokens: tokensState([bram]) });
    useTokenInteraction.getState().openCard('bram');
    render(<TokenCards />);
    fireEvent.click(screen.getByTestId('token-card-condition-prone'));
    expect(sent(spy)).toEqual([['tokens', 'set-condition', { targets: ['bram'], name: 'prone', on: false }]]);
  });

  it('a player gets their own card only: Edit my token unfolds in place and saves; no Claim, no Held by', async () => {
    const spy = seat({ tokens: tokensState([ogre, bram, yara]) }, BRAM);
    for (const id of ['ogre', 'yara']) {
      useTokenInteraction.getState().openCard(id);
      render(<TokenCards />);
      expect(screen.queryByTestId('token-card')).toBeNull();
      cleanup();
    }
    useTokenInteraction.getState().openCard('bram');
    render(<TokenCards />);
    expect(screen.queryByTestId('token-card-claim')).toBeNull();
    expect(screen.queryByTestId('token-art-editor')).toBeNull();
    fireEvent.click(screen.getByTestId('token-card-edit-mine'));
    expect(screen.queryByTestId('token-card-edit-mine')).toBeNull();
    // The same card, wider: the editor is inside it, not in a second box.
    expect(screen.getByTestId('token-card').contains(screen.getByTestId('token-art-editor'))).toBe(true);
    fireEvent.click(screen.getByTestId('token-art-ring-none'));
    fireEvent.click(screen.getByTestId('token-art-save'));
    await waitFor(() => expect(sent(spy)[0]).toEqual(['tokens', 'pc-update', { imageAssetId: null, ring: 'none' }]));
  });

  it('never shows during a drag', () => {
    seat({ tokens: tokensState([ogre]) });
    useTokenInteraction.getState().openCard('ogre');
    useTokenInteraction.setState({ draggingId: 'ogre' });
    render(<TokenCards />);
    expect(screen.queryByTestId('token-card')).toBeNull();
  });
});

describe('group card', () => {
  it('opens for two or more, damages all with half on save, and sets conditions on all', () => {
    const spy = seat({ tokens: tokensState([ogre, bram]) }, DM);
    useTokenInteraction.getState().selectMany(['ogre', 'bram']);
    useTokenInteraction.getState().setCardOpen(true);
    render(<TokenCards />);
    expect(screen.getByTestId('group-card').textContent).toContain('2 selected');
    expect(screen.getByTestId('group-card').textContent).toContain('Ogre, Bram');
    fireEvent.change(screen.getByTestId('group-card-amount'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('switch', { hidden: true }));
    fireEvent.click(screen.getByTestId('group-card-damage'));
    fireEvent.click(screen.getByTestId('group-card-condition-add'));
    fireEvent.click(screen.getByTestId('group-card-condition-prone'));
    fireEvent.click(screen.getByTestId('group-card-hide'));
    expect(sent(spy)).toEqual([
      ['tokens', 'damage', { targets: ['ogre', 'bram'], amount: 9, half: true }],
      ['tokens', 'set-condition', { targets: ['ogre', 'bram'], name: 'prone', on: true }],
      ['tokens', 'hide', { id: 'ogre', hidden: true }],
      ['tokens', 'hide', { id: 'bram', hidden: true }],
    ]);
  });

  it('takes Half on save for one hit, says who was skipped, and why nothing can be hit', () => {
    const info = vi.spyOn(notify, 'info').mockImplementation(() => '');
    const rat = token({ id: 'rat', name: 'Rat' });
    const spy = seat({ tokens: tokensState([ogre, rat]) }, DM);
    useTokenInteraction.getState().selectMany(['ogre', 'rat']);
    useTokenInteraction.getState().setCardOpen(true);
    render(<TokenCards />);
    const hit = (amount: string) => {
      fireEvent.change(screen.getByTestId('group-card-amount'), { target: { value: amount } });
      fireEvent.click(screen.getByTestId('group-card-damage'));
    };
    fireEvent.click(screen.getByRole('switch', { hidden: true }));
    hit('9');
    hit('4');
    expect(sent(spy).map((c) => c[2])).toEqual([{ targets: ['ogre'], amount: 9, half: true }, { targets: ['ogre'], amount: 4 }]);
    expect(info).toHaveBeenLastCalledWith('Skipped 1 token with no hit points.');
    act(() => useTokenInteraction.setState({ selectedIds: ['rat', 'moss'], selectedId: 'moss' }));
    act(() => void seat({ tokens: tokensState([rat, token({ id: 'moss', name: 'Moss' })]) }, DM));
    expect(screen.getByTestId('group-card-hp-why').textContent).toBe('None of them has hit points set.');
    info.mockRestore();
  });

  it('sets a table speed in place, shows the sheet’s beside it, and hands it back', () => {
    const linked = { ...ogre, speed: 40, sheet: { name: 'Ogre' } };
    const spy = seat({ tokens: tokensState([linked]) });
    useTokenInteraction.getState().openCard('ogre');
    render(<TokenCards />);
    const input = screen.getByTestId('token-card-speed-input') as HTMLInputElement;
    expect(input.value).toBe('40');
    expect(screen.queryByTestId('token-card-speed-clear')).toBeNull();
    fireEvent.change(input, { target: { value: 'fast' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('token-card-speed').textContent).toContain('Whole number, 0 to 999');
    fireEvent.change(input, { target: { value: '15' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.blur(input);
    expect(sent(spy)).toEqual([['tokens', 'update', { id: 'ogre', speedOverride: 15 }]]);

    let next!: ReturnType<typeof seat>;
    act(() => void (next = seat({ tokens: tokensState([{ ...linked, speedOverride: 15 }]) })));
    expect(input.value).toBe('15');
    expect(screen.getByTestId('token-card-speed-own').textContent).toBe('Sheet 40 ft');
    expect(screen.getByTestId('token-card-speed-clear').textContent).toBe('Use sheet speed');
    fireEvent.click(screen.getByTestId('token-card-speed-clear'));
    expect(sent(next)).toEqual([['tokens', 'update', { id: 'ogre', speedOverride: null }]]);
  });

  it('Shift+click selection toggles members in and out', () => {
    useTokenInteraction.getState().select('a');
    useTokenInteraction.getState().toggleSelected('b');
    expect(useTokenInteraction.getState().selectedIds).toEqual(['a', 'b']);
    useTokenInteraction.getState().toggleSelected('a');
    expect(useTokenInteraction.getState()).toMatchObject({ selectedIds: ['b'], selectedId: 'b' });
  });
});
