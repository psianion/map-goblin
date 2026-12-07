// Hosting from a browser with no DM pass: the server and pass (or Discord), the server's
// campaigns and a new one, each landing on the campaign opened in place; the canvas's handoff
// and a return from Discord landing the same way.

import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { endpoints } from '../endpoints';
import { pendingScene, pickedPendingScene } from '../home/look';
import HostSetup from './HostSetup';

vi.mock('../session/auth', () => ({
  createCampaignAsDm: vi.fn(),
  discordSignInEnabled: vi.fn(),
  fetchActiveSession: vi.fn(),
  listCampaignsAsAdmin: vi.fn(),
  mintDmToken: vi.fn(),
  redeemHandoff: vi.fn(),
  redeemDiscordSignIn: vi.fn(),
  refreshDmToken: vi.fn(),
  startDiscordSignIn: vi.fn(),
  startSession: vi.fn(),
  UNREACHABLE: 'Could not reach the server. Check the address, and that it is running.',
}));
const auth = await import('../session/auth');

const DAY = 24 * 60 * 60 * 1000;
const tokenFor = (exp: number): string => `${btoa(JSON.stringify({ campaignId: 'c1', role: 'dm', exp })).replace(/=+$/, '')}.sig`;

beforeEach(() => {
  cleanup();
  localStorage.clear();
  pickedPendingScene();
  window.history.replaceState(null, '', '/host');
  vi.mocked(auth.listCampaignsAsAdmin).mockReset().mockResolvedValue({ campaigns: [{ id: 'c9', name: 'Old Keep', createdAt: 0, updatedAt: 0 }] });
  vi.mocked(auth.createCampaignAsDm).mockReset().mockResolvedValue({ campaignId: 'c1', identityId: 'dm', token: tokenFor(Date.now() + 30 * DAY) });
  vi.mocked(auth.mintDmToken).mockReset().mockResolvedValue({ campaignId: 'c9', token: tokenFor(Date.now() + 30 * DAY), name: 'Old Keep' });
  vi.mocked(auth.fetchActiveSession).mockReset().mockRejectedValue(new Error('none'));
  vi.mocked(auth.startSession).mockReset().mockResolvedValue({ sessionId: 'x', campaignId: 'c1', inviteCode: 'ABC234' });
  vi.mocked(auth.redeemHandoff).mockReset();
  vi.mocked(auth.refreshDmToken).mockReset();
  vi.mocked(auth.discordSignInEnabled).mockReset().mockResolvedValue(false);
  vi.mocked(auth.startDiscordSignIn).mockReset();
});

const signInWithPass = async () => {
  render(<HostSetup />);
  fireEvent.change(screen.getByLabelText('Admin pass'), { target: { value: 'pass' } });
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  return screen.findByTestId('host-campaign');
};

describe('HostSetup', () => {
  it('asks for the server and pass, then lists the campaigns on that server', async () => {
    const list = await signInWithPass();
    expect(auth.listCampaignsAsAdmin).toHaveBeenCalledWith(endpoints.httpBase, 'pass');
    expect(list.textContent).toContain('Old Keep');
  });

  it('keeps the DM pass for a server campaign picked and opens it in place', async () => {
    await signInWithPass();
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c9'));
    expect(auth.mintDmToken).toHaveBeenCalledWith(endpoints.httpBase, 'pass', 'c9');
    expect(localStorage.getItem('gg.table.dm.c9')).not.toBeNull();
  });

  it('makes a new campaign under its name and opens it in place', async () => {
    await signInWithPass();
    fireEvent.change(screen.getByLabelText('New campaign'), { target: { value: 'Cragmaw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create campaign' }));
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c1'));
    expect(auth.createCampaignAsDm).toHaveBeenCalledWith(endpoints.httpBase, 'pass', 'Cragmaw');
    expect(JSON.parse(localStorage.getItem('gg.table.dm.campaigns')!)[0]).toMatchObject({ campaignId: 'c1', name: 'Cragmaw' });
  });

  it('redeems a handoff from the canvas and opens the campaign with its scene picked', async () => {
    window.location.hash = '#handoff=abc123';
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY), sceneId: 's1' });
    render(<HostSetup />);
    expect(screen.getByTestId('host-landing')).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c1'));
    expect(auth.redeemHandoff).toHaveBeenCalledWith('abc123');
    expect(window.location.hash).toBe('');
    expect(localStorage.getItem('gg.table.dm.c1')).not.toBeNull();
    expect(pendingScene('c1')).toBe('s1');
    expect(auth.startSession).not.toHaveBeenCalled();
  });

  it('spends a single-use handoff code once, even mounted twice', async () => {
    window.location.hash = '#handoff=once42';
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) });
    render(
      <StrictMode>
        <HostSetup />
      </StrictMode>,
    );
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c1'));
    expect(auth.redeemHandoff).toHaveBeenCalledTimes(1);
  });

  it('redeems the exact code off /host?e2e=1#handoff=, once', async () => {
    const code = 'Zm9v-YmFy_baz0123456789abcdefABCDEF-_xyz';
    window.history.replaceState(null, '', `/host?e2e=1#handoff=${code}`);
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) });
    render(<HostSetup />);
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c1'));
    expect(vi.mocked(auth.redeemHandoff).mock.calls).toEqual([[code]]);
    expect(window.location.search).toBe('?e2e=1');
    expect(window.location.hash).toBe('');
  });

  it('carries a running table on from the canvas handoff, on the scene it named', async () => {
    window.location.hash = '#handoff=code-1';
    vi.mocked(auth.redeemHandoff).mockResolvedValue({ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY), sceneId: 's1' });
    vi.mocked(auth.fetchActiveSession).mockResolvedValue({ sessionId: 'x', inviteCode: 'ABC234' });
    vi.mocked(auth.startSession).mockResolvedValue({ sessionId: 'x', campaignId: 'c1', inviteCode: 'ABC234', resumed: true });
    render(<HostSetup />);
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c1'));
    expect(auth.startSession).toHaveBeenCalledWith('c1', expect.any(String), undefined, 's1');
    expect(pendingScene('c1')).toBeNull();
  });

  it('shows why a handoff failed, with the pass to fall back on', async () => {
    window.location.hash = '#handoff=gone';
    vi.mocked(auth.redeemHandoff).mockRejectedValue(new Error('That link has already been used.'));
    render(<HostSetup />);
    expect((await screen.findByTestId('host-error')).textContent).toBe('That link has already been used.');
    expect(screen.getByLabelText('Admin pass')).toBeTruthy();
    expect(window.location.pathname).toBe('/host');
  });
});

// C3: a DM back from Discord lands like a handoff, in the stored campaigns; a refusal says why.
describe('HostSetup, Discord sign-in', () => {
  beforeEach(() => {
    vi.mocked(auth.redeemDiscordSignIn).mockReset();
  });

  it('redeems ?signin= once, even mounted twice, keeps the DM pass and opens the campaign', async () => {
    window.history.replaceState(null, '', '/host?e2e=1&signin=dm-code-1');
    vi.mocked(auth.redeemDiscordSignIn).mockResolvedValue({ campaigns: [{ campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) }] });
    render(
      <StrictMode>
        <HostSetup />
      </StrictMode>,
    );
    await waitFor(() => expect(window.location.pathname).toBe('/campaign/c1'));
    expect(vi.mocked(auth.redeemDiscordSignIn).mock.calls).toEqual([['dm-code-1']]);
    expect(window.location.search).toBe('?e2e=1');
    expect(localStorage.getItem('gg.table.dm.c1')).not.toBeNull();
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

  it('keeps every campaign a sign-in hands back and goes to the home page to pick one', async () => {
    window.history.replaceState(null, '', '/host?signin=dm-code-3');
    vi.mocked(auth.redeemDiscordSignIn).mockResolvedValue({
      campaigns: [
        { campaignId: 'c1', campaignName: 'Cragmaw', token: tokenFor(Date.now() + 30 * DAY) },
        { campaignId: 'c2', campaignName: 'Emberhold', token: tokenFor(Date.now() + 30 * DAY) },
      ],
    });
    render(<HostSetup />);
    await waitFor(() => expect(window.location.pathname).toBe('/'));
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
