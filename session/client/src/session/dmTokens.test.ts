import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./auth', () => ({ refreshDmToken: vi.fn() }));
const { refreshDmToken } = await import('./auth');
const { forgetDmToken, freshDmToken, getDmToken, saveDmToken, stampCampaignOpened, stampTableOpened, storedCampaigns, tokenExp } =
  await import('./dmTokens');
const { rememberSeat, rememberedSeat } = await import('./seatMemory');

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const tokenFor = (exp: number): string => `${btoa(JSON.stringify({ role: 'dm', exp })).replace(/=+$/, '')}.sig`;
const camp = (id: string) => ({ campaignId: id, name: id, server: 'http://x' });

beforeEach(() => {
  localStorage.clear();
  vi.mocked(refreshDmToken).mockReset();
});

describe('DM tokens', () => {
  it('reads exp off the token and keeps it under gg.table.dm.<campaign>', () => {
    saveDmToken(camp('c1'), tokenFor(NOW + DAY));
    expect(localStorage.getItem('gg.table.dm.c1')).toBe(tokenFor(NOW + DAY));
    expect(tokenExp(getDmToken('c1')!)).toBe(NOW + DAY);
    expect(tokenExp('nonsense')).toBeNull();
  });

  it('offers only campaigns whose token has not run out', () => {
    saveDmToken(camp('live'), tokenFor(NOW + DAY));
    saveDmToken(camp('spent'), tokenFor(NOW - 1));
    expect(storedCampaigns(NOW).map((c) => c.campaignId)).toEqual(['live']);
    forgetDmToken('live');
    expect(storedCampaigns(NOW)).toEqual([]);
  });

  it('refreshes a token with under a week left, and keeps it when the refresh fails', async () => {
    saveDmToken(camp('c1'), tokenFor(NOW + 2 * DAY));
    vi.mocked(refreshDmToken).mockResolvedValueOnce({ token: tokenFor(NOW + 30 * DAY), campaignId: 'c1', exp: NOW + 30 * DAY });
    expect(await freshDmToken('c1', NOW)).toBe(tokenFor(NOW + 30 * DAY));
    expect(getDmToken('c1')).toBe(tokenFor(NOW + 30 * DAY));
    saveDmToken(camp('c2'), tokenFor(NOW + DAY));
    vi.mocked(refreshDmToken).mockRejectedValueOnce(new Error('down'));
    expect(await freshDmToken('c2', NOW)).toBe(tokenFor(NOW + DAY));
  });

  it('leaves a token with weeks left alone', async () => {
    saveDmToken(camp('c1'), tokenFor(NOW + 20 * DAY));
    expect(await freshDmToken('c1', NOW)).toBe(tokenFor(NOW + 20 * DAY));
    expect(refreshDmToken).not.toHaveBeenCalled();
  });

  it('stamps when the table was entered, keeps the stamp through a save, and reads entries kept before it', () => {
    localStorage.setItem('gg.table.dm.campaigns', JSON.stringify([camp('c1')]));
    localStorage.setItem('gg.table.dm.c1', tokenFor(Date.now() + DAY));
    expect(storedCampaigns()).toEqual([camp('c1')]);
    stampCampaignOpened('c1', 1234);
    expect(storedCampaigns()).toEqual([{ ...camp('c1'), lastOpenedAt: 1234 }]);
    saveDmToken(camp('c1'), tokenFor(Date.now() + 2 * DAY));
    expect(storedCampaigns()).toEqual([{ ...camp('c1'), lastOpenedAt: 1234 }]);
    stampCampaignOpened('unknown', 1234);
    expect(storedCampaigns()).toHaveLength(1);
  });

  it('stamps the DM campaign or the seat the entering token is for', () => {
    const token = (role: string, campaignId: string) => `${btoa(JSON.stringify({ role, campaignId, exp: NOW }))}.sig`;
    saveDmToken(camp('c1'), tokenFor(NOW + DAY));
    rememberSeat('c2', { name: 'Pim', identityId: 'p1', token: 'seat', sessionId: 's1' });
    stampTableOpened(token('dm', 'c1'), 10);
    stampTableOpened(token('player', 'c2'), 20);
    stampTableOpened(null, 30);
    stampTableOpened('nonsense', 30);
    expect(storedCampaigns(NOW).map((c) => c.lastOpenedAt)).toEqual([10]);
    expect(rememberedSeat('c2')?.lastOpenedAt).toBe(20);
  });
});
