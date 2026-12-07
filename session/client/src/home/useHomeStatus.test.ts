import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import type { HomeRequest, HomeResponse } from '@dnd/core/src/shared/home';
import { endpoints } from '../endpoints';
import { getDmToken, saveDmToken } from '../session/dmTokens';
import { rememberSeat, rememberedSeat } from '../session/seatMemory';
import { useHomeStatus } from './useHomeStatus';

const HERE = endpoints.httpBase;
const OTHER = 'http://other.example';
const DAY = 24 * 60 * 60 * 1000;
const dmToken = (campaignId: string) => `${btoa(JSON.stringify({ role: 'dm', campaignId, exp: Date.now() + DAY }))}.sig`;

function keepCampaign(campaignId: string, name: string, server = HERE, lastOpenedAt?: number): void {
  saveDmToken({ campaignId, name, server, ...(lastOpenedAt === undefined ? {} : { lastOpenedAt }) }, dmToken(campaignId));
}

function keepSeat(campaignId: string, name: string, lastOpenedAt?: number): void {
  rememberSeat(campaignId, {
    name,
    identityId: `id-${name}`,
    token: `seat-${campaignId}`,
    sessionId: 's1',
    code: 'ABC234',
    ...(lastOpenedAt === undefined ? {} : { lastOpenedAt }),
  });
}

/** Answers each server from `answers`; a server it does not name fails. */
function serve(answers: Record<string, HomeResponse | 'down'>) {
  const fetchMock = vi.fn(async (url: string, _init: RequestInit) => {
    const server = url.replace(/\/api\/home$/, '');
    const answer = answers[server];
    if (!answer || answer === 'down') throw new TypeError('failed to fetch');
    return { ok: true, status: 200, json: async () => answer } as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const sent = (call: unknown[]): HomeRequest => JSON.parse((call[1] as RequestInit).body as string) as HomeRequest;

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('useHomeStatus', () => {
  it('asks nothing when nothing is remembered', () => {
    const fetchMock = serve({});
    const { result } = renderHook(() => useHomeStatus());
    expect(result.current).toMatchObject({ campaigns: [], seats: [], continueGame: null, manyServers: false, nothingRemembered: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('paints from memory before any answer', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    keepCampaign('c1', 'Cragmaw');
    keepSeat('c2', 'Pim');
    const { result } = renderHook(() => useHomeStatus());
    expect(result.current.campaigns).toMatchObject([{ campaignId: 'c1', name: 'Cragmaw', status: { kind: 'checking' } }]);
    expect(result.current.seats).toMatchObject([{ campaignId: 'c2', seat: { name: 'Pim' }, inviteCode: 'ABC234', status: { kind: 'checking' } }]);
    expect(result.current.continueGame).toBeNull();
    expect(result.current.nothingRemembered).toBe(false);
  });

  it('fills in live tables, and continues with the one entered last', async () => {
    keepCampaign('c1', 'Cragmaw', HERE, 100);
    keepSeat('c2', 'Pim', 200);
    const fetchMock = serve({
      [HERE]: {
        dm: [
          {
            campaignId: 'c1',
            state: 'live',
            campaignName: 'Cragmaw Hideout',
            lastPlayedAt: null,
            sessionId: 's9',
            inviteCode: 'XYZ789',
            started: true,
            sceneName: 'Hideout',
            mapId: 'm1',
            atTable: ['Bob', 'Ann'],
            seats: [
              { name: 'Bob', characterName: 'Rook', atTable: true },
              { name: 'Cal', atTable: false },
            ],
          },
        ],
        seats: [{ campaignId: 'c2', state: 'live', campaignName: 'Quiet Hollow', dmName: 'Mira', characterName: 'Rook', started: false }],
      },
    });
    const { result } = renderHook(() => useHomeStatus());
    // The saved seats are not known until the server says.
    expect(result.current.campaigns[0]!.seats).toBeUndefined();
    await waitFor(() => expect(result.current.campaigns[0]!.status.kind).toBe('live'));
    expect(result.current.campaigns[0]).toMatchObject({
      name: 'Cragmaw Hideout',
      status: { kind: 'live', started: true, atTable: ['Bob', 'Ann'] },
      sessionId: 's9',
      inviteCode: 'XYZ789',
      sceneName: 'Hideout',
      mapId: 'm1',
      seats: [
        { name: 'Bob', characterName: 'Rook', atTable: true },
        { name: 'Cal', atTable: false },
      ],
    });
    expect(result.current.seats[0]).toMatchObject({
      campaignName: 'Quiet Hollow',
      dmName: 'Mira',
      characterName: 'Rook',
      inviteCode: 'ABC234',
      status: { kind: 'live', started: false },
    });
    expect(result.current.seats[0]!.sceneName).toBeUndefined();
    expect(result.current.continueGame).toMatchObject({ kind: 'seat', row: { campaignId: 'c2' } });
    // One call for the one server, tokens in the body and never the address.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe(`${HERE}/api/home`);
    expect(sent(fetchMock.mock.calls[0]!)).toEqual({
      dm: [{ campaignId: 'c1', token: getDmToken('c1') }],
      seats: [{ campaignId: 'c2', token: 'seat-c2' }],
    });
  });

  it('says not started, played, and ended', async () => {
    keepCampaign('c1', 'Cragmaw');
    keepCampaign('c2', 'Quiet Hollow');
    keepSeat('c3', 'Pim');
    serve({
      [HERE]: {
        dm: [
          { campaignId: 'c1', state: 'idle', campaignName: 'Cragmaw', lastPlayedAt: null, seats: [] },
          { campaignId: 'c2', state: 'idle', campaignName: 'Quiet Hollow', lastPlayedAt: 5000, seats: [] },
        ],
        seats: [{ campaignId: 'c3', state: 'ended', campaignName: 'Emberhold', dmName: 'Mira' }],
      },
    });
    const { result } = renderHook(() => useHomeStatus());
    await waitFor(() => expect(result.current.seats[0]!.status.kind).toBe('ended'));
    const status = Object.fromEntries(result.current.campaigns.map((c) => [c.campaignId, c.status]));
    expect(status).toEqual({ c1: { kind: 'not-started' }, c2: { kind: 'played', lastPlayedAt: 5000 } });
    expect(result.current.seats[0]).toMatchObject({ campaignName: 'Emberhold', dmName: 'Mira' });
    expect(result.current.continueGame).toBeNull();
  });

  it('forgets an expired entry and drops its row', async () => {
    keepCampaign('c1', 'Cragmaw');
    keepCampaign('c2', 'Quiet Hollow');
    keepSeat('c3', 'Pim');
    serve({
      [HERE]: {
        dm: [
          { campaignId: 'c1', state: 'expired' },
          { campaignId: 'c2', state: 'idle', campaignName: 'Quiet Hollow', lastPlayedAt: null, seats: [] },
        ],
        seats: [{ campaignId: 'c3', state: 'expired' }],
      },
    });
    const { result } = renderHook(() => useHomeStatus());
    await waitFor(() => expect(result.current.seats).toEqual([]));
    expect(result.current.campaigns.map((c) => c.campaignId)).toEqual(['c2']);
    expect(getDmToken('c1')).toBeNull();
    expect(getDmToken('c2')).not.toBeNull();
    expect(rememberedSeat('c3')).toBeNull();
  });

  it('keeps every row of a server that does not answer, and asks each server once', async () => {
    keepCampaign('c1', 'Cragmaw');
    keepCampaign('c2', 'Far Away', OTHER);
    keepSeat('c3', 'Pim');
    const fetchMock = serve({
      [HERE]: 'down',
      [OTHER]: { dm: [{ campaignId: 'c2', state: 'idle', campaignName: 'Far Away', lastPlayedAt: null, seats: [] }], seats: [] },
    });
    const { result } = renderHook(() => useHomeStatus());
    await waitFor(() => expect(result.current.campaigns.find((c) => c.campaignId === 'c1')!.status.kind).toBe('unreachable'));
    await waitFor(() => expect(result.current.campaigns.find((c) => c.campaignId === 'c2')!.status.kind).toBe('not-started'));
    expect(result.current.seats[0]!.status.kind).toBe('unreachable');
    expect(result.current.manyServers).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(getDmToken('c1')).not.toBeNull();
    expect(rememberedSeat('c3')).not.toBeNull();
  });

  it('asks about each seat on its own server, and keeps the campaign name it is answered with', async () => {
    keepCampaign('c1', 'Cragmaw', OTHER);
    rememberSeat('c2', { name: 'Pim', identityId: 'p1', token: 'seat-c2', sessionId: 's1', server: OTHER, campaignName: 'Old Name' });
    keepSeat('c3', 'Ann');
    const fetchMock = serve({
      [OTHER]: {
        dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Cragmaw', lastPlayedAt: null, seats: [] }],
        seats: [{ campaignId: 'c2', state: 'live', campaignName: 'New Name', started: true, characterName: 'Rook', characterAssetId: 'a1', characterRing: '#aa3311' }],
      },
      [HERE]: { dm: [], seats: [{ campaignId: 'c3', state: 'ended', campaignName: 'Emberhold' }] },
    });
    const { result } = renderHook(() => useHomeStatus());
    // Painted from memory: the remembered name, and the player's own name where none is kept.
    expect(result.current.seats.find((s) => s.campaignId === 'c2')).toMatchObject({ server: OTHER, campaignName: 'Old Name' });
    expect(result.current.seats.find((s) => s.campaignId === 'c3')!.campaignName).toBeUndefined();

    await waitFor(() => expect(result.current.seats.every((s) => s.status.kind !== 'checking')).toBe(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const other = fetchMock.mock.calls.find((call) => call[0] === `${OTHER}/api/home`)!;
    expect(sent(other)).toEqual({ dm: [{ campaignId: 'c1', token: getDmToken('c1') }], seats: [{ campaignId: 'c2', token: 'seat-c2' }] });
    expect(result.current.seats.find((s) => s.campaignId === 'c2')).toMatchObject({
      campaignName: 'New Name',
      characterName: 'Rook',
      characterAssetId: 'a1',
      characterRing: '#aa3311',
    });
    expect(rememberedSeat('c2')).toMatchObject({ campaignName: 'New Name', server: OTHER });
    expect(rememberedSeat('c3')?.campaignName).toBe('Emberhold');
    expect(result.current.manyServers).toBe(true);
  });

  it("takes a later hosting's code for a seat, keeps it in memory, and continues with it", async () => {
    keepSeat('c1', 'Pim', 50);
    serve({
      [HERE]: { dm: [], seats: [{ campaignId: 'c1', state: 'live', campaignName: 'Cragmaw', sessionId: 's2', inviteCode: 'NEW234', started: false }] },
    });
    const { result } = renderHook(() => useHomeStatus());
    expect(result.current.seats[0]!.inviteCode).toBe('ABC234');
    await waitFor(() => expect(result.current.seats[0]!.status.kind).toBe('live'));
    expect(result.current.seats[0]).toMatchObject({ inviteCode: 'NEW234', sessionId: 's2' });
    expect(result.current.continueGame).toMatchObject({ kind: 'seat', row: { campaignId: 'c1', inviteCode: 'NEW234' } });
    expect(rememberedSeat('c1')).toMatchObject({ code: 'NEW234', token: 'seat-c1', sessionId: 's1' });
  });

  it("leaves memory's code alone when the browser has since kept another seat", async () => {
    keepSeat('c1', 'Pim');
    let answer: (value: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    const { result } = renderHook(() => useHomeStatus());
    rememberSeat('c1', { name: 'Pim', identityId: 'p-9', token: 'newer', sessionId: 's3', code: 'NEWER2' });
    const body: HomeResponse = { dm: [], seats: [{ campaignId: 'c1', state: 'live', campaignName: 'Cragmaw', sessionId: 's2', inviteCode: 'NEW234', started: false }] };
    answer({ ok: true, status: 200, json: async () => body } as Response);
    await waitFor(() => expect(result.current.seats[0]!.status.kind).toBe('live'));
    expect(rememberedSeat('c1')).toMatchObject({ token: 'newer', code: 'NEWER2' });
  });

  it('asks about at most 20 campaigns per server, newest first', async () => {
    for (let i = 0; i < 21; i++) keepCampaign(`c${i}`, `Campaign ${i}`, HERE, 1000 + i);
    const fetchMock = serve({ [HERE]: { dm: [], seats: [] } });
    const { result } = renderHook(() => useHomeStatus());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(sent(fetchMock.mock.calls[0]!).dm).toHaveLength(20);
    expect(result.current.campaigns[0]!.campaignId).toBe('c20');
    expect(result.current.campaigns[20]).toMatchObject({ campaignId: 'c0', status: { kind: 'unchecked' } });
  });
});
