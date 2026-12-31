// Spec §2.3 — HTTP does issuance and heavy payloads; WS does realtime.
// node:http and a handful of `if`s: seven routes do not need a router, and a framework
// would be a dependency whose whole job is the twenty lines in `route()`.
//
// DEVIATION FROM SPEC (approved): §2.3 says the map upload is multipart. It is not —
// a `.mapbuilder` file *is* JSON, so the body is posted raw as application/json. A
// multipart parser written by hand (or a dependency to avoid writing one) would buy a
// boundary-delimited envelope around bytes we already have.

import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP, type Socket } from 'node:net'
import {
  DM_TOKEN_TTL_MS,
  checkSeat,
  isAdminPass,
  issueToken,
  resolveInviteCode,
  startSession,
  verifyToken,
} from './auth'
import { DISCORD_AUTHORIZE_URL, DISCORD_SCOPES, type DiscordApi } from './discord'
import { createHandoffStore, type HandoffStore } from './handoff'
import { answerHome, parseHomeRequest } from './home'
import {
  DM_LINK_TTL_MS,
  SIGNIN_TTL_MS,
  STATE_TTL_MS,
  createSignInStore,
  newNonce,
  readState,
  signState,
  type SignInState,
  type SignInStore,
} from './signin'
import { writeCampaignExport } from './export'
import { fetchSheetPicture, lookupHost, type FetchLike, type LookupLike } from './sheetPicture'
import { slug, type Mirror } from './mirror'
import { dropSeat, ensurePartyStart, fillTokenDefaults, reattachPc, storePartyStart } from './party'
import { PROTOCOL_VERSION, SERVICE_IDENTITY_NAME } from './config'
import {
  MAX_ASSET_BYTES,
  MAX_BACKDROP_BYTES,
  MAX_MAP_BYTES,
  MAX_MAP_JSON_BYTES,
  MAX_THUMBNAIL_BYTES,
  type AssetRow,
  type CampaignDiscordRow,
  type Identity,
  type MapRow,
  type SessionRow,
  type ShareRow,
  type Stores,
} from './db/stores'
import type { TriggerDeps } from '@dnd/mechanics/triggers'
import type { Vision } from './fog/vision'
import { roomAnchor, sceneMapOfRow, type SceneMap } from './fog/sceneMap'
import { parseMapFile, unwrapMapFile } from './mapImport'
import type { ScenePrep, StoredScenePrep, SerializedMapData } from '@dnd/core/src/store/types'
// D3 — the value comes through mechanics (pure), never a runtime @dnd/core import.
import { journalOf, normalizePrep, roomKeysOf, sceneTriggersOf, viewedLevel, type TriggersState } from '@dnd/mechanics/triggers'
import { reauthoredDoors, type DoorsState } from '@dnd/mechanics/doors'
import { carryDismissals, type Handout, type StoryState } from '@dnd/mechanics/story'
import type { TokensState } from '@dnd/mechanics/tokens'
import { parseEdits } from '@dnd/mechanics/record/edits'
import type { DoorChild } from '@dnd/core/src/shared/types'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the Lighting pass's level rules, pure
import { groundLevelId } from '@dnd/core/src/shared/visionGate'
import type { PlayerInfo } from '@dnd/core/src/shared/protocol'
import { takeLineage } from './fog/roomLineage'
import { playedMs, sittingsOf, type Journal } from './modules/journal'
import type { PlayersCut } from './modules/playersCut'
import { recordBeats } from './modules/recordBeats'
import type { ModuleRegistry } from './modules/registry'
import { scenesNamed, startStates } from './modules/sessionReset'
import type { SessionManager, ViewPicture } from './ws/SessionManager'
import { WATCH_PASS, createShares, newShareKey, shareInfo, type Shares } from './watch'
import { VIEW_TOKEN_TTL_MS, createViewDesk, partyView, type PartyView, type ViewDesk, type ViewKind } from './view'

export interface HttpDeps {
  hmacSecret: string
  stores: Stores
  /** Live sockets — an ended session has to be told, not just written off in SQLite. */
  sessionManager: SessionManager
  /** S3 — the map GET's player path goes through it (D4/D5). */
  vision: Vision
  /** The table's start is set up through the modules like any other command — see `openSession`. */
  modules: ModuleRegistry
  /** F3 — the same resolver `triggersModule` runs against, reused so GET .../prep can report
   *  which triggers are inert without a second resolution path to drift from the first. */
  triggerDeps: Pick<TriggerDeps, 'prepOf'>
  /** Whether a socket arrived on the trusted listener — see `clientAddress`. */
  trusted: (socket: Socket) => boolean
  /** Decision 14 — each scene's .ggvtt on disk. Absent or null, nothing is mirrored. */
  mirror?: Mirror | null
  /** The session record: its waiting rows are saved before a replay reads them. */
  journal: Pick<Journal, 'flush'>
  /** The Discord application players sign in through; null = sign-in is off (see `signInOn`). */
  discord?: { clientId: string; api: DiscordApi } | null
  /** How the sheet portrait copy fetches; absent = the real `fetch`. Tests pass a fake. */
  sheetFetch?: FetchLike
  /** How the sheet portrait copy resolves a host; absent = the real lookup. Tests pass a fake. */
  sheetLookup?: LookupLike
  /** How long an ask for the players' view waits; absent = `VIEW_WAIT_MS`. Tests pass a short one. */
  viewWaitMs?: number
}

/** Everything but a map upload is a handful of fields. */
const JSON_BODY_LIMIT = 64 * 1024

/** What a guessable route gets: generous for typing, useless for a script. */
const MISSES = 10
const MISS_WINDOW_MS = 60_000

type RouteDeps = HttpDeps & { budgets: Budgets; handoffs: HandoffStore; signIns: SignInStore; views: ViewDesk; shares: Shares }

export function createRequestHandler(deps: HttpDeps) {
  // Per handler, not per module: the test suite runs several servers in one process and
  // they must not share a budget.
  const budgets: Budgets = {
    invite: createBudget('invite', MISSES, MISS_WINDOW_MS),
    admin: createBudget('admin', MISSES, MISS_WINDOW_MS),
    waitlist: createBudget('waitlist', MISSES, MISS_WINDOW_MS),
    signin: createBudget('signin', MISSES, MISS_WINDOW_MS),
    sheet: createBudget('sheet', MISSES, MISS_WINDOW_MS),
    watch: createBudget('watch', MISSES, MISS_WINDOW_MS),
  }
  // Per handler for the same reason, and in memory on purpose: a code lives for a minute.
  const handoffs = createHandoffStore()
  const signIns = createSignInStore()
  // Bot step B: the asks waiting for a DM's tab, and the drawing passes. Memory, per handler.
  const views = createViewDesk(deps.viewWaitMs)
  const shares = createShares(deps.stores)
  // A server makes its handler once, at boot, so this is the startup pass: map rows no
  // scene points at go, then every scene gets its file and no gone scene keeps one.
  const swept = deps.stores.maps.deleteUnreferenced()
  if (swept > 0) console.log(`maps: removed ${swept} map rows no scene uses`)
  const filled = fillTokenDefaults(deps.stores)
  if (filled > 0) console.log(`tokens: filled table v2 defaults for ${filled} campaigns`)
  const mirror = deps.mirror ?? null
  const synced = mirror?.sync()
  if (synced && synced.written + synced.removed > 0) {
    console.log(`mirror: wrote ${synced.written}, removed ${synced.removed} under ${mirror!.root}`)
  }
  return (req: IncomingMessage, res: ServerResponse): void => {
    cors(res)
    // Nothing a game server answers belongs in a search engine.
    res.setHeader('x-robots-tag', 'noindex, nofollow')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }
    route({ ...deps, mirror, budgets, handoffs, signIns, views, shares }, req, res).catch((error: unknown) => {
      console.error('request failed:', error)
      if (!res.headersSent) json(res, 500, { error: 'internal error' })
      else res.end()
    })
  }
}

async function route(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const [api, resource, id, sub, sub2, sub3, sub4, sub5] = new URL(req.url ?? '/', 'http://localhost').pathname
    .split('/')
    .filter(Boolean)
  const method = req.method ?? 'GET'
  if (api !== 'api') return json(res, 404, { error: 'not found' })

  if (method === 'GET' && resource === 'health' && !id) return json(res, 200, { ok: true })
  // Answered with sign-in off too: it is how a page learns whether to offer Discord at all.
  // Handouts asks for itself (`?for=handouts`): a sign-in it starts also needs its address.
  if (method === 'GET' && resource === 'auth' && id === 'discord' && !sub) {
    const forHandouts = new URL(req.url ?? '/', 'http://localhost').searchParams.get('for') === 'handouts'
    return json(res, 200, { enabled: signInOn(deps) !== null && (!forHandouts || publicHandoutsUrl() !== null) })
  }
  if (method === 'GET' && resource === 'auth' && id === 'discord' && sub === 'start' && !sub2)
    return startDiscordSignIn(deps, req, res)
  if (method === 'GET' && resource === 'auth' && id === 'discord' && sub === 'callback' && !sub2)
    return discordCallback(deps, req, res)
  if (method === 'POST' && resource === 'auth' && id === 'discord' && sub === 'redeem' && !sub2)
    return redeemDiscordSignIn(deps, req, res)
  if (method === 'PUT' && resource === 'campaigns' && id && sub === 'discord' && !sub2)
    return putDiscordLink(deps, req, res, id)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'discord' && !sub2)
    return getDiscordLink(deps, req, res, id)
  if (method === 'PATCH' && resource === 'campaigns' && id && sub === 'discord' && !sub2)
    return patchDiscordLink(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'discord' && sub2 === 'dm-link' && !sub3)
    return mintDmLink(deps, req, res, id)
  if (method === 'GET' && resource === 'campaigns' && !id) return listCampaigns(deps, req, res)
  if (method === 'POST' && resource === 'campaigns' && !id) return createCampaign(deps, req, res)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'dm-token' && sub2 === 'refresh')
    return refreshDmToken(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'dm-token' && !sub2)
    return mintDmToken(deps, req, res, id)
  if (method === 'POST' && resource === 'seat' && id === 'refresh' && !sub) return refreshSeat(deps, req, res)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'handoff' && !sub2)
    return mintHandoff(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'story' && !sub2)
    return postStory(deps, req, res, id)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'story' && sub2 === 'handouts' && !sub3)
    return listHandouts(deps, req, res, id)
  if (method === 'POST' && resource === 'handoff' && id === 'redeem' && !sub) return redeemHandoff(deps, req, res)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'export' && !sub2)
    return exportCampaign(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'service-token')
    return mintServiceToken(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'maps')
    return uploadMap(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'assets' && sub2 === 'from-sheet' && !sub3)
    return copySheetPicture(deps, req, res, id)
  if (method === 'POST' && resource === 'campaigns' && id && sub === 'assets')
    return uploadAsset(deps, req, res, id)
  if (method === 'PUT' && resource === 'campaigns' && id && sub === 'scenes' && sub2 === 'order')
    return reorderScenes(deps, req, res, id)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'scenes' && !sub2)
    return listScenes(deps, req, res, id)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'session' && !sub2)
    return getActiveSession(deps, req, res, id)
  if (method === 'PUT' && resource === 'campaigns' && id && sub === 'cover' && !sub2) return putCover(deps, req, res, id)
  if (method === 'DELETE' && resource === 'campaigns' && id && sub === 'cover' && !sub2)
    return deleteCover(deps, req, res, id)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'cover' && !sub2) return getCover(deps, req, res, id)
  if (method === 'GET' && resource === 'maps' && id && !sub) return getMap(deps, req, res, id)
  if (method === 'GET' && resource === 'maps' && id && sub === 'images' && sub2)
    return getMapImage(deps, req, res, id, sub2)
  if (method === 'PUT' && resource === 'maps' && id && sub === 'thumbnail' && !sub2)
    return putThumbnail(deps, req, res, id)
  if (method === 'GET' && resource === 'maps' && id && sub === 'thumbnail' && !sub2)
    return getThumbnail(deps, req, res, id)
  if (method === 'PUT' && resource === 'maps' && id && sub === 'backdrop' && !sub2)
    return putBackdrop(deps, req, res, id)
  if (method === 'GET' && resource === 'maps' && id && sub === 'backdrop' && !sub2)
    return getBackdrop(deps, req, res, id)
  if (method === 'GET' && resource === 'assets' && id && !sub) return getAsset(deps, req, res, id)
  if (method === 'GET' && resource === 'resolve' && id && sub === 'cover' && !sub2) return resolveCover(deps, req, res, id)
  if (method === 'GET' && resource === 'resolve' && id && sub === 'card' && !sub2) return resolveCard(deps, req, res, id)
  if (method === 'GET' && resource === 'resolve' && id) return resolveCode(deps, req, res, id)
  if (method === 'POST' && resource === 'home' && !id) return homeStatus(deps, req, res)
  if (method === 'POST' && resource === 'waitlist' && !id) return joinWaitlist(deps, req, res)
  if (method === 'POST' && resource === 'join' && !id) return joinSession(deps, req, res)
  if (method === 'POST' && resource === 'sessions' && !id) return openSession(deps, req, res)
  if (method === 'GET' && resource === 'campaigns' && id && sub === 'records' && !sub2)
    return listRecords(deps, req, res, id)
  if (method === 'GET' && resource === 'sessions' && id && sub === 'record' && !sub2) return getRecord(deps, req, res, id)
  if (method === 'GET' && resource === 'sessions' && id && sub === 'record' && sub2 === 'maps' && sub3 && !sub4)
    return getRecordMap(deps, req, res, id, sub3)
  if (method === 'GET' && resource === 'sessions' && id && sub === 'record' && sub2 === 'maps' && sub3 && sub4 === 'images' && sub5)
    return getRecordMapImage(deps, req, res, id, sub3, sub5)
  if (method === 'PUT' && resource === 'sessions' && id && sub === 'record' && sub2 === 'edits' && sub3 && !sub4)
    return putRecordEdits(deps, req, res, id, sub3)
  if (resource === 'sessions' && id && sub === 'record' && sub2 === 'share' && sub3 && !sub4) {
    if (method === 'GET') return previewShare(deps, req, res, id, sub3)
    if (method === 'POST') return makeShare(deps, req, res, id, sub3, 'new')
    if (method === 'PUT') return makeShare(deps, req, res, id, sub3, 'again')
    if (method === 'DELETE') return stopShare(deps, req, res, id, sub3)
  }
  if (method === 'GET' && resource === 'watch' && id) return watchShare(deps, req, res, id, [sub, sub2, sub3, sub4])
  if (method === 'POST' && resource === 'sessions' && id && sub === 'view' && !sub2) return askView(deps, req, res, id)
  if (method === 'PUT' && resource === 'sessions' && id && sub === 'view' && sub2 && !sub3)
    return putView(deps, req, res, id, sub2)
  if (method === 'GET' && resource === 'sessions' && id && sub === 'view-state' && !sub2)
    return getViewState(deps, req, res, id)
  if (method === 'GET' && resource === 'sessions' && id && sub === 'closing-picture' && !sub2)
    return getClosingPicture(deps, req, res, id)
  if (method === 'POST' && resource === 'identities' && id && sub === 'ban')
    return banIdentity(deps, req, res, id)
  if (method === 'DELETE' && resource === 'identities' && id && !sub) return removeSeat(deps, req, res, id)
  if (method === 'POST' && resource === 'sessions' && id && sub === 'reset' && !sub2)
    return resetSession(deps, req, res, id)
  if (resource === 'sessions' && id && (method === 'DELETE' || (method === 'POST' && sub === 'end')))
    return closeSession(deps, req, res, id)
  if (method === 'PUT' && resource === 'scenes' && id && sub === 'publish')
    return publishScene(deps, req, res, id)
  if (method === 'PATCH' && resource === 'scenes' && id && !sub) return patchScene(deps, req, res, id)
  if (method === 'DELETE' && resource === 'scenes' && id && !sub) return deleteScene(deps, req, res, id)
  if (method === 'POST' && resource === 'scenes' && id && sub === 'reset' && !sub2) return resetScene(deps, req, res, id)
  if (method === 'GET' && resource === 'scenes' && id && sub === 'prep') return getScenePrep(deps, req, res, id)
  if (method === 'GET' && resource === 'scenes' && id && sub === 'player-children') return getPlayerChildren(deps, req, res, id)
  if (method === 'PUT' && resource === 'scenes' && id && sub === 'prep')
    return putScenePrep(deps, req, res, id)

  return json(res, 404, { error: 'not found' })
}

// ─── Routes ───────────────────────────────────────────────

/**
 * GET /api/campaigns — admin pass in, every campaign on this server out (#47 D3).
 *
 * There is no per-DM account in this auth model (D6: admin pass / invite code / session
 * token, and a DM token is minted once per campaign and never lists anything). The admin
 * pass is the one credential that already means "whoever can create a campaign here" —
 * the same gate `createCampaign` uses — so it is also the one that means "whoever may
 * come back and see what they created". A self-hosted table has exactly one such person.
 */
function listCampaigns(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): void {
  if (!requireAdmin(deps, req, res, 'campaigns')) return
  const campaigns = deps.stores.campaigns.list().map((c) => ({
    id: c.id,
    name: c.name,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
    ...(c.cover_asset_id ? { coverAssetId: c.cover_asset_id } : {}),
  }))
  json(res, 200, { campaigns })
}

/** POST /api/campaigns — admin pass in, campaign + DM session token out. */
async function createCampaign(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!requireAdmin(deps, req, res, 'campaigns')) return
  const body = await readJson(req, res)
  if (!body) return

  const campaign = deps.stores.campaigns.create(text(body.name) ?? 'Untitled campaign')
  const dm = deps.stores.identities.mint(randomUUID(), campaign.id, text(body.dmName) ?? 'DM', 'dm')
  json(res, 201, {
    campaignId: campaign.id,
    identityId: dm.id,
    token: issueToken(deps.hmacSecret, dm.id, campaign.id, 'dm'),
  })
}

/**
 * POST /api/campaigns/:id/dm-token — admin pass in, a fresh DM token for an *existing*
 * campaign out (M3: publish-to-library needs a way back into a campaign the admin pass
 * already owns, without minting a whole new one). Same mint shape as `createCampaign`,
 * unbound to any session for the same reason theirs is (see auth.ts's `TokenClaims`).
 */
function mintDmToken(
  deps: RouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  campaignId: string,
): void {
  if (!requireAdmin(deps, req, res, 'dm-token')) return
  const campaign = deps.stores.campaigns.get(campaignId)
  if (!campaign) return json(res, 404, { error: 'no such campaign' })

  // Reuse the campaign's existing DM identity when one exists (N10) — every dialog open or
  // host-existing used to mint a brand new, permanent DM credential.
  const dm =
    deps.stores.identities.findByCampaignAndRole(campaignId, 'dm') ??
    deps.stores.identities.mint(randomUUID(), campaignId, 'DM', 'dm')
  json(res, 200, {
    token: issueToken(deps.hmacSecret, dm.id, campaignId, 'dm'),
    campaignId,
    name: campaign.name,
  })
}

/**
 * POST /api/campaigns/:id/dm-token/refresh — a live DM token in, a fresh one out (decision
 * 12). Both apps call it when the token they hold has under a week left, so a DM who plays
 * at all keeps their seat without the admin pass.
 */
function refreshDmToken(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  const dm = requireSession(deps, req, res, { campaignId, role: 'dm' })
  if (!dm) return
  const token = issueToken(deps.hmacSecret, dm.id, campaignId, 'dm')
  json(res, 200, { token, campaignId, exp: verifyToken(deps.hmacSecret, token)?.exp })
}

/**
 * POST /api/seat/refresh — a token the socket would still take in, a fresh one for the
 * same seat out. The join page calls it when a player comes back, so a weekly game never
 * runs out; the table calls it when its socket will not open, and stops retrying a seat
 * refused here. Bound stays bound to the same session, an unbound DM token stays unbound.
 */
function refreshSeat(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): void {
  const seat = checkSeat(deps.hmacSecret, deps.stores, credential(req))
  if (!seat) return json(res, 401, { error: 'seat refused' })
  const { identityId, campaignId, role, sessionId } = seat.claims
  const token = issueToken(deps.hmacSecret, identityId, campaignId, role, sessionId)
  json(res, 200, { token, exp: verifyToken(deps.hmacSecret, token)?.exp })
}

/** Where players and the DM reach the table; the bot's invite links read the same setting. */
function publicTableUrl(): string | null {
  return publicUrl(process.env.PUBLIC_TABLE_URL)
}

/** Where the DM reaches Handouts, the card editor. */
function publicHandoutsUrl(): string | null {
  return publicUrl(process.env.PUBLIC_HANDOUTS_URL)
}

function publicUrl(setting: string | undefined): string | null {
  const url = setting?.trim()
  return url ? url.replace(/\/+$/, '') : null
}

/**
 * POST /api/campaigns/:id/handoff — DM token in, a single-use code and the table link that
 * carries it out (decision 13). The code rides in the fragment, which no server log sees.
 * `{to: 'handouts', card?}` answers a link to Handouts instead, opening on that card.
 */
async function mintHandoff(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  const dm = requireSession(deps, req, res, { campaignId, role: 'dm' })
  if (!dm) return
  // Table fix pass F1: the canvas names the scene it was showing, so the table can carry on
  // with it. Optional; an empty body is the older canvas.
  const body = await readJson(req, res)
  if (!body) return
  if (body.to !== undefined) {
    if (body.to !== 'handouts') return json(res, 400, { error: "a hand-over goes to the table, or to 'handouts'" })
    const handouts = publicHandoutsUrl()
    if (!handouts) return json(res, 503, { error: 'This table server has no PUBLIC_HANDOUTS_URL set, so it cannot say where Handouts is.' })
    const code = deps.handoffs.mint(campaignId, dm.id)
    const card = text(body.card)
    return json(res, 200, { code, handoutsUrl: `${handouts}/#link=${code}${card ? `&card=${encodeURIComponent(card)}` : ''}` })
  }
  const sceneId = text(body.sceneId)
  if (sceneId && deps.stores.scenes.get(sceneId)?.campaign_id !== campaignId) {
    return json(res, 400, { error: `no scene '${sceneId}' in this campaign` })
  }
  const base = publicTableUrl()
  if (!base) return json(res, 503, { error: 'This table server has no PUBLIC_TABLE_URL set, so it cannot say where the table is.' })
  const code = deps.handoffs.mint(campaignId, dm.id, undefined, sceneId ?? undefined)
  json(res, 200, { code, tableUrl: `${base}/host#handoff=${code}` })
}

/**
 * POST /api/handoff/redeem — public; `{code}` in, the campaign and a fresh DM token out. A
 * code answers once. Unknown, used and expired codes all spend a miss, like a wrong invite.
 */
async function redeemHandoff(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (overBudget(deps, req, res, deps.budgets.invite, 'handoff')) return
  const body = await readJson(req, res)
  if (!body) return
  const code = text(body.code)
  if (!code) return json(res, 400, { error: 'code is required' })

  const handoff = deps.handoffs.redeem(code)
  const dm = handoff ? deps.stores.identities.get(handoff.identityId) : undefined
  const campaign = handoff ? deps.stores.campaigns.get(handoff.campaignId) : undefined
  if (!handoff || !dm || dm.banned === 1 || dm.role !== 'dm' || !campaign) {
    miss(deps, req, deps.budgets.invite, 'handoff')
    return json(res, 404, { error: 'that link has expired; open the table from the canvas again' })
  }
  json(res, 200, {
    campaignId: campaign.id,
    campaignName: campaign.name,
    token: issueToken(deps.hmacSecret, dm.id, campaign.id, 'dm'),
    ...(handoff.sceneId ? { sceneId: handoff.sceneId } : {}),
  })
}

// ─── The story, over HTTP ─────────────────────────────────

/** What Handouts may do to the story without a seat at the table. */
const STORY_ACTIONS: ReadonlySet<unknown> = new Set(['handout-upsert', 'handout-delete', 'show', 'hide'])

const storyOf = (deps: HttpDeps, campaignId: string): StoryState => deps.modules.readState(campaignId, 'story') as StoryState

/**
 * POST /api/campaigns/:id/story {action, payload} — DM. A handout sent from Handouts, hosted or
 * not. At a live table it is a command like the dock's own: every seat hears it and the DM can
 * undo it. With no table it is written for the next one, and nothing can be shown.
 */
async function postStory(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  const dm = requireSession(deps, req, res, { campaignId, role: 'dm' })
  if (!dm) return
  const body = await readJson(req, res)
  if (!body) return
  if (!STORY_ACTIONS.has(body.action)) return json(res, 400, { error: 'no such story action' })
  const action = body.action as string

  const live = deps.stores.sessions.getActiveByCampaign(campaignId)
  if (live) {
    const refused = deps.sessionManager.runStory(live.id, campaignId, action, body.payload, dm.id)
    return refused ? json(res, 400, { error: refused.message }) : json(res, 200, { ok: true })
  }
  if (action === 'show') return json(res, 409, { error: 'the table is not hosted, so there is nobody to show it to' })

  const before = storyOf(deps, campaignId)
  const refused = deps.modules.dispatch('story', action, body.payload, {
    campaignId,
    sessionId: '',
    activeSceneId: null,
    sender: { role: 'dm', identityId: dm.id },
    players: [],
    broadcast: () => {},
  })
  if (refused) return json(res, 400, { error: refused.message })
  if (action === 'handout-upsert' || action === 'handout-delete') {
    dropOldPictures(deps, campaignId, before, storyOf(deps, campaignId), (body.payload as { id?: unknown }).id)
  }
  json(res, 200, { ok: true })
}

const picturesOf = (handout: Handout): string[] =>
  [handout.assetId, handout.back?.assetId].filter((id): id is string => id !== undefined)

/**
 * A card written over or removed while no table is live leaves its old pictures behind. They go
 * only when nothing can bring them back: the card was never shown, so no journal and no record
 * holds it, and no handout uses them now.
 */
function dropOldPictures(deps: HttpDeps, campaignId: string, before: StoryState, after: StoryState, id: unknown): void {
  const old = before.handouts.find((h) => h.id === id)
  if (!old?.card || before.journal.some((j) => j.kind === 'handout' && j.ref === old.id)) return
  const used = new Set(after.handouts.flatMap(picturesOf))
  for (const picture of new Set(picturesOf(old))) {
    // The id came in a payload: only a picture of this campaign is its DM's to remove.
    if (!used.has(picture) && deps.stores.assets.get(picture)?.campaign_id === campaignId) deps.stores.assets.delete(picture)
  }
}

/** GET /api/campaigns/:id/story/handouts — DM. What the table holds, for the marks in Handouts. */
function listHandouts(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const story = storyOf(deps, campaignId)
  json(res, 200, {
    handouts: story.handouts.map((h) => ({
      id: h.id,
      caption: h.caption,
      ...(h.card ? { card: h.card } : {}),
      ...(h.gmOnly ? { gmOnly: true } : {}),
    })),
    shownId: story.shown?.handoutId ?? null,
  })
}

// ─── Discord sign-in ──────────────────────────────────────

/** Where Discord sends the browser back; null while the server does not know its own address. */
export function discordRedirectUri(): string | null {
  const base = publicTableUrl()
  return base ? `${base}/api/auth/discord/callback` : null
}

/** Discord sign-in is on with an application configured and a table address to come back to. */
function signInOn(deps: HttpDeps): { clientId: string; api: DiscordApi; base: string } | null {
  const base = publicTableUrl()
  return deps.discord && base ? { ...deps.discord, base } : null
}

/**
 * How a campaign's table is joined: `discord` (sign in), `optional` (sign in, or a name as a
 * guest) or `none` (a name, as before sign-in existed: sign-in is off or there is no link).
 */
function joinPolicy(deps: HttpDeps, campaignId: string) {
  const link = signInOn(deps) ? deps.stores.campaignDiscord.get(campaignId) : undefined
  const mode: 'discord' | 'optional' | 'none' = !link ? 'none' : link.allow_guests === 1 ? 'optional' : 'discord'
  return { mode, link }
}

/**
 * Whether a seat may sit down at this campaign's table by name (`POST /api/join`): not while the
 * table asks for Discord. The home page asks the same question of a returning guest seat.
 */
function namesWelcome(deps: HttpDeps, campaignId: string): boolean {
  return joinPolicy(deps, campaignId).mode !== 'discord'
}

const NONCE_COOKIE = 'signin_nonce'

function nonceCookie(base: string, nonce: string, maxAgeS: number): string {
  // Secure wherever the table is served over https; the local lane is plain http.
  const secure = base.startsWith('https:') ? '; Secure' : ''
  return `${NONCE_COOKIE}=${nonce}; HttpOnly; SameSite=Lax; Path=/api/auth; Max-Age=${maxAgeS}${secure}`
}

function cookieNonce(req: IncomingMessage): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === NONCE_COOKIE) return value.join('=') || null
  }
  return null
}

function redirect(res: ServerResponse, location: string, cookie?: string): void {
  res.writeHead(302, { location, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) })
  res.end()
}

/**
 * The page a sign-in returns to: the join page for a player, the host page for a DM, or Handouts
 * for a DM who began there. Every address comes from this server's own settings.
 */
function signInPage(base: string, state: SignInState): string {
  const handouts = state.to === 'handouts' ? publicHandoutsUrl() : null
  if (handouts) return `${handouts}/`
  return state.role === 'dm' ? `${base}/host` : `${base}/join/${encodeURIComponent(state.target)}`
}

type SignInRefusal = 'not-member' | 'not-the-dm' | 'banned' | 'expired' | 'denied' | 'unavailable'

/**
 * GET /api/auth/discord/start — `?code=<invite>` for a player, `?campaign=<id>&as=dm` for the
 * DM of one campaign, `?as=dm` for the DM of every campaign their account runs. Sends the
 * browser to Discord with a signed state, and the state's nonce in a cookie. Discord skips its
 * approval screen for someone who approved before (`prompt=none`); `&switch=1` shows it again
 * (`prompt=consent`), so the person can change account there.
 *
 * `?as=dm&from=handouts` is the same sign-in begun in Handouts: it hops to the table's address
 * first, because the nonce cookie must be set where the callback lands, and carries on there as
 * `to=handouts`, which the signed state remembers so the callback goes back to Handouts.
 */
function startDiscordSignIn(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): void {
  const on = signInOn(deps)
  if (!on) return json(res, 404, { error: 'not found' })
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams
  const code = text(params.get('code'))
  const campaignParam = text(params.get('campaign'))
  const to = params.get('to')
  if (to !== null && (to !== 'handouts' || code || params.get('as') !== 'dm')) {
    return json(res, 400, { error: 'to is only for a DM sign-in begun in Handouts' })
  }
  const fromHandouts = params.get('from') === 'handouts' && params.get('as') === 'dm' && !code && !campaignParam
  if ((to || fromHandouts) && !publicHandoutsUrl()) {
    return json(res, 503, { error: 'This table server has no PUBLIC_HANDOUTS_URL set, so it cannot send you back to Handouts.' })
  }
  if (fromHandouts) {
    const again = params.get('switch') === '1' ? '&switch=1' : ''
    return redirect(res, `${on.base}/api/auth/discord/start?as=dm&to=handouts${again}`)
  }

  let target: string
  let role: SignInState['role']
  if (code) {
    // It answers whether a code is live, so it is charged like a guess at one.
    if (overBudget(deps, req, res, deps.budgets.invite, 'signin-start')) return
    const session = resolveInviteCode(deps.stores.sessions, code)
    if (!session) {
      miss(deps, req, deps.budgets.invite, 'signin-start')
      return json(res, 404, { error: 'no active session for that code' })
    }
    target = session.invite_code
    role = 'player'
    if (!deps.stores.campaignDiscord.get(session.campaign_id)) {
      return json(res, 404, { error: 'this table is not linked to a Discord server' })
    }
  } else if (campaignParam && params.get('as') === 'dm') {
    if (!deps.stores.campaigns.get(campaignParam)) return json(res, 404, { error: 'no such campaign' })
    if (!deps.stores.campaignDiscord.get(campaignParam)) {
      return json(res, 404, { error: 'this campaign is not linked to a Discord server' })
    }
    target = campaignParam
    role = 'dm'
  } else if (params.get('as') === 'dm') {
    // Which campaigns are theirs is known only once Discord says who this is.
    target = ''
    role = 'dm'
  } else {
    return json(res, 400, { error: 'start needs ?code=<invite>, ?campaign=<id>&as=dm or ?as=dm' })
  }

  const nonce = newNonce()
  const state = signState(deps.hmacSecret, {
    target,
    role,
    nonce,
    exp: Date.now() + STATE_TTL_MS,
    ...(to === 'handouts' ? { to } : {}),
  })
  // Spelled out rather than URLSearchParams, which writes the scopes' space as `+`.
  const query = [
    ['response_type', 'code'],
    ['client_id', on.clientId],
    ['scope', DISCORD_SCOPES],
    ['state', state],
    ['redirect_uri', `${on.base}/api/auth/discord/callback`],
    ['prompt', params.get('switch') === '1' ? 'consent' : 'none'],
  ]
    .map(([key, value]) => `${key}=${encodeURIComponent(value!)}`)
    .join('&')
  redirect(res, `${DISCORD_AUTHORIZE_URL}?${query}`, nonceCookie(on.base, nonce, STATE_TTL_MS / 1000))
}

/**
 * GET /api/auth/discord/callback — Discord sends the browser back here. The state, its expiry
 * and the cookie's nonce are checked first; then Discord is asked who this is and whether they
 * are in the campaign's server. A seat is found or made, and the browser goes back to the table
 * with a single-use `?signin=` code, or with `?signin_error=<reason>&who=<name>`.
 */
async function discordCallback(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const on = signInOn(deps)
  if (!on) return json(res, 404, { error: 'not found' })
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams
  // Unsigned, nothing in it can be trusted, not even which page to go back to.
  const state = readState(deps.hmacSecret, params.get('state'))
  if (!state) return json(res, 400, { error: 'expired' })

  const page = signInPage(on.base, state)
  const clear = nonceCookie(on.base, '', 0)
  const refuse = (reason: SignInRefusal, who?: string): void => {
    const query = new URLSearchParams({ signin_error: reason, ...(who ? { who } : {}) })
    redirect(res, `${page}?${query.toString()}`, clear)
  }
  if (state.exp <= Date.now() || cookieNonce(req) !== state.nonce) return refuse('expired')
  // Pressing Cancel at Discord comes back as `error=access_denied` (RFC 6749 §4.1.2.1).
  const error = params.get('error')
  if (error) return refuse(error === 'access_denied' ? 'denied' : 'unavailable')
  const code = text(params.get('code'))
  if (!code) return refuse('unavailable')
  const unreachable = (failure: unknown): void => {
    console.warn('discord: sign-in could not reach Discord:', failure instanceof Error ? failure.message : failure)
    refuse('unavailable')
  }
  if (state.role === 'dm' && !state.target) {
    const seats = await everyDmSeat(deps, on.api, code)
    if (seats.outcome === 'unreachable') return unreachable(seats.failure)
    if (seats.outcome === 'refused') return refuse(seats.reason, seats.who)
    const signIn = deps.signIns.mint({ role: 'dm', seats: seats.seats }, SIGNIN_TTL_MS)
    return redirect(res, `${page}?signin=${encodeURIComponent(signIn)}`, clear)
  }

  // The table or campaign may have gone in the ten minutes since start.
  const session = state.role === 'player' ? resolveInviteCode(deps.stores.sessions, state.target) : undefined
  const campaignId = state.role === 'player' ? session?.campaign_id : state.target
  const link = campaignId ? deps.stores.campaignDiscord.get(campaignId) : undefined
  if (!campaignId || !link || !deps.stores.campaigns.get(campaignId)) return refuse('expired')

  let user: Awaited<ReturnType<DiscordApi['user']>>
  let member: Awaited<ReturnType<DiscordApi['member']>>
  try {
    const accessToken = await on.api.exchangeCode(code)
    user = await on.api.user(accessToken)
    member = await on.api.member(accessToken, link.guild_id)
  } catch (failure) {
    return unreachable(failure)
  }
  if (!member) return refuse('not-member', user.name)
  const discord = { discordId: user.id, name: user.name, avatar: user.avatar ?? null }

  if (state.role === 'dm') {
    if (user.id !== link.dm_discord_id) return refuse('not-the-dm', user.name)
    const dm = humanDmSeat(deps, campaignId, user.id)
    if (typeof dm === 'string') return refuse(dm, user.name)
    deps.stores.identities.setDiscord(dm.id, discord)
    const signIn = deps.signIns.mint({ role: 'dm', seats: [{ campaignId, identityId: dm.id }] }, SIGNIN_TTL_MS)
    return redirect(res, `${page}?signin=${encodeURIComponent(signIn)}`, clear)
  }

  // The same seat every time: their character stays theirs, and nothing is re-attached by name.
  const name = personName((member.nick ?? user.name).slice(0, 64))
  const known = deps.stores.identities.findByDiscord(campaignId, 'player', user.id)
  if (known?.banned === 1) return refuse('banned', user.name)
  const identity = known ?? deps.stores.identities.mint(randomUUID(), campaignId, name, 'player')
  if (known) deps.stores.identities.rename(known.id, name)
  deps.stores.identities.setDiscord(identity.id, discord)
  const signIn = deps.signIns.mint(
    { campaignId, identityId: identity.id, role: 'player', sessionId: session!.id },
    SIGNIN_TTL_MS,
  )
  redirect(res, `${page}?signin=${encodeURIComponent(signIn)}`, clear)
}

/**
 * The campaign's human DM seat (the DM identity that is not the bot's), for the campaign's
 * Discord DM; refused when that seat already belongs to another Discord account.
 */
function humanDmSeat(deps: HttpDeps, campaignId: string, discordId: string): Identity | 'not-the-dm' | 'banned' {
  const dm =
    deps.stores.identities
      .listByCampaign(campaignId)
      .find((i) => i.role === 'dm' && i.service === 0) ??
    deps.stores.identities.mint(randomUUID(), campaignId, 'DM', 'dm')
  if (dm.banned === 1) return 'banned'
  if (dm.discord_id && dm.discord_id !== discordId) return 'not-the-dm'
  return dm
}

/**
 * A DM who signed in without naming a campaign: the DM seat of every campaign whose Discord DM
 * is this account, each checked as the one-campaign path checks it (a member of that campaign's
 * server, the human DM seat, not another account's). A campaign that fails is left out; none
 * left is `not-the-dm`, or `not-member` when every one of theirs is in a server they have left.
 */
async function everyDmSeat(
  deps: HttpDeps,
  api: DiscordApi,
  code: string,
): Promise<
  | { outcome: 'seats'; seats: { campaignId: string; identityId: string }[] }
  | { outcome: 'refused'; reason: SignInRefusal; who: string }
  | { outcome: 'unreachable'; failure: unknown }
> {
  let user: Awaited<ReturnType<DiscordApi['user']>>
  const memberOf = new Map<string, boolean>()
  let links: CampaignDiscordRow[]
  try {
    const accessToken = await api.exchangeCode(code)
    user = await api.user(accessToken)
    links = deps.stores.campaignDiscord.listByDm(user.id).filter((l) => deps.stores.campaigns.get(l.campaign_id))
    // One question per server, however many campaigns are played in it.
    for (const guildId of new Set(links.map((l) => l.guild_id))) {
      memberOf.set(guildId, (await api.member(accessToken, guildId)) !== null)
    }
  } catch (failure) {
    return { outcome: 'unreachable', failure }
  }
  const refused = (reason: SignInRefusal) => ({ outcome: 'refused' as const, reason, who: user.name })
  if (links.length === 0) return refused('not-the-dm')
  const inServer = links.filter((l) => memberOf.get(l.guild_id))
  if (inServer.length === 0) return refused('not-member')

  const discord = { discordId: user.id, name: user.name, avatar: user.avatar ?? null }
  const seats: { campaignId: string; identityId: string }[] = []
  for (const link of inServer) {
    const dm = humanDmSeat(deps, link.campaign_id, user.id)
    if (typeof dm === 'string') continue
    deps.stores.identities.setDiscord(dm.id, discord)
    seats.push({ campaignId: link.campaign_id, identityId: dm.id })
  }
  return seats.length > 0 ? { outcome: 'seats', seats } : refused('not-the-dm')
}

/**
 * POST /api/auth/discord/redeem — public; `{code}` in. A player gets what `POST /api/join`
 * answers plus their Discord `name` and `avatar`; a DM gets `{campaigns}`, each campaign with a
 * DM token, whether the code named one campaign or all of theirs. A code answers once; unknown,
 * used and expired codes all spend a miss.
 */
async function redeemDiscordSignIn(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!signInOn(deps)) return json(res, 404, { error: 'not found' })
  if (overBudget(deps, req, res, deps.budgets.signin, 'signin')) return
  const body = await readJson(req, res)
  if (!body) return
  const code = text(body.code)
  if (!code) return json(res, 400, { error: 'code is required' })

  const expired = (): void => {
    miss(deps, req, deps.budgets.signin, 'signin')
    json(res, 404, { error: 'expired' })
  }
  const signIn = deps.signIns.redeem(code)
  if (!signIn) return expired()
  const liveSeat = (campaignId: string, identityId: string, role: SignInState['role']) => {
    const identity = deps.stores.identities.get(identityId)
    const campaign = deps.stores.campaigns.get(campaignId)
    return identity && campaign && identity.banned === 0 && identity.role === role ? { identity, campaign } : null
  }
  if (signIn.role === 'dm') {
    // A seat that went (a campaign deleted, a seat banned) in the minute since is left out.
    const campaigns = signIn.seats.flatMap(({ campaignId, identityId }) => {
      const seat = liveSeat(campaignId, identityId, 'dm')
      if (!seat) return []
      return [{ campaignId, campaignName: seat.campaign.name, token: issueToken(deps.hmacSecret, identityId, campaignId, 'dm') }]
    })
    if (campaigns.length === 0) return expired()
    return json(res, 200, { campaigns })
  }
  const seat = liveSeat(signIn.campaignId, signIn.identityId, 'player')
  const session = deps.stores.sessions.get(signIn.sessionId)
  if (!seat || session?.active !== 1) return expired()
  const { identity, campaign } = seat
  json(res, 200, {
    identityId: identity.id,
    campaignId: campaign.id,
    sessionId: session!.id,
    token: issueToken(deps.hmacSecret, identity.id, campaign.id, 'player', session!.id),
    name: identity.discord_name ?? identity.name,
    ...(identity.discord_avatar ? { avatar: identity.discord_avatar } : {}),
  })
}

/** A full https address, or null: the only picture a seat may carry. */
function httpsAddress(value: string): string | null {
  try {
    return new URL(value).protocol === 'https:' ? value : null
  } catch {
    return null
  }
}

/**
 * POST /api/campaigns/:id/discord/dm-link — the bot's DM service token in, `{discordId}` of the
 * member who asked, with their `name` in that server and `avatar` (an https address) when known;
 * for the campaign's Discord DM, a table address that signs them in (10 minutes). The name and
 * picture go on the DM seat, which is refused when it belongs to another Discord account.
 */
async function mintDmLink(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  const on = signInOn(deps)
  if (!on) return json(res, 404, { error: 'not found' })
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const body = await readJson(req, res)
  if (!body) return
  const discordId = text(body.discordId)
  if (!discordId) return json(res, 400, { error: 'discordId is required' })
  const name = text(body.name)
  const avatar = body.avatar === undefined ? null : httpsAddress(text(body.avatar) ?? '')
  if (body.avatar !== undefined && !avatar) return json(res, 400, { error: 'avatar must be an https address' })
  const link = deps.stores.campaignDiscord.get(campaignId)
  if (!link) return json(res, 404, { error: 'not-linked' })
  if (discordId !== link.dm_discord_id) return json(res, 403, { error: 'not-the-dm' })
  const dm = humanDmSeat(deps, campaignId, discordId)
  if (typeof dm === 'string') return json(res, 403, { error: dm })
  // humanDmSeat has refused a seat that carries another account, so this one is empty or theirs.
  // A picture not resent is kept; a seat with no name to give it gets no Discord fields.
  if (name) {
    const keep = dm.discord_id === discordId ? dm.discord_avatar : null
    deps.stores.identities.setDiscord(dm.id, { discordId, name, avatar: avatar ?? keep })
  }
  const code = deps.signIns.mint({ role: 'dm', seats: [{ campaignId, identityId: dm.id }] }, DM_LINK_TTL_MS)
  json(res, 200, { url: `${on.base}/host?signin=${encodeURIComponent(code)}` })
}

const linkView = (row: { guild_name: string; dm_discord_id: string; allow_guests: number }) => ({
  guildName: row.guild_name,
  dmDiscordId: row.dm_discord_id,
  allowGuests: row.allow_guests === 1,
})

/** PUT /api/campaigns/:id/discord — DM token; `{guildId, guildName, dmDiscordId}` links the campaign, guests as they were. */
async function putDiscordLink(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const body = await readJson(req, res)
  if (!body) return
  const guildId = text(body.guildId)
  const guildName = text(body.guildName)
  const dmDiscordId = text(body.dmDiscordId)
  if (!guildId || !guildName || !dmDiscordId) {
    return json(res, 400, { error: 'guildId, guildName and dmDiscordId are required' })
  }
  deps.stores.campaignDiscord.put(campaignId, { guildId, guildName, dmDiscordId })
  json(res, 200, linkView(deps.stores.campaignDiscord.get(campaignId)!))
}

/** GET /api/campaigns/:id/discord — DM token; the link, or 404 when there is none. */
function getDiscordLink(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const row = deps.stores.campaignDiscord.get(campaignId)
  if (!row) return json(res, 404, { error: 'not-linked' })
  json(res, 200, linkView(row))
}

/** PATCH /api/campaigns/:id/discord — DM token; `{allowGuests}` lets players join by name alone, or stops it. */
async function patchDiscordLink(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const body = await readJson(req, res)
  if (!body) return
  if (typeof body.allowGuests !== 'boolean') return json(res, 400, { error: 'allowGuests must be a boolean' })
  if (!deps.stores.campaignDiscord.setAllowGuests(campaignId, body.allowGuests)) {
    return json(res, 404, { error: 'not-linked' })
  }
  json(res, 200, linkView(deps.stores.campaignDiscord.get(campaignId)!))
}

/**
 * GET /api/campaigns/:id/export — DM token in, the whole campaign out as one zip (decision
 * 14): every scene's .ggvtt, every module's state, every asset and a manifest. Streamed, so
 * a campaign of large maps is never held in memory twice. Import is a later version.
 */
function exportCampaign(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const campaign = deps.stores.campaigns.get(campaignId)
  if (!campaign) return json(res, 404, { error: 'no such campaign' })
  res.writeHead(200, {
    'content-type': 'application/zip',
    'content-disposition': `attachment; filename="${slug(campaign.name, 'campaign')}-export.zip"`,
    'cache-control': 'no-store',
  })
  writeCampaignExport(deps.stores, campaign, PROTOCOL_VERSION, {
    write: (chunk) => res.write(chunk),
    end: () => res.end(),
    fail: (error) => {
      console.error('export failed:', error)
      res.destroy(error)
    },
  })
}

/**
 * POST /api/campaigns/:id/service-token — admin pass in, a long-lived token for the Discord
 * bot out (bot plan §4). Same gate and shape as `mintDmToken`, unbound to any session for
 * the same reason: the bot watches whatever table this campaign is running.
 *
 * `{role}` picks the seat. The player one exists so anything the bot repeats into a public
 * channel comes out of the same redaction choke point a player's own client reads from —
 * the bot never filters map data itself.
 */
async function mintServiceToken(
  deps: RouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  campaignId: string,
): Promise<void> {
  if (!requireAdmin(deps, req, res, 'service-token')) return
  const campaign = deps.stores.campaigns.get(campaignId)
  if (!campaign) return json(res, 404, { error: 'no such campaign' })

  const body = await readJson(req, res)
  if (!body) return
  const role = text(body.role) ?? 'dm'
  if (role !== 'dm' && role !== 'player') return json(res, 400, { error: "role must be 'dm' or 'player'" })
  const bot = serviceIdentity(deps, campaignId, role)
  json(res, 200, {
    token: issueToken(deps.hmacSecret, bot.id, campaignId, role, undefined, DM_TOKEN_TTL_MS),
    campaignId,
    role,
    name: SERVICE_IDENTITY_NAME,
  })
}

/**
 * The bot's own identity in a campaign for one role, minted on first use. Found by its service
 * mark, never by name: a person may be called "Goblin Bot" too, and `findByCampaignAndRole` would
 * hand back the human DM's identity (or an arbitrary player's). The bot's activity belongs to the bot.
 */
function serviceIdentity(deps: HttpDeps, campaignId: string, role: Identity['role']): Identity {
  return (
    deps.stores.identities.findService(campaignId, role) ??
    deps.stores.identities.mint(randomUUID(), campaignId, SERVICE_IDENTITY_NAME, role, true)
  )
}

/** A person's seat name: the bot's own name gets " (player)" after it, so the roster never shows two bots. */
function personName(name: string): string {
  return name.trim().toLowerCase() === SERVICE_IDENTITY_NAME.toLowerCase() ? `${name} (player)` : name
}

/**
 * POST /api/campaigns/:id/maps — the raw `.mapbuilder` JSON, ≤ 20MB (D7).
 *
 * #47 — upload doubles as first publish: it mints the map row *and* the scene that
 * renders it, with the scene's id set to the map's own. That keeps the wizard's "upload
 * a file, get something you can open the table on" flow exactly as it was; re-publishing
 * an *existing* scene from a new file is a different, explicit call (`publishScene`)
 * because that is the one that has to preserve a scene's id rather than mint one.
 */
async function uploadMap(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  campaignId: string,
): Promise<void> {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return

  const body = await readBody(req, MAX_MAP_BYTES)
  if (!body.ok) return failBody(req, res, body)

  // The editor saves gzipped; testdata fixtures are plain JSON. Both are `.mapbuilder`, and
  // the stored form is the JSON either way — everything downstream reads `maps.data` with a
  // bare `JSON.parse`, and the DM's map GET hands the row straight back.
  //
  // Unpacked against the unpacked cap: a map with imported art gzips to well under the wire
  // limit and still expands past it (see MAX_MAP_JSON_BYTES).
  const text = unwrapMapFile(body.bytes, MAX_MAP_JSON_BYTES)
  if (text === null) return json(res, 400, { error: 'could not read that .ggvtt file' })

  const map = parseMapFile(text)
  if (!map.ok) return json(res, 400, { error: map.error })

  // M3 — trigger prep the DM authored in the editor rides inside the same file; extracted
  // once here so the scene library, not the map document, is what the trigger runtime and
  // the prep endpoints below ever have to read.
  const prep = map.data.prep
  // Stored verbatim: the bytes the editor wrote are the bytes the renderer gets back — less
  // any room lineage, which a brand-new scene has no fog to carry for (`takeLineage`), and
  // unless the file was an older version `parseMapFile` migrated.
  const stored = takeLineage(map.data) || map.migrated ? JSON.stringify(map.data) : text
  const row = deps.stores.maps.insert(randomUUID(), campaignId, map.name, stored)
  const scene = deps.stores.scenes.create(row.id, campaignId, row.id, map.name, storablePrep(prep))
  deps.stores.campaigns.touch(campaignId)
  deps.mirror?.writeScene(scene.id)
  deps.sessionManager.refreshScenes(campaignId)
  json(res, 201, {
    mapId: row.id,
    sceneId: scene.id,
    name: row.name,
    sizeBytes: row.size_bytes,
  })
}

/** GET /api/campaigns/:id/scenes — the DM's own full library, in drag order (#47). */
function listScenes(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const pictured = deps.stores.thumbnails.mapIdsInCampaign(campaignId)
  const scenes = deps.stores.scenes.listByCampaign(campaignId).map((scene) => ({
    id: scene.id,
    name: scene.name,
    sortIndex: scene.sort_index,
    visibleToPlayers: scene.visible_to_players === 1,
    mapId: scene.map_id,
    updatedAt: scene.updated_at,
    // GET /api/maps/:mapId/thumbnail answers a picture.
    thumbnail: pictured.has(scene.map_id),
  }))
  json(res, 200, { scenes })
}

/**
 * GET /api/campaigns/:id/session — DM only. The invite code for whatever table is already
 * open (M3 review finding 3): a DM seat that resumed, or was minted fresh via `dm-token`,
 * never saw `openSession`'s own response — this is the only other place that code is handed
 * out, so the client can ask for it again instead of showing no invite row at all.
 */
function getActiveSession(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const session = deps.stores.sessions.getActiveByCampaign(campaignId)
  if (!session) return json(res, 404, { error: 'no active session for this campaign' })
  json(res, 200, { sessionId: session.id, inviteCode: session.invite_code })
}

/** PUT /api/campaigns/:id/scenes/order — `{order: [sceneId, ...]}`, every scene once (#47 D4). */
async function reorderScenes(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  campaignId: string,
): Promise<void> {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const body = await readJson(req, res)
  if (!body) return

  const order = Array.isArray(body.order) ? body.order : null
  if (!order || !order.every((id): id is string => typeof id === 'string')) {
    return json(res, 400, { error: 'order must be an array of scene ids' })
  }
  const owned = deps.stores.scenes.listByCampaign(campaignId).map((s) => s.id)
  // Every scene named once, nothing left out and nothing foreign — a partial list would
  // leave the missing scenes with whatever sort_index they last had, silently interleaved.
  if (order.length !== owned.length || new Set(order).size !== owned.length) {
    return json(res, 400, { error: 'order must name every scene in this campaign exactly once' })
  }
  const known = new Set(owned)
  if (!order.every((id) => known.has(id))) {
    return json(res, 400, { error: 'order names a scene from another campaign' })
  }

  deps.stores.scenes.reorder(order)
  deps.sessionManager.refreshScenes(campaignId)
  json(res, 200, { order })
}

/**
 * PATCH /api/scenes/:id — rename and/or the D5 visibility flag, DM only.
 *
 * Authentication first, existence second (as `closeSession`/`banIdentity` do): a scene
 * that belongs to someone else's campaign answers exactly like one that does not exist,
 * so probing scene ids cannot tell the two apart.
 */
async function patchScene(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sceneId: string,
): Promise<void> {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })

  const body = await readJson(req, res)
  if (!body) return
  if (body.name === undefined && body.visibleToPlayers === undefined) {
    return json(res, 400, { error: 'patch needs a name and/or visibleToPlayers' })
  }

  const name = text(body.name)
  if (body.name !== undefined) {
    if (!name) return json(res, 400, { error: 'name cannot be blank' })
    deps.stores.scenes.rename(sceneId, name)
  }
  if (body.visibleToPlayers !== undefined) {
    if (typeof body.visibleToPlayers !== 'boolean') {
      return json(res, 400, { error: 'visibleToPlayers must be a boolean' })
    }
    deps.stores.scenes.setVisibleToPlayers(sceneId, body.visibleToPlayers)
  }
  const updated = deps.stores.scenes.get(sceneId)!
  // A rename moves the scene's file to its new name.
  if (updated.name !== scene.name) deps.mirror?.writeScene(sceneId)
  deps.sessionManager.refreshScenes(scene.campaign_id)
  json(res, 200, {
    id: updated.id,
    name: updated.name,
    visibleToPlayers: updated.visible_to_players === 1,
  })
}

/**
 * PUT /api/scenes/:id/publish — re-publish (#47 D1). A fresh `.mapbuilder` upload, same
 * shape as `uploadMap`, but repoints an *existing* scene's `map_id` instead of minting a
 * new scene — which is the whole fix: fog, tokens and doors are keyed on the scene's id,
 * never its map, so nothing tied to this scene moves when its map does.
 */
async function publishScene(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sceneId: string,
): Promise<void> {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })

  const body = await readBody(req, MAX_MAP_BYTES)
  if (!body.ok) return failBody(req, res, body)

  const raw = unwrapMapFile(body.bytes, MAX_MAP_JSON_BYTES)
  if (raw === null) return json(res, 400, { error: 'could not read that .ggvtt file' })
  const map = parseMapFile(raw)
  if (!map.ok) return json(res, 400, { error: map.error })

  // §10 — room lineage is an instruction to this route, not map data: stripped before storing.
  const lineage = takeLineage(map.data)
  // S2 — a door whose authored state changed starts again from the new map: its stored live state
  // (open, locked, found) is dropped. Read against the old map for the same reason as above.
  pruneSceneDoors(deps, scene.campaign_id, sceneId, reauthoredDoors(deps.vision.doorsOf(scene.campaign_id, sceneId), authoredDoorsOf(map.data)))
  const row = deps.stores.maps.insert(
    randomUUID(),
    scene.campaign_id,
    map.name,
    lineage || map.migrated ? JSON.stringify(map.data) : raw,
  )
  deps.stores.scenes.republish(sceneId, row.id)
  // The row the scene used to render is nobody's now: one map row per scene, always.
  deps.stores.maps.delete(scene.map_id)
  // M3 — `prep` absent means the author never opened prep in this save, so whatever is
  // already stored survives untouched; an explicit prep (including an emptied-out one)
  // overwrites it. Canvas's own serialization is what makes "absent" and "empty" distinct.
  if (map.data.prep !== undefined) {
    // null/falsy stores SQL NULL rather than the string 'null' (N4); {version:1,triggers:[]}
    // is truthy, so an explicit clear still stores the empty block.
    deps.stores.scenes.setPrep(sceneId, storablePrep(map.data.prep))
  }
  // The cached geometry `sceneMapOf`/`vision` hold for this id was read off the map row
  // this scene *used* to point at — without this a republish would answer fog, doors and
  // the player's own map GET with the scene's old geometry until something else evicted it.
  deps.vision.invalidateScene(sceneId)
  deps.stores.campaigns.touch(scene.campaign_id)
  deps.mirror?.writeScene(sceneId)
  // The re-published map is live state for anyone at the table — `changedSceneId` is what
  // tells a session playing this scene to drop its map and refetch (see refreshScenes).
  deps.sessionManager.refreshScenes(scene.campaign_id, sceneId)
  // The map refetch above never reaches the DM's Prep panel, so prep stored from this file
  // is announced the way a prep-only PUT is.
  if (map.data.prep !== undefined) deps.sessionManager.prepChanged(scene.campaign_id, sceneId)
  json(res, 200, { sceneId, mapId: row.id, name: row.name, sizeBytes: row.size_bytes })
}

/**
 * Prep as the scene library stores it: normalised to v3 with only the declared keys (N3), so
 * every reader past this point sees one shape. A blob that is not prep at all is stored as
 * the file had it, which is what this route always did — the resolver reads it as no prep.
 */
function storablePrep(prep: unknown): string | null {
  if (!prep) return null
  if (!isScenePrep(prep)) return JSON.stringify(prep)
  const { triggers, notes, rooms } = normalizePrep(prep)
  const stored: ScenePrep = { version: 3, triggers, notes, rooms }
  return JSON.stringify(stored)
}

/** Every door a map file authors, across its dungeon layers. */
function authoredDoorsOf(data: SerializedMapData): DoorChild[] {
  return data.layers.flatMap((layer) =>
    layer.type === 'dungeon' ? (layer.children ?? []).filter((c): c is DoorChild => c.childType === 'door') : [],
  )
}

/** Drops the stored live state of `doorIds` in one scene, so the authored state seeds them again. */
function pruneSceneDoors(deps: HttpDeps, campaignId: string, sceneId: string, doorIds: readonly string[]): void {
  if (doorIds.length === 0) return
  const doors = deps.stores.moduleState.get(campaignId, 'doors') as DoorsState | undefined
  const live = doors?.byScene[sceneId]
  if (!doors || !live || !doorIds.some((id) => id in live)) return
  const kept = Object.fromEntries(Object.entries(live).filter(([id]) => !doorIds.includes(id)))
  const next = { ...doors, byScene: { ...doors.byScene, [sceneId]: kept } }
  deps.stores.moduleState.put(campaignId, 'doors', next)
  deps.modules.wroteOutside({ campaignId, sessionId: null }, 'doors', 'republish', doors, next)
}

/** DELETE /api/scenes/:id — DM only. */
function deleteScene(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sceneId: string): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })

  deps.stores.scenes.delete(sceneId)
  // Everything that was only this scene's goes with it: its map row, its file on disk and
  // its slice of every module's state. Campaign assets stay; another scene may use them.
  deps.stores.maps.delete(scene.map_id)
  deps.mirror?.removeScene(scene.campaign_id, sceneId)
  deps.modules.forgetScene(scene.campaign_id, sceneId)
  // A session that had this scene active does not keep pointing at a scene that no longer
  // exists — `scenesModule`/`sceneMapOf` would both refuse it anyway, but a live table is
  // better told than left silently stuck.
  deps.stores.sessions.clearActiveScene(sceneId)
  deps.vision.invalidateScene(sceneId)
  deps.sessionManager.refreshScenes(scene.campaign_id)
  json(res, 200, { sceneId, deleted: true })
}

/**
 * POST /api/scenes/:id/reset — DM only. Table reset: the scene back to its map as published
 * (explored fog, door, light and room changes, fired triggers, every token, shared pins, the
 * Journal, a fight on it), the party start area, placed sounds, DM pins and fog settings kept,
 * and the table back in the lobby. The map stays loaded, so nothing is unmirrored or
 * invalidated: the fog cache keys on module state's revision and recomputes on its own.
 */
function resetScene(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sceneId: string): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })
  const live = deps.stores.sessions.getActiveByCampaign(scene.campaign_id)
  if (!live) return json(res, 409, { error: 'no live table' })

  deps.sessionManager.resetScene(live.id, scene.campaign_id, sceneId, identity.id)
  json(res, 200, { sceneId })
}

/**
 * GET /api/scenes/:id/prep — DM only, campaign-scoped (M3). `prep` is the raw authored
 * document, untouched (M3 clients still read it that way); `resolved` (M4/F3) is what the
 * same trigger runtime actually makes of it — one entry per authored trigger, `inert` set
 * when a reference it named (a zone, a light) no longer resolves.
 */
function getScenePrep(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sceneId: string): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })

  const resolvedPrep = deps.triggerDeps.prepOf(identity.campaign_id, sceneId)
  const resolved = (resolvedPrep?.triggers ?? []).map((t) =>
    t.inert ? { id: t.def.id, inert: t.inert } : { id: t.def.id },
  )
  const resolvedNotes = (resolvedPrep?.notes ?? []).map((n) =>
    n.inert ? { id: n.note.id, inert: n.inert } : { id: n.note.id },
  )
  // v3 room keys, by room id: the room's label as the table names it, or why it is inert.
  const resolvedRooms = (resolvedPrep ? roomKeysOf(resolvedPrep) : []).map((r) => ({
    roomId: r.key.roomId,
    ...(r.label ? { label: r.label } : {}),
    ...(r.inert ? { inert: r.inert } : {}),
    ...(r.encounterInert ? { encounterInert: r.encounterInert } : {}),
  }))
  json(res, 200, {
    // Normalized on the way out — stored blobs may still be v1/v2, clients only see v3.
    prep: scene.prep ? normalizePrep(JSON.parse(scene.prep) as StoredScenePrep) : null,
    resolved,
    resolvedNotes,
    resolvedRooms,
  })
}

/**
 * GET /api/scenes/:id/player-children — DM only, campaign-scoped. The ids of the map children a
 * player's copy holds right now, so "As players see it" leaves the rest undrawn by the server's
 * own cut and not by a second copy of it. Null when the scene has no map.
 */
function getPlayerChildren(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sceneId: string): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })
  const ids = deps.vision.playerChildrenOf(sceneId)
  json(res, 200, { ids: ids && [...ids] })
}

/**
 * PUT /api/scenes/:id/prep — DM authors prep directly, without a whole map re-publish.
 * Quiet about the map: no `refreshScenes`, no `vision.invalidateScene` — a prep edit
 * changes nothing about the map or fog a live table is looking at, only what a future
 * trigger check will read (M4 re-reads prep itself rather than being told to reload). The
 * one thing a live table hears is `prepChanged`, so the DM's Prep panel refetches.
 */
async function putScenePrep(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sceneId: string,
): Promise<void> {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const scene = deps.stores.scenes.get(sceneId)
  if (!scene || scene.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such scene' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })

  const body = await readJson(req, res)
  if (!body) return
  if (!isScenePrep(body)) {
    return json(res, 400, {
      error: 'prep must be {version: 3, triggers: [...], notes: [...], rooms: [...]} (or v2 without rooms)',
    })
  }

  // Only the declared shape is persisted — an extra top-level key or a malformed trigger
  // riding along in the body would otherwise be stored verbatim (N3); per-trigger validation
  // is M4's runtime concern, not this endpoint's. v1/v2 bodies (older clients) upgrade here —
  // nothing writes them anymore.
  const prep = normalizePrep(body)
  const stored: ScenePrep = { version: 3, triggers: prep.triggers, notes: prep.notes, rooms: prep.rooms }
  deps.stores.scenes.setPrep(sceneId, JSON.stringify(stored))
  deps.sessionManager.prepChanged(scene.campaign_id, sceneId)
  json(res, 200, { prep: stored })
}

/** Just enough shape-checking that a bad body 400s instead of corrupting the stored JSON. */
function isScenePrep(value: unknown): value is StoredScenePrep {
  if (typeof value !== 'object' || value === null) return false
  const { version, triggers, notes, rooms } = value as Record<string, unknown>
  if (!Array.isArray(triggers)) return false
  if (version === 1) return true
  if (version === 2) return Array.isArray(notes)
  return version === 3 && Array.isArray(notes) && Array.isArray(rooms) && rooms.every(isRoomKeyShape)
}

/** A room key's identity and its text fields — enough that the resolver and the table can
 *  read every key without guarding each field. */
function isRoomKeyShape(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false
  const k = value as Record<string, unknown>
  return (
    typeof k.roomId === 'string' &&
    typeof k.readAloud === 'string' &&
    typeof k.notes === 'string' &&
    typeof k.treasure === 'string' &&
    Array.isArray(k.traps) &&
    Array.isArray(k.checks)
  )
}

/** POST /api/campaigns/:id/assets — DM, ≤ 2MB, raw image bytes (D11). */
async function uploadAsset(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  campaignId: string,
): Promise<void> {
  // Decision 16: a player uploads their own PC's art, so any seat at the campaign may.
  if (!requireSession(deps, req, res, { campaignId })) return

  const body = await readBody(req, MAX_ASSET_BYTES)
  if (!body.ok) return failBody(req, res, body)

  // The bytes decide the type, not the Content-Type header the uploader claimed: the mime
  // we store here is the one we hand back on GET, and a browser will honour it.
  const mime = sniffImage(body.bytes)
  if (!mime) return json(res, 400, { error: 'expected a png, jpeg or webp image' })

  const asset = deps.stores.assets.insert(randomUUID(), campaignId, mime, body.bytes)
  json(res, 201, { id: asset.id })
}

/**
 * POST /api/campaigns/:id/assets/from-sheet {url} — any seat of the campaign. The server copies
 * a D&D Beyond portrait once, so the map can draw it, and stores it like an uploaded asset. The
 * route makes the server fetch, so every call spends from the seat's budget, whatever it comes
 * to; counted per seat, so one seat that spends its budget holds up no other seat behind the
 * same address. See `sheetPicture.ts`.
 */
async function copySheetPicture(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  const identity = requireSession(deps, req, res, { campaignId })
  if (!identity) return
  if (overBudget(deps, req, res, deps.budgets.sheet, 'from-sheet', identity.id)) return
  deps.budgets.sheet.spend(identity.id)
  const body = await readJson(req, res)
  if (!body) return
  const picture = await fetchSheetPicture(body.url, deps.sheetFetch ?? fetch, deps.sheetLookup ?? lookupHost, MAX_ASSET_BYTES)
  if (!picture.ok) return json(res, picture.status, { error: picture.error })
  const mime = sniffImage(picture.bytes)
  if (!mime) return json(res, 400, { error: 'expected a png, jpeg or webp image' })
  const asset = deps.stores.assets.insert(randomUUID(), campaignId, mime, picture.bytes)
  json(res, 201, { id: asset.id })
}

/**
 * GET /api/assets/:id — any valid token for the campaign that owns it, or the key of a shared
 * night (`watch.<key>` where the token goes) for a picture that night shows.
 */
function getAsset(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, assetId: string): void {
  const pass = credential(req)
  if (pass?.startsWith(WATCH_PASS)) {
    const cut = openShare(deps, req, res, pass.slice(WATCH_PASS.length))
    if (!cut) return
    const shown = cut.assets.includes(assetId) ? deps.stores.assets.get(assetId) : undefined
    return shown ? sendAsset(res, shown) : json(res, 404, { error: 'no such asset' })
  }
  const identity = requireSession(deps, req, res)
  if (!identity) return

  const asset = deps.stores.assets.get(assetId)
  if (!asset || asset.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such asset' })
  }
  sendAsset(res, asset)
}

function sendAsset(res: ServerResponse, asset: AssetRow): void {
  res.writeHead(200, {
    'content-type': asset.mime,
    'content-length': asset.size,
    // Ids are random and a stored asset is never rewritten, so the URL is the version.
    'cache-control': 'public, max-age=31536000, immutable',
  })
  res.end(asset.bytes)
}

/**
 * PUT /api/campaigns/:id/cover — DM, ≤ 2MB, raw image bytes. The cover is a row in `assets` like
 * any other picture; the campaign is pointed at the new one and the one it replaces is removed.
 */
async function putCover(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): Promise<void> {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  if (!deps.stores.campaigns.get(campaignId)) return json(res, 404, { error: 'no such campaign' })

  const body = await readBody(req, MAX_ASSET_BYTES)
  if (!body.ok) return failBody(req, res, body)
  const mime = sniffImage(body.bytes)
  if (!mime) return json(res, 400, { error: 'expected a png, jpeg or webp image' })

  // Read again now the body is in: another PUT may have swapped the cover while this one uploaded.
  const previous = deps.stores.campaigns.get(campaignId)?.cover_asset_id ?? null
  const asset = deps.stores.assets.insert(randomUUID(), campaignId, mime, body.bytes)
  deps.stores.campaigns.setCover(campaignId, asset.id)
  deps.stores.campaigns.touch(campaignId)
  if (previous) deps.stores.assets.delete(previous)
  // An open table's seats are sent a fresh snapshot, which carries the new cover.
  deps.sessionManager.refreshScenes(campaignId)
  json(res, 200, { coverAssetId: asset.id })
}

/** DELETE /api/campaigns/:id/cover — DM. Clears the cover and removes its picture; none set is fine too. */
function deleteCover(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  const campaign = deps.stores.campaigns.get(campaignId)
  if (campaign?.cover_asset_id) {
    deps.stores.campaigns.setCover(campaignId, null)
    deps.stores.campaigns.touch(campaignId)
    deps.stores.assets.delete(campaign.cover_asset_id)
    deps.sessionManager.refreshScenes(campaignId)
  }
  res.writeHead(204).end()
}

/** GET /api/campaigns/:id/cover — any valid token for the campaign. */
function getCover(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId })) return
  sendCover(deps, res, campaignId)
}

/** The campaign's cover bytes, or 404 when it has none. */
function sendCover(deps: HttpDeps, res: ServerResponse, campaignId: string): void {
  const coverId = deps.stores.campaigns.get(campaignId)?.cover_asset_id
  const asset = coverId ? deps.stores.assets.get(coverId) : undefined
  if (!asset) return json(res, 404, { error: 'no cover' })
  res.writeHead(200, {
    'content-type': asset.mime,
    'content-length': asset.size,
    // A PUT replaces it under the same URL, so revalidate.
    'cache-control': 'private, no-cache',
  })
  res.end(asset.bytes)
}

/**
 * The DM of the campaign a map row belongs to, or null once it has answered. `:id` on the
 * thumbnail routes is a map row id (what the upload and the publish answer), not a scene id:
 * a republish is a new row, so its picture is a new URL. Another campaign's row answers like
 * a missing one.
 */
function thumbnailDm(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, mapId: string): boolean {
  const identity = requireSession(deps, req, res)
  if (!identity) return false
  if (deps.stores.thumbnails.campaignOf(mapId) !== identity.campaign_id) {
    json(res, 404, { error: 'no such map' })
    return false
  }
  if (identity.role !== 'dm') {
    json(res, 403, { error: 'dm only' })
    return false
  }
  return true
}

/** PUT /api/maps/:mapId/thumbnail — DM, raw png/jpeg/webp bytes, ≤ 300KB. Replaces any. */
async function putThumbnail(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, mapId: string): Promise<void> {
  if (!thumbnailDm(deps, req, res, mapId)) return
  const body = await readBody(req, MAX_THUMBNAIL_BYTES)
  if (!body.ok) return failBody(req, res, body)
  const mime = sniffImage(body.bytes)
  if (!mime) return json(res, 400, { error: 'expected a png, jpeg or webp image' })
  deps.stores.thumbnails.put(mapId, mime, body.bytes)
  res.writeHead(204).end()
}

/** GET /api/maps/:mapId/thumbnail — the campaign's DM only. */
function getThumbnail(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, mapId: string): void {
  if (!thumbnailDm(deps, req, res, mapId)) return
  const thumb = deps.stores.thumbnails.get(mapId)
  if (!thumb) return json(res, 404, { error: 'no thumbnail' })
  res.writeHead(200, {
    'content-type': thumb.mime,
    'content-length': thumb.bytes.length,
    // Private: it is the DM's. A PUT can replace it under the same URL, so revalidate.
    'cache-control': 'private, no-cache',
  })
  res.end(thumb.bytes)
}

/** PUT /api/maps/:mapId/backdrop — DM, raw png/jpeg/webp bytes, ≤ 20KB. Replaces any. */
async function putBackdrop(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, mapId: string): Promise<void> {
  if (!thumbnailDm(deps, req, res, mapId)) return
  const body = await readBody(req, MAX_BACKDROP_BYTES)
  if (!body.ok) return failBody(req, res, body)
  const mime = sniffImage(body.bytes)
  if (!mime) return json(res, 400, { error: 'expected a png, jpeg or webp image' })
  deps.stores.thumbnails.putBackdrop(mapId, mime, body.bytes)
  res.writeHead(204).end()
}

/**
 * GET /api/maps/:mapId/backdrop — the map's campaign. Unlike the thumbnail it is safe for a
 * player: the DM's browser shrank it to 64px and greyed it before sending it. A player gets it
 * only while the table shows that scene (`lobbyShown`); the DM always.
 */
function getBackdrop(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, mapId: string): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const seen =
    deps.stores.thumbnails.campaignOf(mapId) === identity.campaign_id &&
    (identity.role === 'dm' || lobbyShown(deps, identity.campaign_id) === mapId)
  const backdrop = seen ? deps.stores.thumbnails.backdrop(mapId) : undefined
  if (!backdrop) return json(res, 404, { error: 'no backdrop' })
  res.writeHead(200, {
    'content-type': backdrop.mime,
    'content-length': backdrop.bytes.length,
    // A PUT can replace it under the same URL, so revalidate.
    'cache-control': 'private, no-cache',
  })
  res.end(backdrop.bytes)
}

/**
 * The map whose scene a player's table shows: the live scene once the table has started, and
 * before that only while the DM shows the scene in the lobby (the same rule as `resolveCode`).
 */
function lobbyShown(deps: HttpDeps, campaignId: string): string | undefined {
  const session = deps.stores.sessions.getActiveByCampaign(campaignId)
  if (!session || (session.started !== 1 && session.lobby_shows_scene !== 1)) return undefined
  const sceneId = session.active_scene_id ?? deps.stores.scenes.listByCampaign(campaignId)[0]?.id
  return sceneId ? deps.stores.scenes.get(sceneId)?.map_id : undefined
}

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** The mime the first few bytes actually are, or null for anything else (D11). */
function sniffImage(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).equals(PNG_MAGIC)) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  // RIFF....WEBP — the four bytes between are the file size, which proves nothing.
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') {
    return 'image/webp'
  }
  return null
}

/**
 * GET /api/maps/:id — any valid token for the campaign that owns it. `:id` is a scene id
 * (#47): the client only ever holds one from `activeSceneId`/`scenes`, and resolving
 * through the scene rather than a bare map row is what makes a re-published scene answer
 * with its *current* map — a raw map id would keep serving whatever the scene pointed at
 * when this route was still named for what it fetched.
 */
function getMap(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sceneId: string): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return

  const scene = deps.stores.scenes.get(sceneId)
  const map = scene ? deps.stores.maps.get(scene.map_id) : undefined
  // Another campaign's scene is not "forbidden", it is none of this token's business.
  if (!map || map.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such map' })
  }
  // `?images=external`: the document goes out without its embedded images — their keys
  // ride in `imageKeys` and the bytes come from `getMapImage`, binary. Megabytes of
  // base64 stop transiting (and being JSON.parsed) with every map fetch.
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams
  const external = params.get('images') === 'external'
  // `?rooms=derived` (DM only — a player's copy is always derived): the document as the
  // referee reads it, rooms migrated and every face derived (`sceneMap.ts`), instead of the
  // file as uploaded. The table asks for it so its fog draws the faces the server fogs by;
  // the editor never does, since a derived face reads back as a hand-traced one.
  const derived = params.get('rooms') === 'derived'
  // D4/D5 — the DM gets the file as uploaded, byte for byte. A player gets the rooms the
  // party has seen and nothing else: this is where the anti-Owlbear guarantee is kept,
  // because it is the only route the map data travels.
  let body = map.data
  if (identity.role !== 'dm') {
    const player = deps.vision.playerMap(sceneId)
    // Unredactable is unsendable: a map the server cannot read is one it cannot fence.
    if (!player) return json(res, 500, { error: 'map could not be read' })
    // Journal v1: unshared note handouts leave the document here, not just on the image
    // route. `?images=external` is the client's own request shape — the inline form is one
    // query param away, and it carries `customImages` whole, so gating only `getMapImage`
    // would fence the front door and leave this one open. Dropping the keys here also means
    // `imageKeys` never advertises a picture the player would then 404 on.
    const fenced = withoutImages(player, hiddenNoteImageKeys(deps, identity.campaign_id, sceneId))
    body = JSON.stringify(external ? externalizeImages(fenced) : fenced)
  } else if (derived) {
    const scene = deps.vision.sceneMapOf(sceneId)
    if (!scene) return json(res, 500, { error: 'map could not be read' })
    body = JSON.stringify(external ? externalizeImages(scene.data) : scene.data)
  } else if (external) {
    try {
      body = JSON.stringify(externalizeImages(JSON.parse(map.data) as SerializedMapData))
    } catch {
      return json(res, 500, { error: 'map could not be read' })
    }
  }
  res.writeHead(200, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

/** Swap embedded data URLs for a key list — the binary image route serves the bytes. */
function externalizeImages(doc: SerializedMapData): SerializedMapData {
  return { ...doc, customImages: {}, imageKeys: Object.keys(doc.customImages ?? {}) }
}

/** Drop a set of keys from a document's images. No-op (same object) when there are none. */
function withoutImages(doc: SerializedMapData, hidden: ReadonlySet<string>): SerializedMapData {
  if (hidden.size === 0) return doc
  const customImages = { ...(doc.customImages ?? {}) }
  for (const key of hidden) delete customImages[key]
  return { ...doc, customImages }
}

// One-entry memo: a map load fans out into one image request per key, all against the
// same immutable map row (a republish mints a new row id, so staleness cannot happen).
// ponytail: last-row memo, swap for an LRU if concurrent tables thrash it.
let cachedImagesRowId: string | null = null
let cachedImages: Record<string, string> = {}

/**
 * GET /api/maps/:sceneId/images/:key — one embedded image, as binary. Same auth as
 * `getMap`. Mostly role-blind: images are not redacted per room — the whole-map splat going
 * to players is a documented decision (see integration.test.ts §4), and this route changes
 * its encoding, not its reach.
 *
 * The one exception (Journal v1): a room note's own handout picture is DM-only until a
 * deliberate `share-note` snapshots it into the Journal (`isUnsharedNoteImage` below). Only
 * note-attached keys are gated — every other `customImages` key (terrain splats, imported
 * map art) keeps riding through unconditionally, because a player's client fetches every key
 * in the redacted map's `imageKeys` over this exact route to render the map at all
 * (`loadSceneMap.ts`'s `fetchSceneDoc`), and note images share that same flat, unprefixed
 * key namespace with everything else in `customImages` (prep.ts's `RoomNote.imageKeys`
 * comment; `canvas/src/canvas/importImage.ts`'s `importNoteImage` mints a bare
 * `crypto.randomUUID()`, same as an ordinary imported picture) — there is no marker in the
 * key itself to gate a wider set by.
 *
 * `getMap` fences the same keys out of the player's document, so in practice a player never
 * asks for one. This check is the backstop for a request that did not come from our client.
 */
function getMapImage(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sceneId: string,
  rawKey: string,
): void {
  const identity = requireSession(deps, req, res)
  if (!identity) return

  const scene = deps.stores.scenes.get(sceneId)
  const map = scene ? deps.stores.maps.get(scene.map_id) : undefined
  if (!map || map.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such map' })
  }

  if (identity.role !== 'dm' && isUnsharedNoteImage(deps, identity.campaign_id, sceneId, decodeURIComponent(rawKey))) {
    return json(res, 404, { error: 'no such image' })
  }
  sendMapImage(res, map, rawKey)
}

/** One embedded image of a map row, as binary; the image routes' shared tail. */
function sendMapImage(res: ServerResponse, map: MapRow, rawKey: string): void {
  if (cachedImagesRowId !== map.id) {
    try {
      cachedImages =
        ((JSON.parse(map.data) as { customImages?: Record<string, string> }).customImages ?? {})
    } catch {
      cachedImages = {}
    }
    cachedImagesRowId = map.id
  }

  const dataUrl = cachedImages[decodeURIComponent(rawKey)]
  const comma = dataUrl?.indexOf(',') ?? -1
  if (!dataUrl || comma < 0) return json(res, 404, { error: 'no such image' })
  const meta = dataUrl.slice(0, comma)
  const mime = meta.startsWith('data:') ? meta.slice(5, meta.indexOf(';')) : ''
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64')
  res.writeHead(200, {
    'content-type': mime || 'application/octet-stream',
    'content-length': bytes.length,
  })
  res.end(bytes)
}

/**
 * Keys a player may not have: attached to some prep note in this scene, and not yet
 * snapshotted into the Journal by a `share-note`. Everything else (not a note image at all,
 * or a note image that has been shared) is absent from the set — see `getMapImage`'s doc
 * comment for why the gate stops there rather than allow-listing shared keys alone.
 *
 * Read fresh per request, and by both routes that can hand a player picture bytes: the
 * document (`getMap`, which carries `customImages` inline unless asked for externals) and
 * the binary image route below.
 */
function hiddenNoteImageKeys(deps: HttpDeps, campaignId: string, sceneId: string): Set<string> {
  const prep = deps.triggerDeps.prepOf(campaignId, sceneId)
  const noteKeys = new Set((prep?.notes ?? []).flatMap((n) => n.note.imageKeys))
  if (noteKeys.size === 0) return noteKeys
  const triggers = deps.stores.moduleState.get(campaignId, 'triggers') as TriggersState | undefined
  for (const entry of journalOf(triggers ?? { byScene: {} })) {
    for (const key of entry.imageKeys ?? []) noteKeys.delete(key)
  }
  return noteKeys
}

function isUnsharedNoteImage(deps: HttpDeps, campaignId: string, sceneId: string, key: string): boolean {
  return hiddenNoteImageKeys(deps, campaignId, sceneId).has(key)
}

/**
 * GET /api/resolve/:code — public; the join page calls it before asking for a name. It also
 * says how this table is joined (`signIn`), and names what the code already reaches: the
 * campaign, its Discord server, and the scene once players would see its name anyway.
 */
function resolveCode(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, code: string): void {
  if (overBudget(deps, req, res, deps.budgets.invite, 'resolve')) return
  const session = resolveInviteCode(deps.stores.sessions, code)
  if (!session) {
    miss(deps, req, deps.budgets.invite, 'resolve')
    return json(res, 404, { error: 'no active session for that code' })
  }
  const campaign = deps.stores.campaigns.get(session.campaign_id)
  const { mode, link } = joinPolicy(deps, session.campaign_id)
  // The lobby shows the scene only when the DM says so; a started table shows every seat its name.
  const sceneId = session.active_scene_id ?? deps.stores.scenes.listByCampaign(session.campaign_id)[0]?.id
  const sceneName =
    sceneId && (session.started === 1 || session.lobby_shows_scene === 1) ? deps.stores.scenes.get(sceneId)?.name : undefined
  json(res, 200, {
    campaignId: session.campaign_id,
    sessionId: session.id,
    signIn: mode,
    ...(campaign ? { campaignName: campaign.name } : {}),
    ...(link ? { guildName: link.guild_name } : {}),
    ...(sceneName ? { sceneName } : {}),
    ...(campaign?.cover_asset_id ? { hasCover: true } : {}),
  })
}

/**
 * GET /api/resolve/:code/cover — public, for the join page, which holds no token yet: the cover
 * of the campaign a live code reaches. On the invite budget the way `resolveCode` is: a code
 * that reaches nothing is a miss; a right code with no cover is not.
 */
function resolveCover(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, code: string): void {
  if (overBudget(deps, req, res, deps.budgets.invite, 'resolve')) return
  const session = resolveInviteCode(deps.stores.sessions, code)
  if (!session) {
    miss(deps, req, deps.budgets.invite, 'resolve')
    return json(res, 404, { error: 'no active session for that code' })
  }
  sendCover(deps, res, session.campaign_id)
}

/**
 * GET /api/resolve/:code/card — public; the head tags a link preview of `/join/:code` reads.
 * The table's nginx includes them in the page it serves there, and prints the page's own tags
 * instead when this answers nothing. So every refusal is an empty 200: a body, a 404's or a
 * 429's included, would be printed into the page. On the invite budget like `resolveCode`.
 */
function resolveCard(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, code: string): void {
  const answer = (tags: string): void => {
    res.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(tags),
      'cache-control': 'no-store',
    })
    res.end(tags)
  }
  if (deps.budgets.invite.wait(clientAddress(req, deps.trusted)) > 0) return answer('')
  const session = resolveInviteCode(deps.stores.sessions, code)
  if (!session) {
    miss(deps, req, deps.budgets.invite, 'resolve')
    return answer('')
  }
  const campaign = deps.stores.campaigns.get(session.campaign_id)
  const name = text(campaign?.name)
  if (!name) return answer('')
  const base = publicTableUrl()
  const image =
    base && campaign?.cover_asset_id ? `${base}/api/resolve/${session.invite_code}/cover` : 'https://goodgobl.in/og.jpg'
  const invitation = 'You are invited to this table. Open the link to take your seat.'
  answer(
    [
      `<meta name="description" content="${invitation}" />`,
      '<meta property="og:type" content="website" />',
      '<meta property="og:site_name" content="Good Goblin" />',
      `<meta property="og:title" content="${escapeAttribute(name)}" />`,
      `<meta property="og:description" content="${invitation}" />`,
      `<meta property="og:image" content="${escapeAttribute(image)}" />`,
      '<meta name="twitter:card" content="summary_large_image" />',
    ].join('\n'),
  )
}

const ATTRIBUTE_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

/** Text a person typed, made safe inside a quoted HTML attribute. */
const escapeAttribute = (value: string): string => value.replace(/[&<>"']/g, (c) => ATTRIBUTE_ESCAPES[c]!)

/**
 * POST /api/home— public; the table's home page sends every DM token and seat this browser
 * holds for this server, in the body and never in the address, and learns how each is doing
 * (home.ts). A refused token is answered `expired` and nothing more. On the invite budget: a
 * call with any refused token spends one miss, a call whose tokens all hold spends nothing.
 */
async function homeStatus(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (overBudget(deps, req, res, deps.budgets.invite, 'home')) return
  const body = await readJson(req, res)
  if (!body) return
  const request = parseHomeRequest(body)
  if (typeof request === 'string') return json(res, 400, { error: request })
  const { response, refused } = answerHome({ ...deps, namesWelcome: (campaignId) => namesWelcome(deps, campaignId) }, request)
  if (refused > 0) miss(deps, req, deps.budgets.invite, 'home')
  json(res, 200, response)
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * POST /api/waitlist — public; `{email}` in, `{duplicate}` out (P5a). Unauthenticated and
 * nothing to guess, so its budget counts writes rather than misses: every accepted
 * submission is a row, and a script hammering this one is exactly the traffic that
 * limiter exists for. Its own budget, not the invite one, so a waitlist flood from an
 * address does not stop that address joining a table.
 *
 * The only thing this route ever says about the list is whether *this* address is
 * already on it — never a count, never another address, never anything else.
 */
async function joinWaitlist(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (overBudget(deps, req, res, deps.budgets.waitlist, 'waitlist')) return
  const body = await readJson(req, res)
  if (!body) return

  const email = text(body.email)?.toLowerCase() ?? null
  if (!email || !EMAIL_RE.test(email)) return json(res, 400, { error: 'invalid email' })

  const { duplicate } = deps.stores.waitlist.add(email)
  deps.budgets.waitlist.spend(clientAddress(req, deps.trusted))
  json(res, duplicate ? 200 : 201, { duplicate })
}

/** POST /api/join — public; `{code, name}` in, player session token out. */
async function joinSession(deps: RouteDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (overBudget(deps, req, res, deps.budgets.invite, 'join')) return
  const body = await readJson(req, res)
  if (!body) return

  const code = text(body.code)
  // §2.3.7 — `text` trims, so "   " is no name at all. Without this the table fills up
  // with blank seats the client then renders as a ghost "Someone" (S1 gate finding).
  // Neither 400 is a guess, so neither is charged.
  const name = text(body.name)
  if (!name) return json(res, 400, { error: 'name-required' })
  if (!code) return json(res, 400, { error: 'code is required' })

  const session = resolveInviteCode(deps.stores.sessions, code)
  if (!session) {
    miss(deps, req, deps.budgets.invite, 'join')
    return json(res, 404, { error: 'no active session for that code' })
  }
  // A campaign played in a Discord server is joined by signing in, unless the DM lets guests in.
  if (!namesWelcome(deps, session.campaign_id)) return json(res, 403, { error: 'discord-required' })

  // Always a fresh identity, never one named by the caller: identityIds are public roster
  // data (they key players client-side), so honouring a supplied one would let anyone read
  // the DM's id off the table and mint themselves a DM token. Bans therefore bite where the
  // token is spent — `requireSession` here and `authenticateUpgrade` on the socket.
  const identity = deps.stores.identities.mint(
    randomUUID(),
    session.campaign_id,
    personName(name.slice(0, 64)),
    'player',
  )
  // A returning player gets their PC back by name (see `reattachPc`); the seats already at
  // the table are re-sent the state that shows it.
  const at = { campaignId: session.campaign_id, sessionId: session.id }
  const tokens = deps.stores.moduleState.get(session.campaign_id, 'tokens')
  if (reattachPc(deps.stores, session.campaign_id, identity.id, identity.name, deps.sessionManager.seatsOf(session.id))) {
    deps.modules.wroteOutside(at, 'tokens', 'rejoin', tokens, deps.stores.moduleState.get(session.campaign_id, 'tokens'))
    deps.sessionManager.refreshScenes(session.campaign_id)
  }
  // …and keeps the handout or title card that name hid for itself. Only this new seat's view
  // changes, and it has not connected yet, so nobody is re-sent anything.
  const story = deps.stores.moduleState.get(session.campaign_id, 'story') as StoryState | undefined
  if (story) {
    const carried = carryDismissals(story, identity.id, identity.name)
    if (carried !== story) {
      deps.stores.moduleState.put(session.campaign_id, 'story', carried)
      deps.modules.wroteOutside(at, 'story', 'rejoin', story, carried)
    }
  }
  json(res, 200, {
    identityId: identity.id,
    campaignId: session.campaign_id,
    sessionId: session.id,
    // Bound to *this* session: the invite got them into this table, not into every table
    // the campaign runs for the next month.
    token: issueToken(deps.hmacSecret, identity.id, session.campaign_id, 'player', session.id),
  })
}

/**
 * POST /api/sessions — DM starts a session for a campaign and gets its invite code.
 *
 * `startingRoom` is §2.6's optional one: the room the DM picked while setting the table up,
 * where the party starts.
 */
async function openSession(deps: HttpDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req, res)
  if (!body) return

  const campaignId = text(body.campaignId)
  if (!campaignId) return json(res, 400, { error: 'campaignId is required' })
  const dm = requireSession(deps, req, res, { campaignId, role: 'dm' })
  if (!dm) return

  // Checked before anything is started, so a bad pick cannot leave the DM with a table whose
  // invite code went out in a 400. `vision.roomsOf` resolves the scene the same way every
  // other fog-backed answer does (#47 — through the scenes table, not a bare map id).
  const named = body.startingRoom as { sceneId?: unknown; roomId?: unknown } | undefined
  let start: { sceneId: string; roomId: string } | null = null
  if (named != null) {
    const sceneId = text(named.sceneId)
    const roomId = text(named.roomId)
    if (!sceneId || !roomId) {
      return json(res, 400, { error: 'startingRoom needs a sceneId and a roomId' })
    }
    if (!deps.vision.roomsOf(campaignId, sceneId).includes(roomId)) {
      return json(res, 400, { error: `no room '${roomId}' in that scene` })
    }
    start = { sceneId, roomId }
  }

  // Table fix pass F18: a start that is a point — the map's party start, or its centre.
  const pointed = body.startingPoint as { sceneId?: unknown; x?: unknown; y?: unknown; levelId?: unknown } | undefined
  let point: { sceneId: string; x: number; y: number; levelId?: string } | null = null
  if (pointed != null) {
    const sceneId = text(pointed.sceneId)
    const { x, y } = pointed
    if (!sceneId || typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      return json(res, 400, { error: 'startingPoint needs a sceneId, an x and a y' })
    }
    const levelId = text(pointed.levelId)
    point = { sceneId, x, y, ...(levelId ? { levelId } : {}) }
  }

  // Which scene the table opens on. The wizard names it because it is the one it just
  // published, and the campaign's scene order cannot be asked instead — an older scene in
  // the same campaign is just as plausibly first. A starting room already names one.
  const scene = text(body.sceneId) ?? start?.sceneId ?? point?.sceneId ?? null
  if (scene && deps.stores.scenes.get(scene)?.campaign_id !== campaignId) {
    return json(res, 400, { error: `no scene '${scene}' in this campaign` })
  }

  // Table fix pass F1: opening never ends a live table. The one already running carries on,
  // same session and same code, switched to the named scene the way the dock switches it.
  // Ending a table is the Session menu's End session, and nothing else's.
  const live = deps.stores.sessions.getActiveByCampaign(campaignId)
  if (live) {
    if (scene && live.active_scene_id !== scene) {
      const refused = deps.sessionManager.activateScene(live.id, campaignId, scene)
      if (refused) return json(res, 400, { error: refused.message })
    }
    return json(res, 200, { sessionId: live.id, campaignId, inviteCode: live.invite_code, resumed: true })
  }
  const session = startSession(deps.stores.sessions, campaignId)

  // The scene the wizard set the table up with is the scene the table opens on. Without it
  // the snapshot falls back to the campaign's *first* scene (see `scenes` in index.ts), and
  // on a campaign holding more than one that is not the scene the DM just published: the
  // reveal was stored against theirs while the fog panel read a scene nothing had been revealed in,
  // so the DM saw "Unrevealed" and the player joined to full black — with a 201 and no error
  // on either half to say so.
  if (scene) deps.stores.sessions.setActiveScene(session.id, scene)

  // Nobody can be at this table yet — the invite code is still in this function — so the
  // setup lands before the first join rather than racing it, and the broadcast it would
  // normally make has no one to make it to. Fog rework: nothing is revealed here; a table
  // opens with fog off, and once the DM turns it on, ground is cleared by brush or by sight.
  if (start) {
    // On a map with several levels the table opens on the starting room's: every seat without
    // a pick of its own looks there, and the party stands there.
    const map = deps.vision.sceneMapOf(start.sceneId)?.data
    const levels = map?.levels ?? []
    const layer = map?.layers.find((l) => l.type === 'dungeon' && (l.rooms ?? []).some((r) => r.id === start!.roomId))
    const levelId = levels.length > 1 && layer && levels.some((l) => l.id === layer.levelId) ? layer.levelId : undefined
    if (levelId) {
      deps.modules.dispatch('triggers', 'set-start-level', { sceneId: start.sceneId, levelId }, {
        campaignId,
        sessionId: session.id,
        activeSceneId: start.sceneId,
        sender: { role: 'dm', identityId: dm.id },
        players: [],
        broadcast: () => {},
      })
    }
    // Table lobby pass: the starting room is where the party appears when the DM starts the table.
    const room = deps.vision.sceneMapOf(start.sceneId)?.rooms.find((r) => r.id === start!.roomId)
    if (room) {
      storePartyStart(deps.modules, { campaignId, sessionId: session.id, sceneId: start.sceneId, centre: roomAnchor(room), levelId, dmId: dm.id })
    }
  }

  // Table fix pass F18: a start at a point (the party start, or the centre of the map), stored
  // as the party start area like a starting room.
  if (point) {
    const ctx = {
      campaignId,
      sessionId: session.id,
      activeSceneId: point.sceneId,
      sender: { role: 'dm' as const, identityId: dm.id },
      players: [],
      broadcast: () => {},
    }
    const map = deps.vision.sceneMapOf(point.sceneId)
    const levels = map?.data.levels ?? []
    // A point naming no level (the map's centre) opens on Level 1: levels are stored top floor
    // first, so that is the last entry, not `levels[0]` (`groundLevelId`).
    const levelId = levels.length <= 1 ? undefined : levels.some((l) => l.id === point!.levelId) ? point.levelId : levels[levels.length - 1]!.id
    if (levelId) deps.modules.dispatch('triggers', 'set-start-level', { sceneId: point.sceneId, levelId }, ctx)
    storePartyStart(deps.modules, { campaignId, sessionId: session.id, sceneId: point.sceneId, centre: point, levelId, dmId: dm.id })
  }

  // Finishing pass 12.1: with no start picked, the scene the table opens on still gets an area.
  const opensOn = scene ?? deps.stores.scenes.listByCampaign(campaignId)[0]?.id
  if (opensOn) ensurePartyStart(deps.modules, deps.vision, { campaignId, sessionId: session.id, sceneId: opensOn })

  json(res, 201, {
    sessionId: session.id,
    campaignId,
    inviteCode: session.invite_code,
  })
}

/**
 * DELETE /api/sessions/:id (or POST .../end) — DM closes the table, once the closing card's picture
 * is taken (`keepClosingPicture`). The loops playing for the whole table stop with it.
 */
async function closeSession(
  deps: RouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sessionId: string,
): Promise<void> {
  // Authentication first, existence second. The other order answered 404 to an anonymous
  // caller for an id that does not exist and 401 for one that does, which is a free oracle
  // for walking session ids.
  const identity = requireSession(deps, req, res)
  if (!identity) return

  const session = deps.stores.sessions.get(sessionId)
  // Another campaign's session is not "forbidden", it is none of this token's business.
  if (!session || session.campaign_id !== identity.campaign_id) {
    return json(res, 404, { error: 'no such session' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })

  await keepClosingPicture(deps, session)
  // Someone else may have closed or reset it during the wait: it is closed either way.
  if (deps.stores.sessions.get(sessionId)?.active === 1) {
    deps.modules.closeTable({ campaignId: session.campaign_id, sessionId, sender: { role: 'dm', identityId: identity.id } })
    deps.stores.sessions.endSession(sessionId)
    deps.sessionManager.endSession(sessionId)
  }
  json(res, 200, { sessionId, active: false })
}

/**
 * POST /api/sessions/:id/reset — DM only. Table reset: every module back to the session's Start
 * snapshot, PCs off the maps, then this session ends and a new one opens in the lobby under a
 * new invite code, on the scene Start was on. Every saved player seat goes too, so the next group
 * starts with none and every character is free to pick; a banned seat stays banned, and the DM's
 * and the bot's seats stay. 409 when the table never started. The closing card's picture is taken
 * first (`keepClosingPicture`); the states, the seats, the end and the new session then land in one
 * transaction; the sockets are told after it.
 */
async function resetSession(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string): Promise<void> {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const session = deps.stores.sessions.get(sessionId)
  if (!session || session.campaign_id !== identity.campaign_id || session.active !== 1) {
    return json(res, 404, { error: 'no such session' })
  }
  if (identity.role !== 'dm') return json(res, 403, { error: 'dm only' })
  const start = deps.stores.sessionStart.get(sessionId)
  if (!start) return json(res, 409, { error: 'not started' })

  await keepClosingPicture(deps, session)
  // Closed or reset by someone else during the wait: there is no table left to reset.
  if (deps.stores.sessions.get(sessionId)?.active !== 1) return json(res, 404, { error: 'no such session' })

  const campaignId = session.campaign_id
  // Scenes deleted since Start are skipped; a republished one needs nothing, since the overlays
  // are read by the map's own ids and an id the map no longer has is ignored.
  const live = new Set(deps.stores.scenes.listByCampaign(campaignId).map((scene) => scene.id))
  const states = startStates(start, deps.modules.readState(campaignId, 'tokens') as TokensState | undefined)
  const gone = scenesNamed(states).filter((sceneId) => !live.has(sceneId))
  const next = deps.stores.transaction(() => {
    deps.modules.restore({ campaignId, sessionId, sender: { role: 'dm', identityId: identity.id } }, states, gone)
    for (const seat of deps.stores.identities.listByCampaign(campaignId)) {
      if (seat.role === 'player' && seat.service === 0 && seat.banned === 0) deps.stores.identities.remove(seat.id)
    }
    deps.stores.sessions.endSession(sessionId)
    const opened = startSession(deps.stores.sessions, campaignId)
    if (start.activeSceneId && live.has(start.activeSceneId)) deps.stores.sessions.setActiveScene(opened.id, start.activeSceneId)
    return opened
  })
  deps.sessionManager.endSession(sessionId, { sessionId: next.id, inviteCode: next.invite_code })
  json(res, 200, { sessionId: next.id, inviteCode: next.invite_code, previousSessionId: sessionId })
}

// ─── Players' view (bot step B) ───────────────────────────

/** Every way an ask for the picture can come back empty, in one shape the bot shows as is. */
const notAvailable = (res: ServerResponse): void => json(res, 503, { error: 'not available' })

/**
 * POST /api/sessions/:id/view — the bot's DM service token for the session's campaign. A human
 * DM's open table draws what the players see now and uploads it; this answers those bytes, with
 * the scene in `x-scene-id`. A table in the lobby, no DM tab open, or no upload within 10 s is
 * 503 "not available", never an older picture.
 */
/** The scene the table is on: the DM's pick, else the campaign's first scene, as every snapshot falls back (index.ts). */
function liveSceneOf(deps: RouteDeps, session: { active_scene_id: string | null; campaign_id: string }): string | undefined {
  return session.active_scene_id ?? deps.stores.scenes.listByCampaign(session.campaign_id)[0]?.id
}

async function askView(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string): Promise<void> {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const session = deps.stores.sessions.get(sessionId)
  if (!session || session.campaign_id !== identity.campaign_id) return json(res, 404, { error: 'no such session' })
  if (identity.role !== 'dm' || identity.service !== 1) return json(res, 403, { error: 'bot only' })
  const sceneId = liveSceneOf(deps, session)
  if (session.active !== 1 || session.started !== 1 || !sceneId) return notAvailable(res)

  const picture = await drawView(deps, session, sceneId, 'table')
  if (!picture) return notAvailable(res)
  sendPicture(res, picture)
}

/** Ask the DM's tab to draw the live table, and wait for it; null when no tab is open or it does not answer in time. */
function drawView(deps: RouteDeps, session: SessionRow, sceneId: string, kind: ViewKind): Promise<ViewPicture | null> {
  const { id: sessionId, campaign_id: campaignId } = session
  return deps.views.ask(sessionId, kind, (requestId) => {
    // The drawing loads the table as the bot's player seat: the server's own player cut is all it is handed.
    const viewer = serviceIdentity(deps, campaignId, 'player')
    const viewToken = issueToken(deps.hmacSecret, viewer.id, campaignId, 'player', sessionId, VIEW_TOKEN_TTL_MS)
    const dmIdentityId = deps.sessionManager.requestView(sessionId, { requestId, sceneId, viewToken })
    if (!dmIdentityId) return null
    deps.views.issue(viewToken, sessionId, sceneId, kind, Date.now() + VIEW_TOKEN_TTL_MS)
    return { dmIdentityId, sceneId }
  })
}

function sendPicture(res: ServerResponse, picture: ViewPicture): void {
  res.writeHead(200, {
    'content-type': picture.mime,
    'content-length': picture.bytes.length,
    'cache-control': 'no-store',
    'x-scene-id': picture.sceneId,
  })
  res.end(picture.bytes)
}

/**
 * Before a table ends: where the party stands now, drawn by the DM's tab and kept for the bot's
 * closing card. Only for a started table of a campaign that has the bot, since nobody else reads
 * it; every other table closes at once.
 */
async function keepClosingPicture(deps: RouteDeps, session: SessionRow): Promise<void> {
  const sceneId = liveSceneOf(deps, session)
  if (session.active !== 1 || session.started !== 1 || !sceneId) return
  if (!deps.stores.identities.findService(session.campaign_id, 'dm')) return
  const picture = await drawView(deps, session, sceneId, 'party')
  if (picture) deps.views.keep(session.id, picture)
}

/** GET /api/sessions/:id/closing-picture — DM only. The picture the table closed with; 404 when there is none. */
function getClosingPicture(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string): void {
  const session = recordSession(deps, req, res, sessionId)
  if (!session) return
  const picture = deps.views.kept(sessionId)
  if (!picture) return json(res, 404, { error: 'no picture' })
  sendPicture(res, picture)
}

/**
 * PUT /api/sessions/:id/view/:requestId — the DM seat the ask was sent to, raw png/jpeg/webp
 * bytes, ≤ 300KB. Answers the waiting ask.
 */
async function putView(
  deps: RouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sessionId: string,
  requestId: string,
): Promise<void> {
  const identity = requireSession(deps, req, res)
  if (!identity) return
  const session = deps.stores.sessions.get(sessionId)
  if (!session || session.campaign_id !== identity.campaign_id) return json(res, 404, { error: 'no such session' })
  if (identity.role !== 'dm' || identity.service === 1) return json(res, 403, { error: 'dm only' })
  const pending = deps.views.pending(requestId)
  if (!pending || pending.sessionId !== sessionId || pending.dmIdentityId !== identity.id) {
    return json(res, 404, { error: 'no such request' })
  }
  const body = await readBody(req, MAX_THUMBNAIL_BYTES)
  if (!body.ok) return failBody(req, res, body)
  const mime = sniffImage(body.bytes)
  if (!mime) return json(res, 400, { error: 'expected a png, jpeg or webp image' })
  const picture: ViewPicture = { bytes: body.bytes, mime, sceneId: pending.sceneId, at: Date.now() }
  // The ask may have run out while the bytes were arriving.
  if (!deps.views.answer(requestId, picture)) return json(res, 404, { error: 'no such request' })
  res.writeHead(204).end()
}

/**
 * GET /api/sessions/:id/view-state — a drawing pass minted by `askView` for this session, and
 * nothing else. The live table as the bot's player seat is shown it: the same snapshot, cut by
 * the same redaction, a player's `join` gets. 409 when the live scene is no longer the one the
 * pass was minted for, so a picture is never labelled with the wrong scene. A `party` pass is
 * answered on the party's level, with that level and the cells to frame as `view`.
 */
function getViewState(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string): void {
  const token = credential(req)
  const claims = verifyToken(deps.hmacSecret, token)
  const pass = token ? deps.views.pass(token, sessionId) : null
  if (!claims || claims.sessionId !== sessionId || !pass) {
    return json(res, 401, { error: 'invalid or expired token' })
  }
  const identity = deps.stores.identities.get(claims.identityId)
  if (!identity || identity.banned === 1 || identity.role !== 'player' || identity.service !== 1) {
    return json(res, 401, { error: 'invalid or expired token' })
  }
  const live = deps.stores.sessions.get(sessionId)
  if (!live || liveSceneOf(deps, live) !== pass.sceneId) {
    return json(res, 409, { error: 'the scene changed' })
  }
  const view = pass.kind === 'party' ? partyViewOf(deps, live.campaign_id, pass.sceneId) : null
  const state = deps.sessionManager.viewSnapshot(sessionId, {
    role: 'player',
    identityId: identity.id,
    ...(view ? { viewLevelId: view.levelId } : {}),
  })
  if (!state) return notAvailable(res)
  const you: PlayerInfo = { identityId: identity.id, name: identity.name, role: 'player', connected: false, service: true }
  json(res, 200, { state, you, ...(view ? { view } : {}) })
}

/** Where the party stands on the scene now (`partyView`). */
function partyViewOf(deps: RouteDeps, campaignId: string, sceneId: string): PartyView | null {
  const levels = deps.vision.sceneMapOf(sceneId)?.data.levels ?? []
  const tokens = Object.values((deps.modules.readState(campaignId, 'tokens') as TokensState | undefined)?.byScene[sceneId] ?? {})
  const triggers = sceneTriggersOf((deps.modules.readState(campaignId, 'triggers') as TriggersState | undefined) ?? { byScene: {} }, sceneId)
  return partyView(levels, tokens, viewedLevel(triggers, tokens, { role: 'dm', identityId: '' }, groundLevelId({ levels })))
}

// ─── Session record (session-replay plan §4) ──────────────

/**
 * The session a replay route names, for its own campaign's DM: authentication first, then a
 * session of another campaign is none of this token's business (404), then a player is refused
 * (403). Answers the request itself on failure, as `closeSession` does.
 */
function recordSession(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sessionId: string): SessionRow | null {
  const identity = requireSession(deps, req, res)
  if (!identity) return null
  const session = deps.stores.sessions.get(sessionId)
  if (!session || session.campaign_id !== identity.campaign_id) {
    json(res, 404, { error: 'no such session' })
    return null
  }
  if (identity.role !== 'dm') {
    json(res, 403, { error: 'dm only' })
    return null
  }
  return session
}

/**
 * GET /api/sessions/:id/record — DM only. The whole record in `seq` order, bodies parsed, with
 * the moments read out of it (`beats`), its evenings (`sittings`) and the DM's edits of them, by
 * an evening's first seq (`edits`). The rows still waiting to be saved are saved first, so a live
 * session's last moments are in it.
 */
function getRecord(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sessionId: string): void {
  const session = recordSession(deps, req, res, sessionId)
  if (!session) return
  deps.journal.flush()
  const stored = deps.stores.journal.rows(sessionId)
  if (stored.length === 0) return json(res, 404, { error: 'no record for this session' })
  const rows = stored.map((r) => ({ seq: r.seq, at: r.at, kind: r.kind, seat: r.seat, sceneId: r.scene_id, body: JSON.parse(r.body) as unknown }))
  json(res, 200, {
    session: { id: session.id, campaignId: session.campaign_id, createdAt: session.created_at, active: session.active === 1 },
    rows,
    beats: recordBeats(deps.stores, sessionId, rows),
    sittings: sittingsOf(stored),
    edits: deps.stores.sessionEdits.of(sessionId),
    shares: Object.fromEntries(deps.stores.sessionShares.live(sessionId).map((s) => [s.sitting_first_seq, shareAnswer(s)])),
  })
}

/** Room for a caption on every moment of a long night. */
const EDITS_BODY_LIMIT = 1024 * 1024

/**
 * PUT /api/sessions/:id/record/edits/:sitting — DM only. All the edits of one evening, by its
 * number, in place of the ones it had. The record itself is not written.
 */
async function putRecordEdits(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sessionId: string, n: string): Promise<void> {
  if (!recordSession(deps, req, res, sessionId)) return
  const body = await readJson(req, res, EDITS_BODY_LIMIT)
  if (!body) return
  const edits = parseEdits(body)
  if (!edits) return json(res, 400, { error: 'those are not edits of a replay' })
  deps.journal.flush()
  const sitting = sittingsOf(deps.stores.journal.rows(sessionId)).find((s) => String(s.n) === n)
  if (!sitting) return json(res, 404, { error: 'no such sitting' })
  deps.stores.sessionEdits.put(sessionId, sitting.firstSeq, edits)
  json(res, 200, { saved: true })
}

/** A share as the DM's page is told it: `url` is the link, absent on a server that does not know its own address. */
function shareAnswer(row: Omit<ShareRow, 'body'>) {
  const base = publicTableUrl()
  return { ...shareInfo(row), ...(base ? { url: `${base}/watch/${row.key}` } : {}) }
}

/** The sitting's cut for its campaign's DM, made now; null once the request is answered. */
async function cutFor(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string, n: string) {
  const session = recordSession(deps, req, res, sessionId)
  if (!session) return null
  deps.journal.flush()
  const made = await deps.shares.make(session, n)
  if (made?.cut) return { ...made, cut: made.cut }
  json(res, made ? 409 : 404, { error: made ? 'nothing was played in this night' : 'no such sitting' })
  return null
}

/** GET /api/sessions/:id/record/share/:sitting — DM only: the players' cut as a share made now would hold it. Nothing is kept. */
async function previewShare(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string, n: string): Promise<void> {
  const made = await cutFor(deps, req, res, sessionId, n)
  if (made) json(res, 200, { replay: made.cut.replay, maps: made.cut.maps })
}

/**
 * POST and PUT /api/sessions/:id/record/share/:sitting — DM only. POST freezes the players' cut
 * under a new key; PUT freezes it again under the key the sitting has.
 */
async function makeShare(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string, n: string, how: 'new' | 'again'): Promise<void> {
  const made = await cutFor(deps, req, res, sessionId, n)
  if (!made) return
  const { sitting, edits, cut } = made
  const row = { edits: JSON.stringify(edits), unmatched: cut.unmatched, last_seq: sitting.lastSeq, body: JSON.stringify(cut) }
  const { sessionShares } = deps.stores
  const shared = () => sessionShares.live(sessionId).find((s) => s.sitting_first_seq === sitting.firstSeq)
  if (how === 'new') {
    if (shared()) return json(res, 409, { error: 'this night is shared already' })
    sessionShares.create(sessionId, sitting.firstSeq, newShareKey(), row)
  } else if (!sessionShares.update(sessionId, sitting.firstSeq, row)) return json(res, 404, { error: 'this night is not shared' })
  json(res, how === 'new' ? 201 : 200, shareAnswer(shared()!))
}

/** DELETE /api/sessions/:id/record/share/:sitting — DM only. The link opens nothing from here on. */
function stopShare(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, sessionId: string, n: string): void {
  if (!recordSession(deps, req, res, sessionId)) return
  const sitting = sittingsOf(deps.stores.journal.rows(sessionId)).find((s) => String(s.n) === n)
  if (!sitting || !deps.stores.sessionShares.stop(sessionId, sitting.firstSeq)) return json(res, 404, { error: 'this night is not shared' })
  json(res, 200, { stopped: true })
}

/** What a key opens, or null once the request is answered. A key that opens nothing is a miss, like a wrong invite code. */
function openShare(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, key: string): PlayersCut | null {
  if (overBudget(deps, req, res, deps.budgets.watch, 'watch')) return null
  const cut = deps.shares.open(key)
  if (!cut) {
    miss(deps, req, deps.budgets.watch, 'watch')
    json(res, 404, { error: 'no such link' })
  }
  return cut
}

/**
 * GET /api/watch/:key — public: the stored copy, and nothing that is not in it. Its maps are at
 * `/maps/:mapId` and their pictures at `/maps/:mapId/images/:key`; token and handout pictures come
 * from `getAsset`, with the key for a pass.
 */
function watchShare(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, key: string, rest: (string | undefined)[]): void {
  const cut = openShare(deps, req, res, key)
  if (!cut) return
  const [what, mapId, images, image] = rest
  if (!what) return json(res, 200, cut.replay)
  const map = what === 'maps' && mapId && Object.hasOwn(cut.maps, mapId) ? cut.maps[mapId] : undefined
  if (map && !images) return json(res, 200, map)
  const row = map && images === 'images' && image && map.imageKeys?.includes(decodeURIComponent(image)) ? deps.stores.maps.get(mapId!) : undefined
  if (row) return sendMapImage(res, row, image!)
  json(res, 404, { error: 'not found' })
}

/** The map row a replay may read: one the session's record names, else null (and a 404 sent). */
function recordMapRow(deps: HttpDeps, res: ServerResponse, sessionId: string, mapId: string): MapRow | null {
  const map = deps.stores.journal.pinned(sessionId, mapId) ? deps.stores.maps.get(mapId) : undefined
  if (!map) {
    json(res, 404, { error: 'no such map' })
    return null
  }
  return map
}

/**
 * GET /api/sessions/:id/record/maps/:mapId — DM only. The map row as the record saw it, in the
 * shape a DM's `GET /api/maps/:sceneId?images=external&rooms=derived` has: rooms derived, the
 * images as `imageKeys`. Built from the pinned row on each call and kept out of the vision
 * cache, which is the live table's.
 */
function getRecordMap(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, sessionId: string, mapId: string): void {
  if (!recordSession(deps, req, res, sessionId)) return
  const map = recordMapRow(deps, res, sessionId, mapId)
  if (!map) return
  let scene: SceneMap | null = null
  try {
    scene = sceneMapOfRow(map)
  } catch {
    /* a stored file that will not parse: answered below */
  }
  if (!scene) return json(res, 500, { error: 'map could not be read' })
  const body = JSON.stringify(externalizeImages(scene.data))
  res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

/** GET /api/sessions/:id/record/maps/:mapId/images/:key — DM only; one image of that row. */
function getRecordMapImage(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  sessionId: string,
  mapId: string,
  rawKey: string,
): void {
  if (!recordSession(deps, req, res, sessionId)) return
  const map = recordMapRow(deps, res, sessionId, mapId)
  if (map) sendMapImage(res, map, rawKey)
}

/**
 * GET /api/campaigns/:id/records — DM only. The sessions with a record, newest first, each with
 * how long its table was in play (`playedMs`: not the setup, the lobby or a pause) and its
 * evenings.
 */
function listRecords(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, campaignId: string): void {
  if (!requireSession(deps, req, res, { campaignId, role: 'dm' })) return
  deps.journal.flush()
  json(
    res,
    200,
    deps.stores.journal.summaries(campaignId).map((s) => {
      const rows = deps.stores.journal.rows(s.session_id)
      return {
        sessionId: s.session_id,
        createdAt: s.created_at,
        active: s.active === 1,
        rows: s.rows,
        firstAt: s.first_at,
        lastAt: s.last_at,
        playedMs: playedMs(rows),
        sittings: sittingsOf(rows),
      }
    }),
  )
}

/**
 * POST /api/identities/:id/ban — the DM throws someone out for good.
 *
 * A ban is the only revocation that outlives a session: `IdentityStore.ban` marks the row,
 * `requireSession` and `authenticateUpgrade` refuse the token that names it, and the live
 * sockets it already opened are hung up here rather than left to notice.
 */
function banIdentity(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  identityId: string,
): void {
  const dm = requireSession(deps, req, res)
  if (!dm) return

  const target = deps.stores.identities.get(identityId)
  if (!target || target.campaign_id !== dm.campaign_id) {
    return json(res, 404, { error: 'no such identity' })
  }
  if (dm.role !== 'dm') return json(res, 403, { error: 'dm only' })
  // Otherwise one mistyped id locks the DM out of their own campaign, permanently.
  if (target.id === dm.id) return json(res, 400, { error: 'the DM cannot ban themselves' })

  deps.stores.identities.ban(identityId)
  deps.sessionManager.disconnectIdentity(identityId)
  json(res, 200, { identityId, banned: true })
}

/**
 * DELETE /api/identities/:id — the DM removes a saved player seat. Its character and that
 * character's tokens go with it, any other token it held goes back to the DM, the row goes so its
 * token is refused from then on, and a live table hangs up on it. Unlike a ban nothing stays behind: the person can join again by invite.
 */
function removeSeat(deps: HttpDeps, req: IncomingMessage, res: ServerResponse, identityId: string): void {
  const dm = requireSession(deps, req, res)
  if (!dm) return

  const target = deps.stores.identities.get(identityId)
  if (!target || target.campaign_id !== dm.campaign_id) {
    return json(res, 404, { error: 'no such identity' })
  }
  if (dm.role !== 'dm') return json(res, 403, { error: 'dm only' })
  if (target.id === dm.id || target.role !== 'player' || target.service === 1) {
    return json(res, 400, { error: 'only a player seat can be removed' })
  }

  const campaignId = target.campaign_id
  const before = deps.stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined
  const after = before ? dropSeat(before, identityId) : before
  deps.stores.transaction(() => {
    if (after !== before) deps.stores.moduleState.put(campaignId, 'tokens', after)
    deps.stores.identities.remove(identityId)
  })
  if (after !== before) {
    const sessionId = deps.stores.sessions.getActiveByCampaign(campaignId)?.id ?? null
    deps.modules.wroteOutside({ campaignId, sessionId }, 'tokens', 'seat-removed', before, after)
  }
  deps.sessionManager.removeSeat(campaignId, identityId)
  json(res, 200, { identityId, removed: true })
}

// ─── Auth ─────────────────────────────────────────────────

/** `Authorization: Bearer <x>`, or a bare `<x>` for the admin pass typed into a form. */
function credential(req: IncomingMessage): string | null {
  const header = req.headers.authorization
  if (!header) return null
  return header.startsWith('Bearer ') ? header.slice('Bearer '.length) : header
}

/**
 * The admin-pass gate every admin route goes through: over budget answers 429, a wrong
 * pass answers 401 and spends one miss, a right one spends nothing. `route` is only for
 * the log line.
 */
function requireAdmin(deps: RouteDeps, req: IncomingMessage, res: ServerResponse, route: string): boolean {
  if (overBudget(deps, req, res, deps.budgets.admin, route)) return false
  if (!isAdminPass(deps.stores.passes, credential(req))) {
    miss(deps, req, deps.budgets.admin, route)
    json(res, 401, { error: 'invalid admin pass' })
    return false
  }
  return true
}

/**
 * Verifies the session token and the identity behind it, answering the request itself on
 * failure. `campaignId`/`role` narrow it to one campaign and one seat at that table.
 */
function requireSession(
  deps: HttpDeps,
  req: IncomingMessage,
  res: ServerResponse,
  scope?: { campaignId: string; role?: Identity['role'] },
): Identity | null {
  const claims = verifyToken(deps.hmacSecret, credential(req))
  if (!claims) {
    json(res, 401, { error: 'invalid or expired token' })
    return null
  }
  const identity = deps.stores.identities.get(claims.identityId)
  if (!identity) {
    json(res, 401, { error: 'unknown identity' })
    return null
  }
  if (identity.banned === 1) {
    json(res, 403, { error: 'banned' })
    return null
  }
  if (scope && claims.campaignId !== scope.campaignId) {
    json(res, 403, { error: 'token is for another campaign' })
    return null
  }
  // The row wins over the claim: a role changed after issuance must take effect without
  // waiting out the token's TTL.
  if (scope?.role && identity.role !== scope.role) {
    json(res, 403, { error: `${scope.role} only` })
    return null
  }
  return identity
}

// ─── Rate limiting ────────────────────────────────────────

/** A per-address allowance of misses: `wait` asks, `spend` records one. */
interface Budget {
  name: string
  /** Seconds the address must wait, or 0 while it is within budget. */
  wait(key: string): number
  spend(key: string): void
}

/**
 * One budget per thing that can be guessed, so a wrong admin pass says nothing about
 * invite codes and a waitlist flood blocks neither.
 */
interface Budgets {
  invite: Budget
  admin: Budget
  waitlist: Budget
  /** Discord sign-in codes (`POST /api/auth/discord/redeem`). */
  signin: Budget
  /** Every call to the sheet portrait copy (`POST .../assets/from-sheet`), per seat. */
  sheet: Budget
  /** Keys of shared nights that open nothing. */
  watch: Budget
}

/**
 * An invite code is six characters from a 31-letter alphabet — 887M combinations, which is
 * only out of reach if guessing is slow. So the routes that will answer a guess get a
 * budget — of *misses*. A correct code or pass costs nothing: a party of eight joining
 * through one proxy address is sixteen correct answers, and the old all-requests budget
 * turned the ninth player away for the first eight being right.
 *
 * ponytail: a Map of timestamps in this process. That is the right size for a self-hosted
 * table; it counts per server rather than per cluster, so put a real store behind this if
 * the day ever comes that two of these run behind one address.
 */
function createBudget(name: string, limit: number, windowMs: number): Budget {
  const misses = new Map<string, number[]>()
  // Anything that has aged out of the window is not a miss any more.
  const recent = (key: string, now: number): number[] => {
    const kept = (misses.get(key) ?? []).filter((at) => now - at < windowMs)
    misses.set(key, kept)
    return kept
  }
  return {
    name,
    wait(key) {
      const now = Date.now()
      const spent = recent(key, now)
      return spent.length >= limit ? Math.ceil((windowMs - (now - spent[0]!)) / 1000) : 0
    },
    spend(key) {
      const now = Date.now()
      recent(key, now).push(now)
      // One array per address that has ever missed is a slow leak; sweep the idle ones
      // rather than hold every address the server has seen since boot.
      if (misses.size > 1024) {
        for (const [seen, at] of misses) if (now - (at[at.length - 1] ?? 0) >= windowMs) misses.delete(seen)
      }
    },
  }
}

/** Answers 429 and returns true when the caller (its address, unless `key` names it) has spent the budget. */
function overBudget(
  deps: RouteDeps,
  req: IncomingMessage,
  res: ServerResponse,
  budget: Budget,
  route: string,
  key?: string,
): boolean {
  const address = key ?? clientAddress(req, deps.trusted)
  const retryAfter = budget.wait(address)
  if (retryAfter === 0) return false
  console.warn(`${budget.name}: ${address} is over budget on ${route}, waits ${retryAfter}s`)
  res.setHeader('retry-after', String(retryAfter))
  json(res, 429, { error: 'too many attempts — wait a moment and try again' })
  return true
}

/** Records a wrong guess. The route is logged, never the guess — for `resolve` it is the URL. */
function miss(deps: RouteDeps, req: IncomingMessage, budget: Budget, route: string): void {
  const address = clientAddress(req, deps.trusted)
  budget.spend(address)
  console.warn(`${budget.name}: miss from ${address} on ${route}`)
}

/**
 * The address a request is counted against.
 *
 * On the trusted listener (TRUSTED_PORT, reached only by this deployment's own nginx)
 * that is the `X-Real-IP` nginx wrote, so players behind the proxy are told apart. On any
 * other listener it is the connection's own address and the header is ignored: a limit
 * keyed on a header the caller writes is a limit with an opt-out. A header that is not an
 * IP at all falls back the same way rather than minting a budget per junk value.
 */
export function clientAddress(req: IncomingMessage, trusted: (socket: Socket) => boolean): string {
  const connection = req.socket.remoteAddress ?? 'unknown'
  if (!trusted(req.socket)) return connection
  const header = req.headers['x-real-ip']
  return typeof header === 'string' && isIP(header) ? header : connection
}

// ─── Plumbing ─────────────────────────────────────────────

type Body = { ok: true; bytes: Buffer } | { ok: false; status: number; error: string }

/**
 * Reads a request body, refusing anything over `limit` twice over: the declared
 * Content-Length is rejected before a byte is buffered, and the running byte count is
 * rejected before the buffer completes — so a lying (or absent) Content-Length costs the
 * server one chunk past the cap, not a 20MB allocation it never wanted.
 *
 * Past the cap the stream is paused and the buffer dropped; {@link failBody} answers and
 * then hangs up, so the rest of an upload we already refused is never read.
 */
function readBody(req: IncomingMessage, limit: number): Promise<Body> {
  const tooLarge: Body = { ok: false, status: 413, error: `body exceeds the ${limit} byte limit` }

  const declared = Number(req.headers['content-length'])
  if (Number.isFinite(declared) && declared > limit) return Promise.resolve(tooLarge)

  return new Promise<Body>((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > limit) {
        chunks.length = 0
        req.pause()
        resolve(tooLarge)
        return
      }
      chunks.push(chunk)
    })
    // Bytes, not text: an image body decoded as UTF-8 and re-encoded is a different image.
    req.on('end', () => resolve({ ok: true, bytes: Buffer.concat(chunks) }))
    req.on('error', () => resolve({ ok: false, status: 400, error: 'request aborted' }))
  })
}

/**
 * Answers a body that could not be read. A 413 also hangs up: the sender is mid-upload with
 * megabytes still to come, and reading them to the end is doing exactly the work the cap
 * exists to refuse. `readBody` has already paused the stream, so nothing further is read
 * either way; this closes the connection it was arriving on.
 *
 * The close is a FIN and not a `destroy()`, and the difference matters: destroying a socket
 * that still has an unread request body in its receive buffer resets the connection, and the
 * reset overtakes the 413 — the client is left with a dead socket and no idea why. Ending it
 * once the response has flushed delivers the reason and then goes.
 *
 * ponytail: a client that ignores the FIN and keeps writing holds one stalled socket (it
 * cannot make progress — nobody is reading) until Node's requestTimeout reaps it. That is
 * far cheaper than draining the upload, and the place to tighten it is that timeout.
 */
function failBody(req: IncomingMessage, res: ServerResponse, body: Extract<Body, { ok: false }>): void {
  if (body.status !== 413) return json(res, body.status, { error: body.error })

  // We are the ones hanging up, so the abort that follows is ours and not news. Without
  // these it surfaces as an unhandled 'error' on a stream nobody is listening to any more,
  // which is a process-level crash caused by a request the server deliberately refused.
  req.on('error', () => {})
  res.on('error', () => {})

  const payload = JSON.stringify({ error: body.error })
  res.writeHead(413, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    connection: 'close',
  })
  res.end(payload, () => req.socket.end())
}

/** Small JSON body, or null when it has already answered the request. */
async function readJson(
  req: IncomingMessage,
  res: ServerResponse,
  limit = JSON_BODY_LIMIT,
): Promise<Record<string, unknown> | null> {
  const body = await readBody(req, limit)
  if (!body.ok) {
    failBody(req, res, body)
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(body.bytes.toString('utf8') || '{}')
  } catch {
    json(res, 400, { error: 'body must be JSON' })
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    json(res, 400, { error: 'body must be a JSON object' })
    return null
  }
  return parsed as Record<string, unknown>
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

/**
 * CORS is wide open on purpose: this is a self-hosted server whose client is served from
 * another port in dev and, later, from inside a Discord iframe (D9). There is no cookie
 * and no ambient credential to protect — every route is authorized by a header the browser
 * only attaches when the client deliberately does. Narrow it when there is a deployment
 * story to narrow it to.
 */
function cors(res: ServerResponse): void {
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-allow-methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS')
  res.setHeader('access-control-allow-headers', 'authorization, content-type')
}

/** A non-empty trimmed string, or null — the only two things a caller wants to branch on. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed === '' ? null : trimmed
}
