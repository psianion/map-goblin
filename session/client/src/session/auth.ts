// D6/D9 — the one module that mints client-side credentials: the DM's (admin pass → DM
// token), the player's (invite code → player token), and a Discord sign-in's (a single-use
// sign-in code → either one). Pages call this module, the store holds the token.

import type { ScenePrep } from '@dnd/core/src/shared/prep';
import { endpoints, setServerUrl } from '../endpoints';

export interface DmSession {
  campaignId: string;
  // `mintDmToken` (an existing campaign) doesn't hand this back — only `createCampaignAsDm`
  // does — and nothing downstream in the client reads it either way.
  identityId?: string;
  token: string;
}

export interface PlayerSession {
  identityId: string;
  campaignId: string;
  sessionId: string;
  token: string;
}

// ─── Issuance ───────────────────────────────────────────────

/** Admin pass → a campaign and the DM token for it. Also retargets `endpoints` (D9). */
export async function createCampaignAsDm(
  serverUrl: string,
  adminPass: string,
  name: string,
): Promise<DmSession> {
  try {
    // Every later call — map upload, session start, WS, map fetch — follows this one.
    setServerUrl(serverUrl);
  } catch {
    throw new Error(`"${serverUrl}" is not a server address. Try http://localhost:5620`);
  }
  return request('/api/campaigns', postJson({ name }), adminPass);
}

export interface CampaignSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}

/**
 * Admin pass → every campaign already on this server (M3: hosting an existing campaign
 * starts from its library, not a fresh one). Also retargets `endpoints`, same as
 * {@link createCampaignAsDm} — this is the first authenticated call the wizard makes.
 */
export function listCampaignsAsAdmin(
  serverUrl: string,
  adminPass: string,
): Promise<{ campaigns: CampaignSummary[] }> {
  try {
    setServerUrl(serverUrl);
  } catch {
    throw new Error(`"${serverUrl}" is not a server address. Try http://localhost:5620`);
  }
  return request('/api/campaigns', { method: 'GET' }, adminPass);
}

/** Admin pass → a fresh DM token for a campaign the admin pass already owns (M3). */
export function mintDmToken(
  serverUrl: string,
  adminPass: string,
  campaignId: string,
): Promise<DmSession & { name: string }> {
  try {
    setServerUrl(serverUrl);
  } catch {
    throw new Error(`"${serverUrl}" is not a server address. Try http://localhost:5620`);
  }
  return request(
    `/api/campaigns/${encodeURIComponent(campaignId)}/dm-token`,
    { method: 'POST' },
    adminPass,
  );
}

/** Invite code + a name → a player token. No credential: the code is the credential. */
export function joinAsPlayer(code: string, playerName: string): Promise<PlayerSession> {
  return request('/api/join', postJson({ code, name: playerName }));
}

// ─── The DM's setup calls (same fetch, no token minted) ──────

/**
 * Raw `.mapbuilder` JSON, not multipart — see the server's approved §2.3 deviation.
 *
 * #47 — this doubles as first publish: the server mints the scene alongside the map row,
 * with the scene's own id set to the map's (`sceneId === mapId` here, always). Re-publishing
 * an *existing* scene from a new file is {@link publishScene}, a different call — the one
 * that has to keep the scene's id rather than mint one.
 */
export function uploadMapFile(
  campaignId: string,
  token: string,
  mapFileText: string,
): Promise<{ mapId: string; sceneId: string; name: string; sizeBytes: number }> {
  return request(
    `/api/campaigns/${encodeURIComponent(campaignId)}/maps`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: mapFileText },
    token,
  );
}

/** A scene id is the id of the map it was uploaded as — the server keys fog by it. */
export interface StartingRoom {
  sceneId: string;
  roomId: string;
}

/**
 * Opens the table and returns the code players type in.
 *
 * `startingRoom` is §2.6's optional pick: the server reveals it before the session is
 * reachable, so it is stored fog by the time the first player joins. Omitted = the table
 * starts dark, which is what it did before the picker existed.
 *
 * `sceneId` is the map the wizard just uploaded, sent whether or not a room was picked. The
 * server cannot infer it: a campaign may hold several maps and the order they were imported
 * in does not say which one this table is for.
 */
export function startSession(
  campaignId: string,
  token: string,
  startingRoom?: StartingRoom,
  sceneId?: string,
  startingPoint?: StartingPoint,
): Promise<OpenedSession> {
  return request('/api/sessions', postJson({ campaignId, startingRoom, sceneId, startingPoint }), token);
}

/**
 * A start that is a point rather than a room: the map's party start, or the centre of the map.
 * The party spawns there; in By hand fog its room, or Outdoors, is revealed.
 */
export interface StartingPoint {
  sceneId: string;
  x: number;
  y: number;
  levelId?: string;
}

/** `resumed` = the campaign's table was already open, and it carried on (same session and code). */
export interface OpenedSession {
  sessionId: string;
  campaignId: string;
  inviteCode: string;
  resumed?: boolean;
}

/**
 * What the join page learns from a code before anyone sits down. `signIn`: `discord` means
 * players sign in with Discord, `optional` that guests may also join by name, `none` (or absent,
 * from an older server) that a name is all it takes.
 */
export interface ResolvedInvite {
  campaignId: string;
  sessionId: string;
  signIn?: 'discord' | 'optional' | 'none';
  campaignName?: string;
  guildName?: string;
  sceneName?: string;
  /** The campaign has a cover, at {@link inviteCoverSrc}. Absent when it has none, or from an older server. */
  hasCover?: boolean;
}

/** Public code check — JoinSession calls it before asking for a name (§2.3). */
export function resolveInviteCode(code: string): Promise<ResolvedInvite> {
  return request(`/api/resolve/${encodeURIComponent(code)}`, { method: 'GET' });
}

/** The cover of the campaign a live code reaches. Public, so a plain `<img src>`: nobody holds a token yet. */
export function inviteCoverSrc(code: string): string {
  return `${endpoints.httpBase}/api/resolve/${encodeURIComponent(code)}/cover`;
}

// ─── Campaign cover ─────────────────────────────────────────

/** PUT /api/campaigns/:id/cover — the DM's picture, already cropped and encoded; the new cover's asset id back. */
export async function putCampaignCover(campaignId: string, token: string, picture: Blob): Promise<{ coverAssetId: string }> {
  let res: Response;
  try {
    res = await fetch(`${endpoints.httpBase}/api/campaigns/${encodeURIComponent(campaignId)}/cover`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'content-type': picture.type || 'application/octet-stream' },
      body: picture,
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (res.status === 400) throw new Error('That picture was refused. Use a PNG, JPEG or WebP.');
  if (res.status === 413) throw new Error('That picture is too large. The limit is 2 MB.');
  if (!res.ok) throw coverRefusal(res.status, 'The cover could not be saved. Try again in a moment.');
  return (await res.json()) as { coverAssetId: string };
}

/** DELETE /api/campaigns/:id/cover — the campaign goes back to no cover. */
export async function deleteCampaignCover(campaignId: string, token: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${endpoints.httpBase}/api/campaigns/${encodeURIComponent(campaignId)}/cover`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new Error(UNREACHABLE);
  }
  if (!res.ok) throw coverRefusal(res.status, 'The cover could not be removed. Try again in a moment.');
}

/** Thrown by the cover calls when the server no longer takes the DM's pass: the page sends the DM to sign in again. */
export class DmPassRefused extends Error {
  constructor() {
    super('The DM pass has run out.');
    this.name = 'DmPassRefused';
  }
}

function coverRefusal(status: number, otherwise: string): Error {
  if (status === 401) return new DmPassRefused();
  if (status === 403) return new Error("Only the campaign's DM can change the cover.");
  return new Error(otherwise);
}

// ─── Discord sign-in ────────────────────────────────────────

/**
 * Who is signing in: a player by invite code, the DM of one campaign, or the DM of every
 * campaign their account runs (`dm`). `switchAccount` has Discord show its approval screen
 * again, where the person can change account; without it, someone who approved before is
 * sent straight back.
 */
export type DiscordSignInTo = ({ code: string } | { campaignId: string } | { dm: true }) & { switchAccount?: boolean };

/** Where "Continue with Discord" sends the browser. */
export function discordSignInUrl(to: DiscordSignInTo): string {
  const query =
    'code' in to ? `code=${encodeURIComponent(to.code)}` : 'campaignId' in to ? `campaign=${encodeURIComponent(to.campaignId)}&as=dm` : 'as=dm';
  return `${endpoints.httpBase}/api/auth/discord/start?${query}${to.switchAccount ? '&switch=1' : ''}`;
}

/** A full page visit, not a fetch: the server answers with a redirect to Discord. */
export function startDiscordSignIn(to: DiscordSignInTo): void {
  window.location.assign(discordSignInUrl(to));
}

/** GET /api/auth/discord — whether this server signs people in with Discord; false when it cannot be asked. */
export async function discordSignInEnabled(): Promise<boolean> {
  try {
    const res = await fetch(`${endpoints.httpBase}/api/auth/discord`);
    return res.ok && ((await res.json()) as { enabled?: unknown }).enabled === true;
  } catch {
    return false;
  }
}

/** A player's seat from a Discord sign-in: what a name join answers, plus their Discord name and picture. */
export interface DiscordPlayerSeat extends PlayerSession {
  name: string;
  avatar?: string;
}

/** A DM's sign-in: every campaign it seats them in, one or many, each with its DM token. */
export interface DiscordDmSeats {
  campaigns: { campaignId: string; campaignName: string; token: string }[];
}

/**
 * The single-use `?signin=` code → the seat it stands for. `expired`: unknown, used, or past its
 * minute. Not through `request`: the callers branch on the outcome.
 */
export async function redeemDiscordSignIn<T extends DiscordPlayerSeat | DiscordDmSeats>(
  code: string,
): Promise<T | 'expired' | 'unreachable'> {
  try {
    const res = await fetch(`${endpoints.httpBase}/api/auth/discord/redeem`, postJson({ code }));
    if (res.status === 404) return 'expired';
    if (!res.ok) return 'unreachable';
    return (await res.json()) as T;
  } catch {
    return 'unreachable';
  }
}

/** A campaign's Discord server, as the DM sees it. */
export interface DiscordLink {
  guildName: string;
  dmDiscordId: string;
  allowGuests: boolean;
}

/** GET /api/campaigns/:id/discord — null for a campaign with no Discord server, or no answer. */
export async function getDiscordLink(campaignId: string, token: string): Promise<DiscordLink | null> {
  try {
    const res = await fetch(`${endpoints.httpBase}/api/campaigns/${encodeURIComponent(campaignId)}/discord`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.status === 200 ? ((await res.json()) as DiscordLink) : null;
  } catch {
    return null;
  }
}

/** PATCH /api/campaigns/:id/discord — let players without Discord join by name, or stop them. */
export function setAllowGuests(campaignId: string, token: string, allowGuests: boolean): Promise<DiscordLink> {
  return request(
    `/api/campaigns/${encodeURIComponent(campaignId)}/discord`,
    { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ allowGuests }) },
    token,
  );
}

/**
 * GET /api/campaigns/:id/session — the invite code for whatever table is already open (M3
 * review finding 3). A DM seat that resumed, or was minted fresh via `mintDmToken`, never saw
 * `startSession`'s own response; this is the only other place the code is handed out.
 */
export function fetchActiveSession(
  campaignId: string,
  token: string,
): Promise<{ sessionId: string; inviteCode: string }> {
  return request(`/api/campaigns/${encodeURIComponent(campaignId)}/session`, { method: 'GET' }, token);
}

// ─── Scene management (#47) — the DM's own library, not the wire snapshot ────

export interface SceneMeta {
  id: string;
  name: string;
  sortIndex: number;
  visibleToPlayers: boolean;
  mapId: string;
  updatedAt: number;
  /** The canvas sent a picture of this map row (`GET /api/maps/:mapId/thumbnail`). */
  thumbnail?: boolean;
}

/** GET /api/campaigns/:id/scenes — the full library, in drag order. DM only. */
export function listScenes(campaignId: string, token: string): Promise<{ scenes: SceneMeta[] }> {
  return request(`/api/campaigns/${encodeURIComponent(campaignId)}/scenes`, { method: 'GET' }, token);
}

/**
 * GET /api/maps/:id — the map document a library scene points at, for deriving its rooms
 * (M3: the host wizard's starting-room picker has to work for a scene picked from the
 * library, not only one just uploaded in this tab). `images=external` is the same leniency
 * `loadSceneMap` uses — the picker only reads `layers`, so the images never need fetching.
 */
export function fetchMapDoc(sceneId: string, token: string): Promise<unknown> {
  return request(
    `/api/maps/${encodeURIComponent(sceneId)}?images=external&rooms=derived`,
    { method: 'GET' },
    token,
  );
}

/** PATCH /api/scenes/:id — rename and/or the D5 visibility flag. */
export function patchScene(
  sceneId: string,
  token: string,
  patch: { name?: string; visibleToPlayers?: boolean },
): Promise<{ id: string; name: string; visibleToPlayers: boolean }> {
  return request(
    `/api/scenes/${encodeURIComponent(sceneId)}`,
    { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) },
    token,
  );
}

/** PUT /api/scenes/:id/publish — re-publish (D1): a fresh file, same scene id. */
export function publishScene(
  sceneId: string,
  token: string,
  mapFileText: string,
): Promise<{ sceneId: string; mapId: string; name: string; sizeBytes: number }> {
  return request(
    `/api/scenes/${encodeURIComponent(sceneId)}/publish`,
    { method: 'PUT', headers: { 'content-type': 'application/json' }, body: mapFileText },
    token,
  );
}

/** DELETE /api/scenes/:id. */
export function deleteScene(sceneId: string, token: string): Promise<{ sceneId: string; deleted: true }> {
  return request(`/api/scenes/${encodeURIComponent(sceneId)}`, { method: 'DELETE' }, token);
}

/**
 * GET /api/scenes/:id/prep — DM only (M4). The DM's authored trigger defs for this scene,
 * raw as written in the editor — `null` if the DM never opened prep on it — plus the
 * server's resolution verdict per trigger: an `inert` reason means the runtime will never
 * fire it (zone deleted, light gone, malformed damage formula), which is exactly what the
 * triggers panel needs to warn about.
 */
export function getScenePrep(
  sceneId: string,
  token: string,
): Promise<{
  prep: ScenePrep | null;
  resolved: { id: string; inert?: string }[];
  /** v2 — one verdict per authored note: inert = it can never pop (browse still works). */
  resolvedNotes: { id: string; inert?: string }[];
  /** v3 — one verdict per room key: the room's label (`N · name`), or why it is inert; and
   *  why its encounter cannot spawn, when it cannot. Absent from an older server. */
  resolvedRooms?: ResolvedRoomVerdict[];
}> {
  return request(`/api/scenes/${encodeURIComponent(sceneId)}/prep`, { method: 'GET' }, token);
}

/** GET /api/scenes/:id/player-children — DM only. The map children a player's copy holds; null with no map. */
export function getPlayerChildren(sceneId: string, token: string): Promise<{ ids: string[] | null }> {
  return request(`/api/scenes/${encodeURIComponent(sceneId)}/player-children`, { method: 'GET' }, token);
}

/** DELETE /api/sessions/:id — the DM closes the table (M1 Session popover). Broadcasts
 *  `session-ended` to every seat, including the caller's own — the store's existing handler
 *  is what actually tears the socket down; this just asks the server to send it. */
export function endSession(sessionId: string, token: string): Promise<{ sessionId: string; active: false }> {
  return request(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' }, token);
}

/** POST /api/scenes/:id/reset — the live map back to the map as published (table reset, Part A).
 *  The new state reaches every seat as ordinary module broadcasts, and the table goes to the lobby. */
export function resetScene(sceneId: string, token: string): Promise<{ sceneId: string }> {
  return request(`/api/scenes/${encodeURIComponent(sceneId)}/reset`, { method: 'POST' }, token);
}

/** POST /api/sessions/:id/reset — every map back to Start, this session ended and a fresh one
 *  opened in the lobby (table reset, Part B). Answers the new session and its invite code. */
export async function resetSession(
  sessionId: string,
  token: string,
): Promise<{ sessionId: string; inviteCode: string; previousSessionId: string }> {
  try {
    return await request(`/api/sessions/${encodeURIComponent(sessionId)}/reset`, { method: 'POST' }, token);
  } catch (e) {
    // 409: the session has no Start snapshot.
    if (e instanceof Error && e.message === 'not started') throw new Error('The table has not started yet.');
    throw e;
  }
}

/** DELETE /api/identities/:id — the DM removes a saved player seat; its character is freed for anyone to pick. */
export function removeSeat(identityId: string, token: string): Promise<{ identityId: string; removed: true }> {
  return request(`/api/identities/${encodeURIComponent(identityId)}`, { method: 'DELETE' }, token);
}

/** PUT /api/campaigns/:id/scenes/order — every scene id, in the new order (D4). */
export function reorderScenes(
  campaignId: string,
  token: string,
  order: readonly string[],
): Promise<{ order: string[] }> {
  return request(
    `/api/campaigns/${encodeURIComponent(campaignId)}/scenes/order`,
    { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ order }) },
    token,
  );
}

// ─── Handoff and DM token lifetime (decisions 12, 13) ───────

/** `#handoff=<code>` from the canvas → the campaign and a fresh DM token. Single use, no auth. */
export function redeemHandoff(
  code: string,
): Promise<{ campaignId: string; campaignName: string; token: string; sceneId?: string }> {
  return request('/api/handoff/redeem', postJson({ code }));
}

/** A DM token with time left → a new one with the full 30 days. */
export function refreshDmToken(campaignId: string, token: string): Promise<{ token: string; campaignId: string; exp: number }> {
  return request(`/api/campaigns/${encodeURIComponent(campaignId)}/dm-token/refresh`, { method: 'POST' }, token);
}

/**
 * What the server made of a seat: a fresh token for the same seat, a seat it will never take
 * again (expired, banned, its table ended), or no answer worth acting on.
 */
export type SeatRenewal = { token: string; exp: number } | 'refused' | 'unreachable';

/**
 * Any session token → a fresh one for the same seat. Not through `request`: the callers branch
 * on the outcome, not on a sentence, and its 401 wording is about the admin pass.
 */
export async function renewSeat(token: string): Promise<SeatRenewal> {
  try {
    const res = await fetch(`${endpoints.httpBase}/api/seat/refresh`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401 || res.status === 403) return 'refused';
    if (!res.ok) return 'unreachable';
    return (await res.json()) as { token: string; exp: number };
  } catch {
    return 'unreachable';
  }
}

// ─── Plumbing ───────────────────────────────────────────────

export const UNREACHABLE = 'Could not reach the server. Check the address, and that it is running.';

/** A name join on a table whose players sign in with Discord. */
export const DISCORD_REQUIRED = 'This table asks players to sign in with Discord. Use Continue with Discord above.';

/** Statuses whose server-side wording is too terse to put in front of a person. */
const FRIENDLY: Record<number, string> = {
  401: 'The server did not accept that admin pass.',
  403: 'That table will not let you in — the DM may have removed you.',
  404: 'No active game for that code. Ask your DM for a fresh one.',
  413: 'That map file is too large — the server caps uploads at 20MB.',
};

const postJson = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

/**
 * One fetch, one error vocabulary. Anything thrown out of here is already a sentence a
 * page can render: pages never branch on status codes.
 */
async function request<T>(path: string, init: RequestInit, credential?: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${endpoints.httpBase}${path}`, {
      ...init,
      headers: {
        ...init.headers,
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      },
    });
  } catch {
    throw new Error(UNREACHABLE);
  }

  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (body.error === 'discord-required') throw new Error(DISCORD_REQUIRED);
  if (!res.ok) throw new Error(FRIENDLY[res.status] ?? body.error ?? `Server error ${res.status}.`);
  return body;
}

/** What `GET /api/scenes/:id/prep` says about one room key. */
export interface ResolvedRoomVerdict {
  roomId: string;
  label?: string;
  inert?: string;
  encounterInert?: string;
}
