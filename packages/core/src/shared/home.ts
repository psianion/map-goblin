// src/shared/home.ts
// `POST /api/home` — the table's home page asks one game server, in one call, how every
// campaign this browser runs and every seat it holds is doing. Tokens ride in the body,
// never in the address.

/** The most DM entries, and separately the most seats, one call may carry. */
export const HOME_MAX_ENTRIES = 20;

export interface HomeEntry {
  campaignId: string;
  token: string;
}

export interface HomeRequest {
  dm: HomeEntry[];
  seats: HomeEntry[];
}

/** A token the server would not take, for whatever reason: nothing else is said about it. */
export interface HomeExpired {
  campaignId: string;
  state: 'expired';
}

/** One of a campaign's saved player seats, for its DM. */
export interface HomeSavedSeat {
  /** The seat's identity, for `DELETE /api/identities/:id`. Absent from a server before it. */
  id?: string;
  name: string;
  /** The character that seat owns, once it has one. */
  characterName?: string;
  /** Connected to the live table right now; always false with no table running. */
  atTable: boolean;
}

/** A campaign whose DM token holds, with no table running. */
export interface HomeDmIdle {
  campaignId: string;
  state: 'idle';
  campaignName: string;
  /** The campaign's cover picture, for `GET /api/assets/:assetId`; absent when it has none. */
  coverAssetId?: string;
  /** When its last table was in play, epoch ms; null when it has never been played. */
  lastPlayedAt: number | null;
  /** Its unbanned player seats (never the DM's own or the bot's), most recently seen first, at most 24. */
  seats: HomeSavedSeat[];
}

/** A campaign whose DM token holds, with a table running. */
export interface HomeDmLive extends Omit<HomeDmIdle, 'state'> {
  state: 'live';
  sessionId: string;
  inviteCode: string;
  /** False while the table is still in its lobby. */
  started: boolean;
  sceneName?: string;
  /** The scene's map, for `GET /api/maps/:mapId/thumbnail`. */
  mapId?: string;
  /** The names of the player seats connected right now. */
  atTable: string[];
}

export type HomeDmAnswer = HomeDmIdle | HomeDmLive | HomeExpired;

interface HomeSeatKnown {
  campaignId: string;
  campaignName: string;
  /** The campaign's cover picture, for `GET /api/assets/:assetId` with the seat's token; absent when it has none. */
  coverAssetId?: string;
  /** The campaign's DM seat's name. */
  dmName?: string;
  /** The character this seat holds, once it has one. */
  characterName?: string;
  /** Its uploaded picture, for `GET /api/assets/:assetId` with the seat's token. */
  characterAssetId?: string;
  /** Its ring: `#rrggbb`, or `none`; absent draws the default ring. */
  characterRing?: string;
}

/**
 * A table this seat can sit at: its own while it runs, or a later one of the campaign's when the
 * seat could sit down there again (a Discord seat through sign-in, any other by name while the
 * table lets names in).
 */
export interface HomeSeatLive extends HomeSeatKnown {
  state: 'live';
  /** That table's session: the seat's own `sessionId` while it is the same table. Absent from a server before it. */
  sessionId?: string;
  /** That table's invite code. Absent from a server before it. */
  inviteCode?: string;
  started: boolean;
  /** Only once players may know it: the table has started, or its lobby shows the scene. */
  sceneName?: string;
  /** Under the same rule, for `GET /api/maps/:mapId/backdrop`. */
  mapId?: string;
}

/** A seat whose table has ended, with no table running it could sit at. */
export interface HomeSeatEnded extends HomeSeatKnown {
  state: 'ended';
}

export type HomeSeatAnswer = HomeSeatLive | HomeSeatEnded | HomeExpired;

/** One answer per entry sent, in the order sent. */
export interface HomeResponse {
  dm: HomeDmAnswer[];
  seats: HomeSeatAnswer[];
}
