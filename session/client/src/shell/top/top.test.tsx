import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { PROTOCOL_VERSION, type PlayerInfo, type SessionState } from '@dnd/core/src/shared/protocol';
import type { WebSocketClient } from '../../session/WebSocketClient';
import { useSceneLibrary } from '../../modules/scene/store';
import { usePreparedScenes } from '../../modules/scene/prepared';
import { useSessionStore } from '../../session/store';
import { useTableShell } from '../tableShell';
import { InviteButton, InviteCard } from './InviteCard';
import { Presence } from './Presence';
import { SceneSwitcher } from './SceneSwitcher';
import { SessionMenu } from './SessionMenu';
import { closeSheet, openSheetNow } from '../sheets/registry';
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
  it('names the live scene and opens the Sky tab from the time chip', () => {
    render(<TitleCard />);
    expect(screen.getByTestId('title-scene').textContent).toBe('Web Gallery');
    expect(screen.getByTestId('title-world').textContent).toBe('Day');
    fireEvent.click(screen.getByTestId('title-world'));
    expect(useTableShell.getState().dockTab).toBe('world');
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

  it('names the token each player holds and opens the Party sheet to hand characters out', async () => {
    useSessionStore.setState({ session: session([dm, pia], { tokens, table: { paused: false, movementLocked: false } }) });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    expect((await screen.findByTestId('seat-token-p1')).textContent).toBe('Wolf');
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByTestId('open-party-seats'));
    expect(openSheetNow()?.id).toBe('party');
    await waitFor(() => expect(screen.queryByTestId('session-popover')).toBeNull());
    closeSheet();
  });

  it('pauses the table and locks movement through the table module', async () => {
    const sent = capture();
    useSessionStore.setState({ session: session([dm], { table: { paused: false, movementLocked: false } }) });
    render(<SessionMenu />);
    fireEvent.click(screen.getByTestId('session-menu'));
    fireEvent.click(await screen.findByRole('switch', { name: 'Pause the table' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Lock token movement' }));
    expect(sent).toEqual([
      expect.objectContaining({ module: 'table', action: 'pause', payload: { on: true } }),
      expect.objectContaining({ module: 'table', action: 'lock-movement', payload: { on: true } }),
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
