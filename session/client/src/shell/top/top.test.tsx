import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSceneLibrary } from '../../modules/scene/store';
import { usePreparedScenes } from '../../modules/scene/prepared';
import { useSessionStore } from '../../session/store';
import { useHotkeys } from '../hotkeys';
import { useTableShell } from '../tableShell';
import { InviteButton, InviteCard } from './InviteCard';
import { Presence } from './Presence';
import { SceneSwitcher } from './SceneSwitcher';
import { SessionMenu } from './SessionMenu';
import { openSheetNow } from '../sheets/registry';
import { useTokensTab } from '../../modules/tokens/tokensTabState';
import { TitleCard } from './TitleCard';
import { AsPlayersButton } from './TopRight';
import { useAsPlayers } from '../../modules/fog/asPlayers';

const dm: PlayerInfo = { identityId: 'd', name: 'Dana', role: 'dm', connected: true };
const pia: PlayerInfo = { identityId: 'p1', name: 'Pia Stone', role: 'player', connected: true };
const bo: PlayerInfo = { identityId: 'p2', name: 'Bo', role: 'player', connected: false };

function session(players: PlayerInfo[], modules: Record<string, unknown> = {}): SessionState {
  return {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'a',
    scenes: [
      { id: 'a', name: 'Web Gallery', mapId: 'm1' },
      { id: 'b', name: 'Crypt', mapId: 'm2' },
    ],
    players,
    modules,
  };
}

interface Sent {
  module: string;
  action: string;
  payload: unknown;
}
function capture(): Sent[] {
  const sent: Sent[] = [];
  useSessionStore.setState({ client: { send: (m: Sent) => sent.push(m) } as unknown as WebSocketClient });
  return sent;
}

beforeEach(() => {
  cleanup();
  useSessionStore.setState({ you: dm, session: session([dm]), inviteCode: 'ABCD12', token: null, client: null });
  useSceneLibrary.setState({ scenes: [] });
  usePreparedScenes.setState({ ready: {}, pending: {} });
  useTableShell.setState({ dockTab: null, lastDockTab: 'fog', card: null });
});

describe('As players see it', () => {
  const fogged = (on: boolean) => session([dm], { fog: { byScene: { a: { on } } } });

  it('shows the DM the button while fog is on, and flips the local view', () => {
    useAsPlayers.getState().set(false);
    useSessionStore.setState({ session: fogged(false) });
    const { rerender } = render(<AsPlayersButton />);
    expect(screen.queryByTestId('as-players')).toBeNull();
    act(() => useSessionStore.setState({ session: fogged(true) }));
    rerender(<AsPlayersButton />);
    fireEvent.click(screen.getByTestId('as-players'));
    expect(useAsPlayers.getState().on).toBe(true);
    expect(screen.getByTestId('as-players').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('as-players'));
    expect(useAsPlayers.getState().on).toBe(false);
  });

  it('never shows it to a player', () => {
    useSessionStore.setState({ you: pia, session: fogged(true) });
    render(<AsPlayersButton />);
    expect(screen.queryByTestId('as-players')).toBeNull();
  });
});

describe('TitleCard', () => {
  it('names the live scene and opens Sky from the time chip, which leaves the dock be', async () => {
    render(<TitleCard />);
    expect(screen.getByTestId('title-scene').textContent).toBe('Web Gallery');
    expect(screen.getByTestId('title-world').textContent).toBe('Day');
    fireEvent.click(screen.getByTestId('title-world'));
    expect(await screen.findByTestId('world-body')).toBeTruthy();
    expect(screen.getByTestId('sky-popover').hasAttribute('data-keeps-digits')).toBe(true);
    expect(useTableShell.getState().dockTab).toBeNull();
  });

  it('Escape shuts the Sky popover and leaves an open dock open', async () => {
    const Keys = () => {
      useHotkeys();
      return null;
    };
    render(
      <>
        <Keys />
        <TitleCard />
      </>,
    );
    act(() => useTableShell.setState({ dockTab: 'map' }));
    fireEvent.click(screen.getByTestId('title-world'));
    const sky = await screen.findByTestId('sky-popover');
    fireEvent.keyDown(sky, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('sky-popover')).toBeNull());
    expect(useTableShell.getState().dockTab).toBe('map');
    act(() => useTableShell.setState({ dockTab: null }));
  });

  it('gives a player no scene switcher', () => {
    useSessionStore.setState({ you: pia });
    render(<TitleCard />);
    expect(screen.queryByTestId('title-switcher')).toBeNull();
  });

  // Table fix pass §4.3 (F13): Movement locked on every seat. The fog has no mode to name.
  it('shows Movement locked on every seat, and no fog chip', () => {
    useSessionStore.setState({
      session: session([dm], { table: { paused: false, movementLocked: true }, fog: { byScene: { a: { on: true } } } }),
    });
    render(<TitleCard />);
    expect(screen.getByTestId('locked-chip').textContent).toBe('Movement locked');
    expect(screen.queryByTestId('fog-mode-chip')).toBeNull();
    cleanup();
    useSessionStore.setState({ you: pia });
    render(<TitleCard />);
    expect(screen.getByTestId('locked-chip')).toBeTruthy();
  });

  it('resets the live map through a confirm box that says what goes and what stays', async () => {
    // The switcher asks for the scene library as it opens; only the reset answers with a scene.
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith('/reset') ? Response.json({ sceneId: 'a' }) : Response.json({ scenes: [] }),
    );
    const resets = () => fetch.mock.calls.filter(([url]) => url.endsWith('/reset'));
    vi.stubGlobal('fetch', fetch);
    try {
      useSessionStore.setState({ token: 'dm-token' });
      render(<TitleCard />);
      fireEvent.click(screen.getByTestId('title-switcher'));
      fireEvent.click(await screen.findByTestId('scene-reset'));
      const box = await screen.findByTestId('reset-map');
      expect(box.textContent).toContain('Web Gallery goes back to the map as you published it');
      expect(screen.getByTestId('reset-map-goes').textContent).toContain('every journal card you have published');
      expect(screen.getByTestId('reset-map-stays').textContent).toBe('Your party start area, placed sounds, DM pins and fog settings.');
      // Cancel first: nothing is sent.
      fireEvent.click(within(box).getByRole('button', { name: 'Cancel' }));
      await waitFor(() => expect(screen.queryByTestId('reset-map')).toBeNull());
      expect(resets()).toHaveLength(0);

      fireEvent.click(screen.getByTestId('title-switcher'));
      fireEvent.click(await screen.findByTestId('scene-reset'));
      fireEvent.click(await screen.findByTestId('reset-map-confirm'));
      await waitFor(() => expect(resets()).toHaveLength(1));
      const [url, init] = resets()[0]!;
      expect(url).toMatch(/\/api\/scenes\/a\/reset$/);
      expect(init!.method).toBe('POST');
      expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer dm-token');
      await waitFor(() => expect(screen.queryByTestId('reset-map')).toBeNull());
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('SceneSwitcher', () => {
  it('filters, marks the live scene and switches through scenes:activate', () => {
    const sent = capture();
    const done = vi.fn();
    render(<SceneSwitcher onDone={done} />);
    expect(screen.getAllByTestId('scene-row')).toHaveLength(2);
    expect(screen.getByTestId('scene-live')).toBeTruthy();
    fireEvent.change(screen.getByTestId('scene-search'), { target: { value: 'cry' } });
    expect(screen.getAllByTestId('scene-row')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('scene-switch'));
    expect(sent[0]).toMatchObject({ module: 'scenes', action: 'activate', payload: { sceneId: 'b' } });
    expect(done).toHaveBeenCalled();
  });

  it('shows Ready for a prepared scene in place of Prepare', () => {
    usePreparedScenes.setState({ ready: { b: 'm2' }, pending: {} });
    render(<SceneSwitcher />);
    expect(screen.getByTestId('scene-ready')).toBeTruthy();
    expect(screen.queryByTestId('scene-prepare')).toBeNull();
  });

  it('offers Reset this map on the live row only', () => {
    const reset = vi.fn();
    render(<SceneSwitcher onReset={reset} />);
    const live = screen.getAllByTestId('scene-row')[0]!;
    expect(within(live).getByTestId('scene-reset').textContent).toBe('Reset this map…');
    expect(within(screen.getAllByTestId('scene-row')[1]!).queryByTestId('scene-reset')).toBeNull();
    fireEvent.click(within(live).getByTestId('scene-reset'));
    expect(reset).toHaveBeenCalledTimes(1);
  });
});

describe('Presence', () => {
  it('draws one avatar per person, away ones marked', () => {
    useSessionStore.setState({ session: session([dm, pia, bo]) });
    render(<Presence />);
    const avatars = screen.getAllByTestId('presence-avatar');
    expect(avatars.map((a) => a.textContent)).toEqual(['DA', 'PS', 'BO']);
    expect(avatars[2]!.getAttribute('data-connected')).toBe('false');
  });

  it('shows a signed-in seat by its Discord picture under the seat’s own name, a seat without one as a guest, and never the id', () => {
    const aino: PlayerInfo = { ...pia, name: 'Nettle', discord: { id: '81234567890123456', name: 'Aino', avatar: 'https://cdn.discordapp.com/avatars/8/a.png' } };
    useSessionStore.setState({ session: session([dm, aino, bo]) });
    const { container } = render(<Presence />);
    const avatars = screen.getAllByTestId('presence-avatar');
    expect(avatars[1]!.querySelector('img')!.getAttribute('src')).toBe('https://cdn.discordapp.com/avatars/8/a.png');
    // F6: the seat's name (their name in that Discord server), not the Discord account's own.
    expect(avatars[1]!.getAttribute('title')).toBe('Nettle');
    expect(container.innerHTML).not.toContain('Aino');
    expect(avatars[2]!.getAttribute('title')).toBe('Bo · guest · away');
    expect(avatars[2]!.textContent).toBe('BO');
    // The DM is never called a guest.
    expect(avatars[0]!.getAttribute('title')).toBe('Dana (you) · DM');
    expect(container.innerHTML).not.toContain('81234567890123456');
  });

  it('calls nobody a guest when no seat signed in with Discord', () => {
    useSessionStore.setState({ session: session([dm, pia, bo]) });
    render(<Presence />);
    expect(screen.getAllByTestId('presence-avatar').map((a) => a.getAttribute('title'))).toEqual(['Dana (you) · DM', 'Pia Stone', 'Bo · away']);
  });
});

describe('Invite', () => {
  it('shows the big card with code, link and QR box until the first player joins', () => {
    const { rerender } = render(<InviteCard />);
    expect(screen.getByTestId('invite-code').textContent).toBe('ABCD12');
    expect(screen.getByTestId('invite-link').textContent).toContain('/join/ABCD12');
    expect(screen.getByTestId('invite-qr')).toBeTruthy();
    expect(within(screen.getByTestId('invite-card')).getByText('Waiting for players')).toBeTruthy();
    act(() => useSessionStore.setState({ session: session([dm, pia]) }));
    rerender(<InviteCard />);
    expect(screen.queryByTestId('invite-card')).toBeNull();
  });

  it('brings a hidden card back with the new code after a session reset', () => {
    render(<InviteCard />);
    fireEvent.click(screen.getByTestId('invite-card-hide'));
    expect(screen.queryByTestId('invite-card')).toBeNull();
    act(() => useSessionStore.getState().setInviteCode('NEW123'));
    expect(screen.getByTestId('invite-code').textContent).toBe('NEW123');
  });

  it('keeps the Invite button for the DM only', () => {
    const { unmount } = render(<InviteButton />);
    expect(screen.getByTestId('invite-button')).toBeTruthy();
    unmount();
    useSessionStore.setState({ you: pia });
    render(<InviteButton />);
    expect(screen.queryByTestId('invite-button')).toBeNull();
  });
});

describe('SessionMenu', () => {
  const tokens = {
    library: {},
    byScene: { a: { t1: { id: 't1', name: 'Bram', x: 0, y: 0, ownerId: null }, t2: { id: 't2', name: 'Wolf', x: 1, y: 1, ownerId: 'p1' } } },
  };

  it("names the token each player holds and opens the Tokens tab's Party view to hand characters out", async () => {
    useSessionStore.setState({ session: session([dm, pia], { tokens, table: { paused: false, movementLocked: false } }) });
    useTokensTab.setState({ view: 'map', seatId: null, seatPanel: null, typeEditor: null });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    expect((await screen.findByTestId('seat-token-p1')).textContent).toBe('Wolf');
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByTestId('open-party-seats'));
    expect(useTableShell.getState().dockTab).toBe('tokens');
    expect(useTokensTab.getState().view).toBe('party');
    expect(openSheetNow()).toBeNull();
    await waitFor(() => expect(screen.queryByTestId('session-popover')).toBeNull());
  });

  it('pauses the table and locks movement through the table module', async () => {
    const sent = capture();
    useSessionStore.setState({ session: session([dm], { table: { paused: false, movementLocked: false } }) });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    fireEvent.click(await screen.findByRole('switch', { name: 'Pause the table' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Lock token movement' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Limit movement to speed' }));
    expect(sent).toEqual([
      expect.objectContaining({ module: 'table', action: 'pause', payload: { on: true } }),
      expect.objectContaining({ module: 'table', action: 'lock-movement', payload: { on: true } }),
      expect.objectContaining({ module: 'table', action: 'limit-speed', payload: { on: true } }),
    ]);
    expect(screen.getByTestId('session-invite-code').textContent).toBe('ABCD12');
    expect(screen.getByTestId('export-campaign')).toBeTruthy();
    expect(screen.getByTestId('library-download').textContent).toMatch(/^Download the full library/);
    fireEvent.click(screen.getByTestId('end-session'));
    expect(screen.getByTestId('end-session-confirm')).toBeTruthy();
  });

  it('lists a signed-in seat by its own name and Discord picture, and one without as a guest', async () => {
    const aino: PlayerInfo = { ...pia, name: 'Nettle', discord: { id: '81234567890123456', name: 'Aino', avatar: 'https://cdn.discordapp.com/avatars/8/a.png' } };
    useSessionStore.setState({ session: session([dm, aino, { ...bo, connected: true }]) });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    const rows = within(await screen.findByTestId('session-roster')).getAllByRole('listitem');
    expect(rows[1]!.textContent).toContain('Nettle');
    expect(rows[1]!.textContent).not.toContain('Aino');
    expect(rows[1]!.querySelector('img')!.getAttribute('src')).toBe('https://cdn.discordapp.com/avatars/8/a.png');
    expect(rows[2]!.textContent).toContain('Boguest');
    expect(rows[1]!.textContent).not.toContain('guest');
    expect(screen.getByTestId('session-popover').innerHTML).not.toContain('81234567890123456');
  });

  it('offers Allow guests without Discord on a linked campaign, and saves it with the DM token', async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      Response.json({ guildName: 'Good Goblin', dmDiscordId: '1', allowGuests: init?.method === 'PATCH' }),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      useSessionStore.setState({ token: 'dm-token', session: session([dm], { table: { paused: false, movementLocked: false } }) });
      render(<SessionMenu />);
      fireEvent.click(screen.getByTestId('session-menu'));
      const toggle = await screen.findByRole('switch', { name: 'Allow guests without Discord' });
      expect(toggle.getAttribute('aria-checked')).toBe('false');
      expect(fetch.mock.calls[0]![0]).toMatch(/\/api\/campaigns\/c1\/discord$/);
      expect((fetch.mock.calls[0]![1]!.headers as Record<string, string>).Authorization).toBe('Bearer dm-token');
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('true'));
      const patch = fetch.mock.calls[1]!;
      expect(patch[1]!.method).toBe('PATCH');
      expect(JSON.parse(String(patch[1]!.body))).toEqual({ allowGuests: true });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows no guests switch on a campaign with no Discord server', async () => {
    const fetch = vi.fn(async () => Response.json({ error: 'not-linked' }, { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    try {
      useSessionStore.setState({ token: 'dm-token', session: session([dm], { table: { paused: false, movementLocked: false } }) });
      render(<SessionMenu />);
      fireEvent.click(screen.getByTestId('session-menu'));
      await screen.findByRole('switch', { name: 'Pause the table' });
      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('allow-guests')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('greys out Reset session until the table has started once', async () => {
    useSessionStore.setState({ session: session([dm], { table: { paused: false, movementLocked: false, startedOnce: false } }) });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    const open = await screen.findByTestId('reset-session-open');
    expect((open as HTMLButtonElement).disabled).toBe(true);
    // The reason is on a wrapper the keyboard can reach.
    const why = screen.getByTestId('reset-session-why');
    expect(why.getAttribute('tabindex')).toBe('0');
    fireEvent.focus(why);
    expect((await screen.findByText('The table has not started yet')).textContent).toBe('The table has not started yet');
    act(() => useSessionStore.setState({ session: session([dm], { table: { paused: false, movementLocked: false, startedOnce: true } }) }));
    await waitFor(() => expect((screen.getByTestId('reset-session-open') as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByTestId('reset-session-why')).toBeNull();
  });

  it('resets the session through a confirm box and moves the DM seat to the new one', async () => {
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      url.endsWith('/reset')
        ? Response.json({ sessionId: 's2', inviteCode: 'NEW123', previousSessionId: 's1' })
        : Response.json({ error: 'not-linked' }, { status: 404 }),
    );
    vi.stubGlobal('fetch', fetch);
    const realConnect = useSessionStore.getState().connect;
    const connect = vi.fn();
    try {
      useSessionStore.setState({
        token: 'dm-token',
        connect,
        session: session([dm], { table: { paused: false, movementLocked: false, startedOnce: true } }),
      });
      render(<SessionMenu />);
      fireEvent.click(screen.getByTestId('session-menu'));
      fireEvent.click(await screen.findByTestId('reset-session-open'));
      await waitFor(() => expect(screen.queryByTestId('session-popover')).toBeNull());
      expect((await screen.findByTestId('reset-session')).textContent).toContain('a new one opens in the lobby with a new invite link');
      expect(screen.getByTestId('reset-session-goes').textContent).toContain('Every player character is removed');
      fireEvent.click(screen.getByTestId('reset-session-confirm'));
      await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
      const [url, init] = fetch.mock.calls.find(([u]) => u.endsWith('/reset'))!;
      expect(url).toMatch(/\/api\/sessions\/s1\/reset$/);
      expect(init!.method).toBe('POST');
      // The same DM token opens the new table, under the new code the Invite card shows.
      expect(connect.mock.calls[0]![0]).toBe('dm-token');
      expect(useSessionStore.getState().inviteCode).toBe('NEW123');
      await waitFor(() => expect(screen.queryByTestId('reset-session')).toBeNull());
    } finally {
      useSessionStore.setState({ connect: realConnect });
      vi.unstubAllGlobals();
    }
  });

  it('gives a player Leave table and no DM controls', async () => {
    useSessionStore.setState({ you: pia, session: session([dm, pia]) });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    expect(await screen.findByTestId('leave-table')).toBeTruthy();
    expect(screen.queryByTestId('end-session')).toBeNull();
    expect(screen.queryByTestId('seat-token-p1')).toBeNull();
    expect(screen.queryByTestId('open-party-seats')).toBeNull();
    expect(screen.queryByTestId('library-download')).toBeNull();
  });
});
