import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSessionStore } from '../../session/store';
import { BRAM, def, seat, sent, tokensState } from '../tokens/playTestSeat';
import { parseSheetCharacter } from './sheetCharacter';
import { SHEET_CHARACTER, SHEET_CHARACTER_STATS } from './beyond20.fixtures';
import { clearConcentration, endConcentration, linkSheet, unlinkSheet } from './sheetLink';

const character = parseSheetCharacter(SHEET_CHARACTER)!;
const mine = (over = {}) => def({ id: 'd-nettle', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId, ...over });

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

/** The seat's character appears on the table, as the server's echo of the link would show it. */
const echo = (over = {}) =>
  useSessionStore.setState((s) => ({
    session: { ...s.session!, modules: { ...s.session!.modules, tokens: tokensState([], [mine({ sheet: { name: 'Nettle', id: '4711', avatar: SHEET_CHARACTER.avatar }, ...over })]) } },
  }));

describe('the sheet commands', () => {
  it('links with everything the sheet said, its portrait address among it, and never a name', () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    linkSheet(character);
    expect(sent(spy)[0]).toEqual([
      'tokens',
      'pc-link-sheet',
      {
        sheet: character.sheet,
        hp: { max: 22, current: 22 },
        ac: 15,
        speed: 25,
        conditions: [],
      },
    ]);
    expect((sent(spy)[0][2] as { sheet: { avatar: string } }).sheet.avatar).toBe(SHEET_CHARACTER.avatar);
  });

  it('links the sheet’s abilities, proficiency and spell numbers inside the sheet', () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    const withStats = parseSheetCharacter(SHEET_CHARACTER_STATS)!;
    linkSheet(withStats);
    expect((sent(spy)[0][2] as { sheet: unknown }).sheet).toEqual({ ...withStats.sheet, stats: withStats.stats });
  });

  it('tells the DM who linked which sheet to which character, in the sheet note', () => {
    const spy = seat({ tokens: tokensState([], [mine()]) }, BRAM);
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    linkSheet({ ...character, sheet: { ...character.sheet, name: 'Kneel' } });
    expect(sent(spy)[1]).toEqual([
      'rolls',
      'post',
      { source: 'dndbeyond', characterName: 'Nettle', kind: 'sheet-hp', text: `${BRAM.name} linked Kneel's sheet to Nettle`, mode: 'gmonly' },
    ]);
  });

  it('keeps the portrait address when the sheet is linked again, and sends replace only when asked', () => {
    const spy = seat({ tokens: tokensState([], [mine({ sheet: { name: 'Nettle', id: 'old' } })]) }, BRAM);
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    linkSheet(character, true);
    const payload = sent(spy)[0][2] as { sheet: { avatar: string }; replace: boolean };
    expect(payload.replace).toBe(true);
    expect(payload.sheet.avatar).toBe(SHEET_CHARACTER.avatar);
  });

  it('syncs, ends concentration, clears it and unlinks', () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    endConcentration('4711');
    clearConcentration('d-nettle');
    unlinkSheet();
    expect(sent(spy)).toEqual([
      ['tokens', 'pc-sync-sheet', { sheetId: '4711', concentration: null }],
      ['tokens', 'clear-concentration', { defId: 'd-nettle' }],
      ['tokens', 'pc-unlink-sheet', {}],
    ]);
  });
});

describe('the portrait after a link', () => {
  it('copies the sheet portrait once the character follows it and has no art, then sets it as the token picture', async () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ id: 'asset-9' }) });
    linkSheet(character);
    expect(fetchMock).not.toHaveBeenCalled();
    echo();
    await vi.waitFor(() => expect(sent(spy)).toContainEqual(['tokens', 'pc-update', { imageAssetId: 'asset-9' }]));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toContain('/api/campaigns/c/assets/from-sheet');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ url: SHEET_CHARACTER.avatar });
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer test-token');
    // Later changes to the table do not copy it again.
    echo();
    await Promise.resolve();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never replaces art the player already has', async () => {
    seat({ tokens: tokensState([], []) }, BRAM);
    linkSheet(character);
    echo({ imageAssetId: 'own-art' });
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps art the player uploads while the copy is still on its way', async () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    let finish: (value: unknown) => void = () => {};
    fetchMock.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    linkSheet(character);
    echo();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    echo({ imageAssetId: 'own-art' });
    finish({ ok: true, json: async () => ({ id: 'asset-9' }) });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sent(spy).some(([, action]) => action === 'pc-update')).toBe(false);
  });

  it('leaves the initials alone when the copy fails, and does not try again', async () => {
    const spy = seat({ tokens: tokensState([], []) }, BRAM);
    fetchMock.mockResolvedValue({ ok: false, status: 502, json: async () => ({ error: 'upstream' }) });
    linkSheet(character);
    echo();
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    echo();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent(spy).some(([, action]) => action === 'pc-update')).toBe(false);
  });

  it('does nothing for a sheet with no portrait', async () => {
    seat({ tokens: tokensState([], []) }, BRAM);
    linkSheet({ ...character, sheet: { ...character.sheet, avatar: undefined } });
    echo({ sheet: { name: 'Nettle', id: '4711' } });
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
