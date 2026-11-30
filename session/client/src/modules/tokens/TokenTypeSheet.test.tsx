import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { notify } from '@dnd/ui/toast';
import { TokenTypeSheet } from './TokenTypeSheet';
import { PartySheet } from './PartySheet';
import { uploadArt } from './portrait';
import { BRAM, def, seat, sent, token, tokensState } from './playTestSeat';

vi.mock('./portrait', () => ({ usePortrait: () => null, uploadArt: vi.fn(async () => 'new-art') }));
vi.mock('./artCrop', async (orig) => ({ ...(await orig<typeof import('./artCrop')>()), encodeArt: vi.fn(async () => new Blob(['art'])) }));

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

/** Opens the picture editor and chooses a picture, without pressing the editor's own Save. */
async function choosePicture() {
  fakePictures();
  fireEvent.click(screen.getByTestId('token-type-art'));
  fireEvent.change(screen.getByTestId('token-art-file'), { target: { files: [new File(['x'], 'bram.png', { type: 'image/png' })] } });
  await screen.findByText('Choose another picture');
}

describe('Token type sheet', () => {
  it('saves a new type with the stats, as one library-upsert', () => {
    const spy = seat({ tokens: tokensState([]) });
    render(<TokenTypeSheet />);
    fireEvent.change(screen.getByTestId('token-type-name'), { target: { value: 'Ogre' } });
    fireEvent.click(screen.getByTestId('token-type-kind-monster'));
    fireEvent.change(screen.getByTestId('token-type-hp'), { target: { value: '59' } });
    fireEvent.change(screen.getByTestId('token-type-ac'), { target: { value: '11' } });
    fireEvent.click(screen.getByTestId('token-type-save'));
    const [[module, action, payload]] = sent(spy);
    expect([module, action]).toEqual(['tokens', 'library-upsert']);
    expect(payload).toMatchObject({ name: 'Ogre', kind: 'monster', hp: { max: 59 }, ac: 11, nameplate: 'hover', showHp: 'dm', sight: null, light: null });
  });

  it('edits an existing type in place and keeps its id', () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', hp: { current: 20, max: 24 } })]) });
    render(<TokenTypeSheet defId="d-bram" />);
    expect((screen.getByTestId('token-type-name') as HTMLInputElement).value).toBe('Bram');
    fireEvent.change(screen.getByTestId('token-type-hp'), { target: { value: '30' } });
    fireEvent.click(screen.getByTestId('token-type-save'));
    expect(sent(spy)[0][2]).toMatchObject({ id: 'd-bram', kind: 'pc', hp: { max: 30, current: 20 } });
  });

  it('keeps a picture chosen in the open editor when only the sheet Save is pressed', async () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: null })]) });
    render(<TokenTypeSheet defId="d-bram" />);
    await choosePicture();
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(uploadArt).toHaveBeenCalledTimes(1);
    expect(sent(spy)[0]).toEqual(['tokens', 'library-upsert', expect.objectContaining({ id: 'd-bram', imageAssetId: 'new-art' })]);
  });

  it('keeps a ring change made in the open editor when only the sheet Save is pressed', async () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: 'old-art' })]) });
    render(<TokenTypeSheet defId="d-bram" />);
    fireEvent.click(screen.getByTestId('token-type-art'));
    fireEvent.click(screen.getByTestId('token-art-ring-none'));
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(sent(spy)).toHaveLength(1));
    expect(uploadArt).not.toHaveBeenCalled();
    expect(sent(spy)[0][2]).toMatchObject({ id: 'd-bram', imageAssetId: 'old-art', ring: 'none' });
  });

  it('shows Saving and disables the sheet Save while the picture uploads', async () => {
    let finish: (id: string) => void = () => {};
    vi.mocked(uploadArt).mockImplementation(() => new Promise<string>((resolve) => (finish = resolve)));
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', imageAssetId: null })]) });
    render(<TokenTypeSheet defId="d-bram" />);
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
    render(<TokenTypeSheet defId="d-bram" />);
    await choosePicture();
    fireEvent.click(screen.getByTestId('token-type-save'));
    await waitFor(() => expect(error).toHaveBeenCalledWith('Upload failed (500).'));
    expect(spy).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('token-type-save').textContent).toBe('Save'));
    error.mockRestore();
  });

  it('deletes a type only after the in-sheet confirm, and says tokens on the map stay', () => {
    const spy = seat({ tokens: tokensState([token({ id: 'g1', defId: 'gob', name: 'Goblin 1' })], [def({ id: 'gob', name: 'Goblin', kind: 'monster' })]) });
    render(<TokenTypeSheet defId="gob" />);
    const trash = screen.getByTestId('token-type-delete');
    expect(trash.getAttribute('aria-label')).toBe('Delete token type');
    fireEvent.click(trash);
    expect(sent(spy)).toEqual([]);
    expect(screen.getByTestId('token-type-delete-confirm').textContent).toContain('Tokens already on the map stay there');
    fireEvent.click(screen.getByTestId('token-type-delete-keep'));
    expect(screen.queryByTestId('token-type-delete-confirm')).toBeNull();
    expect(sent(spy)).toEqual([]);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    fireEvent.click(screen.getByTestId('token-type-delete-confirm-yes'));
    expect(sent(spy)).toEqual([['tokens', 'library-delete', { id: 'gob' }]]);
  });

  it("names the player and what they lose before deleting a player's character", () => {
    const spy = seat({ tokens: tokensState([], [def({ id: 'd-bram', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId, ownerName: 'Old name' })]) });
    render(<TokenTypeSheet defId="d-bram" />);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    expect(screen.getByTestId('token-type-delete-confirm').textContent).toContain(
      'Delete Bram? Sam plays this character: the D&D Beyond link and rejoin-by-name are lost. Tokens already on the map stay there.',
    );
    expect(sent(spy)).toEqual([]);
  });

  it('names a player who is not at the table by the name the character keeps', () => {
    seat({ tokens: tokensState([], [def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: 'p-gone', ownerName: 'Mira' })]) });
    render(<TokenTypeSheet defId="d-nettle" />);
    fireEvent.click(screen.getByTestId('token-type-delete'));
    expect(screen.getByTestId('token-type-delete-confirm').textContent).toContain('Delete Nettle? Mira plays this character');
  });

  it('offers no delete on a new type', () => {
    seat({ tokens: tokensState([]) });
    render(<TokenTypeSheet />);
    expect(screen.queryByTestId('token-type-delete')).toBeNull();
  });

  it('refuses to save without a name', () => {
    const spy = seat({ tokens: tokensState([]) });
    render(<TokenTypeSheet />);
    fireEvent.click(screen.getByTestId('token-type-save'));
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Party sheet', () => {
  it('lists the PCs on the scene with their player, HP and conditions', () => {
    seat({
      tokens: tokensState([
        token({ id: 'b', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 6, max: 24 }, ac: 16, conditions: ['poisoned'] }),
        token({ id: 'g', name: 'Goblin' }),
      ]),
    });
    render(<PartySheet />);
    const rows = screen.getAllByTestId('party-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Bram');
    expect(rows[0].textContent).toContain('Sam');
    expect(rows[0].textContent).toContain('Poisoned');
    expect(screen.getByTestId('party-hp').textContent).toBe('6/24');
  });

  it('says so when there is no party yet', () => {
    seat({ tokens: tokensState([]) });
    render(<PartySheet />);
    expect(screen.getByTestId('party-sheet').textContent).toContain('No player characters');
  });
});
