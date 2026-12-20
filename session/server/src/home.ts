// Table home: `POST /api/home` answers, in one call, how every campaign a browser runs and
// every seat it holds is doing. http.ts reads the body and spends the budget; this file
// checks each token and says what that token may know.

import type {
  HOME_MAX_ENTRIES as SHARED_MAX_ENTRIES,
  HomeDmAnswer,
  HomeEntry,
  HomeExpired,
  HomeRequest,
  HomeResponse,
  HomeSavedSeat,
  HomeSeatAnswer,
} from '@dnd/core/src/shared/home'
import { ownPcOf, type TokensState } from '@dnd/mechanics/tokens'
import { verifyToken, type TokenClaims } from './auth'
import type { Identity, SessionRow, Stores } from './db/stores'
import type { SessionManager } from './ws/SessionManager'

// D3: types only from @dnd/core, so the cap is written here too; its type is the shared
// constant's, so the two cannot drift apart without a type error.
const HOME_MAX_ENTRIES: typeof SHARED_MAX_ENTRIES = 20

/** The most saved seats one campaign's answer lists; nothing else in the table caps a roster. */
const HOME_MAX_SEATS = 24

export interface HomeDeps {
  hmacSecret: string
  stores: Stores
  sessionManager: Pick<SessionManager, 'seatsOf'>
  /** Whether `POST /api/join` lets a seat sit at this campaign's table by name (http.ts). */
  namesWelcome: (campaignId: string) => boolean
}

/** The request as sent, or a sentence saying what is wrong with it. */
export function parseHomeRequest(body: Record<string, unknown>): HomeRequest | string {
  const dm = entries(body.dm)
  const seats = entries(body.seats)
  if (!dm || !seats) return 'dm and seats must be lists of {campaignId, token}'
  if (dm.length > HOME_MAX_ENTRIES || seats.length > HOME_MAX_ENTRIES) {
    return `at most ${HOME_MAX_ENTRIES} campaigns and ${HOME_MAX_ENTRIES} seats`
  }
  return { dm, seats }
}

function entries(value: unknown): HomeEntry[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value)) return null
  const out: HomeEntry[] = []
  for (const item of value) {
    const { campaignId, token } = (item ?? {}) as Record<string, unknown>
    if (typeof campaignId !== 'string' || typeof token !== 'string') return null
    out.push({ campaignId, token })
  }
  return out
}

/** One answer per entry, and how many tokens were refused. */
export function answerHome(deps: HomeDeps, request: HomeRequest): { response: HomeResponse; refused: number } {
  let refused = 0
  const expired = (campaignId: string): HomeExpired => {
    refused++
    return { campaignId, state: 'expired' }
  }
  const dm = request.dm.map((entry): HomeDmAnswer => {
    const held = holder(deps, entry)
    // The row wins over the claim, as on every DM route: only a DM seat learns the DM's view.
    if (!held || held.identity.role !== 'dm') return expired(entry.campaignId)
    const campaign = deps.stores.campaigns.get(entry.campaignId)
    if (!campaign) return expired(entry.campaignId)
    const session = deps.stores.sessions.getActiveByCampaign(entry.campaignId)
    const connected = session ? deps.sessionManager.seatsOf(session.id).filter((p) => p.connected && p.role === 'player' && !p.service) : []
    const known = {
      campaignId: entry.campaignId,
      campaignName: campaign.name,
      ...(campaign.cover_asset_id ? { coverAssetId: campaign.cover_asset_id } : {}),
      lastPlayedAt: lastPlayed(deps, entry.campaignId),
      seats: savedSeats(deps, entry.campaignId, new Set(connected.map((p) => p.identityId))),
    }
    if (!session) return { ...known, state: 'idle' }
    const scene = sceneOf(deps, session)
    return {
      ...known,
      state: 'live',
      sessionId: session.id,
      inviteCode: session.invite_code,
      started: session.started === 1,
      ...(scene ? { sceneName: scene.name, mapId: scene.map_id } : {}),
      atTable: connected.map((p) => p.name),
    }
  })
  const seats = request.seats.map((entry): HomeSeatAnswer => {
    const held = holder(deps, entry)
    if (!held) return expired(entry.campaignId)
    const campaign = deps.stores.campaigns.get(entry.campaignId)
    if (!campaign) return expired(entry.campaignId)
    const dmName = deps.stores.identities.findByCampaignAndRole(entry.campaignId, 'dm')?.name
    const tokens = deps.stores.moduleState.get(entry.campaignId, 'tokens') as TokensState | undefined
    // Only the seat's own character, drawn the way the lobby's seat card draws it.
    const character = tokens ? ownPcOf(tokens, held.identity.id) : undefined
    const known = {
      campaignId: entry.campaignId,
      campaignName: campaign.name,
      ...(campaign.cover_asset_id ? { coverAssetId: campaign.cover_asset_id } : {}),
      ...(dmName ? { dmName } : {}),
      ...(character?.name ? { characterName: character.name } : {}),
      ...(character?.imageAssetId ? { characterAssetId: character.imageAssetId } : {}),
      ...(character?.ring ? { characterRing: character.ring } : {}),
    }
    // The table this seat can sit at: its own while it runs, the way the socket finds it.
    const own = held.claims.sessionId ? deps.stores.sessions.get(held.claims.sessionId) : undefined
    let session = own && own.active === 1 && own.campaign_id === entry.campaignId ? own : undefined
    if (!session) {
      // Over (or an unbound token): whatever the campaign runs now, if this seat could sit down
      // there the way the join page's Continue as does it. A Discord seat goes back through
      // Discord sign-in; any other goes back by name, which `POST /api/join` refuses on a table
      // that asks for Discord.
      const live = deps.stores.sessions.getActiveByCampaign(entry.campaignId)
      if (live && (held.identity.discord_id !== null || deps.namesWelcome(entry.campaignId))) session = live
    }
    if (!session) return { ...known, state: 'ended' }
    // `resolveCode`'s rule: the scene once the table has started, or while its lobby shows it.
    const scene = session.started === 1 || session.lobby_shows_scene === 1 ? sceneOf(deps, session) : undefined
    return {
      ...known,
      state: 'live',
      sessionId: session.id,
      inviteCode: session.invite_code,
      started: session.started === 1,
      ...(scene ? { sceneName: scene.name, mapId: scene.map_id } : {}),
    }
  })
  return { response: { dm, seats }, refused }
}

/**
 * The identity a token names, checked the way the socket checks it (a token this server
 * signed, not run out, for this campaign, of a seat that exists and is not banned). Whether
 * its table is still running is not asked here: that is the answer, not a refusal.
 */
function holder(deps: HomeDeps, entry: HomeEntry): { identity: Identity; claims: TokenClaims } | null {
  const claims = verifyToken(deps.hmacSecret, entry.token)
  if (!claims || claims.campaignId !== entry.campaignId) return null
  const identity = deps.stores.identities.get(claims.identityId)
  if (!identity || identity.banned === 1 || identity.campaign_id !== entry.campaignId) return null
  return { identity, claims }
}

/**
 * The campaign's player seats as its DM's opened campaign lists them: unbanned people only (not
 * the DM's seat, not the bot's), the most recently seen first, at most `HOME_MAX_SEATS`.
 */
function savedSeats(deps: HomeDeps, campaignId: string, connected: Set<string>): HomeSavedSeat[] {
  const tokens = deps.stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined
  return deps.stores.identities
    .listByCampaign(campaignId)
    .filter((i) => i.role === 'player' && i.banned !== 1 && i.service !== 1)
    .sort((a, b) => (b.last_seen ?? 0) - (a.last_seen ?? 0))
    .slice(0, HOME_MAX_SEATS)
    .map((i) => {
      const characterName = tokens ? ownPcOf(tokens, i.id)?.name : undefined
      return { id: i.id, name: i.name, ...(characterName ? { characterName } : {}), atTable: connected.has(i.id) }
    })
}

/** The live table's scene: the active one, else the campaign's first, as `resolveCode` picks. */
function sceneOf(deps: HomeDeps, session: SessionRow) {
  const sceneId = session.active_scene_id ?? deps.stores.scenes.listByCampaign(session.campaign_id)[0]?.id
  return sceneId ? deps.stores.scenes.get(sceneId) : undefined
}

/** The last moment the campaign's record shows a table in play, or null for none. */
function lastPlayed(deps: HomeDeps, campaignId: string): number | null {
  const summaries = deps.stores.journal.summaries(campaignId)
  return summaries.length > 0 ? Math.max(...summaries.map((s) => s.last_at)) : null
}
