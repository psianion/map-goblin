import { Activity } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { notify } from '@dnd/ui/toast';
import { TokenTypeEditor } from './TokenTypeSheet';
import { readNewTokenDefaults, useNewTokenDefaults } from './play';
import { uploadArt } from './portrait';
import { BRAM, def, seat, sent, token, tokensState } from './playTestSeat';

vi.mock('./portrait', () => ({ usePortrait: () => null, uploadArt: vi.fn(async () => 'new-art') }));
vi.mock('./artCrop', async (orig) => ({ ...(await orig<typeof import('./artCrop')>()), encodeArt: vi.fn(async () => new Blob(['art'])) }));

beforeEach(() => {
  localStorage.clear();
  useNewTokenDefaults.setState(readNewTokenDefaults());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(uploadArt).mockReset().mockResolvedValue('new-art');
});

/** A picture that "loads" the moment it is given an address, as the editor needs. */
function fakePictures() {
  class FakeImage {
    naturalWidth = 100;
    naturalHeight = 100;
    onload: (() => void) | null = null;
    set src(_: string) {
      queueMicrotask(() => this.onload?.());
    }
  }
  vi.stubGlobal('Image', FakeImage);
  URL.createObjectURL = () => 'blob:art';
  URL.revokeObjectURL = () => {};
}

/** Chooses a picture in the editor's picture column; the editor has no Save of its own here. */
async function choosePicture() {
  fakePictures();
  fireEvent.change(screen.getByTestId('token-art-file'), { target: { files: [new File(['x'], 'bram.png', { type: 'image/png' })] } });
  await screen.findByText('Choose another');
}

describe('Token type editor', () => {
  it('lies in the dock as zones: picture and ring in place, with no Save of the picture editor', () => {
    seat({ tokens: tokensState([]) });
    render(<TokenTypeEditor onDone={() => {}} />);
    const zones = () => screen.getAllByRole('region').map((z) => z.getAttribute('aria-label'));
    expect(zones()).toEqual(['Picture', 'Name and kind', 'Stats', 'Vision and light', 'Shown to players', 'New token']);
    // Who only for a player character.
    fireEvent.click(screen.getByTestId('token-type-kind-pc'));
    expect(zones().slice(-2)).toEqual(['Who', 'New token']);
    expect(screen.getByTestId('token-art-editor').getAttribute('data-layout')).toBe('row');
    expect(screen.queryByTestId('token-art-save')).toBeNull();
    expect(screen.getByTestId('token-type-editor').textContent).toContain('Starts from the values you used last time');
  });

  it('saves a new type with the stats, as one library-upsert, and goes back', () => {
    const spy = seat({ tokens: tokensState([]) });
    const done = vi.fn();
    render(<TokenTypeEditor onDone={done} />);
    fireEvent.change(screen.getByTestId('token-type-name'), { target: { value: 'Ogre' } });
    fireEvent.click(screen.getByTestId('token-type-kind-monster'));
    fireEvent.change(screen.getByTestId('token-type-hp'), { target: { value: '59' } });
    fireEvent.change(screen.getByTestId('token-type-ac'), { target: { value: '11' } });
    fireEvent.click(screen.getByTestId('token-type-save'));
    const [[module, action, payload]] = sent(spy);
    expect([module, action]).toEqual(['tokens', 'library-upsert']);
    expect(payload).toMatchObject({ name: 'Ogre', kind: 'monster', hp: { max: 59 }, ac: 11, nameplate: 'hover', showHp: 'dm', sight: null, light: null });
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('Cancel leaves without sending anything', () => {
    const spy = seat({ tokens: tokensState([]) });
    const done = vi.fn();
    render(<TokenTypeEditor onDone={done} />);
    fireEvent.change(screen.getByTestId('token-type-name'), { target: { value: 'Ogre' } });
    fireEvent.click(screen.getByTestId('token-type-back'));
    expect(done).toHaveBeenCalledTimes(1);
    expect(spy).not.toHaveBeenCalled();
  });

  it('edits an existing type in place and keeps its id', () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', hp: { current: 20, max: 24 } })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    expect((screen.getByTestId('token-type-name') as HTMLInputElement).value).toBe('Bram');
    expect(screen.getByTestId('token-type-kind-pc').getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(screen.getByTestId('token-type-hp'), { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('token-type-save'));
    expect(sent(spy)[0][2]).toMatchObject({ id: 'd-bram', kind: 'pc', hp: { max: 30, current: 20 } });
  });

  it('a new token starts from the size, nameplate and HP bar the last saved one used, and they survive a reload', () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-sage', name: 'Sage', kind: 'npc', size: 'large', disposition: 'friendly', nameplate: 'always', showHp: 'all' })]) });
    render(<TokenTypeEditor defId="d-sage" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-type-save'));
    // An existing type keeps its stored disposition.
    expect(sent(spy)[0][2]).not.toHaveProperty('disposition');
    const saved = { size: 'large', nameplate: 'always', showHp: 'all' };
    expect(JSON.parse(localStorage.getItem('gg.table.newTokenDefaults') ?? '{}')).toEqual(saved);
    // A reload reads them back from this device.
    useNewTokenDefaults.setState({ size: 'medium', nameplate: 'hover', showHp: 'dm' });
    useNewTokenDefaults.setState(readNewTokenDefaults());
    cleanup();
    spy.mockClear();
    render(<TokenTypeEditor onDone={() => {}} />);
    fireEvent.change(screen.getByTestId('token-type-name'), { target: { value: 'Pilgrim' } });
    fireEvent.click(screen.getByTestId('token-type-save'));
    // The disposition is not remembered: a new NPC is neutral.
    expect(sent(spy)[0][2]).toMatchObject({ name: 'Pilgrim', kind: 'npc', disposition: 'neutral', ...saved });
  });

  it("a new token's disposition follows its kind: PC friendly, NPC neutral, monster hostile", () => {
    const spy = seat({ tokens: tokensState([]) });
    for (const [kind, disposition] of [['pc', 'friendly'], ['npc', 'neutral'], ['monster', 'hostile']] as const) {
      spy.mockClear();
      render(<TokenTypeEditor onDone={() => {}} />);
      fireEvent.change(screen.getByTestId('token-type-name'), { target: { value: 'Someone' } });
      fireEvent.click(screen.getByTestId(`token-type-kind-${kind}`));
      fireEvent.click(screen.getByTestId('token-type-save'));
      expect(sent(spy)[0][2]).toMatchObject({ kind, disposition });
      cleanup();
    }
  });

  it('reads nothing it does not know from the saved defaults, and no disposition', () => {
    localStorage.setItem('gg.table.newTokenDefaults', JSON.stringify({ size: 'colossal', nameplate: 'always', disposition: 'friendly' }));
    expect(readNewTokenDefaults()).toEqual({ size: 'medium', nameplate: 'always', showHp: 'dm' });
  });

  it('keeps a picture chosen in the editor when Save is pressed', async () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: null })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    await choosePicture();
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(uploadArt).toHaveBeenCalledTimes(1);
    expect(sent(spy)[0]).toEqual(['tokens', 'library-upsert', expect.objectContaining({ id: 'd-bram', imageAssetId: 'new-art' })]);
  });

  it('keeps a ring change made in the editor when Save is pressed', async () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: 'old-art' })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-art-ring-none'));
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(uploadArt).not.toHaveBeenCalled();
    expect(sent(spy)[0][2]).toMatchObject({ id: 'd-bram', imageAssetId: 'old-art', ring: 'none' });
  });

  it('shows Saving and disables Save while the picture uploads', async () => {
    let finish: (id: string) => void = () => {};
    vi.mocked(uploadArt).mockImplementation(() => new Promise<string>((resolve) => (finish = resolve)));
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: null })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    await choosePicture();
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(screen.getByTestId('token-type-save').textContent).toBe('Saving…'));
    expect((screen.getByTestId('token-type-save') as HTMLButtonElement).disabled).toBe(true);
    expect(spy).not.toHaveBeenCalled();
    finish('late-art');
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(sent(spy)[0][2]).toMatchObject({ imageAssetId: 'late-art' });
  });

  it('sends nothing and shows the error when the picture cannot be uploaded', async () => {
    vi.mocked(uploadArt).mockRejectedValue(new Error('Upload failed (500).'));
    const error = vi.spyOn(notify, 'error').mockImplementation(() => '');
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: null })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    await choosePicture();
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Upload failed (500).'));
    expect(spy).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('token-type-save').textContent).toBe('Save'));
    error.mockRestore();
  });

  it('deletes a type only after the in-place confirm, and says tokens on the map stay', () => {
    const spy = seat({ tokens: tokensState([token({ id: 'g1', defId: 'gob', name: 'Goblin 1' })], [def({ id: 'gob', name: 'Goblin', kind: 'monster' })]) });
    const done = vi.fn();
    render(<TokenTypeEditor defId="gob" onDone={done} />);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    expect(sent(spy)).toEqual([]);
    expect(screen.getByTestId('token-type-delete-confirm').textContent).toContain('Tokens already on the map stay there');
    fireEvent.click(screen.getByTestId('token-type-delete-keep'));
    expect(screen.queryByTestId('token-type-delete-confirm')).toBeNull();
    expect(sent(spy)).toEqual([]);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    fireEvent.click(screen.getByTestId('token-type-delete-confirm-yes'));
    expect(sent(spy)).toEqual([['tokens', 'library-delete', { id: 'gob' }]]);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('takes the delete question back when its tab is put out of sight, and keeps what was typed', () => {
    seat({ tokens: tokensState([], [def({ id: 'gob', name: 'Goblin', kind: 'monster' })]) });
    const tab = (mode: 'visible' | 'hidden') => (
      <Activity mode={mode}>
        <TokenTypeEditor defId="gob" onDone={() => {}} />
      </Activity>
    );
    const { rerender } = render(tab('visible'));
    fireEvent.change(screen.getByTestId('token-type-name'), { target: { value: 'Hobgoblin' } });
    fireEvent.click(screen.getByTestId('token-type-delete'));
    rerender(tab('hidden'));
    rerender(tab('visible'));
    expect(screen.queryByTestId('token-type-delete-confirm')).toBeNull();
    expect((screen.getByTestId('token-type-name') as HTMLInputElement).value).toBe('Hobgoblin');
  });

  it("names the player and what they lose before deleting a player's character", () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId, ownerName: 'Old name' })]) });
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    expect(screen.getByTestId('token-type-delete-confirm').textContent).toContain(
      'Delete Bram? Sam plays this character: the D&D Beyond link and rejoin-by-name are lost. Tokens already on the map stay there.',
    );
    expect(sent(spy)).toEqual([]);
  });

  it('names a player who is not at the table by the name the character keeps', () => {
    seat({ tokens: tokensState([], [def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: 'p-gone', ownerName: 'Mira' })]) });
    render(<TokenTypeEditor defId="d-nettle" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    expect(screen.getByTestId('token-type-delete-confirm').textContent).toContain('Delete Nettle? Mira plays this character');
  });

  it('offers no delete on a new type', () => {
    seat({ tokens: tokensState([]) });
    render(<TokenTypeEditor onDone={() => {}} />);
    expect(screen.queryByTestId('token-type-delete')).toBeNull();
  });

  it('says inline what is not a number it takes, and Save waits until it is fixed', () => {
    const spy = seat({ tokens: tokensState([]) });
    render(<TokenTypeEditor onDone={() => {}} />);
    const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(`token-type-${id}`), { target: { value } });
    const problems = () => screen.queryAllByTestId('token-type-problem').map((p) => p.textContent);
    const save = () => screen.getByTestId('token-type-save') as HTMLButtonElement;
    type('name', 'Ogre');
    expect(problems()).toEqual([]);
    for (const [id, bad, words] of [
      ['hp', '0', 'HP max: whole number, 1 to 9999'],
      ['ac', 'plate', 'AC: whole number, 0 to 99'],
      ['speed', '30.5', 'Speed: whole number, 0 to 999'],
      ['passive', '-1', 'Passive: whole number, 0 to 99'],
      ['name', 'x'.repeat(61), 'Over 60 letters'],
    ]) {
      const was = (screen.getByTestId(`token-type-${id}`) as HTMLInputElement).value;
      type(id, bad);
      expect(problems()).toEqual([words]);
      expect(save().disabled).toBe(true);
      type(id, was);
      expect(problems()).toEqual([]);
    }
    fireEvent.click(screen.getByRole('switch', { name: 'Sees' }));
    fireEvent.change(screen.getByLabelText(/Sight range/), { target: { value: 'far' } });
    expect(problems()).toEqual(['A number, 0 or more']);
    expect(spy).not.toHaveBeenCalled();
  });

  it('keeps the draft and says so when the library is full', () => {
    const full = Array.from({ length: 500 }, (_, i) => def({ id: `d${i}` }));
    const spy = seat({ tokens: tokensState([], full) });
    render(<TokenTypeEditor onDone={() => {}} />);
    expect((screen.getByTestId('token-type-save') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('token-type-editor').textContent).toContain('The library holds 500 token types, the most it can.');
    expect(spy).not.toHaveBeenCalled();
  });

  it('Player offers one who rejoined once, and keeps the seat the character is held by', () => {
    const old = { ...BRAM, identityId: 'p-old', connected: false };
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', ownerIdentityId: 'p-old' }), def({ id: 'd-cora', name: 'Cora', kind: 'pc' })]) }, undefined, [old, BRAM]);
    const { unmount } = render(<TokenTypeEditor defId="d-cora" onDone={() => {}} />);
    fireEvent.click(screen.getByRole('combobox', { name: 'Player' }));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Nobody yet', 'Sam']);
    unmount();
    render(<TokenTypeEditor defId="d-bram" onDone={() => {}} />);
    fireEvent.click(screen.getByTestId('token-type-save'));
    expect(sent(spy)[0][2]).toMatchObject({ id: 'd-bram', ownerIdentityId: 'p-old' });
  });

  it('refuses to save without a name', () => {
    const spy = seat({ tokens: tokensState([]) });
    const done = vi.fn();
    render(<TokenTypeEditor onDone={done} />);
    fireEvent.click(screen.getByTestId('token-type-save'));
    expect(spy).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(screen.getByTestId('token-type-problem').textContent).toBe('Needs a name');
  });
});
