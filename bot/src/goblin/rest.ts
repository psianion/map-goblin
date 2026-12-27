// The game server's REST surface, as the calls the bot actually makes (plan §4). A thin
// wrapper over `fetch`, not a client library: every route is one line of URL and the token
// is an argument rather than instance state, because the bot holds a different one per
// campaign and per role.
//
// The server is the authority (plan §3) — nothing here caches, retries or re-derives its
// answers. `fetch` is injectable so the tests never open a socket.

import { BotError, internal, notFound, userInput } from '../lib/errors'

export type GoblinRole = 'dm' | 'player'

export interface ServiceToken {
  token: string
  campaignId: string
  role: GoblinRole
  name: string
}

export interface GoblinScene {
  id: string
  name: string
  sortIndex: number
  visibleToPlayers: boolean
  mapId: string
  updatedAt: number
}

export interface OpenedSession {
  sessionId: string
  campaignId: string
  inviteCode: string
}

export interface GoblinAsset {
  bytes: Buffer
  mime: string
}

/** The picture of the table as the players see it, from the DM's open tab. */
export interface GoblinView {
  bytes: Buffer
  mime: string
  sceneId: string | null
}

/** How long a picture may take: the server waits about ten seconds on the DM's tab. */
const VIEW_TIMEOUT_MS = 13_000

/** What every call says when the server could not be reached at all. */
export const NOT_ANSWERING = 'The game server is not answering right now.'

/** True for the failure where the server never answered — the one worth simply retrying. */
export const isNoAnswer = (error: unknown): boolean =>
  error instanceof BotError && error.code === 'internal' && error.userMessage === NOT_ANSWERING

/** How long a cover, or a closing picture, may take: it only decorates a card, and the card waits for it. */
const COVER_TIMEOUT_MS = 5_000

/** One row of the admin pass's campaign list. */
export interface GoblinCampaign {
  id: string
  name: string
  createdAt: number
  updatedAt: number
}

/** A campaign's Discord link, as the server reads it back. */
export interface DiscordLink {
  guildName: string
  dmDiscordId: string
  allowGuests: boolean
}

/** How long the campaign list may take: the setup form has to open inside Discord's three
 * seconds, and an answer that arrives after that has nowhere to go. */
const LIST_TIMEOUT_MS = 2_500

export interface GoblinRestOptions {
  /** GOBLIN_SERVER_URL. Trailing slashes are tolerated. */
  baseUrl: string
  fetch?: typeof globalThis.fetch
}

export interface GoblinRest {
  /** Admin-pass gated, not token gated — this is the call that produces the tokens. */
  mintServiceToken: (adminPass: string, campaignId: string, role: GoblinRole) => Promise<ServiceToken>
  getScenes: (token: string, campaignId: string) => Promise<GoblinScene[]>
  openSession: (token: string, campaignId: string, sceneId?: string) => Promise<OpenedSession>
  endSession: (token: string, sessionId: string) => Promise<void>
  /** Milestone 6's map renderer input. A player token gets the server-redacted document. */
  getMap: (token: string, sceneId: string) => Promise<unknown>
  getAsset: (token: string, assetId: string) => Promise<GoblinAsset>
  /** Admin-pass gated: every campaign on the server, for `/campaign setup` to offer by name. */
  listCampaigns: (adminPass: string) => Promise<GoblinCampaign[]>
  /** Admin-pass gated: a new, empty campaign under this name. */
  createCampaign: (adminPass: string, name: string) => Promise<{ campaignId: string }>
  /** DM seat: ties the campaign to the Discord server its players sign in through. */
  linkDiscord: (
    token: string,
    campaignId: string,
    link: { guildId: string; guildName: string; dmDiscordId: string },
  ) => Promise<DiscordLink>
  /** DM seat: a table address that signs this member in as the DM, when they are the DM. Their
   * name in the server and picture (an https address) go on the DM seat. */
  dmLink: (
    token: string,
    campaignId: string,
    discordId: string,
    member?: { name: string; avatar?: string },
  ) => Promise<string>
  /** DM seat: the table as players see it right now, or 'not-available' when there is no open
   * DM tab, no live scene or the table is not started. Any other failure throws. */
  requestView: (token: string, sessionId: string) => Promise<GoblinView | 'not-available'>
  /** DM seat: the picture a table closed with, or null when it closed without one. */
  closingPicture: (token: string, sessionId: string) => Promise<GoblinView | null>
  /** Any seat of the campaign: its cover picture, or null when it has none. */
  getCover: (token: string, campaignId: string) => Promise<GoblinAsset | null>
  /** DM seat: the campaign's new cover, replacing the one it had. The server reads the type off
   * the bytes, so none is sent. 'refused' when it would not take these bytes (not a png, jpeg or
   * webp, or too large); any other failure throws. */
  setCover: (token: string, campaignId: string, bytes: Buffer) => Promise<'saved' | 'refused'>
  /** Round-trip to the health route in ms when it answered `{ ok: true }` within 3s, else null. */
  health: () => Promise<number | null>
  baseUrl: string
}

export function createGoblinRest(options: GoblinRestOptions): GoblinRest {
  const base = options.baseUrl.replace(/\/+$/, '')
  const doFetch = options.fetch ?? globalThis.fetch

  async function call(
    credential: string,
    method: string,
    path: string,
    body?: unknown,
    timeoutMs?: number,
  ): Promise<Response> {
    let response: Response
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${credential}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(timeoutMs === undefined ? {} : { signal: AbortSignal.timeout(timeoutMs) }),
      })
    } catch {
      // A DNS miss, a refused connection, a dead box — one message, because the user can do
      // exactly one thing about all three.
      throw internal(NOT_ANSWERING)
    }
    if (!response.ok) throw await toBotError(response)
    return response
  }

  async function json<T>(credential: string, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    return (await call(credential, method, path, body, timeoutMs)).json() as Promise<T>
  }

  return {
    mintServiceToken: (adminPass, campaignId, role) =>
      json<ServiceToken>(adminPass, 'POST', `/api/campaigns/${enc(campaignId)}/service-token`, { role }),

    getScenes: async (token, campaignId) =>
      (await json<{ scenes: GoblinScene[] }>(token, 'GET', `/api/campaigns/${enc(campaignId)}/scenes`)).scenes,

    openSession: (token, campaignId, sceneId) =>
      json<OpenedSession>(token, 'POST', '/api/sessions', {
        campaignId,
        ...(sceneId === undefined ? {} : { sceneId }),
      }),

    endSession: async (token, sessionId) => {
      await call(token, 'POST', `/api/sessions/${enc(sessionId)}/end`)
    },

    // `rooms=derived`: the document as the referee reads it (rooms migrated, named and
    // numbered on the room itself, faces derived). A player's copy always is; a DM token
    // would otherwise get the raw file, whose older rooms keep their names elsewhere.
    getMap: (token, sceneId) => json<unknown>(token, 'GET', `/api/maps/${enc(sceneId)}?rooms=derived`),

    listCampaigns: async (adminPass) =>
      (await json<{ campaigns: GoblinCampaign[] }>(adminPass, 'GET', '/api/campaigns', undefined, LIST_TIMEOUT_MS)).campaigns,

    createCampaign: async (adminPass, name) => {
      const created = await json<{ campaignId: string }>(adminPass, 'POST', '/api/campaigns', { name })
      return { campaignId: created.campaignId }
    },

    linkDiscord: (token, campaignId, link) =>
      json<DiscordLink>(token, 'PUT', `/api/campaigns/${enc(campaignId)}/discord`, link),

    dmLink: async (token, campaignId, discordId, member) =>
      (await json<{ url: string }>(token, 'POST', `/api/campaigns/${enc(campaignId)}/discord/dm-link`, { discordId, ...member })).url,

    requestView: async (token, sessionId) => {
      let response: Response
      try {
        response = await doFetch(`${base}/api/sessions/${enc(sessionId)}/view`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(VIEW_TIMEOUT_MS),
        })
      } catch {
        throw internal(NOT_ANSWERING)
      }
      if (response.status === 503) return 'not-available'
      if (!response.ok) throw await toBotError(response)
      return viewOf(response)
    },

    closingPicture: async (token, sessionId) => {
      let response: Response
      try {
        response = await doFetch(`${base}/api/sessions/${enc(sessionId)}/closing-picture`, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
        })
      } catch {
        throw internal(NOT_ANSWERING)
      }
      if (response.status === 404) return null
      if (!response.ok) throw await toBotError(response)
      return viewOf(response)
    },

    baseUrl: base,
    // Not just "something answered": a proxy in front of a dead server answers too.
    health: async () => {
      const started = Date.now()
      try {
        const response = await doFetch(`${base}/api/health`, { method: 'GET', signal: AbortSignal.timeout(3000) })
        if (!response.ok) return null
        const body = (await response.json()) as { ok?: unknown }
        return body?.ok === true ? Date.now() - started : null
      } catch {
        return null
      }
    },
    getAsset: async (token, assetId) => {
      const response = await call(token, 'GET', `/api/assets/${enc(assetId)}`)
      return {
        bytes: Buffer.from(await response.arrayBuffer()),
        mime: response.headers.get('content-type') ?? 'application/octet-stream',
      }
    },

    getCover: async (token, campaignId) => {
      let response: Response
      try {
        response = await doFetch(`${base}/api/campaigns/${enc(campaignId)}/cover`, {
          method: 'GET',
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
        })
      } catch {
        throw internal(NOT_ANSWERING)
      }
      if (response.status === 404) return null
      if (!response.ok) throw await toBotError(response)
      return {
        bytes: Buffer.from(await response.arrayBuffer()),
        mime: response.headers.get('content-type') ?? 'application/octet-stream',
      }
    },

    // Raw bytes, not JSON: `call` only sends JSON bodies.
    setCover: async (token, campaignId, bytes) => {
      let response: Response
      try {
        response = await doFetch(`${base}/api/campaigns/${enc(campaignId)}/cover`, {
          method: 'PUT',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' },
          body: new Uint8Array(bytes),
        })
      } catch {
        throw internal(NOT_ANSWERING)
      }
      // 400 is "not a png, jpeg or webp"; 413 is "too large".
      if (response.status === 400 || response.status === 413) return 'refused'
      if (!response.ok) throw await toBotError(response)
      return 'saved'
    },
  }
}

const enc = encodeURIComponent

async function viewOf(response: Response): Promise<GoblinView> {
  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    mime: response.headers.get('content-type') ?? 'image/webp',
    sceneId: response.headers.get('x-scene-id'),
  }
}

/**
 * Server `{error}` → the bot's taxonomy. 401/403 are deliberately *not* passed through:
 * a rejected token is an operator problem the player cannot act on, and its message would
 * only describe the bot's own credentials in a channel.
 */
async function toBotError(response: Response): Promise<Error> {
  const message = await response
    .json()
    .then((body) => (body as { error?: unknown }).error)
    .catch(() => undefined)
  const detail = typeof message === 'string' ? message : 'the game server refused that'

  if (response.status === 400) return userInput(`The game server said: ${detail}.`)
  if (response.status === 404) return notFound(`The game server has no record of that: ${detail}.`)
  if (response.status === 429) return userInput('The game server is busy — try that again in a moment.')
  return internal()
}
