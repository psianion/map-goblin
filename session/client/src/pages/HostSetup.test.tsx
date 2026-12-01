// Board 7: Campaign → Map → Invite with Back; the server and pass step only while no DM pass is
// held; the canvas's handoff landing on the Map step; the starting room on the call that opens
// the table.

import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { endpoints } from '../endpoints';
import { saveDmToken } from '../session/dmTokens';
import HostSetup from './HostSetup';

vi.mock('../session/auth', () => ({
  createCampaignAsDm: vi.fn(),
  discordSignInEnabled: vi.fn(),
  fetchActiveSession: vi.fn(),
  fetchMapDoc: vi.fn(),
  listCampaignsAsAdmin: vi.fn(),
  listScenes: vi.fn(),
  mintDmToken: vi.fn(),
  redeemHandoff: vi.fn(),
  redeemDiscordSignIn: vi.fn(),
  refreshDmToken: vi.fn(),
  startDiscordSignIn: vi.fn(),
  startSession: vi.fn(),
  uploadMapFile: vi.fn(),
  UNREACHABLE: 'Could not reach the server. Check the address, and that it is running.',
}));
const auth = await import('../session/auth');

const DAY = 24 * 60 * 60 * 1000;
const tokenFor = (exp: number): string => `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp })).replace(/=+$/, '')}.sig`;

const MAP = {
  version: '3.0',
  mapSettings: { name: 'Emberhold Crypt' },
  grid: {},
  layers: [{ id: 'layer-1', type: 'dungeon', rooms: [{ id: 'r-vestibule', name: 'Vestibule of Ash', boundary: [[0, 0], [4, 0], [4, 4], [0, 4]] }] }],
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
  window.location.hash = '';
  vi.mocked(auth.listCampaignsAsAdmin).mockReset().mockResolvedValue({ campaigns: [{ id: 'c9', name: 'Old Keep', createdAt: 0, updatedAt: 0 }] });
  vi.mocked(auth.createCampaignAsDm).mockReset().mockResolvedValue({ campaignId: 'c1', identityId: 'dm', token: tokenFor(Date.now() + 30 * DAY) });
  vi.mocked(auth.mintDmToken).mockReset().mockResolvedValue({ campaignId: 'c9', token: tokenFor(Date.now() + 30 * DAY), name: 'Old Keep' });
  vi.mocked(auth.fetchActiveSession).mockReset().mockRejectedValue(new Error('none'));
  vi.mocked(auth.listScenes).mockReset().mockResolvedValue({
    scenes: [{ id: 's1', name: 'Web Gallery', sortIndex: 0, visibleToPlayers: true, mapId: 'm1', updatedAt: Date.now() - 2 * 3600_000 }],
  });
  vi.mocked(auth.fetchMapDoc).mockReset().mockResolvedValue(MAP);
  vi.mocked(auth.startSession).mockReset().mockResolvedValue({ sessionId: 'x', campaignId: 'c1', inviteCode: 'ABC234' });
  vi.mocked(auth.redeemHandoff).mockReset();
  vi.mocked(auth.refreshDmToken).mockReset();
  vi.mocked(auth.discordSignInEnabled).mockReset().mockResolvedValue(false);
  vi.mocked(auth.startDiscordSignIn).mockReset();
});

describe('HostSetup', () => {
  it('asks for the server and pass when no DM pass is held, then lists the campaigns', async () => {
    render(<HostSetup />);
    expect(screen.getByTestId('host-connect')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Admin pass'), { target: { value: 'pass' } });
    fireEvent.click(screen.getByText('Continue'));
    expect(await screen.findByTestId('host-campaign')).toBeTruthy();
    expect(auth.listCampaignsAsAdmin).toHaveBeenCalledWith(endpoints.httpBase, 'pass');
    expect(screen.getByText('Old Keep')).toBeTruthy();
  });

  it('skips the pass with a held DM token, and Different DM brings it back', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 20 * DAY));
    render(<HostSetup />);
    expect(screen.getByTestId('host-campaign')).toBeTruthy();
    expect(screen.queryByTestId('host-connect')).toBeNull();
    fireEvent.click(screen.getByTestId('host-different-dm'));
    expect(screen.getByTestId('host-connect')).toBeTruthy();
  });

  it('walks Campaign, Map, Invite with the starting room, and Back returns a step', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 20 * DAY));
    render(<HostSetup />);
    fireEvent.click(screen.getByText('Cragmaw'));
    const card = await screen.findByTestId('library-card');
    expect(card.textContent).toContain('Published 2h ago');
    fireEvent.click(card);
    fireEvent.click(await screen.findByText('Vestibule of Ash'));
    fireEvent.click(screen.getByTestId('host-open'));
    expect(await screen.findByTestId('host-invite')).toBeTruthy();
    expect(auth.startSession).toHaveBeenCalledWith('c1', expect.any(String), { sceneId: 's1', roomId: 'r-vestibule' }, 's1', undefined);
    expect(screen.getByTestId('invite-code').textContent).toBe('ABC234');
    expect(screen.getByTestId('invite-qr')).toBeTruthy();
    fireEvent.click(screen.getByTestId('host-back'));
    expect(screen.getByTestId('host-map')).toBeTruthy();
    fireEvent.click(screen.getByTestId('host-back'));
    expect(screen.getByTestId('host-campaign')).toBeTruthy();
  });

  it('refreshes a held DM token with under a week left before using it', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 2 * DAY));
    vi.mocked(auth.refreshDmToken).mockResolvedValue({ token: tokenFor(Date.now() + 30 * DAY), campaignId: 'c1', exp: Date.now() + 30 * DAY });
    render(<HostSetup />);
    fireEvent.click(screen.getByText('Cragmaw'));
    await screen.findByTestId('host-map');
    expect(auth.refreshDmToken).toHaveBeenCalledWith('c1', expect.any(String));
  });

  it('redeems a handoff from the canvas and lands on the Map step', async () => {
    window.location.hash = '#handoff=abc123';
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) });
    render(<HostSetup />);
    expect(await screen.findByTestId('host-map')).toBeTruthy();
    expect(auth.redeemHandoff).toHaveBeenCalledWith('abc123');
    expect(window.location.hash).toBe('');
    await waitFor(() => expect(localStorage.getItem('gg.table.dm.c1')).not.toBeNull());
  });

  it('spends a single-use handoff code once, even mounted twice', async () => {
    window.location.hash = '#handoff=once42';
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) });
    render(
      <StrictMode>
        <HostSetup />
      </StrictMode>,
    );
    expect(await screen.findByTestId('host-map')).toBeTruthy();
    expect(auth.redeemHandoff).toHaveBeenCalledTimes(1);
  });

  it('redeems the exact code off /host?e2e=1#handoff=, once', async () => {
    const code = 'Zm9v-YmFy_baz0123456789abcdefABCDEF-_xyz';
    window.history.replaceState(null, '', `/host?e2e=1#handoff=${code}`);
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) });
    render(<HostSetup />);
    expect(await screen.findByTestId('host-map')).toBeTruthy();
    expect(vi.mocked(auth.redeemHandoff).mock.calls).toEqual([[code]]);
    expect(window.location.search).toBe('?e2e=1');
    expect(window.location.hash).toBe('');
  });

  it('resumes a table that is already open on the Invite step', async () => {
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 20 * DAY));
    vi.mocked(auth.fetchActiveSession).mockResolvedValue({ sessionId: 'x', inviteCode: 'LIVE42' });
    render(<HostSetup />);
    fireEvent.click(screen.getByText('Cragmaw'));
    expect(await screen.findByText('Your table is already open')).toBeTruthy();
    expect(screen.getByTestId('invite-code').textContent).toBe('LIVE42');
  });
});

// C3: a DM back from Discord lands like a handoff, in the stored campaigns; a refusal says why.
describe('HostSetup, Discord sign-in', () => {
  beforeEach(() => {
    vi.mocked(auth.redeemDiscordSignIn).mockReset();
  });

  it('redeems ?signin= once, even mounted twice, keeps the DM pass and opens the library', async () => {
    window.history.replaceState(null, '', '/host?e2e=1&signin=dm-code-1');
    vi.mocked(auth.redeemDiscordSignIn).mockResolvedValue({ campaigns: [{ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) }] });
    render(
      <StrictMode>
        <HostSetup />
      </StrictMode>,
    );
    expect(await screen.findByTestId('host-map')).toBeTruthy();
    expect(vi.mocked(auth.redeemDiscordSignIn).mock.calls).toEqual([['dm-code-1']]);
    expect(window.location.search).toBe('?e2e=1');
    await waitFor(() => expect(localStorage.getItem('gg.table.dm.c1')).not.toBeNull());
    expect(JSON.parse(localStorage.getItem('gg.table.dm.campaigns')!)).toEqual([{ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }]);
  });

  it('says the sign-in ran out when the code is spent, above the admin pass', async () => {
    window.history.replaceState(null, '', '/host?signin=dm-code-2');
    vi.mocked(auth.redeemDiscordSignIn).mockResolvedValue('expired');
    render(<HostSetup />);
    const refused = await screen.findByTestId('host-refused');
    expect(refused.getAttribute('data-reason')).toBe('expired');
    expect(refused.textContent).toContain('The sign-in ran out of time before it finished.');
    expect(screen.getByLabelText('Admin pass')).toBeTruthy();
    expect(window.location.search).toBe('');
  });

  it('names the account that is not the DM, and offers the admin pass', () => {
    window.history.replaceState(null, '', '/host?signin_error=not-the-dm&who=ravi.alt');
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 20 * DAY));
    render(<HostSetup />);
    const refused = screen.getByTestId('host-refused');
    // Reads true whether or not the sign-in named a campaign.
    expect(refused.textContent).toContain(
      "That Discord account doesn't run a campaign here" +
        "You're signed in as ravi.alt." +
        'Sign in with the account you run your campaign from, or use the admin pass below.',
    );
    expect(screen.getByTestId('host-connect')).toBeTruthy();
    expect(auth.redeemDiscordSignIn).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
  });

  // F4: with sign-in on, the DM signs in here without naming a campaign.
  it('offers Continue with Discord beside the admin pass only when the server signs in with Discord', async () => {
    window.history.replaceState(null, '', '/host');
    const { unmount } = render(<HostSetup />);
    await waitFor(() => expect(auth.discordSignInEnabled).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Continue with Discord' })).toBeNull();
    unmount();

    vi.mocked(auth.discordSignInEnabled).mockResolvedValue(true);
    render(<HostSetup />);
    fireEvent.click(await screen.findByRole('button', { name: 'Continue with Discord' }));
    expect(auth.startDiscordSignIn).toHaveBeenCalledWith({ dm: true });
    expect(screen.getByLabelText('Admin pass')).toBeTruthy();
  });

  it('keeps every campaign a sign-in hands back and moves to the campaign step', async () => {
    window.history.replaceState(null, '', '/host?signin=dm-code-3');
    vi.mocked(auth.redeemDiscordSignIn).mockResolvedValue({
      campaigns: [
        { campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) },
        { campaignId: 'c2', campaignName: 'Emberhold', token: tokenFor(Date.now() + 30 * DAY) },
      ],
    });
    render(<HostSetup />);
    const stored = await screen.findByTestId('host-stored-campaigns');
    expect(stored.textContent).toContain('Cragmaw');
    expect(stored.textContent).toContain('Emberhold');
    expect(screen.queryByTestId('host-map')).toBeNull();
    expect(localStorage.getItem('gg.table.dm.c1')).not.toBeNull();
    expect(localStorage.getItem('gg.table.dm.c2')).not.toBeNull();
    expect(window.location.search).toBe('');
  });

  // F5: another account goes back through Discord's approval screen.
  it('offers another account on a refusal when the server signs in with Discord', async () => {
    window.history.replaceState(null, '', '/host?signin_error=not-the-dm&who=ravi.alt');
    vi.mocked(auth.discordSignInEnabled).mockResolvedValue(true);
    render(<HostSetup />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use another account' }));
    expect(auth.startDiscordSignIn).toHaveBeenCalledWith({ dm: true, switchAccount: true });
  });
});

// Table fix pass F1 and F18: the wizard offers the map's party start (picked by default), rooms
// with their outline, and a real QR code; a table already open carries on.
describe('HostSetup starts', () => {
  const ROOMED = {
    ...MAP,
    mapSettings: { name: 'Outdoor Cave', partyStart: { x: 15.5, y: 7.5 }, fixedSize: { width: 30, height: 20, locked: true } },
    layers: [{ id: 'layer-1', type: 'dungeon', rooms: [{ id: 'r-hall', name: 'Hall', boundary: [[4, 4], [12, 4], [12, 10], [4, 10]] }] }],
  };

  it('opens on the party start by default, draws room outlines, and shows a QR code', async () => {
    vi.mocked(auth.fetchMapDoc).mockResolvedValue(ROOMED);
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 20 * DAY));
    render(<HostSetup />);
    fireEvent.click(screen.getByText('Cragmaw'));
    fireEvent.click(await screen.findByTestId('library-card'));
    const party = await screen.findByTestId('start-party');
    expect(party.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('start-room-outline')).toBeTruthy();
    fireEvent.click(screen.getByTestId('host-open'));
    expect(await screen.findByTestId('host-invite')).toBeTruthy();
    expect(auth.startSession).toHaveBeenCalledWith('c1', expect.any(String), undefined, 's1', { sceneId: 's1', x: 15.5, y: 7.5 });
    expect(screen.getByRole('img', { name: 'Invite QR code' })).toBeTruthy();
  });

  it('offers the centre of the map when there is no party start and no room', async () => {
    vi.mocked(auth.fetchMapDoc).mockResolvedValue({ ...MAP, mapSettings: { name: 'Field', fixedSize: { width: 30, height: 20, locked: true } }, layers: [] });
    saveDmToken({ campaignId: 'c1', name: 'Cragmaw', server: endpoints.httpBase }, tokenFor(Date.now() + 20 * DAY));
    render(<HostSetup />);
    fireEvent.click(screen.getByText('Cragmaw'));
    fireEvent.click(await screen.findByTestId('library-card'));
    expect((await screen.findByTestId('start-centre')).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('host-open'));
    await screen.findByTestId('host-invite');
    expect(auth.startSession).toHaveBeenCalledWith('c1', expect.any(String), undefined, 's1', { sceneId: 's1', x: 15, y: 10 });
  });

  it('carries a running table on from the canvas handoff, on the scene it named', async () => {
    window.location.hash = '#handoff=code-1';
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY), sceneId: 's1' });
    vi.mocked(auth.fetchActiveSession).mockResolvedValue({ sessionId: 'x', inviteCode: 'ABC234' } as Awaited<ReturnType<typeof auth.fetchActiveSession>>);
    vi.mocked(auth.startSession).mockResolvedValue({ sessionId: 'x', campaignId: 'c1', inviteCode: 'ABC234', resumed: true });
    render(<HostSetup />);
    expect(await screen.findByText('Your table is already open')).toBeTruthy();
    expect(auth.startSession).toHaveBeenCalledWith('c1', expect.any(String), undefined, 's1');
  });
});
