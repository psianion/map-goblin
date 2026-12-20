import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { endpoints } from '../endpoints';
import { useSessionStore } from '../session/store';
import JoinSession from './JoinSession';
import { prepareTableForJoin } from '../session/prepareTableForJoin';

vi.mock('../session/auth', () => ({
  resolveInviteCode: vi.fn().mockResolvedValue({ campaignId: 'c1', sessionId: 's1' }),
  joinAsPlayer: vi.fn(),
  renewSeat: vi.fn(),
  startDiscordSignIn: vi.fn(),
  redeemDiscordSignIn: vi.fn(),
  inviteCoverSrc: (code: string) => `http://server.test/api/resolve/${code}/cover`,
  UNREACHABLE: 'Could not reach the server. Check the address, and that it is running.',
  DISCORD_REQUIRED: 'This table asks players to sign in with Discord. Use Continue with Discord above.',
}));
const { joinAsPlayer, renewSeat, resolveInviteCode, startDiscordSignIn, redeemDiscordSignIn } = await import('../session/auth');

// swapSceneMap's own fetch/texture path is covered in loadSceneMap.test.ts — what matters
// here is only *that* the join flow calls it, and never lets it block navigation.
vi.mock('../session/loadSceneMap', () => ({ prefetchSceneMap: vi.fn() }));
const { prefetchSceneMap } = await import('../session/loadSceneMap');

const connect = vi.fn();

beforeEach(() => {
  cleanup();
  vi.mocked(joinAsPlayer).mockReset();
  vi.mocked(renewSeat).mockReset();
  vi.mocked(resolveInviteCode).mockReset().mockResolvedValue({ campaignId: 'c1', sessionId: 's1' });
  vi.mocked(startDiscordSignIn).mockReset();
  vi.mocked(redeemDiscordSignIn).mockReset();
  vi.mocked(prefetchSceneMap).mockReset().mockResolvedValue(undefined);
  connect.mockReset();
  // A snapshot with no active scene, already landed — the join flow's default so a real
  // `prepareTableForJoin` (component tests below don't mock it out) never eats its 5s
  // snapshot-wait. Tests of the prefetch path itself set `session` to whatever they need.
  useSessionStore.setState({ connect, session: { activeSceneId: null, scenes: [] } as never });
  window.history.pushState(null, '', '/join/ABC234');
});

describe('JoinSession', () => {
  beforeEach(() => localStorage.clear());

  it('takes a linked code and a name to the table', async () => {
    vi.mocked(joinAsPlayer).mockResolvedValue({
      identityId: 'p-1',
      campaignId: 'c1',
      sessionId: 's1',
      token: 'player-token',
    });
    render(<JoinSession code="abc234" />);

    // The link's code is pre-filled, upper-cased, and checked against the server.
    expect(screen.getByLabelText<HTMLInputElement>('Invite code').value).toBe('ABC234');
    expect((await screen.findByTestId('state-chip')).textContent).toBe('Live now');

    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Borin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take a seat' }));

    await waitFor(() => expect(connect).toHaveBeenCalledWith('player-token'));
    expect(joinAsPlayer).toHaveBeenCalledWith('ABC234', 'Borin');
    expect(window.location.pathname).toBe('/table');
  });

  it('shows why the join failed and stays put', async () => {
    vi.mocked(joinAsPlayer).mockRejectedValue(new Error('No active game for that code.'));
    render(<JoinSession code="ABC234" />);

    await screen.findByTestId('state-chip');
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Borin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take a seat' }));

    expect((await screen.findByRole('alert')).textContent).toBe('No active game for that code.');
    expect(connect).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/join/ABC234');
  });
});

// The "take your seat" board: Continue as the remembered seat, or a name box for a new one.
describe('JoinSession, take your seat', () => {
  beforeEach(() => localStorage.clear());

  it('names the table found and asks a new seat for its name only', async () => {
    vi.mocked(resolveInviteCode).mockResolvedValue({ campaignId: 'c1', sessionId: 's1', campaignName: 'Wrack and Ruin', sceneName: 'Goblin Warren' });
    render(<JoinSession code="abc234" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Wrack and Ruin' })).toBeTruthy();
    expect(screen.getByText('Scene: Goblin Warren')).toBeTruthy();
    // Found by its link: the code box has done its job.
    expect(screen.queryByLabelText('Invite code')).toBeNull();
    expect(screen.queryByTestId('join-continue')).toBeNull();
    expect(screen.getByLabelText('Your name')).toBeTruthy();
    expect(screen.getByText('You pick or make your character in the lobby.')).toBeTruthy();
    // No cover set: no picture, the page as it was.
    expect(screen.queryByTestId('join-cover')).toBeNull();
  });

  it("shows the campaign's cover from the public route when the code says it has one", async () => {
    vi.mocked(resolveInviteCode).mockResolvedValue({ campaignId: 'c1', sessionId: 's1', campaignName: 'Wrack and Ruin', hasCover: true });
    render(<JoinSession code="abc234" />);
    const cover = await screen.findByTestId<HTMLImageElement>('join-cover');
    expect(cover.getAttribute('src')).toBe('http://server.test/api/resolve/ABC234/cover');
    expect(cover.getAttribute('alt')).toBe('Wrack and Ruin cover');
    expect(cover.getAttribute('loading')).toBe('lazy');
    expect(screen.getByRole('heading', { level: 1, name: 'Wrack and Ruin' })).toBeTruthy();
    // The name field is there at once: the picture holds nothing up.
    expect(screen.getByLabelText('Your name')).toBeTruthy();
  });

  it('offers the remembered seat first, and a new name under it', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Rook', identityId: 'p-1', token: 'old-token', sessionId: 's1' }));
    render(<JoinSession code="abc234" />);
    const again = await screen.findByTestId('join-continue');
    expect(again.textContent).toContain('Continue as Rook');
    expect(again.textContent).toContain('Your seat from last time');
    expect(screen.getByLabelText('Not Rook? Sit down under a new name')).toBeTruthy();
    vi.mocked(joinAsPlayer).mockResolvedValue({ identityId: 'p-2', campaignId: 'c1', sessionId: 's1', token: 'new-token' });
    fireEvent.change(screen.getByLabelText('Not Rook? Sit down under a new name'), { target: { value: 'Mira' } });
    fireEvent.click(screen.getByRole('button', { name: 'Take a seat' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('new-token'));
    expect(joinAsPlayer).toHaveBeenCalledWith('ABC234', 'Mira');
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!)).toMatchObject({ name: 'Mira', token: 'new-token' });
  });

  it('keeps the code box on /join, where the code is typed', async () => {
    window.history.pushState(null, '', '/join');
    render(<JoinSession />);
    const box = screen.getByLabelText<HTMLInputElement>('Invite code');
    fireEvent.change(box, { target: { value: 'abc234' } });
    await waitFor(() => expect(resolveInviteCode).toHaveBeenCalledWith('ABC234'));
    expect(await screen.findByTestId('state-chip')).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Invite code').value).toBe('ABC234');
  });
});

describe('prepareTableForJoin', () => {
  const opts = { snapshotTimeoutMs: 20, capMs: 200 };

  it('skips the prefetch when the snapshot never arrives', async () => {
    useSessionStore.setState({ session: null });
    await prepareTableForJoin('tok', opts);
    expect(prefetchSceneMap).not.toHaveBeenCalled();
  });

  it('skips the prefetch when the table has no active scene', async () => {
    useSessionStore.setState({ session: { activeSceneId: null, scenes: [] } as never });
    await prepareTableForJoin('tok', opts);
    expect(prefetchSceneMap).not.toHaveBeenCalled();
  });

  it('resolves the active scene’s map and prefetches it', async () => {
    useSessionStore.setState({
      session: { activeSceneId: 's1', scenes: [{ id: 's1', mapId: 'm1' }] } as never,
    });
    await prepareTableForJoin('tok', opts);
    expect(prefetchSceneMap).toHaveBeenCalledWith('s1', 'm1', 'tok');
  });

  it('skips the prefetch, and the "Preparing map" wait, for a table still in its lobby', async () => {
    useSessionStore.setState({
      session: { activeSceneId: 's1', scenes: [{ id: 's1', mapId: 'm1' }], modules: { table: { started: false } } } as never,
    });
    const onPrefetch = vi.fn();
    await prepareTableForJoin('tok', { ...opts, onPrefetch });
    expect(prefetchSceneMap).not.toHaveBeenCalled();
    expect(onPrefetch).not.toHaveBeenCalled();

    useSessionStore.setState({
      session: { activeSceneId: 's1', scenes: [{ id: 's1', mapId: 'm1' }], modules: { table: { started: true } } } as never,
    });
    await prepareTableForJoin('tok', { ...opts, onPrefetch });
    expect(onPrefetch).toHaveBeenCalledTimes(1);
    expect(prefetchSceneMap).toHaveBeenCalledWith('s1', 'm1', 'tok');
  });

  it('never rejects when the prefetch itself fails', async () => {
    useSessionStore.setState({
      session: { activeSceneId: 's1', scenes: [{ id: 's1', mapId: 'm1' }] } as never,
    });
    vi.mocked(prefetchSceneMap).mockRejectedValue(new Error('cdn unreachable'));
    await expect(prepareTableForJoin('tok', opts)).resolves.toBeUndefined();
  });

  it('gives up at the cap rather than waiting out a hung prefetch', async () => {
    useSessionStore.setState({
      session: { activeSceneId: 's1', scenes: [{ id: 's1', mapId: 'm1' }] } as never,
    });
    vi.mocked(prefetchSceneMap).mockReturnValue(new Promise(() => {})); // never settles
    const start = Date.now();
    await prepareTableForJoin('tok', { snapshotTimeoutMs: 20, capMs: 50 });
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

// Table fix pass F2: the seat a browser last held at a campaign's table comes back by name.
describe('JoinSession, Continue as', () => {
  beforeEach(() => localStorage.clear());

  it('takes the same seat back, on a fresh token, when the session is the one it was taken in', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Pim', identityId: 'p-1', token: 'old-token', sessionId: 's1' }));
    vi.mocked(renewSeat).mockResolvedValue({ token: 'fresh-token', exp: 1234 });
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByText('Continue as Pim'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('fresh-token'));
    expect(renewSeat).toHaveBeenCalledWith('old-token');
    expect(joinAsPlayer).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!)).toEqual({
      name: 'Pim',
      identityId: 'p-1',
      token: 'fresh-token',
      sessionId: 's1',
      code: 'ABC234',
      server: endpoints.httpBase,
    });
  });

  it('joins under the remembered name when the server refuses the remembered seat', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Pim', identityId: 'p-1', token: 'expired', sessionId: 's1' }));
    vi.mocked(renewSeat).mockResolvedValue('refused');
    vi.mocked(joinAsPlayer).mockResolvedValue({ identityId: 'p-2', campaignId: 'c1', sessionId: 's1', token: 'new-token' });
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByTestId('join-continue'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('new-token'));
    expect(joinAsPlayer).toHaveBeenCalledWith('ABC234', 'Pim');
  });

  it('stays put when the server cannot be reached', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Pim', identityId: 'p-1', token: 'old-token', sessionId: 's1' }));
    vi.mocked(renewSeat).mockResolvedValue('unreachable');
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByTestId('join-continue'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/Could not reach the server/);
    expect(connect).not.toHaveBeenCalled();
    expect(joinAsPlayer).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/join/ABC234');
  });

  it('joins a new session under the remembered name, and remembers the new seat', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Pim', identityId: 'p-0', token: 'stale', sessionId: 's0' }));
    vi.mocked(joinAsPlayer).mockResolvedValue({ identityId: 'p-1', campaignId: 'c1', sessionId: 's1', token: 'new-token' });
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByTestId('join-continue'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('new-token'));
    expect(joinAsPlayer).toHaveBeenCalledWith('ABC234', 'Pim');
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!)).toMatchObject({ name: 'Pim', sessionId: 's1', token: 'new-token' });
  });
});

// C1, C2: a campaign linked to a Discord server asks for Discord; the sign-in comes back here.
describe('JoinSession, Discord', () => {
  const LINKED = { campaignId: 'c1', sessionId: 's1', signIn: 'discord', campaignName: 'Testing 01', guildName: 'Good Goblin', sceneName: 'Goblin Warren' } as const;
  const AVATAR = 'https://cdn.discordapp.com/avatars/123/abc.png';

  beforeEach(() => localStorage.clear());

  it('2a: no name field, one Continue with Discord, and what is shared', async () => {
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    render(<JoinSession code="abc234" />);
    const page = await screen.findByTestId('join-discord');
    expect(screen.queryByLabelText('Your name')).toBeNull();
    expect(screen.queryByLabelText('Invite code')).toBeNull();
    expect(screen.queryByTestId('join-as-guest')).toBeNull();
    expect(screen.getByTestId('join-campaign').textContent).toBe('Testing 01');
    expect(page.textContent).toContain('Goblin Warren');
    expect(page.textContent).toContain("Shares your Discord name and avatar, and that you're a member of the Good Goblin server.");
    fireEvent.click(screen.getByRole('button', { name: 'Continue with Discord' }));
    expect(startDiscordSignIn).toHaveBeenCalledWith({ code: 'ABC234' });
  });

  it('waits to offer a name until the linked code is checked', async () => {
    let answer!: (v: typeof LINKED) => void;
    vi.mocked(resolveInviteCode).mockReturnValue(new Promise((r) => (answer = r)));
    render(<JoinSession code="abc234" />);
    expect(screen.queryByLabelText('Your name')).toBeNull();
    answer(LINKED);
    await screen.findByTestId('join-discord');
    expect(screen.queryByLabelText('Your name')).toBeNull();
  });

  it('with guests allowed, Join as a guest opens the name field and joins by name', async () => {
    vi.mocked(resolveInviteCode).mockResolvedValue({ ...LINKED, signIn: 'optional' });
    vi.mocked(joinAsPlayer).mockResolvedValue({ identityId: 'p-9', campaignId: 'c1', sessionId: 's1', token: 'guest-token' });
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByTestId('join-as-guest'));
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Borin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join as a guest' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('guest-token'));
    expect(joinAsPlayer).toHaveBeenCalledWith('ABC234', 'Borin');
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!).discord).toBeUndefined();
    // The home page names the campaign, and asks the right server, from memory.
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!)).toMatchObject({ campaignName: 'Testing 01', server: endpoints.httpBase });
    expect(window.location.pathname).toBe('/table');
  });

  it('W2: offers no Continue as for a guest seat while the table asks for Discord, and does while guests are allowed', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Pim', identityId: 'p-1', token: 'old', sessionId: 's1' }));
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    render(<JoinSession code="abc234" />);
    const page = await screen.findByTestId('join-discord');
    expect(screen.queryByTestId('join-continue')).toBeNull();
    expect(page.textContent).not.toContain('Continue as');
    cleanup();
    vi.mocked(resolveInviteCode).mockResolvedValue({ ...LINKED, signIn: 'optional' });
    render(<JoinSession code="abc234" />);
    expect((await screen.findByTestId('join-continue')).textContent).toBe('Continue as Pim');
  });

  it('W3: a guest refused because guests were turned off is pointed at Continue with Discord above', async () => {
    vi.mocked(resolveInviteCode).mockResolvedValue({ ...LINKED, signIn: 'optional' });
    vi.mocked(joinAsPlayer).mockRejectedValue(new Error('This table asks players to sign in with Discord. Use Continue with Discord above.'));
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByTestId('join-as-guest'));
    fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Borin' } });
    fireEvent.click(screen.getByRole('button', { name: 'Join as a guest' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('This table asks players to sign in with Discord. Use Continue with Discord above.');
    expect(alert.textContent).not.toContain('Reload');
    const discord = screen.getByRole('button', { name: 'Continue with Discord' });
    expect(discord.compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The page is the Discord one now: no guest form, no second try by name.
    expect(screen.queryByLabelText('Your name')).toBeNull();
    expect(screen.queryByTestId('join-as-guest')).toBeNull();
    expect(connect).not.toHaveBeenCalled();
  });

  it('redeems ?signin= once, even mounted twice, takes it out of the address and goes in', async () => {
    window.history.pushState(null, '', '/join/ABC234?e2e=1&signin=one-minute');
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    vi.mocked(redeemDiscordSignIn).mockResolvedValue({ identityId: 'p-1', campaignId: 'c1', sessionId: 's1', token: 'discord-token', name: 'Aino', avatar: AVATAR });
    render(
      <StrictMode>
        <JoinSession code="abc234" />
      </StrictMode>,
    );
    await waitFor(() => expect(connect).toHaveBeenCalledWith('discord-token'));
    expect(vi.mocked(redeemDiscordSignIn).mock.calls).toEqual([['one-minute']]);
    expect(window.location.pathname).toBe('/table');
    expect(window.location.search).toBe('?e2e=1');
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!)).toEqual({
      name: 'Aino',
      identityId: 'p-1',
      token: 'discord-token',
      sessionId: 's1',
      code: 'ABC234',
      discord: { name: 'Aino', avatar: AVATAR },
      server: endpoints.httpBase,
    });
  });

  it('a spent sign-in code reads as a sign-in that ran out, with Try again', async () => {
    window.history.pushState(null, '', '/join/ABC234?signin=spent');
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    vi.mocked(redeemDiscordSignIn).mockResolvedValue('expired');
    render(<JoinSession code="abc234" />);
    const refused = await screen.findByTestId('join-refused');
    expect(refused.getAttribute('data-reason')).toBe('expired');
    expect(refused.textContent).toContain('The sign-in ran out of time before it finished.');
    expect(window.location.search).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(startDiscordSignIn).toHaveBeenCalledWith({ code: 'ABC234' });
    expect(connect).not.toHaveBeenCalled();
  });

  it('2c: names the account that is not in the server, and offers two ways forward', async () => {
    window.history.pushState(null, '', '/join/ABC234?signin_error=not-member&who=ravi.alt');
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    render(<JoinSession code="abc234" />);
    const refused = screen.getByTestId('join-refused');
    expect(refused.textContent).toContain("You can't join this table yet");
    expect(refused.textContent).toContain("You're signed in as ravi.alt, but ravi.alt isn't a member of this campaign's Discord server.");
    await waitFor(() => expect(refused.textContent).toContain('Ask your DM for an invite to Good Goblin, then try again.'));
    expect(window.location.search).toBe('');
    // F5: another account means Discord's approval screen again, where the account can change.
    fireEvent.click(screen.getByRole('button', { name: 'Use another account' }));
    expect(startDiscordSignIn).toHaveBeenLastCalledWith({ code: 'ABC234', switchAccount: true });
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(startDiscordSignIn).toHaveBeenLastCalledWith({ code: 'ABC234' });
    expect(redeemDiscordSignIn).not.toHaveBeenCalled();
  });

  it('offers another account on every refusal', () => {
    for (const reason of ['not-member', 'banned', 'expired', 'denied', 'unavailable'] as const) {
      cleanup();
      vi.mocked(startDiscordSignIn).mockClear();
      window.history.pushState(null, '', `/join/ABC234?signin_error=${reason}&who=ravi.alt`);
      render(<JoinSession code="abc234" />);
      fireEvent.click(screen.getByRole('button', { name: 'Use another account' }));
      expect(startDiscordSignIn).toHaveBeenCalledWith({ code: 'ABC234', switchAccount: true });
    }
  });

  it('gives every refusal its own sentence', () => {
    const seen = new Set<string>();
    for (const reason of ['not-member', 'banned', 'expired', 'denied', 'unavailable'] as const) {
      cleanup();
      window.history.pushState(null, '', `/join/ABC234?signin_error=${reason}&who=ravi.alt`);
      render(<JoinSession code="abc234" />);
      const why = screen.getByTestId('join-refused').querySelector('p:not([data-testid])')!.textContent!;
      expect(seen.has(why)).toBe(false);
      seen.add(why);
    }
    expect(seen.size).toBe(5);
  });

  it('2b: a returning visit with a Discord seat shows who they are, and Go to the table takes the seat back', async () => {
    localStorage.setItem(
      'gg.table.seat.c1',
      JSON.stringify({ name: 'Aino', identityId: 'p-1', token: 'old-token', sessionId: 's1', code: 'ABC234', discord: { name: 'Aino', avatar: AVATAR } }),
    );
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    vi.mocked(renewSeat).mockResolvedValue({ token: 'fresh-token', exp: 1 });
    render(<JoinSession code="abc234" />);
    const seated = await screen.findByTestId('join-seated');
    expect(seated.textContent).toContain("You're at the table");
    expect(screen.getByTestId('join-seated-name').textContent).toBe('Aino');
    expect(screen.getByRole('img', { name: 'Discord membership checked' })).toBeTruthy();
    expect(seated.textContent).toContain('Signed in with Discord · member of Good Goblin');
    expect(screen.getByTestId('discord-avatar').getAttribute('src')).toBe(AVATAR);
    fireEvent.click(screen.getByRole('button', { name: 'Go to the table' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('fresh-token'));
    expect(joinAsPlayer).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('gg.table.seat.c1')!).discord).toEqual({ name: 'Aino', avatar: AVATAR });
  });

  it('2b: a Discord seat from an earlier session goes back through Discord, never by name', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Aino', identityId: 'p-1', token: 'stale', sessionId: 's0', discord: { name: 'Aino' } }));
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByTestId('join-continue'));
    await waitFor(() => expect(startDiscordSignIn).toHaveBeenCalledWith({ code: 'ABC234' }));
    expect(joinAsPlayer).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
  });

  it('2b: Not you? Sign out forgets the seat and asks for Discord again', async () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify({ name: 'Aino', identityId: 'p-1', token: 't', sessionId: 's1', discord: { name: 'Aino' } }));
    vi.mocked(resolveInviteCode).mockResolvedValue(LINKED);
    render(<JoinSession code="abc234" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(localStorage.getItem('gg.table.seat.c1')).toBeNull();
    expect(screen.getByTestId('join-discord')).toBeTruthy();
  });
});
