// Table home: what this browser remembers (the DM campaigns in `dmTokens`, the seats in
// `seatMemory`), painted at once, then filled in by one `POST /api/home` per game server.
// Nothing here waits on the network to give the page its rows, and nothing here touches the
// table itself, so the home page never loads the renderer.

import { useEffect, useMemo, useState } from 'react';
import {
  HOME_MAX_ENTRIES,
  type HomeDmAnswer,
  type HomeRequest,
  type HomeResponse,
  type HomeSavedSeat,
  type HomeSeatAnswer,
} from '@dnd/core/src/shared/home';
import { endpoints } from '../endpoints';
import { forgetDmToken, getDmToken, storedCampaigns } from '../session/dmTokens';
import { forgetSeat, rememberSeat, rememberedSeat, rememberedSeats, type RememberedSeat } from '../session/seatMemory';

/**
 * Where a seat kept before seats knew their server is asked about: the page's own server, read
 * once as the module loads, before the host flow or a replay can point `endpoints` at a DM's
 * server. A seat asked about on the wrong server would come back expired and be forgotten.
 */
const SEAT_SERVER = endpoints.httpBase;

/** One row's status line. */
export type HomeRowStatus =
  /** Painted from memory, waiting on its server's answer. */
  | { kind: 'checking' }
  /** The table is running. `atTable`: the player seats connected now (DM rows only; empty for a seat). */
  | { kind: 'live'; started: boolean; atTable: string[] }
  /** A DM campaign with no table running that has never been played. */
  | { kind: 'not-started' }
  /** A DM campaign with no table running, last played at `lastPlayedAt` (epoch ms). */
  | { kind: 'played'; lastPlayedAt: number }
  /** A seat whose table has ended: it opens again only when the DM hosts. */
  | { kind: 'ended' }
  /** Its server did not answer; the row and its actions stay. */
  | { kind: 'unreachable' }
  /** Past the most one call may carry for its server, so not asked about. */
  | { kind: 'unchecked' };

/** A campaign this browser holds a DM token for. */
export interface CampaignRow {
  campaignId: string;
  /** The remembered name at once; the server's once it answers. */
  name: string;
  server: string;
  lastOpenedAt: number | null;
  status: HomeRowStatus;
  /** While live. */
  sessionId?: string;
  inviteCode?: string;
  sceneName?: string;
  /** While live, for `GET /api/maps/:mapId/thumbnail` (the DM token in the header). */
  mapId?: string;
  /** The campaign's saved player seats, once its server answers; undefined until then. */
  seats?: HomeSavedSeat[];
  /** The campaign's cover, for `GET /api/assets/:assetId` (the DM token in the header), once its server answers. */
  coverAssetId?: string;
}

/** A seat this browser remembers. */
export interface SeatRow {
  campaignId: string;
  /** As remembered: the name the seat was taken under, its token, its invite code. */
  seat: RememberedSeat;
  server: string;
  lastOpenedAt: number | null;
  status: HomeRowStatus;
  /** From memory when kept there, else once the server answers; until then show `seat.name`. */
  campaignName?: string;
  /** Once the server answers. */
  dmName?: string;
  characterName?: string;
  /** The character's picture, for `GET /api/assets/:assetId` with `seat.token` (see `useAuthedPicture`). */
  characterAssetId?: string;
  /** The character's ring: `#rrggbb`, or `none`; absent draws the default ring. */
  characterRing?: string;
  /**
   * The code to sit down with: the live table's once its server answers (a later hosting's
   * included), else the code the seat was taken with; seats kept before codes were have none.
   */
  inviteCode?: string;
  /** While live, the table's session: `seat.sessionId` when it is the seat's own table, else a later one. */
  sessionId?: string;
  /** While live and only once players may know it. */
  sceneName?: string;
  /** Under the same rule, for `GET /api/maps/:mapId/backdrop` (the seat token in the header). */
  mapId?: string;
}

export type ContinueGame = { kind: 'dm'; row: CampaignRow } | { kind: 'seat'; row: SeatRow };

export interface HomeStatus {
  /** Most recently opened first; never-opened rows after, in the order they were kept. */
  campaigns: CampaignRow[];
  seats: SeatRow[];
  /** The live game this browser entered most recently, or null when none is live (or known yet). */
  continueGame: ContinueGame | null;
  /** Rows come from more than one game server. */
  manyServers: boolean;
  /** No campaign and no seat: the first-visit page. */
  nothingRemembered: boolean;
}

interface Rows {
  campaigns: CampaignRow[];
  seats: SeatRow[];
}

const CHECKING: HomeRowStatus = { kind: 'checking' };

/** Newest first, the unstamped after them in the order they came. */
function byRecent<T extends { lastOpenedAt: number | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0));
}

/** Past the per-server cap, a row is not asked about. */
function capped<T extends { server: string; status: HomeRowStatus }>(rows: T[]): T[] {
  const counted = new Map<string, number>();
  return rows.map((row) => {
    const n = (counted.get(row.server) ?? 0) + 1;
    counted.set(row.server, n);
    return n > HOME_MAX_ENTRIES ? { ...row, status: { kind: 'unchecked' } } : row;
  });
}

function readMemory(): Rows {
  const campaigns = storedCampaigns().map(
    (c): CampaignRow => ({ campaignId: c.campaignId, name: c.name, server: c.server, lastOpenedAt: c.lastOpenedAt ?? null, status: CHECKING }),
  );
  const seats = rememberedSeats().map(({ campaignId, ...seat }): SeatRow => ({
    campaignId,
    seat,
    server: seat.server ?? SEAT_SERVER,
    lastOpenedAt: seat.lastOpenedAt ?? null,
    status: CHECKING,
    ...(seat.campaignName ? { campaignName: seat.campaignName } : {}),
    ...(seat.code ? { inviteCode: seat.code } : {}),
  }));
  return { campaigns: capped(byRecent(campaigns)), seats: capped(byRecent(seats)) };
}

/** One request per server, carrying every row of it still to be checked. */
function requestsOf(rows: Rows): Map<string, HomeRequest> {
  const out = new Map<string, HomeRequest>();
  const of = (server: string): HomeRequest => {
    let request = out.get(server);
    if (!request) out.set(server, (request = { dm: [], seats: [] }));
    return request;
  };
  for (const row of rows.campaigns) {
    const token = row.status.kind === 'checking' ? getDmToken(row.campaignId) : null;
    if (token) of(row.server).dm.push({ campaignId: row.campaignId, token });
  }
  for (const row of rows.seats) {
    if (row.status.kind === 'checking') of(row.server).seats.push({ campaignId: row.campaignId, token: row.seat.token });
  }
  return out;
}

function campaignFrom(row: CampaignRow, answer: Exclude<HomeDmAnswer, { state: 'expired' }>): CampaignRow {
  const named = { ...row, name: answer.campaignName, seats: answer.seats, ...(answer.coverAssetId !== undefined ? { coverAssetId: answer.coverAssetId } : {}) };
  if (answer.state === 'idle') {
    return { ...named, status: answer.lastPlayedAt === null ? { kind: 'not-started' } : { kind: 'played', lastPlayedAt: answer.lastPlayedAt } };
  }
  return {
    ...named,
    status: { kind: 'live', started: answer.started, atTable: answer.atTable },
    sessionId: answer.sessionId,
    inviteCode: answer.inviteCode,
    ...(answer.sceneName !== undefined ? { sceneName: answer.sceneName } : {}),
    ...(answer.mapId !== undefined ? { mapId: answer.mapId } : {}),
  };
}

function seatFrom(row: SeatRow, answer: Exclude<HomeSeatAnswer, { state: 'expired' }>): SeatRow {
  const known: SeatRow = {
    ...row,
    campaignName: answer.campaignName,
    ...(answer.dmName !== undefined ? { dmName: answer.dmName } : {}),
    ...(answer.characterName !== undefined ? { characterName: answer.characterName } : {}),
    ...(answer.characterAssetId !== undefined ? { characterAssetId: answer.characterAssetId } : {}),
    ...(answer.characterRing !== undefined ? { characterRing: answer.characterRing } : {}),
  };
  if (answer.state === 'ended') return { ...known, status: { kind: 'ended' } };
  return {
    ...known,
    status: { kind: 'live', started: answer.started, atTable: [] },
    ...(answer.sessionId !== undefined ? { sessionId: answer.sessionId } : {}),
    ...(answer.inviteCode !== undefined ? { inviteCode: answer.inviteCode } : {}),
    ...(answer.sceneName !== undefined ? { sceneName: answer.sceneName } : {}),
    ...(answer.mapId !== undefined ? { mapId: answer.mapId } : {}),
  };
}

/** A server's answer laid over its rows: expired rows drop out, the rest take their status. */
function answered(rows: Rows, server: string, response: HomeResponse): Rows {
  const dm = new Map(response.dm.map((a) => [a.campaignId, a]));
  const seats = new Map(response.seats.map((a) => [a.campaignId, a]));
  const campaigns: CampaignRow[] = [];
  for (const row of rows.campaigns) {
    const answer = row.server === server && row.status.kind === 'checking' ? dm.get(row.campaignId) : null;
    if (answer === null) campaigns.push(row);
    else if (!answer) campaigns.push({ ...row, status: { kind: 'unreachable' } });
    else if (answer.state !== 'expired') campaigns.push(campaignFrom(row, answer));
  }
  const kept: SeatRow[] = [];
  for (const row of rows.seats) {
    const answer = row.server === server && row.status.kind === 'checking' ? seats.get(row.campaignId) : null;
    if (answer === null) kept.push(row);
    else if (!answer) kept.push({ ...row, status: { kind: 'unreachable' } });
    else if (answer.state !== 'expired') kept.push(seatFrom(row, answer));
  }
  return { campaigns, seats: kept };
}

function unreachable(rows: Rows, server: string): Rows {
  const mark = <T extends { server: string; status: HomeRowStatus }>(row: T): T =>
    row.server === server && row.status.kind === 'checking' ? { ...row, status: { kind: 'unreachable' } } : row;
  return { campaigns: rows.campaigns.map(mark), seats: rows.seats.map(mark) };
}

/**
 * An expired entry leaves memory, and a seat keeps the campaign name and live code it was
 * answered with; none of it when the browser has since kept a different token for it.
 */
function updateMemory(request: HomeRequest, response: HomeResponse): void {
  const sent = (list: HomeRequest['dm'], campaignId: string) => list.find((e) => e.campaignId === campaignId)?.token;
  for (const answer of response.dm) {
    if (answer.state === 'expired' && getDmToken(answer.campaignId) === sent(request.dm, answer.campaignId)) forgetDmToken(answer.campaignId);
  }
  for (const answer of response.seats) {
    const kept = rememberedSeat(answer.campaignId);
    if (!kept || kept.token !== sent(request.seats, answer.campaignId)) continue;
    if (answer.state === 'expired') {
      forgetSeat(answer.campaignId);
      continue;
    }
    // The name the server gives is the one the next visit paints before it answers, and a live
    // table's code is the one this seat sits down with now.
    const code = (answer.state === 'live' ? answer.inviteCode : undefined) ?? kept.code;
    if (kept.campaignName !== answer.campaignName || kept.code !== code) {
      rememberSeat(answer.campaignId, { ...kept, campaignName: answer.campaignName, ...(code ? { code } : {}) });
    }
  }
}

async function askServer(server: string, request: HomeRequest, signal: AbortSignal): Promise<HomeResponse> {
  const res = await fetch(`${server}/api/home`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(request),
    signal,
  });
  if (!res.ok) throw new Error(`home: ${res.status}`);
  return (await res.json()) as HomeResponse;
}

/**
 * The home page's rows: from memory on the first render, then each server's answer as it
 * lands. A server that fails leaves its rows as they were, marked unreachable.
 */
export function useHomeStatus(): HomeStatus {
  const [rows, setRows] = useState(readMemory);

  useEffect(() => {
    const controller = new AbortController();
    for (const [server, request] of requestsOf(rows)) {
      askServer(server, request, controller.signal).then(
        (response) => {
          if (controller.signal.aborted) return;
          updateMemory(request, response);
          setRows((current) => answered(current, server, response));
        },
        () => {
          if (!controller.signal.aborted) setRows((current) => unreachable(current, server));
        },
      );
    }
    return () => controller.abort();
    // Once per mount: the rows asked about are the ones memory held when the page opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return useMemo((): HomeStatus => {
    const games: ContinueGame[] = [
      ...rows.campaigns.map((row): ContinueGame => ({ kind: 'dm', row })),
      ...rows.seats.map((row): ContinueGame => ({ kind: 'seat', row })),
    ];
    let best: ContinueGame | null = null;
    for (const game of games) {
      if (game.row.status.kind !== 'live') continue;
      if (!best || (game.row.lastOpenedAt ?? 0) > (best.row.lastOpenedAt ?? 0)) best = game;
    }
    const servers = new Set([...rows.campaigns, ...rows.seats].map((r) => r.server));
    return {
      campaigns: rows.campaigns,
      seats: rows.seats,
      continueGame: best,
      manyServers: servers.size > 1,
      nothingRemembered: rows.campaigns.length === 0 && rows.seats.length === 0,
    };
  }, [rows]);
}
