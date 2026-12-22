// The table's home, painted from this browser's memory and filled in by `POST /api/home`:
// a live table, one not started, one played before, an ended seat, an expired entry dropping
// out, a server that does not answer, the first visit, and a campaign opened in place.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HomeResponse } from '@dnd/core/src/shared/home';
import { endpoints } from '../endpoints';
import { matchRoute, usePath } from '../router';
import { getDmToken, saveDmToken } from '../session/dmTokens';
import { rememberSeat, rememberedSeat } from '../session/seatMemory';
import { useSessionStore } from '../session/store';
import { openCampaign, pickedPendingScene } from '../home/look';
import Home from './Home';

vi.mock('../session/auth', () => ({
  deleteCampaignCover: vi.fn(),
  putCampaignCover: vi.fn(),
  discordSignInEnabled: vi.fn(),
  fetchActiveSession: vi.fn(),
  fetchMapDoc: vi.fn(),
  listScenes: vi.fn(),
  refreshDmToken: vi.fn(),
  removeSeat: vi.fn(),
  renewSeat: vi.fn(),
  startDiscordSignIn: vi.fn(),
  startSession: vi.fn(),
  uploadMapFile: vi.fn(),
}));
const auth = await import('../session/auth');

vi.mock('../session/prepareTableForJoin', () => ({ prepareTableForJoin: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../replay/Recordings', () => ({ Recordings: () => null }));
// The table's chunks are warmed, never loaded, here.
vi.mock('./routeChunks', () => ({ warmTable: vi.fn(), loadJoinPrep: () => import('../session/prepareTableForJoin') }));
const { warmTable } = await import('./routeChunks');

const HERE = endpoints.httpBase;
const OTHER = 'http://other.example';
const DAY = 24 * 60 * 60 * 1000;
const dmToken = (campaignId: string) => `${btoa(JSON.stringify({ role: 'dm', campaignId, exp: Date.now() + 20 * DAY }))}.sig`;

function keepCampaign(campaignId: string, name: string, server = HERE, lastOpenedAt?: number): void {
  saveDmToken({ campaignId, name, server, ...(lastOpenedAt === undefined ? {} : { lastOpenedAt }) }, dmToken(campaignId));
}

function keepSeat(campaignId: string, name: string, extra: { lastOpenedAt?: number; server?: string; campaignName?: string } = {}): void {
  rememberSeat(campaignId, { name, identityId: `id-${name}`, token: `seat-${campaignId}`, sessionId: 's1', code: 'ABC234', ...extra });
}

/** Answers `POST /api/home` per server and every picture; a server it does not name fails. */
function serve(answers: Record<string, HomeResponse | 'down'>) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith('/api/home')) {
      const answer = answers[url.replace(/\/api\/home$/, '')];
      if (!answer || answer === 'down') throw new TypeError('failed to fetch');
      return { ok: true, status: 200, json: async () => answer } as Response;
    }
    return { ok: true, status: 200, blob: async () => new Blob(['x']) } as unknown as Response;
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const connect = vi.fn();
const setInviteCode = vi.fn();

beforeEach(() => {
  localStorage.clear();
  pickedPendingScene();
  window.history.replaceState(null, '', '/');
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
  vi.mocked(auth.discordSignInEnabled).mockReset().mockResolvedValue(false);
  vi.mocked(auth.fetchActiveSession).mockReset().mockRejectedValue(new Error('none'));
  vi.mocked(auth.listScenes).mockReset().mockResolvedValue({ scenes: [] });
  vi.mocked(auth.fetchMapDoc).mockReset();
  vi.mocked(auth.renewSeat).mockReset();
  vi.mocked(auth.removeSeat).mockReset();
  vi.mocked(auth.startSession).mockReset();
  vi.mocked(auth.startDiscordSignIn).mockReset();
  connect.mockReset();
  setInviteCode.mockReset();
  vi.mocked(warmTable).mockReset();
  useSessionStore.setState({ connect, setInviteCode, session: { activeSceneId: null, scenes: [] } as never });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The page as App routes it: `/` and `/campaign/:id` are the one mounted page. */
function Routed() {
  const route = matchRoute(usePath());
  return <Home campaignId={route.name === 'campaign' ? route.campaignId : null} />;
}

const rowOf = (testId: string, campaignId: string) => screen.getAllByTestId(testId).find((r) => r.getAttribute('data-campaign-id') === campaignId)!;

describe('Home, first visit', () => {
  it('offers Join and Host when nothing is remembered, and says games will show up here', async () => {
    const fetchMock = serve({});
    render(<Routed />);
    const first = screen.getByTestId('home-first-visit');
    expect(within(first).getByRole('heading', { name: 'Join a game' })).toBeTruthy();
    expect(within(first).getByRole('heading', { name: 'Host a game' })).toBeTruthy();
    expect(screen.getByTestId('home-yours').textContent).toContain('Nothing here yet.');
    expect(screen.getByTestId('home-footer-note').textContent).toBe('Games are remembered on this browser.');
    const source = screen.getByTestId('home-source');
    expect(source.getAttribute('href')).toBe('https://github.com/psianion/map-goblin');
    expect(source.getAttribute('target')).toBe('_blank');
    expect(screen.queryByTestId('home-continue')).toBeNull();
    // Nothing to ask about, and no Terms or Privacy on this page.
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/api/home'))).toBe(false);
    expect(screen.queryByText(/Terms|Privacy/)).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Use the host pass' }));
    expect(window.location.pathname).toBe('/host');
  });

  it('takes a typed code to its join page, upper-cased', () => {
    serve({});
    render(<Routed />);
    const join = screen.getByRole('button', { name: 'Join' });
    fireEvent.change(screen.getByLabelText('Invite code'), { target: { value: 'k7qw2m' } });
    expect(join).not.toHaveProperty('disabled', true);
    fireEvent.click(join);
    expect(window.location.pathname).toBe('/join/K7QW2M');
  });

  it('offers Discord sign-in only where the server has it', async () => {
    serve({});
    vi.mocked(auth.discordSignInEnabled).mockResolvedValue(true);
    render(<Routed />);
    fireEvent.click(await screen.findByTestId('home-host-discord'));
    expect(auth.startDiscordSignIn).toHaveBeenCalledWith({ dm: true });
    expect(screen.getByTestId('home-footer-note').textContent).toContain('Played on another browser? Sign in with Discord to bring your campaigns here.');
  });
});

describe('Home, campaigns you run', () => {
  it('paints the rows from memory with a waiting status line before any answer', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    keepCampaign('c1', 'Cragmaw');
    render(<Routed />);
    const row = rowOf('campaign-row', 'c1');
    expect(row.textContent).toContain('Cragmaw');
    expect(within(row).getByTestId('status-checking')).toBeTruthy();
    expect(screen.queryByTestId('home-first-visit')).toBeNull();
  });

  it('a live table: its row says who is there, and the continue card opens the table', async () => {
    keepCampaign('c1', 'Cragmaw', HERE, 100);
    const fetchMock = serve({
      [HERE]: {
        dm: [{ campaignId: 'c1', state: 'live', campaignName: 'Cragmaw Hideout', lastPlayedAt: null, seats: [], sessionId: 's9', inviteCode: 'K7QW2M', started: true, sceneName: 'The Drowned Chapel', mapId: 'm1', atTable: ['Pim', 'Ana'] }],
        seats: [],
      },
    });
    render(<Routed />);
    const card = await screen.findByTestId('home-continue');
    expect(card.getAttribute('data-kind')).toBe('dm');
    expect(card.textContent).toContain('Cragmaw Hideout');
    expect(card.textContent).toContain('Scene: The Drowned Chapel. Pim and Ana are at the table.');
    expect(screen.getByTestId('home-continue-code').textContent).toBe('K7QW2M');
    expect(rowOf('campaign-row', 'c1').textContent).toContain('Live now, 2 at the table');

    // The scene's picture, asked for with the DM token in the header.
    await waitFor(() => expect(within(card).getByTestId('home-picture').getAttribute('data-image')).toBe('true'));
    const picture = fetchMock.mock.calls.find(([url]) => String(url) === `${HERE}/api/maps/m1/thumbnail`)!;
    expect((picture[1]!.headers as Record<string, string>).Authorization).toBe(`Bearer ${getDmToken('c1')}`);

    fireEvent.click(screen.getByTestId('home-continue-open'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith(getDmToken('c1')));
    expect(setInviteCode).toHaveBeenCalledWith('K7QW2M');
    expect(window.location.pathname).toBe('/table');
  });

  it('not started and played before: status lines, Host, no continue card', async () => {
    keepCampaign('c1', 'Barrow');
    keepCampaign('c2', 'Brine Road');
    serve({
      [HERE]: {
        dm: [
          { campaignId: 'c2', state: 'idle', campaignName: 'The Brine Road', lastPlayedAt: Date.now() - 3 * DAY - 1000, seats: [] },
          { campaignId: 'c1', state: 'idle', campaignName: 'Barrow of the Hollow King', lastPlayedAt: null, seats: [] },
        ],
        seats: [],
      },
    });
    render(<Routed />);
    await waitFor(() => expect(rowOf('campaign-row', 'c1').textContent).toContain('Not started'));
    expect(rowOf('campaign-row', 'c2').textContent).toContain('Played 3 days ago');
    expect(within(rowOf('campaign-row', 'c1')).getByRole('button', { name: 'Host' })).toBeTruthy();
    expect(screen.queryByTestId('home-continue')).toBeNull();
    expect(screen.getByTestId('home-campaigns').textContent).toContain('2 campaigns');
    expect(screen.getByTestId('home-new-campaign').getAttribute('href')).toBe('/host');
  });

  it('an expired pass: the row drops out and the pass is forgotten', async () => {
    keepCampaign('c1', 'Cragmaw');
    keepCampaign('c2', 'Emberhold');
    serve({
      [HERE]: {
        dm: [
          { campaignId: 'c2', state: 'idle', campaignName: 'Emberhold', lastPlayedAt: null, seats: [] },
          { campaignId: 'c1', state: 'expired' },
        ],
        seats: [],
      },
    });
    render(<Routed />);
    await waitFor(() => expect(screen.getAllByTestId('campaign-row')).toHaveLength(1));
    expect(screen.getByTestId('campaign-row').getAttribute('data-campaign-id')).toBe('c2');
    expect(getDmToken('c1')).toBeNull();
  });

  it('a server that does not answer: the rows stay, and Host still opens the campaign', async () => {
    keepCampaign('c1', 'Cragmaw');
    serve({ [HERE]: 'down' });
    render(<Routed />);
    await waitFor(() => expect(rowOf('campaign-row', 'c1').textContent).toContain('Could not check right now'));
    vi.mocked(auth.listScenes).mockResolvedValue({ scenes: [] });
    fireEvent.click(within(rowOf('campaign-row', 'c1')).getByRole('button', { name: 'Host' }));
    expect(window.location.pathname).toBe('/campaign/c1');
    expect(await screen.findByTestId('campaign-opened')).toBeTruthy();
  });

  it('marks rows from another game server only when rows come from more than one', async () => {
    keepCampaign('c1', 'Cragmaw', HERE);
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Cragmaw', lastPlayedAt: null, seats: [] }], seats: [] } });
    render(<Routed />);
    await waitFor(() => expect(rowOf('campaign-row', 'c1').getAttribute('data-status')).toBe('not-started'));
    expect(screen.queryByTestId('other-server')).toBeNull();
    cleanup();

    keepCampaign('c2', 'Far Keep', OTHER);
    serve({
      [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Cragmaw', lastPlayedAt: null, seats: [] }], seats: [] },
      [OTHER]: { dm: [{ campaignId: 'c2', state: 'idle', campaignName: 'Far Keep', lastPlayedAt: null, seats: [] }], seats: [] },
    });
    render(<Routed />);
    await waitFor(() => expect(rowOf('campaign-row', 'c2').getAttribute('data-status')).toBe('not-started'));
    expect(within(rowOf('campaign-row', 'c2')).getByRole('img', { name: 'On another game server' })).toBeTruthy();
    expect(within(rowOf('campaign-row', 'c1')).queryByTestId('other-server')).toBeNull();
    // The mark names no address.
    expect(screen.getByTestId('home-campaigns').textContent).not.toContain('other.example');
  });
});

describe('Home, the table ahead of the press', () => {
  it('warms the table once the page is idle when it has games, and as Open table is pressed', async () => {
    keepCampaign('c1', 'Cragmaw', HERE, 100);
    serve({
      [HERE]: {
        dm: [{ campaignId: 'c1', state: 'live', campaignName: 'Cragmaw', lastPlayedAt: null, seats: [], sessionId: 's9', inviteCode: 'K7QW2M', started: true, atTable: [] }],
        seats: [],
      },
    });
    render(<Routed />);
    await waitFor(() => expect(warmTable).toHaveBeenCalled());
    vi.mocked(warmTable).mockClear();
    const open = await screen.findByTestId('campaign-open-table');
    fireEvent.pointerDown(open);
    expect(warmTable).toHaveBeenCalledTimes(1);
    fireEvent.focus(screen.getByTestId('home-continue-open'));
    expect(warmTable).toHaveBeenCalledTimes(2);
  });

  it('leaves the table be on a first visit', async () => {
    serve({});
    render(<Routed />);
    await new Promise((r) => setTimeout(r, 700));
    expect(warmTable).not.toHaveBeenCalled();
  });
});

describe('Home, games you play in', () => {
  const liveSeat: HomeResponse = {
    dm: [],
    seats: [{ campaignId: 'c3', state: 'live', started: true, campaignName: 'Wrack and Ruin', dmName: 'Dara', characterName: 'Rook', characterAssetId: 'a1', characterRing: '#3366aa', sceneName: 'Goblin Warren', mapId: 'm3' }],
  };

  it('a live seat: who you play and who runs it, its ring, and Rejoin sits down with the seat', async () => {
    keepSeat('c3', 'Pim', { lastOpenedAt: 50 });
    const fetchMock = serve({ [HERE]: liveSeat });
    vi.mocked(auth.renewSeat).mockResolvedValue({ token: 'fresh-seat', exp: 1 });
    render(<Routed />);
    const row = await waitFor(() => {
      const r = rowOf('seat-row', 'c3');
      expect(r.getAttribute('data-status')).toBe('live');
      return r;
    });
    expect(row.textContent).toContain('Wrack and Ruin');
    expect(row.textContent).toContain('Live now. You play Rook, Dara is the DM.');
    expect(screen.getByTestId('home-continue').textContent).toContain('You play Rook. Dara is the DM.');
    const ring = within(row).getByTestId('seat-ring');
    expect(ring.getAttribute('data-ring')).toBe('#3366aa');
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === `${HERE}/api/assets/a1`)).toBe(true));
    // The continue card is this seat, its scene picture asked for with the seat token.
    const card = screen.getByTestId('home-continue');
    expect(card.getAttribute('data-kind')).toBe('seat');
    const backdrop = fetchMock.mock.calls.find(([url]) => String(url) === `${HERE}/api/maps/m3/backdrop`)!;
    expect((backdrop[1]!.headers as Record<string, string>).Authorization).toBe('Bearer seat-c3');

    fireEvent.click(within(row).getByRole('button', { name: 'Rejoin' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('fresh-seat'));
    expect(auth.renewSeat).toHaveBeenCalledWith('seat-c3');
    expect(rememberedSeat('c3')).toMatchObject({ name: 'Pim', token: 'fresh-seat', code: 'ABC234' });
    expect(window.location.pathname).toBe('/table');
  });

  it('leaves the DM out when their seat only carries the default name', async () => {
    for (const dmName of ['DM', ' dm ', undefined]) {
      cleanup();
      localStorage.clear();
      keepSeat('c3', 'Pim', { lastOpenedAt: 50 });
      serve({ [HERE]: { dm: [], seats: [{ campaignId: 'c3', state: 'live', started: true, campaignName: 'Wrack and Ruin', characterName: 'Fern (tester)', ...(dmName === undefined ? {} : { dmName }) }] } });
      render(<Routed />);
      await waitFor(() => expect(rowOf('seat-row', 'c3').getAttribute('data-status')).toBe('live'));
      expect(rowOf('seat-row', 'c3').textContent).toContain('Live now. You play Fern (tester).');
      expect(rowOf('seat-row', 'c3').textContent).not.toContain('is the DM');
      const card = screen.getByTestId('home-continue');
      expect(card.textContent).toContain('You play Fern (tester).');
      expect(card.textContent).not.toContain('is the DM');
    }
  });

  it('Rejoin on a seat the server refuses goes to the join page for its code', async () => {
    keepSeat('c3', 'Pim');
    serve({ [HERE]: liveSeat });
    vi.mocked(auth.renewSeat).mockResolvedValue('refused');
    render(<Routed />);
    await waitFor(() => expect(rowOf('seat-row', 'c3').getAttribute('data-status')).toBe('live'));
    fireEvent.click(within(rowOf('seat-row', 'c3')).getByRole('button', { name: 'Rejoin' }));
    await waitFor(() => expect(window.location.pathname).toBe('/join/ABC234'));
    expect(connect).not.toHaveBeenCalled();
  });

  it('an ended table: opens when the DM hosts, and no button', async () => {
    keepSeat('c4', 'Mira');
    serve({ [HERE]: { dm: [], seats: [{ campaignId: 'c4', state: 'ended', campaignName: 'The Glass Orchard', characterName: 'Mira', characterRing: 'none' }] } });
    render(<Routed />);
    await waitFor(() => expect(rowOf('seat-row', 'c4').getAttribute('data-status')).toBe('ended'));
    const row = rowOf('seat-row', 'c4');
    expect(row.textContent).toContain('You play Mira. Opens when your DM hosts.');
    expect(within(row).queryByRole('button')).toBeNull();
    expect(within(row).getByTestId('seat-ring').getAttribute('data-ring')).toBe('none');
    expect(screen.queryByTestId('home-continue')).toBeNull();
  });

  it('an expired seat drops out and is forgotten', async () => {
    keepSeat('c3', 'Pim');
    keepSeat('c4', 'Mira');
    serve({ [HERE]: { dm: [], seats: [{ campaignId: 'c3', state: 'expired' }, { campaignId: 'c4', state: 'ended', campaignName: 'The Glass Orchard' }] } });
    render(<Routed />);
    await waitFor(() => expect(screen.getAllByTestId('seat-row')).toHaveLength(1));
    expect(rememberedSeat('c3')).toBeNull();
    expect(screen.getByTestId('home-seats').textContent).toContain('1 seat');
  });

  it('a server that does not answer: the seat stays with Rejoin, which still works', async () => {
    keepSeat('c3', 'Pim', { campaignName: 'Wrack and Ruin' });
    serve({ [HERE]: 'down' });
    vi.mocked(auth.renewSeat).mockResolvedValue({ token: 'fresh-seat', exp: 1 });
    render(<Routed />);
    await waitFor(() => expect(rowOf('seat-row', 'c3').getAttribute('data-status')).toBe('unreachable'));
    const row = rowOf('seat-row', 'c3');
    expect(row.textContent).toContain('Wrack and Ruin');
    expect(row.textContent).toContain('Could not check right now.');
    fireEvent.click(within(row).getByRole('button', { name: 'Rejoin' }));
    await waitFor(() => expect(connect).toHaveBeenCalledWith('fresh-seat'));
  });

  it('says so when the server is still away on Rejoin, and stays put', async () => {
    keepSeat('c3', 'Pim');
    serve({ [HERE]: 'down' });
    vi.mocked(auth.renewSeat).mockResolvedValue('unreachable');
    render(<Routed />);
    await waitFor(() => expect(rowOf('seat-row', 'c3').getAttribute('data-status')).toBe('unreachable'));
    fireEvent.click(within(rowOf('seat-row', 'c3')).getByRole('button', { name: 'Rejoin' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the game server. Try again in a moment.');
    expect(window.location.pathname).toBe('/');
  });
});

describe('Home, a campaign opened in place', () => {
  const SCENES = [
    { id: 's1', name: 'Goblin Warren', sortIndex: 0, visibleToPlayers: true, mapId: 'm1', updatedAt: 0, thumbnail: true },
    { id: 's2', name: 'Barrow Gate', sortIndex: 1, visibleToPlayers: true, mapId: 'm2', updatedAt: 0 },
  ];
  const MAP = {
    version: '3.0',
    mapSettings: { name: 'Goblin Warren', partyStart: { x: 4.5, y: 3.5 } },
    grid: {},
    layers: [{ id: 'layer-1', type: 'dungeon', rooms: [{ id: 'r-hall', name: 'Hall', boundary: [[0, 0], [4, 0], [4, 4], [0, 4]] }] }],
  };

  beforeEach(() => {
    vi.mocked(auth.listScenes).mockResolvedValue({ scenes: SCENES });
    vi.mocked(auth.fetchMapDoc).mockResolvedValue(MAP);
    vi.mocked(auth.startSession).mockResolvedValue({ sessionId: 'x', campaignId: 'c1', inviteCode: 'M4T9XD' });
  });

  it('the row opens into the campaign on the same page, and All games goes back', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow of the Hollow King', lastPlayedAt: null, seats: [] }], seats: [] } });
    render(<Routed />);
    await waitFor(() => expect(rowOf('campaign-row', 'c1').getAttribute('data-status')).toBe('not-started'));
    const fetches = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/api/home')).length;
    // The row and the card share one name, so the browser can move one into the other.
    const shared = rowOf('campaign-row', 'c1').getAttribute('data-morph');
    expect(shared).toBe('campaign-c1');

    fireEvent.click(screen.getByRole('link', { name: 'Barrow of the Hollow King' }));
    expect(window.location.pathname).toBe('/campaign/c1');
    const card = await screen.findByTestId('campaign-opened');
    expect(card.getAttribute('data-morph')).toBe(shared);
    expect(screen.getByRole('heading', { level: 1, name: 'Barrow of the Hollow King' }).textContent).toBeTruthy();
    expect(screen.getByTestId('state-chip').textContent).toBe('Not started');
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByTestId('home-back'));
    expect(window.location.pathname).toBe('/');
    expect(await screen.findByTestId('home-campaigns')).toBeTruthy();
    // One page throughout: the home call was not made again.
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/api/home')).length).toBe(fetches);
  });

  it('a long scene name wraps to two lines, and the tile names the whole scene on focus', async () => {
    const long = 'Rooms repro (safe copy, second floor, west wing)';
    vi.mocked(auth.listScenes).mockResolvedValue({ scenes: [{ ...SCENES[0]!, name: long }, { ...SCENES[1]!, name: `${long} again` }] });
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    const [first] = await screen.findAllByTestId('library-card');
    const name = within(first!).getByTestId('scene-name');
    expect(name.textContent).toBe(long);
    expect(name.className).toContain('line-clamp-2');
    expect(name.className).not.toContain('truncate');
    fireEvent.focus(first!);
    await waitFor(() => expect(screen.getAllByText(long)).toHaveLength(2));
  });

  it('scenes are picture tiles; a picked one offers its starts and Open the table opens it', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    const tiles = await screen.findAllByTestId('library-card');
    expect(tiles.map((t) => t.textContent)).toEqual(['Goblin Warren', 'Barrow Gate']);
    expect(screen.queryByRole('combobox')).toBeNull();
    // Only a scene with a picture asks for one; the other keeps the dotted ground.
    await waitFor(() => expect(within(tiles[0]!).getByTestId('home-picture').getAttribute('data-image')).toBe('true'));
    expect(within(tiles[1]!).getByTestId('home-picture').getAttribute('data-image')).toBeNull();
    expect(screen.getByTestId('invite-later')).toBeTruthy();
    expect(screen.getByTestId('host-open')).toHaveProperty('disabled', true);

    fireEvent.click(tiles[0]!);
    expect((await screen.findByTestId('start-party')).getAttribute('aria-pressed')).toBe('true');
    expect(tiles[0]!.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('host-open'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith(getDmToken('c1')));
    expect(auth.startSession).toHaveBeenCalledWith('c1', getDmToken('c1'), undefined, 's1', { sceneId: 's1', x: 4.5, y: 3.5 });
    expect(setInviteCode).toHaveBeenCalledWith('M4T9XD');
    expect(window.location.pathname).toBe('/table');
  });

  it('a live campaign shows its code with Copy link, and Open the table goes straight in', async () => {
    keepCampaign('c1', 'Barrow');
    vi.mocked(auth.fetchActiveSession).mockResolvedValue({ sessionId: 's9', inviteCode: 'K7QW2M' });
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'live', campaignName: 'Barrow', lastPlayedAt: null, seats: [], sessionId: 's9', inviteCode: 'K7QW2M', started: false, atTable: [] }], seats: [] } });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    expect((await screen.findByTestId('invite-code')).textContent).toBe('K7QW2M');
    expect(screen.getByTestId('state-chip').textContent).toBe('Live now');
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/join/K7QW2M`);
    expect(await screen.findByText('Copied')).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('host-open')).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByTestId('host-open'));
    await waitFor(() => expect(connect).toHaveBeenCalledWith(getDmToken('c1')));
    expect(auth.startSession).not.toHaveBeenCalled();
    expect(setInviteCode).toHaveBeenCalledWith('K7QW2M');
  });

  it('lists the saved seats: who plays whom, who is at the table now, and how many', async () => {
    keepCampaign('c1', 'Barrow');
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    // Before the server answers: the list's skeleton.
    expect(screen.getAllByTestId('campaign-seats-checking')).toHaveLength(3);
    cleanup();

    serve({
      [HERE]: {
        dm: [
          {
            campaignId: 'c1',
            state: 'idle',
            campaignName: 'Barrow',
            lastPlayedAt: Date.now() - 3 * DAY - 1000,
            seats: [
              { name: 'Pim', characterName: 'Rook', atTable: true },
              { name: 'Ana', characterName: 'Mira', atTable: false },
              { name: 'Kit', atTable: false },
            ],
          },
        ],
        seats: [],
      },
    });
    render(<Routed />);
    await waitFor(() => expect(screen.getAllByTestId('campaign-seat')).toHaveLength(3));
    const [pim, ana, kit] = screen.getAllByTestId('campaign-seat');
    expect(pim!.textContent).toContain('Pim plays Rook');
    expect(pim!.textContent).toContain('At the table');
    expect(pim!.getAttribute('data-at-table')).toBe('true');
    expect(ana!.textContent).toContain('Ana plays Mira');
    expect(ana!.textContent).toContain('Seat saved');
    expect(ana!.getAttribute('data-at-table')).toBeNull();
    expect(kit!.textContent).toContain('Kit');
    expect(kit!.textContent).toContain('No character yet');
    expect(screen.getByTestId('campaign-status').textContent).toBe('Played 3 days ago. 3 seats saved.');
    expect(screen.queryByTestId('campaign-seats-checking')).toBeNull();
  });

  it('removes a seat after asking in its own row; Keep puts the row back', async () => {
    keepCampaign('c1', 'Barrow');
    vi.mocked(auth.removeSeat).mockResolvedValue({ identityId: 'id-ana', removed: true });
    serve({
      [HERE]: {
        dm: [
          {
            campaignId: 'c1',
            state: 'idle',
            campaignName: 'Barrow',
            lastPlayedAt: Date.now() - 3 * DAY - 1000,
            seats: [
              { id: 'id-pim', name: 'Pim', characterName: 'Rook', atTable: true },
              { id: 'id-ana', name: 'Ana', characterName: 'Mira', atTable: false },
              // From a server before seats carried their ids: nothing to remove it by.
              { name: 'Kit', atTable: false },
            ],
          },
        ],
        seats: [],
      },
    });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    await waitFor(() => expect(screen.getAllByTestId('campaign-seat')).toHaveLength(3));
    const [pim, ana, kit] = screen.getAllByTestId('campaign-seat');
    expect(within(kit!).queryByTestId('campaign-seat-remove')).toBeNull();
    expect(screen.getByTestId('campaign-seats').textContent).toContain('Removing a seat frees its character.');
    const removeAna = within(ana!).getByRole('button', { name: "Remove Ana's seat" });
    await waitFor(() => expect(removeAna).toHaveProperty('disabled', false));

    // A seat at the table says so; Keep puts the row back as it was.
    fireEvent.click(within(pim!).getByTestId('campaign-seat-remove'));
    expect(pim!.textContent).toContain('At the table now. Remove?');
    expect(document.activeElement).toBe(within(pim!).getByTestId('campaign-seat-keep'));
    fireEvent.click(within(pim!).getByTestId('campaign-seat-keep'));
    expect(pim!.textContent).toContain('At the table');
    expect(within(pim!).queryByTestId('campaign-seat-confirm')).toBeNull();

    // Escape puts it back too.
    fireEvent.click(removeAna);
    expect(ana!.textContent).toContain('Remove this seat?');
    fireEvent.keyDown(within(ana!).getByTestId('campaign-seat-keep'), { key: 'Escape' });
    expect(ana!.textContent).toContain('Seat saved');
    expect(auth.removeSeat).not.toHaveBeenCalled();

    fireEvent.click(within(ana!).getByTestId('campaign-seat-remove'));
    fireEvent.click(within(ana!).getByTestId('campaign-seat-confirm'));
    await waitFor(() => expect(screen.getAllByTestId('campaign-seat')).toHaveLength(2));
    expect(auth.removeSeat).toHaveBeenCalledWith('id-ana', getDmToken('c1'));
    expect(screen.getByTestId('campaign-seats').textContent).not.toContain('Ana plays Mira');
    expect(screen.getByTestId('campaign-status').textContent).toBe('Played 3 days ago. 2 seats saved.');

    // Back home and into the campaign again, without asking the server a second time.
    act(() => {
      window.history.pushState(null, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.queryByTestId('campaign-seats')).toBeNull();
    act(() => openCampaign('c1'));
    await waitFor(() => expect(screen.getAllByTestId('campaign-seat')).toHaveLength(2));
    expect(screen.getByTestId('campaign-seats').textContent).not.toContain('Ana plays Mira');
  });

  it('a seat removed while at the table is no longer counted there', async () => {
    keepCampaign('c1', 'Barrow');
    vi.mocked(auth.removeSeat).mockResolvedValue({ identityId: 'id-pim', removed: true });
    serve({
      [HERE]: {
        dm: [
          {
            campaignId: 'c1',
            state: 'live',
            campaignName: 'Barrow',
            lastPlayedAt: null,
            seats: [
              { id: 'id-pim', name: 'Pim', atTable: true },
              { id: 'id-ana', name: 'Ana', atTable: true },
            ],
            sessionId: 's9',
            inviteCode: 'K7QW2M',
            started: true,
            atTable: ['Pim', 'Ana'],
          },
        ],
        seats: [],
      },
    });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    await waitFor(() => expect(screen.getByTestId('campaign-status').textContent).toBe('Live now, 2 at the table. 2 seats saved.'));
    const [pim] = screen.getAllByTestId('campaign-seat');
    const removePim = within(pim!).getByTestId('campaign-seat-remove');
    await waitFor(() => expect(removePim).toHaveProperty('disabled', false));
    fireEvent.click(removePim);
    fireEvent.click(within(pim!).getByTestId('campaign-seat-confirm'));
    await waitFor(() => expect(screen.getAllByTestId('campaign-seat')).toHaveLength(1));
    expect(screen.getByTestId('campaign-status').textContent).toBe('Live now, 1 at the table. 1 seat saved.');
  });

  it('a seat the server would not remove stays, with the reason under its name', async () => {
    keepCampaign('c1', 'Barrow');
    vi.mocked(auth.removeSeat).mockRejectedValue(new Error('Could not reach the server. Check the address, and that it is running.'));
    serve({
      [HERE]: {
        dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', lastPlayedAt: null, seats: [{ id: 'id-ana', name: 'Ana', atTable: false }] }],
        seats: [],
      },
    });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    const remove = await screen.findByRole('button', { name: "Remove Ana's seat" });
    await waitFor(() => expect(remove).toHaveProperty('disabled', false));
    fireEvent.click(remove);
    fireEvent.click(screen.getByTestId('campaign-seat-confirm'));
    expect((await screen.findByRole('alert')).textContent).toContain('Could not reach the server.');
    expect(screen.getAllByTestId('campaign-seat')).toHaveLength(1);
    expect(screen.getByTestId('campaign-seat-remove')).toBeTruthy();
  });

  it('says so in a line when no seat is saved yet', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    await waitFor(() => expect(screen.getByTestId('campaign-seats').textContent).toContain('Nobody has taken a seat yet.'));
    expect(screen.queryAllByTestId('campaign-seat')).toHaveLength(0);
    expect(screen.getByTestId('campaign-status').textContent).toBe('Not started.');
  });

  it('picks the scene the canvas named, once the scenes load', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [], seats: [] } });
    render(<Routed />);
    act(() => openCampaign('c1', 's2'));
    await waitFor(() => expect(screen.getAllByTestId('library-card')[1]!.getAttribute('aria-pressed')).toBe('true'));
    expect(auth.fetchMapDoc).toHaveBeenCalledWith('s2', getDmToken('c1'));
  });

  it('a campaign this browser does not hold says so and points to signing in', async () => {
    serve({});
    window.history.replaceState(null, '', '/campaign/nope');
    render(<Routed />);
    expect(screen.getByTestId('campaign-missing').textContent).toContain('This campaign is not on this browser');
    fireEvent.click(screen.getByRole('link', { name: 'Sign in as the DM' }));
    expect(window.location.pathname).toBe('/host');
  });
});

describe('Home, the campaign cover', () => {
  beforeEach(() => {
    vi.mocked(auth.putCampaignCover).mockReset();
    vi.mocked(auth.deleteCampaignCover).mockReset().mockResolvedValue(undefined);
  });

  const pictureUrls = (fetchMock: ReturnType<typeof serve>) => fetchMock.mock.calls.map(([url]) => String(url)).filter((u) => !u.endsWith('/api/home'));

  it("pictures a campaign's row with its cover, and a row without one as before", async () => {
    keepCampaign('c1', 'Barrow');
    keepCampaign('c2', 'Emberhold');
    const fetchMock = serve({
      [HERE]: {
        dm: [
          { campaignId: 'c1', state: 'idle', campaignName: 'Barrow', coverAssetId: 'cover-1', lastPlayedAt: null, seats: [] },
          { campaignId: 'c2', state: 'idle', campaignName: 'Emberhold', lastPlayedAt: null, seats: [] },
        ],
        seats: [],
      },
    });
    render(<Routed />);
    await waitFor(() => expect(within(rowOf('campaign-row', 'c1')).getByTestId('home-picture').getAttribute('data-image')).toBe('true'));
    expect(pictureUrls(fetchMock)).toEqual([`${HERE}/api/assets/cover-1`]);
    // No cover and no live scene: the dotted ground, and nothing asked for.
    expect(within(rowOf('campaign-row', 'c2')).getByTestId('home-picture').getAttribute('data-image')).toBeNull();
  });

  it('offers the DM a place to add a cover, and shows a set one as a banner with Replace and Remove', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    expect((await screen.findByTestId('campaign-cover-add')).textContent).toBe('Add a cover');
    expect(screen.queryByTestId('campaign-cover')).toBeNull();
    cleanup();

    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', coverAssetId: 'cover-1', lastPlayedAt: null, seats: [] }], seats: [] } });
    render(<Routed />);
    const banner = await screen.findByTestId('campaign-cover');
    await waitFor(() => expect(within(banner).getByTestId('home-picture').getAttribute('data-image')).toBe('true'));
    expect(screen.queryByTestId('campaign-cover-add')).toBeNull();
    // Icon-only, so each names itself, and says so on focus.
    const replace = screen.getByTestId('campaign-cover-replace');
    expect(replace.getAttribute('aria-label')).toBe('Replace the cover');
    expect(screen.getByTestId('campaign-cover-remove').getAttribute('aria-label')).toBe('Remove the cover');
    fireEvent.focus(replace);
    await waitFor(() => expect(screen.getAllByText('Replace the cover').length).toBeGreaterThan(0));
  });

  it('removes the cover after asking, and the row on the home page loses it too', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', coverAssetId: 'cover-1', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    fireEvent.click(await screen.findByTestId('campaign-cover-remove'));
    // Keep leaves it as it was.
    fireEvent.click(screen.getByTestId('campaign-cover-keep'));
    expect(auth.deleteCampaignCover).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('campaign-cover-remove'));
    fireEvent.click(screen.getByTestId('campaign-cover-confirm'));
    expect(await screen.findByTestId('campaign-cover-add')).toBeTruthy();
    expect(auth.deleteCampaignCover).toHaveBeenCalledWith('c1', getDmToken('c1'));

    fireEvent.click(screen.getByTestId('home-back'));
    await screen.findByTestId('home-campaigns');
    expect(within(rowOf('campaign-row', 'c1')).getByTestId('home-picture').getAttribute('data-image')).toBeNull();
  });

  it('sends a DM whose pass the server no longer takes to sign in again, as opening the campaign does', async () => {
    keepCampaign('c1', 'Barrow');
    vi.mocked(auth.deleteCampaignCover).mockRejectedValue(Object.assign(new Error('The DM pass has run out.'), { name: 'DmPassRefused' }));
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', coverAssetId: 'cover-1', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    fireEvent.click(await screen.findByTestId('campaign-cover-remove'));
    fireEvent.click(screen.getByTestId('campaign-cover-confirm'));
    const error = await screen.findByTestId('host-error');
    expect(error.textContent).toContain('The pass for Barrow has run out. Sign in as the DM again.');
    expect(within(error).getByRole('link', { name: 'Sign in as the DM' })).toBeTruthy();
    expect(getDmToken('c1')).toBeNull();
    expect(screen.queryByTestId('campaign-cover')).toBeNull();
  });

  it('refuses a file that is not a picture in plain words, without opening the cropper', async () => {
    keepCampaign('c1', 'Barrow');
    serve({ [HERE]: { dm: [{ campaignId: 'c1', state: 'idle', campaignName: 'Barrow', lastPlayedAt: null, seats: [] }], seats: [] } });
    window.history.replaceState(null, '', '/campaign/c1');
    render(<Routed />);
    await screen.findByTestId('campaign-cover-add');
    fireEvent.change(screen.getByTestId('campaign-cover-file'), { target: { files: [new File(['GIF89a'], 'old.gif', { type: 'image/gif' })] } });
    expect((await screen.findByTestId('campaign-cover-error')).textContent).toBe('Choose a PNG, JPEG or WebP picture.');
    expect(screen.queryByTestId('campaign-cover-crop')).toBeNull();
    expect(auth.putCampaignCover).not.toHaveBeenCalled();
  });
});
