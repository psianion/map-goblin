// The tokens module (§2.2, D5/D10/D12/D13). One persisted row per campaign holds both the
// library (campaign-scoped) and every placed instance keyed by scene — which is what makes
// "positions remembered per map" free.
//
// Role gating is data: the registry checks `commands[action]` before the handler runs, so
// everything below is the *extra* validation — ownership, ids, field caps, snap.

import { ANY_ROLE, type GameModule, type ModuleContext, type Viewer } from '../contract'
import { refusal as refusalText } from '../doors/types'
import { fanAround } from './fan'
import { sightPartyIds } from './links'
import { copyRing, highestNumber, numberedName } from './names'
import { carriedStart, createReach, notYourTurn, tooFar, withinTurn } from './speed'
import { besideParty, cellKey, levelSpotOf, partySpots, standsAt, targetLevel } from './party'
import {
  CLEAR_EFFECTS,
  LEVEL_SPOT_FULL,
  NO_LEVEL_SPOT,
  NO_OWN_PC,
  NO_PC_SPOT,
  NOT_YOUR_TURN,
  PC_ALREADY_OWNED,
  PC_OTHER_SHEET,
  PC_TAKEN,
  PLAYER_PCS_OFF,
  SHEET_NOT_LINKED,
  SIZE_CELLS,
  TOO_FAR,
} from './types'
import type {
  FightOf,
  LevelFilterOf,
  PartyStartArea,
  SceneVision,
  TableOf,
  TerrainOf,
  Token,
  TokenDef,
  TokenEffect,
  TokenSheet,
  TokensState,
  TurnStart,
  VisionOf,
} from './types'
import {
  DISPOSITIONS,
  HP_VISIBILITY,
  ID_MAX,
  KINDS,
  LIBRARY_MAX,
  NAME_MAX,
  NAMEPLATES,
  Reject,
  ROUNDS_MAX,
  SCENE_TOKENS_MAX,
  SIZES,
  EFFECT_NAME_MAX,
  EFFECTS_MAX,
  bad,
  bool,
  occupyRefusal,
  denied,
  num,
  obj,
  oneOf,
  parseAc,
  parseBonusKey,
  parseClasses,
  parseConcentration,
  parseCondition,
  parseDeathSaves,
  parseDefFields,
  parseExhaustion,
  parseHp,
  parseSheetLevel,
  SHEET_ID_MAX,
  sheetConditions,
  parseLight,
  parseSheet,
  parseSheetStats,
  mergeSeen,
  seenKeys,
  TYPED_BONUSES_MAX,
  normalizeTokenDef,
  parseSight,
  parseSpeed,
  parseStep,
  parseTypedBonus,
  parsePassive,
  parseRing,
  snap,
  str,
} from './validate'
import { HP_MAX } from '../initiative/types'

export * from './fan'
export * from './links'
export * from './party'
export * from './speed'
export * from './types'
export * from './walk'
// The client snaps optimistically during a drag (§2.4.6) against the same function the
// server validates with — one rule, one implementation.
export { snap } from './validate'
// The place preview shows the ring the next copy will get, counted as `place` counts it.
export { COPY_RINGS, copyRing, highestNumber, numberedName } from './names'
// Table v2: A's server code reads old rows through this; the client shows defaults through it.
export { normalizeTokenDef } from './validate'
// The sheet link: the server's portrait copy fetches only what this allows.
export { dndBeyondAddress } from './validate'

type Ctx = ModuleContext<TokensState>
type Payload = Record<string, unknown>

/**
 * Fields `update` accepts; players get {@link PLAYER_FIELDS} alone (D10 + the Beyond20 link,
 * and table v2's name, art and nameplate of a token they own).
 *
 * P4 adds `sight` and `light`, and adding them here is the *whole* of their access control:
 * the guard below refuses a non-DM any field outside the player list, so a player cannot
 * grant their own token darkvision, a torch or more hit points by editing the token they
 * legitimately own.
 */
const UPDATE_FIELDS = [
  'name',
  'size',
  'disposition',
  'elevation',
  'z',
  'sight',
  'light',
  'sheet',
  'elevationPinned',
  'imageAssetId',
  'nameplate',
  'kind',
  'hp',
  'ac',
  'speed',
  'speedOverride',
  'passive',
  'showHp',
  'ring',
] as const
const PLAYER_FIELDS: readonly string[] = ['name', 'sheet', 'imageAssetId', 'nameplate', 'ring']

/** Refusal prefixes for a player's move while the DM holds the table (table v2). */
export const TABLE_PAUSED = 'table-paused'
export const MOVEMENT_LOCKED = 'movement-locked'

/** How many tokens one damage/heal/condition/gather command may name. */
export const TARGETS_MAX = 50

let minted = 0
const mintId = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}${(minted++).toString(36)}${Math.random().toString(36).slice(2, 6)}`

/**
 * S3 hands this module the fog: `visionOf` is the server's per-scene view of what the
 * player role may see and stand in (S3 D3/D8), the same shape `fogModule(roomsOf)` and
 * `doorsModule(doorsOf)` take their map lookups in. The default answers "no fog anywhere",
 * which is the S2 behaviour and what a scene with no authored rooms gets anyway.
 */
export function tokensModule(
  visionOf: VisionOf = () => null,
  levelFilterOf: LevelFilterOf = () => null,
  terrainOf: TerrainOf = () => null,
  tableOf: TableOf = () => null,
  fightOf: FightOf = () => null,
): GameModule<TokensState> {
  const reachOf = createReach()
  return {
    name: 'tokens',
    commands: {
      'library-upsert': ['dm'],
      'library-delete': ['dm'],
      place: ['dm'],
      move: ANY_ROLE,
      update: ANY_ROLE,
      hide: ['dm'],
      delete: ['dm'],
      claim: ['player'],
      assign: ['dm'],
      'set-sight-link': ['dm'],
      'set-token-level': ['dm'],
      // Table v2. A player may damage or heal only a token they own (their Character sheet's
      // quick buttons); everything else here is the DM's.
      damage: ANY_ROLE,
      heal: ANY_ROLE,
      'set-condition': ['dm'],
      'set-effect': ['dm'],
      gather: ['dm'],
      // Table lobby pass: a seat's own character, picked or made, and the party start area.
      'pc-claim': ['player'],
      'pc-create': ['player'],
      'pc-update': ['player'],
      'pc-release': ['player'],
      'set-party-start': ['dm'],
      'place-pc': ['dm'],
      // Where tokens land on each level, and the tokens brought there.
      'set-level-spot': ['dm'],
      bring: ['dm'],
      // The D&D Beyond sheet link: only the seat's own browser links or updates its character.
      'pc-link-sheet': ['player'],
      'pc-sync-sheet': ['player'],
      'pc-unlink-sheet': ['player'],
      'pc-set-bonus': ['player'],
      // The DM for any character at 0 hit points, a player for their own.
      'set-death-saves': ANY_ROLE,
      'clear-concentration': ['dm'],
    },
    initialState: { library: {}, byScene: {} },

    handler(action, payload, ctx) {
      try {
        run(action, obj(payload ?? {}, 'payload'), ctx, visionOf, terrainOf, tableOf, fightOf)
      } catch (err) {
        if (err instanceof Reject) return { code: err.code, message: err.message }
        throw err
      }
    },

    forgetScene(state, sceneId) {
      if (!(sceneId in state.byScene) && !state.partyStart?.[sceneId] && !state.levelSpots?.[sceneId]) return state
      state = withoutTurnStart(state, sceneId)
      const byScene = { ...state.byScene }
      delete byScene[sceneId]
      const partyStart = { ...state.partyStart }
      delete partyStart[sceneId]
      if (!state.levelSpots) return { ...state, byScene, partyStart }
      const levelSpots = { ...state.levelSpots }
      delete levelSpots[sceneId]
      return { ...state, byScene, partyStart, levelSpots }
    },

    // Every token on the scene goes, PCs included; the library, the party start area and the
    // levels' spots stay.
    resetScene(state, sceneId) {
      if (!(sceneId in state.byScene)) return state
      const byScene = { ...state.byScene }
      delete byScene[sceneId]
      return { ...withoutTurnStart(state, sceneId), byScene }
    },

    // D4: a hidden token is dropped whole for non-DMs — its position is exactly what must
    // not leak, so filtering fields would not be enough. S3 stacks the fog rule on top:
    // a token in a room the party cannot currently see goes the same way. Pure and
    // idempotent: dropping tokens from a state with none left to drop is a no-op.
    //
    // Table v2 stacks `showHp` on what survives: hit points (and the armour class beside
    // them) leave only for the seats the token's setting names.
    redact(state, viewer) {
      const reach: NonNullable<TokensState['reach']> = {}
      if (viewer.role === 'dm') {
        // Whole, with the reach of the token whose turn it is.
        for (const [sceneId, start] of Object.entries(state.turnStart ?? {})) {
          const token = state.byScene[sceneId]?.[start.tokenId]
          if (!token || fightOf(sceneId)?.turnTokenId !== token.id) continue
          const ground = visionOf(sceneId, viewer)?.walkGround?.(token)
          if (ground) reach[token.id] = reachOf(ground, token, start, true)
        }
        return Object.keys(reach).length > 0 ? { ...state, reach } : state
      }
      const library = redactLibrary(state.library, viewer)
      // The party start area is the DM's: a player is told where the party stands at Start. So are
      // the levels' spots.
      // And where a turn began, which may be where a hidden token stood.
      let dropped =
        library !== state.library || state.partyStart !== undefined || state.levelSpots !== undefined || state.turnStart !== undefined
      const byScene: TokensState['byScene'] = {}
      for (const [sceneId, tokens] of Object.entries(state.byScene)) {
        const scene = visionOf(sceneId, viewer)
        // Levels: a seat sees only the tokens on the level it is looking at, its own included.
        const onLevel = levelFilterOf(sceneId, viewer)
        // P4 §4 — "yours" is the closure of the tokens you claimed over the DM's sight links,
        // so a familiar you were handed is as exempt from the fog as the scout it follows.
        const mine = sightPartyIds(
          Object.values(tokens),
          (token) => token.ownerId === viewer.identityId,
        )
        const visible: Record<string, Token> = {}
        for (const [id, token] of Object.entries(tokens)) {
          if (token.hidden || (onLevel && !onLevel(token.levelId)) || !inSight(token, scene, mine)) dropped = true
          else visible[id] = token
        }
        // A link is a token *id*, so a surviving token's `sharesSightWith` is a list of names
        // — and one of them can name a token this viewer was never handed (the hidden familiar,
        // the scout in the unseen room). That is the same leak dropping the token whole was for,
        // so the edges are trimmed to the survivors. Second pass rather than one: whether a link
        // survives is only answerable once the whole scene has been decided.
        for (const [id, token] of Object.entries(visible)) {
          const links = token.sharesSightWith
          if (!links) continue
          const kept = links.filter((other) => other in visible)
          if (kept.length === links.length) continue
          dropped = true
          const trimmed = { ...token }
          if (kept.length === 0) delete trimmed.sharesSightWith
          else trimmed.sharesSightWith = kept
          visible[id] = trimmed
        }
        for (const [id, token] of Object.entries(visible)) {
          const kept = withoutStats(withoutHp(token, viewer, token.ownerId), viewer, token.ownerId)
          if (kept === token) continue
          dropped = true
          visible[id] = kept
        }
        byScene[sceneId] = visible
        // The speed limit's highlight, for this seat's own tokens in the turn order: from the
        // turn's start on its turn, a look ahead from where it stands off it.
        const fight = scene?.walkGround ? fightOf(sceneId) : null
        if (!fight) continue
        for (const token of Object.values(visible)) {
          if (token.ownerId !== viewer.identityId || !fight.tokenIds.has(token.id)) continue
          const ground = scene!.walkGround!(token)
          if (!ground) continue
          const start = fight.turnTokenId === token.id ? turnStartOf(state, sceneId, token) : null
          reach[token.id] = reachOf(ground, token, start, false)
          dropped = true
        }
      }
      if (!dropped) return state
      const out: TokensState = { ...state, byScene, library }
      delete out.partyStart
      delete out.levelSpots
      delete out.turnStart
      if (Object.keys(reach).length > 0) out.reach = reach
      return out
    },
  }
}

/**
 * `showHp` for one viewer: `all` keeps the pool for everyone, `dm` (the default, also for rows
 * that predate the field) and `owner` keep it for the owning seat only. AC goes with it, as the
 * other number behind the DM's screen. The owner always gets their own numbers (F25): a
 * character sheet without its own hit points and armour class is no sheet. Same object back
 * when nothing is cut. Temporary hit points ride inside `hp`; death saves go with it too.
 */
function withoutHp<T extends TokenDef>(token: T, viewer: Viewer, ownerId: string | null | undefined): T {
  if (token.hp === undefined && token.ac === undefined && token.deathSaves === undefined) return token
  const show = token.showHp ?? 'dm'
  if (show === 'all' || (ownerId != null && ownerId === viewer.identityId)) return token
  const cut = { ...token }
  delete cut.hp
  delete cut.ac
  delete cut.deathSaves
  return cut
}

/** The sheet's numbers (`sheet.stats`) and the typed bonuses go to the DM and the character's own seat only. */
function withoutStats<T extends TokenDef>(token: T, viewer: Viewer, ownerId: string | null | undefined): T {
  if ((!token.sheet?.stats && !token.bonuses) || (ownerId != null && ownerId === viewer.identityId)) return token
  const cut = { ...token }
  delete cut.bonuses
  if (cut.sheet?.stats) {
    cut.sheet = { ...cut.sheet }
    delete cut.sheet.stats
  }
  return cut
}

/** The library under the same `showHp` rule, a PC def's owner standing in for a token's. */
function redactLibrary(library: TokensState['library'], viewer: Viewer): TokensState['library'] {
  let touched = false
  const out: TokensState['library'] = {}
  for (const [id, def] of Object.entries(library)) {
    const kept = withoutStats(withoutHp(def, viewer, def.ownerIdentityId), viewer, def.ownerIdentityId)
    if (kept !== def) touched = true
    out[id] = kept
  }
  return touched ? out : library
}

/**
 * D7 — your own claimed token is always visible, wherever the DM puts the dark. P4 widens
 * "own" to `mine`, the sight-link closure of the viewer's claimed tokens (`sightParty`).
 */
function inSight(token: Token, scene: SceneVision | null, mine: ReadonlySet<string>): boolean {
  if (!scene || mine.has(token.id)) return true
  // Fog rework: the one rule. A token is sent when it stands on ground the players have, on
  // its own level — everywhere with fog off, cleared cells with fog on.
  return scene.known(token.levelId, token.x, token.y)
}

function run(
  action: string,
  p: Payload,
  ctx: Ctx,
  visionOf: VisionOf,
  terrainOf: TerrainOf,
  tableOf: TableOf,
  fightOf: FightOf,
): void {
  switch (action) {
    case 'library-upsert':
      return libraryUpsert(p, ctx, visionOf, terrainOf, tableOf)
    case 'library-delete':
      return libraryDelete(p, ctx)
    case 'place':
      return place(p, ctx, visionOf, terrainOf)
    case 'spawn':
      return spawn(p, ctx)
    case 'move':
      return move(p, ctx, visionOf, terrainOf, tableOf, fightOf)
    case 'turn-start':
      return beginTurn(p, ctx)
    case 'update':
      return update(p, ctx, terrainOf)
    case 'hide':
      return hide(p, ctx)
    case 'reveal':
      return reveal(p, ctx)
    case 'delete':
      return remove(p, ctx)
    case 'claim':
      return claim(p, ctx)
    case 'assign':
      return assign(p, ctx)
    case 'set-sight-link':
      return setSightLink(p, ctx)
    case 'set-token-level':
      return setTokenLevel(p, ctx, visionOf)
    case 'damage':
      return changeHp(p, ctx, -1)
    case 'heal':
      return changeHp(p, ctx, 1)
    case 'set-condition':
      return setCondition(p, ctx)
    case 'set-effect':
      return setEffect(p, ctx)
    case 'gather':
      return gather(p, ctx, visionOf, terrainOf)
    case CLEAR_EFFECTS:
      return clearEffects(p, ctx)
    case 'tick-effects':
      return tickEffects(p, ctx)
    case 'pc-claim':
      return pcClaim(p, ctx)
    case 'pc-create':
      return pcCreate(p, ctx, tableOf)
    case 'pc-update':
      return pcUpdate(p, ctx)
    case 'pc-release':
      return pcRelease(ctx)
    case 'set-party-start':
      return setPartyStart(p, ctx)
    case 'place-pc':
      return placePc(p, ctx, visionOf, terrainOf)
    case 'set-level-spot':
      return setLevelSpot(p, ctx)
    case 'bring':
      return bring(p, ctx, visionOf, terrainOf)
    case 'pc-link-sheet':
      return pcLinkSheet(p, ctx, tableOf)
    case 'pc-sync-sheet':
      return pcSyncSheet(p, ctx)
    case 'pc-unlink-sheet':
      // Death saves and concentration came from the sheet and go with it; temporary hit points stay.
      return writeIfChanged(ctx, requireOwnPc(ctx), { sheet: undefined, deathSaves: undefined, concentration: undefined })
    case 'pc-set-bonus':
      return pcSetBonus(p, ctx)
    case 'set-death-saves':
      return setDeathSaves(p, ctx)
    case COUNT_DEATH_SAVE:
      return countDeathSave(p, ctx)
    case 'clear-concentration':
      return clearConcentration(p, ctx)
    default:
      bad(`tokens has no action '${action}'`)
  }
}

/** Payload scene, else the table's active scene; a command with neither is nonsense. */
function sceneOf(p: Payload, ctx: Ctx): string {
  const sceneId = p.sceneId === undefined ? ctx.activeSceneId : str(p.sceneId, 'sceneId', ID_MAX)
  if (!sceneId) bad('no sceneId in the payload and no active scene')
  return sceneId
}

function find(p: Payload, ctx: Ctx): { sceneId: string; token: Token } {
  const sceneId = sceneOf(p, ctx)
  const id = str(p.id, 'id', ID_MAX)
  const token = ctx.state.byScene[sceneId]?.[id]
  // A hidden token does not exist for players — redact drops it whole, and the command
  // layer must answer the same, or a forged move/update/claim on a remembered id would
  // confirm it is still there and keep server-side control of it. The message does not
  // echo the id either: a hidden token's id appears in ZERO player-bound frames, no
  // exceptions — that absolute is what the fog gate greps for.
  if (!token || (token.hidden && ctx.sender.role !== 'dm')) {
    bad('no such token in that scene')
  }
  return { sceneId, token }
}

function put(ctx: Ctx, sceneId: string, token: Token): void {
  const { state } = ctx
  ctx.setState({
    ...state,
    byScene: { ...state.byScene, [sceneId]: { ...state.byScene[sceneId], [token.id]: token } },
  })
}

function libraryUpsert(p: Payload, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf, tableOf: TableOf): void {
  const { state } = ctx
  const id = p.id === undefined ? mintId('def') : str(p.id, 'id', ID_MAX)
  const base = state.library[id]
  if (!base && Object.keys(state.library).length >= LIBRARY_MAX) bad('the token library is full')
  const def: TokenDef = { id, ...parseDefFields(p, base) }
  ctx.setState({
    ...state,
    library: { ...state.library, [id]: def },
    // Issue #94 finding 4 — a def edit is meant to reach the table: the def-owned fields it
    // changed (never id/name) are carried onto tokens already placed from it. A brand new
    // def (`base` unset) has nothing placed from it yet, so there is nothing to walk.
    byScene: base ? propagateDefEdit(state.byScene, def, base) : state.byScene,
  })
  // Finishing pass 12.1: a character handed to a seat on a started table joins the party on the
  // live scene, as Start would have put it. With nowhere to stand it stays off the map, and the
  // DM's roster offers "Put on the map", which says why.
  const handed = def.kind === 'pc' && !!def.ownerIdentityId && def.ownerIdentityId !== base?.ownerIdentityId
  const sceneId = ctx.activeSceneId
  if (!handed || !sceneId || !tableOf({ campaignId: ctx.campaignId, sessionId: ctx.sessionId })?.started) return
  if (Object.values(ctx.state.byScene[sceneId] ?? {}).some((t) => t.defId === id)) return
  placeBesideParty(def, sceneId, ctx, visionOf, terrainOf)
}

/** The def's fields a placed copy takes over when an edit changes them. Conditions, effects and the
 *  current hit points are the instance's own (the fight happened to this goblin, not to the type). */
const DEF_FIELDS = [
  'imageAssetId',
  'size',
  'disposition',
  'sight',
  'light',
  'packAsset',
  'kind',
  'nameplate',
  'showHp',
  'ac',
  'speed',
  'passive',
  'ring',
  'ownerIdentityId',
  'ownerName',
] as const

/** Carry an edit from `was` to `def` onto every instance placed from it: the def-owned fields whose
 *  value changed, so what was set on one token stays set: the pool and who holds the token too.
 *  Instance-only fields (position, elevation, z, hidden, sharesSightWith, sheet) stay. */
function propagateDefEdit(byScene: TokensState['byScene'], def: TokenDef, was: TokenDef): TokensState['byScene'] {
  // A row from before table v2 lacks fields the edit fills with their defaults: no change.
  const before = normalizeTokenDef(was)
  const carried = DEF_FIELDS.filter((key) => !sameValue(before[key], def[key]))
  const poolChanged = before.hp?.max !== def.hp?.max
  const ownerChanged = before.ownerIdentityId !== def.ownerIdentityId
  const out: TokensState['byScene'] = {}
  for (const [sceneId, tokens] of Object.entries(byScene)) {
    const nextTokens: Record<string, Token> = {}
    for (const [tokenId, token] of Object.entries(tokens)) {
      if (token.defId !== def.id) {
        nextTokens[tokenId] = token
        continue
      }
      const next = { ...token } as Token & Record<string, unknown>
      for (const key of carried) {
        // An edit that drops a field (pack art, a ring) drops it from the placed copy too.
        if (def[key] === undefined) delete next[key]
        else (next as Record<string, unknown>)[key] = def[key]
      }
      // A new pool size reaches the placed copy; the damage it has taken does not heal.
      if (poolChanged && !def.hp) delete next.hp
      else if (poolChanged && def.hp && next.hp?.max !== def.hp.max) {
        const taken = next.hp ? next.hp.max - next.hp.current : 0
        const temp = next.hp?.temp
        next.hp = { max: def.hp.max, current: Math.max(0, def.hp.max - taken), ...(temp ? { temp } : {}) }
        // Lifted above 0 by the bigger pool, the death saves are over.
        if (next.hp.current > 0) delete next.deathSaves
      }
      // A PC def handed to a player hands its placed tokens over too.
      if (ownerChanged && def.ownerIdentityId) next.ownerId = def.ownerIdentityId
      // A PC taken back takes back the tokens its old seat held.
      else if (ownerChanged && was.ownerIdentityId && next.ownerId === was.ownerIdentityId) next.ownerId = null
      nextTokens[tokenId] = next
    }
    out[sceneId] = nextTokens
  }
  return out
}

function libraryDelete(p: Payload, ctx: Ctx): void {
  const { state } = ctx
  const id = str(p.id, 'id', ID_MAX)
  if (!state.library[id]) bad(`no token def '${id}'`)
  const library = { ...state.library }
  delete library[id]
  // D12: placed instances already carry their own copy of the fields and keep their (now
  // dangling) defId — deleting a def never removes something from the table.
  ctx.setState({ ...state, library })
}

/**
 * Where a token stands, as a height: the ground's answer at its centre unless the DM pinned
 * one on its card (plan §7). Unchanged on a scene with no terrain.
 */
function grounded(token: Token, sceneId: string, terrainOf: TerrainOf): Token {
  if (token.elevationPinned) return token
  const terrain = terrainOf(sceneId)
  if (!terrain) return token
  const elevation = terrain.elevationAt(token.x, token.y, token.levelId)
  return elevation === token.elevation ? token : { ...token, elevation }
}

/** Why a character is not put on a scene a second time. */
const alreadyPlaced = (def: TokenDef): string => `${def.name} is already on the map`

function place(p: Payload, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf): void {
  const { state } = ctx
  const sceneId = sceneOf(p, ctx)
  if (Object.keys(state.byScene[sceneId] ?? {}).length >= SCENE_TOKENS_MAX) bad('this scene is full')

  const defId = p.defId === undefined || p.defId === null ? null : str(p.defId, 'defId', ID_MAX)
  let base: TokenDef | undefined
  if (defId !== null) {
    base = state.library[defId]
    if (!base) bad(`no token def '${defId}'`)
  }
  const onScene = Object.values(state.byScene[sceneId] ?? {})
  // A character stands on a scene once.
  if (base?.kind === 'pc' && onScene.some((t) => t.defId === defId)) bad(alreadyPlaced(base))

  const fields = parseDefFields(p, base)
  // From the library, a name the scene already has takes the next number and that copy's ring; a
  // character keeps its own.
  if (base && base.kind !== 'pc') {
    const highest = highestNumber(fields.name, onScene.map((t) => t.name))
    if (highest > 0) {
      fields.name = numberedName(fields.name, highest + 1)
      fields.ring = copyRing(highest + 1)
    }
  }
  const token: Token = {
    id: mintId('tok'),
    ...fields,
    defId,
    x: snap(num(p.x, 'x'), fields.size),
    y: snap(num(p.y, 'y'), fields.size),
    elevation: p.elevation === undefined ? 0 : num(p.elevation, 'elevation'),
    // An elevation named at placement is the DM's word, kept until unpinned.
    ...(p.elevation === undefined ? {} : { elevationPinned: true }),
    z: p.z === undefined ? 0 : num(p.z, 'z'),
    hidden: p.hidden === undefined ? false : bool(p.hidden, 'hidden'),
    // Absent ⇒ Level 1, the map's last stored level (`tokenLevelId`), as `set-level` with null.
    ...(p.levelId === undefined ? {} : { levelId: str(p.levelId, 'levelId', ID_MAX) }),
    // A PC def names its player; the token placed from it is theirs from the start.
    ownerId: fields.ownerIdentityId ?? null,
  }
  const at = { x: token.x, y: token.y }
  const refusal = occupyRefusal(token, at, visionOf(sceneId), ctx.sender.role)
  if (refusal) bad(refusal)
  put(ctx, sceneId, grounded(token, sceneId, terrainOf))
}

/**
 * Internal only — deliberately absent from `commands`, exactly like `triggers.event`: the
 * one caller is the server materializing a fired encounter (`applyEncounter`), never a
 * socket. Trusted accordingly: no occupancy refusal (an authored ambush spawns where the
 * DM anchored it, revealed or not) and ids come from the caller so the initiative seed can
 * reference the same tokens. A full scene clamps — spawn what fits, never break the
 * cascade that fired the trigger. A `levelId` stands every token on that level (the
 * encounter's room's); absent leaves them on Level 1.
 *
 * Every token is spawned hidden; `revealOnBegin` marks them to be shown when the fight begins
 * (`reveal`). A monster whose `base` name is a library type's is placed from that type, with the
 * key's own art and HP first; it stays hostile, a monster, and under its numbered name, whose
 * number picks its ring as it does in `place`.
 */
function spawn(p: Payload, ctx: Ctx): void {
  const { state } = ctx
  const sceneId = sceneOf(p, ctx)
  if (!Array.isArray(p.tokens) || p.tokens.length === 0) bad('spawn needs a tokens array')
  const levelId = p.levelId === undefined ? undefined : str(p.levelId, 'levelId', ID_MAX)

  const existing = { ...state.byScene[sceneId] }
  let room = SCENE_TOKENS_MAX - Object.keys(existing).length
  for (const raw of p.tokens) {
    if (room <= 0) break
    const t = obj(raw, 'tokens[]')
    const name = str(t.name, 'tokens[].name', NAME_MAX)
    const base = t.base === undefined ? name : str(t.base, 'tokens[].base', NAME_MAX)
    const type = typeNamed(state.library, base)
    const ring = copyRing(highestNumber(base, [name]))
    // Table v2: the room key's rolled HP (`MonsterEntry.hp`) is the token's pool, else its type's
    // whole pool. A bad number is dropped rather than refused, like the rest of this trusted
    // path's clamps.
    const hp =
      typeof t.hp === 'number' && Number.isInteger(t.hp) && t.hp >= 1 && t.hp <= HP_MAX ? t.hp : type?.hp?.max
    // What `place` takes from a type, less its pool and any seat that held it.
    const { hp: _pool, ownerIdentityId: _seat, ownerName: _seatName, ...fields } = parseDefFields(
      { name, size: type?.size ?? t.size, disposition: 'hostile', kind: 'monster', packAsset: t.packAsset },
      type,
    )
    const token: Token = {
      id: str(t.id, 'tokens[].id', ID_MAX),
      ...fields,
      ...(ring ? { ring } : {}),
      ...(t.packAsset === undefined ? {} : { imageAssetId: null }),
      ...(hp !== undefined ? { hp: { current: hp, max: hp } } : {}),
      defId: type?.id ?? null,
      x: snap(num(t.x, 'tokens[].x'), fields.size),
      y: snap(num(t.y, 'tokens[].y'), fields.size),
      elevation: 0,
      z: 0,
      hidden: true,
      ...(p.revealOnBegin === true ? { revealOnBegin: true as const } : {}),
      ...(levelId ? { levelId } : {}),
      ownerId: null,
    }
    existing[token.id] = token
    room--
  }
  ctx.setState({ ...state, byScene: { ...state.byScene, [sceneId]: existing } })
}

/** The library type of that name, in any case: never a character, a monster before an NPC. */
function typeNamed(library: TokensState['library'], name: string): TokenDef | undefined {
  const wanted = name.trim().toLowerCase()
  const named = Object.values(library).filter((def) => def.kind !== 'pc' && def.name.trim().toLowerCase() === wanted)
  return named.find((def) => def.kind === 'monster') ?? named[0]
}

function move(p: Payload, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf, tableOf: TableOf, fightOf: FightOf): void {
  const { sceneId, token } = find(p, ctx)
  if (ctx.sender.role !== 'dm' && token.ownerId !== ctx.sender.identityId) {
    denied('you may only move a token you own')
  }
  // Table v2: the DM holding the table stops every player's piece; the DM's own never stop.
  let speedLimit = false
  if (ctx.sender.role !== 'dm') {
    const table = tableOf({ campaignId: ctx.campaignId, sessionId: ctx.sessionId })
    if (table?.paused) denied(refusalText(TABLE_PAUSED, null, 'the DM has paused the table'))
    if (table?.movementLocked) denied(refusalText(MOVEMENT_LOCKED, null, 'the DM has locked token movement'))
    speedLimit = table?.speedLimit === true
  }
  // `step` in place of `x` and `y`: one square on from where the token stands here, so steps sent
  // one after another are each judged from its real place.
  const step = p.step === undefined ? null : parseStep(p.step)
  const to = step ? { x: token.x + step[0], y: token.y + step[1] } : { x: num(p.x, 'x'), y: num(p.y, 'y') }
  const pos = { x: snap(to.x, token.size), y: snap(to.y, token.size) }
  // The mover's own seat: in individual share, what this seat knows is what it may walk on.
  const scene = visionOf(sceneId, ctx.sender)
  // The speed limit, for a token in the turn order of a running fight, where there is a walk to count.
  const fight = speedLimit ? fightOf(sceneId) : null
  const ground = fight?.tokenIds.has(token.id) ? scene?.walkGround?.(token) : null
  if (ground && fight!.turnTokenId !== token.id) denied(refusalText(NOT_YOUR_TURN, null, notYourTurn(token.name)))
  const refusal = occupyRefusal(token, pos, scene, ctx.sender.role, token, step !== null)
  if (refusal) bad(refusal)
  // A raised edge whose crossing kind refuses (Impassable, or whatever the DM switched on)
  // stops a player's move; the DM's own drags are never refused (plan §7). The walk grid
  // floods round such edges itself, so the straight-line test is only for scenes without one.
  if (ctx.sender.role !== 'dm' && !scene?.walkRefusal) {
    const crossing = terrainOf(sceneId)?.crossingRefusal(token, pos, token.levelId) ?? null
    if (crossing) bad(crossing)
  }
  if (ground && !withinTurn(ground, turnStartOf(ctx.state, sceneId, token), token, pos)) {
    bad(refusalText(TOO_FAR, null, tooFar(token.name)))
  }
  const moved = grounded({ ...token, ...pos }, sceneId, terrainOf)
  // Nobody but the DM walks a token no player owns, so on its turn a DM's move is its walk.
  if (ctx.sender.role === 'dm' && !token.ownerId) return putAll(ctx, sceneId, [moved])
  putMoved(ctx, sceneId, [moved], visionOf)
}

function update(p: Payload, ctx: Ctx, terrainOf: TerrainOf): void {
  const { sceneId, token } = find(p, ctx)
  if (ctx.sender.role !== 'dm') {
    if (token.ownerId !== ctx.sender.identityId) denied('you may only update a token you own')
    if (UPDATE_FIELDS.some((f) => !PLAYER_FIELDS.includes(f) && p[f] !== undefined)) {
      denied('players may only change the name, art, ring, nameplate or sheet link of their own token')
    }
  }
  if (UPDATE_FIELDS.every((f) => p[f] === undefined)) {
    bad(`update needs one of: ${UPDATE_FIELDS.join(', ')}`)
  }

  const next = { ...token }
  if (p.name !== undefined) next.name = str(p.name, 'name', NAME_MAX)
  if (p.size !== undefined) {
    next.size = oneOf(p.size, SIZES, 'size')
    // Snap parity follows size (D13) — a medium on a cell centre becomes a large on an
    // intersection, so re-snap rather than persist an off-grid token.
    next.x = snap(next.x, next.size)
    next.y = snap(next.y, next.size)
  }
  if (p.disposition !== undefined) next.disposition = oneOf(p.disposition, DISPOSITIONS, 'disposition')
  // A hand-set elevation pins it; unpinning hands it back to the ground under the token.
  if (p.elevation !== undefined) {
    next.elevation = num(p.elevation, 'elevation')
    next.elevationPinned = true
  }
  if (p.elevationPinned !== undefined) {
    if (bool(p.elevationPinned, 'elevationPinned')) next.elevationPinned = true
    else delete next.elevationPinned
  }
  if (p.z !== undefined) next.z = num(p.z, 'z')
  // The same two parsers `place` and `library-upsert` already run, so an instance edited at
  // the table and one placed from the library are validated by one rule. `null` clears.
  if (p.sight !== undefined) next.sight = parseSight(p.sight)
  if (p.light !== undefined) next.light = parseLight(p.light)
  // The Beyond20 link (D10 §6): `null` clears it, same as `sight`/`light` above — but unlike
  // them a bad sheet does not clear the field, it refuses the command, so a typo in the DM's
  // hand-typed sheet payload cannot silently unlink a player's working binding. First-sheet-
  // sticks is a prompt-side rule, not this one's: the owner may always overwrite, which is
  // what makes unlink-then-relink work.
  if (p.sheet !== undefined) {
    if (p.sheet === null) delete next.sheet
    else next.sheet = parseSheet(p.sheet) ?? bad('sheet needs at least a name')
  }
  // Table v2. `null` clears the optional numbers; the enums always hold a value.
  if (p.imageAssetId !== undefined) {
    next.imageAssetId = p.imageAssetId === null ? null : str(p.imageAssetId, 'imageAssetId', ID_MAX)
    // Pack art is drawn over a picture: a picture chosen for the token replaces it.
    if (next.imageAssetId !== null) delete next.packAsset
  }
  if (p.nameplate !== undefined) next.nameplate = oneOf(p.nameplate, NAMEPLATES, 'nameplate')
  if (p.ring !== undefined) {
    if (p.ring === null) delete next.ring
    else next.ring = parseRing(p.ring)
  }
  if (p.kind !== undefined) next.kind = oneOf(p.kind, KINDS, 'kind')
  if (p.showHp !== undefined) next.showHp = oneOf(p.showHp, HP_VISIBILITY, 'showHp')
  if (p.hp !== undefined) {
    if (p.hp === null) delete next.hp
    else {
      // A pool edit that does not name temporary hit points leaves the sheet's in place.
      const temp = next.hp?.temp
      next.hp = parseHp(p.hp)
      if (temp && obj(p.hp, 'hp').temp === undefined) next.hp.temp = temp
      // Above 0 hit points the death saves are over.
      if (next.hp.current > 0) delete next.deathSaves
    }
  }
  if (p.ac !== undefined) {
    if (p.ac === null) delete next.ac
    else next.ac = parseAc(p.ac)
  }
  if (p.passive !== undefined) {
    if (p.passive === null) delete next.passive
    else next.passive = parsePassive(p.passive)
  }
  if (p.speed !== undefined) {
    if (p.speed === null) delete next.speed
    else next.speed = parseSpeed(p.speed)
  }
  if (p.speedOverride !== undefined) {
    if (p.speedOverride === null) delete next.speedOverride
    else next.speedOverride = parseSpeed(p.speedOverride)
  }
  put(ctx, sceneId, grounded(next, sceneId, terrainOf))
}

// ─── table v2: hit points, conditions, effects, gather ──────────────────────────

/** Every token a `targets` list names, each looked up the way `find` looks one up. */
function targetsOf(p: Payload, ctx: Ctx): { sceneId: string; tokens: Token[] } {
  const sceneId = sceneOf(p, ctx)
  const raw = p.targets ?? (p.target === undefined ? undefined : [p.target])
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > TARGETS_MAX) {
    bad(`targets must be an array of 1..${TARGETS_MAX} token ids`)
  }
  const ids = [...new Set(raw.map((id, i) => str(id, `targets[${i}]`, ID_MAX)))]
  const tokens = ids.map((id) => find({ ...p, sceneId, id }, ctx).token)
  return { sceneId, tokens }
}

/** One write for many tokens: `setState` persists and broadcasts once. */
function putAll(ctx: Ctx, sceneId: string, tokens: readonly Token[], start?: TurnStart): void {
  const { state } = ctx
  const scene = { ...state.byScene[sceneId] }
  for (const token of tokens) scene[token.id] = token
  ctx.setState({
    ...state,
    byScene: { ...state.byScene, [sceneId]: scene },
    ...(start ? { turnStart: { ...state.turnStart, [sceneId]: start } } : {}),
  })
}

// ─── the speed limit: where a turn began ────────────────────────────────────────

/**
 * {@link putAll} for tokens put somewhere else. The DM moving the token whose turn it is neither
 * uses its movement nor gives any back, so the turn's start goes with it (`carriedStart`). A drag
 * of a token no player owns is its own walk and does not come here (`move`).
 */
function putMoved(ctx: Ctx, sceneId: string, tokens: readonly Token[], visionOf: VisionOf): void {
  const start = ctx.sender.role === 'dm' ? ctx.state.turnStart?.[sceneId] : undefined
  const now = start && tokens.find((t) => t.id === start.tokenId)
  const stood = now && ctx.state.byScene[sceneId]?.[now.id]
  if (!start || !now || !stood || (now.x === stood.x && now.y === stood.y && now.levelId === stood.levelId)) {
    return putAll(ctx, sceneId, tokens)
  }
  putAll(ctx, sceneId, tokens, carriedStart(start, stood, now, visionOf(sceneId, ctx.sender)?.walkGround?.(stood) ?? null))
}

/** Where a token's turn began, or where it stands when no start was kept for it. */
function turnStartOf(state: TokensState, sceneId: string, token: Token): TurnStart {
  const start = state.turnStart?.[sceneId]
  return start?.tokenId === token.id ? start : { tokenId: token.id, x: token.x, y: token.y, spent: 0 }
}

function withoutTurnStart(state: TokensState, sceneId: string): TokensState {
  if (!state.turnStart?.[sceneId]) return state
  const turnStart = { ...state.turnStart }
  delete turnStart[sceneId]
  return { ...state, turnStart }
}

/**
 * Internal only, like `spawn`: `turn-start {sceneId, tokenId}` when the encounter's turn passes
 * on. The token's square is where its movement is counted from; a null `tokenId` (the fight
 * ended, or the combatant has no token) keeps none. Always written, so every seat's highlight is
 * sent again.
 */
function beginTurn(p: Payload, ctx: Ctx): void {
  const sceneId = sceneOf(p, ctx)
  const token = p.tokenId === null ? undefined : ctx.state.byScene[sceneId]?.[str(p.tokenId, 'tokenId', ID_MAX)]
  if (!token) return ctx.setState({ ...withoutTurnStart(ctx.state, sceneId) })
  const start: TurnStart = { tokenId: token.id, x: token.x, y: token.y, spent: 0 }
  ctx.setState({ ...ctx.state, turnStart: { ...ctx.state.turnStart, [sceneId]: start } })
}

/**
 * `damage {targets, amount, half?}` / `heal {targets, amount}`. Tokens with no pool are
 * skipped (a statue in the blast takes nothing); a command that reaches no pool at all is
 * refused, so a DM who forgot to set HP hears about it. Half on save rounds down, as the
 * rules do. A player may only touch their own token.
 */
function changeHp(p: Payload, ctx: Ctx, sign: 1 | -1): void {
  const { sceneId, tokens } = targetsOf(p, ctx)
  if (ctx.sender.role !== 'dm' && tokens.some((t) => t.ownerId !== ctx.sender.identityId)) {
    denied('you may only change the hit points of a token you own')
  }
  const amount = num(p.amount, 'amount')
  if (!Number.isInteger(amount) || amount < 1 || amount > HP_MAX) bad(`amount must be a whole number in 1..${HP_MAX}`)
  const half = sign < 0 && p.half !== undefined && bool(p.half, 'half')
  const delta = sign * (half ? Math.floor(amount / 2) : amount)
  const changed = tokens.flatMap((t) => {
    if (!t.hp) return []
    if (delta < 0 && t.hp.temp) {
      // Temporary hit points soak the hit first; none left means the field is absent.
      const left = t.hp.temp + delta
      const { temp: _temp, ...pool } = t.hp
      const current = Math.max(0, pool.current + Math.min(0, left))
      return [{ ...t, hp: { ...pool, current, ...(left > 0 ? { temp: left } : {}) } }]
    }
    const current = Math.max(0, Math.min(t.hp.max, t.hp.current + delta))
    const next = { ...t, hp: { ...t.hp, current } }
    // Healed above 0, the death saves are over.
    if (delta > 0 && current > 0) delete next.deathSaves
    return [next]
  })
  if (changed.length === 0) bad('none of those tokens has hit points set')
  putAll(ctx, sceneId, changed)
}

/** `set-condition {target | targets, name, on}` — idempotent both ways. */
function setCondition(p: Payload, ctx: Ctx): void {
  const { sceneId, tokens } = targetsOf(p, ctx)
  const name = parseCondition(p.name)
  const on = bool(p.on, 'on')
  const changed = tokens.flatMap((t) => {
    const had = t.conditions ?? []
    if (had.includes(name) === on) return []
    return [{ ...t, conditions: on ? [...had, name] : had.filter((c) => c !== name) }]
  })
  if (changed.length > 0) putAll(ctx, sceneId, changed)
}

/**
 * `set-effect {target | targets, name, rounds}` — sets (or replaces) a named timer; `rounds`
 * 0 or null removes it. Ticked down by `tick-effects` each time the encounter's round turns.
 */
function setEffect(p: Payload, ctx: Ctx): void {
  const { sceneId, tokens } = targetsOf(p, ctx)
  const name = str(p.name, 'name', EFFECT_NAME_MAX)
  const rounds = p.rounds === null || p.rounds === 0 ? 0 : num(p.rounds, 'rounds')
  if (!Number.isInteger(rounds) || rounds < 0 || rounds > ROUNDS_MAX) bad(`rounds must be a whole number in 0..${ROUNDS_MAX}`)
  const changed = tokens.map((t) => {
    const rest = (t.effects ?? []).filter((e) => e.name !== name)
    if (rest.length + (rounds > 0 ? 1 : 0) > EFFECTS_MAX) bad(`a token holds at most ${EFFECTS_MAX} effects`)
    return { ...t, effects: rounds > 0 ? [...rest, { name, roundsLeft: rounds }] : rest }
  })
  putAll(ctx, sceneId, changed)
}

/** `gather {targets, x, y}` — the party, fanned out one cell apart around the point. */
function gather(p: Payload, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf): void {
  const { sceneId, tokens } = targetsOf(p, ctx)
  const at = { x: num(p.x, 'x'), y: num(p.y, 'y') }
  const spots = fanAround(at, tokens.length)
  putMoved(
    ctx,
    sceneId,
    tokens.map((t, i) =>
      grounded({ ...t, x: snap(spots[i].x, t.size), y: snap(spots[i].y, t.size) }, sceneId, terrainOf),
    ),
    visionOf,
  )
}

/** What one round does to a token's timers: one off each, and the ones at zero gone. */
export function tickEffectList(effects: readonly TokenEffect[]): { kept: TokenEffect[]; ended: string[] } {
  const kept: TokenEffect[] = []
  const ended: string[] = []
  for (const e of effects) {
    if (e.roundsLeft <= 1) ended.push(e.name)
    else kept.push({ ...e, roundsLeft: e.roundsLeft - 1 })
  }
  return { kept, ended }
}

/**
 * Internal only, like `spawn`: the server dispatches it when `initiative.next` turns the
 * round. Every timer on the scene ticks once; the ones that run out are named to the DM in
 * an `effects-ended` frame (hidden tokens included, so it never reaches a player).
 */
function tickEffects(p: Payload, ctx: Ctx): void {
  const sceneId = sceneOf(p, ctx)
  const changed: Token[] = []
  const ended: { tokenId: string; tokenName: string; name: string }[] = []
  for (const token of Object.values(ctx.state.byScene[sceneId] ?? {})) {
    if (!token.effects?.length) continue
    const tick = tickEffectList(token.effects)
    changed.push({ ...token, effects: tick.kept })
    for (const name of tick.ended) ended.push({ tokenId: token.id, tokenName: token.name, name })
  }
  if (changed.length === 0) return
  putAll(ctx, sceneId, changed)
  if (ended.length > 0) ctx.broadcast({ type: 'effects-ended', sceneId, ended })
}

/**
 * Internal only, like `tick-effects` (F24): the encounter on the scene ended, so its timers end
 * with it. One write for every token that held any; nothing at all when none did.
 */
function clearEffects(p: Payload, ctx: Ctx): void {
  const sceneId = sceneOf(p, ctx)
  const changed = Object.values(ctx.state.byScene[sceneId] ?? {})
    .filter((token) => token.effects?.length)
    .map((token) => ({ ...token, effects: [] }))
  if (changed.length > 0) putAll(ctx, sceneId, changed)
}

/**
 * P4 §4 — one symmetric edge, written on both ends in one command.
 *
 * Symmetry is maintained here rather than read as a union at query time because the closure
 * walks the edges from whichever end the seed happens to be at: an edge stored on the familiar
 * alone would widen the party when the familiar is claimed and not when the scout is. Storing
 * both directions makes `sightParty` a plain BFS with nothing to reconcile.
 *
 * The empty array is dropped rather than persisted — absent ≡ no links (the type says so), and
 * keeping `[]` around would leave two encodings of the same fact on the wire.
 */
function setSightLink(p: Payload, ctx: Ctx): void {
  const { sceneId, token } = find(p, ctx)
  const otherId = str(p.otherId, 'otherId', ID_MAX)
  if (otherId === token.id) bad('a token cannot share sight with itself')
  const other = ctx.state.byScene[sceneId]?.[otherId]
  const linked = bool(p.linked, 'linked')
  // Linking needs both ends to exist; *unlinking* must not. A ghost id is exactly the state
  // this command has to be able to clean up (data written before `delete` pruned its edges),
  // and refusing it would leave the only way out a hand-edited database.
  if (linked && !other) bad('no such token in that scene')

  const withLink = (subject: Token, otherEnd: string): Token => {
    const links = new Set(subject.sharesSightWith ?? [])
    if (linked) links.add(otherEnd)
    else links.delete(otherEnd)
    const next = { ...subject }
    if (links.size === 0) delete next.sharesSightWith
    else next.sharesSightWith = [...links]
    return next
  }

  // One write, not two puts: `setState` persists and broadcasts, and half a symmetric edge on
  // the wire is a state no reader should ever have to cope with.
  const { state } = ctx
  ctx.setState({
    ...state,
    byScene: {
      ...state.byScene,
      [sceneId]: {
        ...state.byScene[sceneId],
        [token.id]: withLink(token, otherId),
        ...(other ? { [otherId]: withLink(other, token.id) } : {}),
      },
    },
  })
}

function hide(p: Payload, ctx: Ctx): void {
  const { sceneId, token } = find(p, ctx)
  // Explicit rather than a toggle: two DMs clicking at once must not race back to visible.
  const hidden = p.hidden === undefined ? true : bool(p.hidden, 'hidden')
  const next = { ...token, hidden }
  delete next.revealOnBegin
  put(ctx, sceneId, next)
}

/**
 * Internal only, like `spawn`: a fight begins (`InitiativeDeps.onBegin`), and of its tokens (`ids`) those an encounter
 * spawned to be shown then are shown. One write; nothing at all when none is marked.
 */
function reveal(p: Payload, ctx: Ctx): void {
  const { state } = ctx
  const ids = new Set(Array.isArray(p.ids) ? p.ids : [])
  let shown = false
  const byScene = { ...state.byScene }
  for (const [sceneId, tokens] of Object.entries(state.byScene)) {
    for (const token of Object.values(tokens)) {
      if (!token.revealOnBegin || !ids.has(token.id)) continue
      const next = { ...token, hidden: false }
      delete next.revealOnBegin
      byScene[sceneId] = { ...byScene[sceneId], [token.id]: next }
      shown = true
    }
  }
  if (shown) ctx.setState({ ...state, byScene })
}

function remove(p: Payload, ctx: Ctx): void {
  const { state } = ctx
  const { sceneId, token } = find(p, ctx)
  const scene = { ...state.byScene[sceneId] }
  delete scene[token.id]
  // The edge is symmetric and maintained on write (`setSightLink`), so it has to be *un*written
  // on both ends here too — otherwise the familiar keeps naming a scout that no longer exists,
  // which every reader of `sharesSightWith` would then have to cope with.
  for (const id of token.sharesSightWith ?? []) {
    const other = scene[id]
    if (!other?.sharesSightWith) continue
    const links = other.sharesSightWith.filter((linkId) => linkId !== token.id)
    const next = { ...other }
    if (links.length === 0) delete next.sharesSightWith
    else next.sharesSightWith = links
    scene[id] = next
  }
  ctx.setState({ ...state, byScene: { ...state.byScene, [sceneId]: scene } })
}

function claim(p: Payload, ctx: Ctx): void {
  const { sceneId, token } = find(p, ctx)
  if (token.ownerId !== null) denied('that token is already claimed')
  put(ctx, sceneId, withOwner(token, ctx.sender.identityId, ctx))
}

/**
 * The token handed to a seat, stamped with the seat's name so a player who comes back under
 * the same name gets it back (F2: the Owner picker wrote the id alone, so a rejoin found
 * nothing to match). `null` unhands it and keeps the last name.
 */
function withOwner(token: Token, identityId: string | null, ctx: Ctx): Token {
  const name = identityId ? ctx.players.find((p) => p.identityId === identityId)?.name : undefined
  return { ...token, ownerId: identityId, ...(name ? { ownerName: name.slice(0, NAME_MAX) } : {}) }
}

/**
 * The DM's side of `claim`, and the only way out of a real deadlock: claiming is done by
 * clicking a token on your own list, and in vision mode a seat with no token has no eyes, so
 * redaction sends it *no tokens at all* — nothing to click, so nothing to claim. Control stays
 * with the DM either way; this is the referee handing a piece over.
 *
 * Reassignment is deliberate (the DM overrides an existing owner — a player left, a familiar
 * changes hands) and `null` unhands it, so this one command is both directions. The identity
 * is checked against the roster rather than taken on trust: an ownerId nobody at the table
 * holds is a token no seat can ever move again.
 *
 * ponytail: a hidden token can be assigned, and `redact` still withholds it from its new
 * owner — hidden beats own-token there, exactly as it already does for a token claimed and
 * then hidden. That semantic is unchanged here.
 */
function assign(p: Payload, ctx: Ctx): void {
  const { sceneId, token } = find(p, ctx)
  const identityId = p.identityId === null ? null : str(p.identityId, 'identityId', ID_MAX)
  if (identityId !== null && !ctx.players.some((player) => player.identityId === identityId)) {
    bad('no such player at this table')
  }
  // A free PC handed to a seat becomes that seat's character, as one handed from the roster
  // does; unhanding it from the seat that holds it takes the character back. Only a seat
  // with no character yet gets one, so one PC per seat holds.
  const def = token.defId ? ctx.state.library[token.defId] : undefined
  if (def?.kind === 'pc') {
    if (identityId !== null && !def.ownerIdentityId && !ownPcOf(ctx.state, identityId)) {
      const name = ctx.players.find((player) => player.identityId === identityId)?.name.slice(0, NAME_MAX)
      const owner = { ownerIdentityId: identityId, ...(name ? { ownerName: name } : {}) }
      writePc(ctx, { ...def, ...owner }, { ...owner, ownerId: identityId })
      return
    }
    if (identityId === null && token.ownerId !== null && def.ownerIdentityId === token.ownerId) {
      const next = { ...def }
      delete next.ownerIdentityId
      delete next.ownerName
      writePc(ctx, next, { ownerId: null, ownerIdentityId: undefined, ownerName: undefined })
      return
    }
  }
  put(ctx, sceneId, withOwner(token, identityId, ctx))
}

/**
 * DM-only: moves a token to another map level (`levelId`; `null` puts it back on Level 1, the
 * map's last stored level). Players on the old level stop seeing it at once; the seat that claims it follows it
 * unless the DM pinned that seat (`triggers.set-seat-level`).
 */
function setTokenLevel(p: Payload, ctx: Ctx, visionOf: VisionOf): void {
  const { sceneId, token } = find({ ...p, id: p.tokenId ?? p.id }, ctx)
  const next = { ...token }
  if (p.levelId === null) delete next.levelId
  else next.levelId = str(p.levelId, 'levelId', ID_MAX)
  putMoved(ctx, sceneId, [next], visionOf)
}

// ─── table lobby pass: a seat's own character, and the party start area ─────────

/** What a character a player makes sees by: 30 ft of normal sight, as the DM's sheet starts. */
const PLAYER_PC_SIGHT: NonNullable<TokenDef['sight']> = { range: 6, angle: 360, visionMode: 'normal' }

/** The widest party start area, in cells a side. */
export const PARTY_START_MAX = 32

/** The PC def a seat holds, if any: one per seat. */
export function ownPcOf(state: TokensState, identityId: string): TokenDef | undefined {
  return Object.values(state.library).find((def) => def.kind === 'pc' && def.ownerIdentityId === identityId)
}

function requireNoPc(ctx: Ctx): void {
  if (ownPcOf(ctx.state, ctx.sender.identityId)) {
    denied(refusalText(PC_ALREADY_OWNED, null, 'you already have a character'))
  }
}

function requireOwnPc(ctx: Ctx): TokenDef {
  return ownPcOf(ctx.state, ctx.sender.identityId) ?? denied(refusalText(NO_OWN_PC, null, 'you have no character'))
}

/**
 * The def written to the library and the same fields onto every token placed from it, in one
 * write. `fields` holding `undefined` deletes that field from both.
 */
function writePc(ctx: Ctx, def: TokenDef, tokenFields: Partial<Token>): void {
  const { state } = ctx
  const byScene: TokensState['byScene'] = {}
  for (const [sceneId, tokens] of Object.entries(state.byScene)) {
    let scene = tokens
    for (const [id, token] of Object.entries(tokens)) {
      if (token.defId !== def.id) continue
      const next = { ...token, ...tokenFields }
      for (const [key, value] of Object.entries(tokenFields)) {
        if (value === undefined) delete (next as unknown as Record<string, unknown>)[key]
      }
      if (scene === tokens) scene = { ...tokens }
      scene[id] = next
    }
    byScene[sceneId] = scene
  }
  ctx.setState({ ...state, library: { ...state.library, [def.id]: def }, byScene })
}

const senderName = (ctx: Ctx): string | undefined =>
  ctx.players.find((p) => p.identityId === ctx.sender.identityId)?.name.slice(0, NAME_MAX)

/** `pc-claim {defId}` — a PC nobody holds and nobody's name is saved on becomes the sender's. */
function pcClaim(p: Payload, ctx: Ctx): void {
  const defId = str(p.defId, 'defId', ID_MAX)
  const def = ctx.state.library[defId]
  if (!def || def.kind !== 'pc') bad('no such character')
  // A PC saved for a name waits for that name: it attaches when they join (`reattachPc`).
  if (def.ownerIdentityId || def.ownerName) denied(refusalText(PC_TAKEN, defId, 'that character is taken'))
  requireNoPc(ctx)
  const name = senderName(ctx)
  const owner = { ownerIdentityId: ctx.sender.identityId, ...(name ? { ownerName: name } : {}) }
  writePc(ctx, { ...def, ...owner }, { ...owner, ownerId: ctx.sender.identityId })
}

/** `pc-create {name, imageAssetId?, ring?}` — a medium PC of the sender's own, when the DM allows it. */
function pcCreate(p: Payload, ctx: Ctx, tableOf: TableOf): void {
  const def = newPc(p, ctx, tableOf)
  const { state } = ctx
  ctx.setState({ ...state, library: { ...state.library, [def.id]: def } })
}

/** The PC `pc-create` makes (and `pc-link-sheet` with no character yet), refused as it is. */
function newPc(p: Payload, ctx: Ctx, tableOf: TableOf): TokenDef {
  if (tableOf({ campaignId: ctx.campaignId, sessionId: ctx.sessionId })?.playersMakePcs === false) {
    denied(refusalText(PLAYER_PCS_OFF, null, 'the DM has turned off making your own character'))
  }
  requireNoPc(ctx)
  if (Object.keys(ctx.state.library).length >= LIBRARY_MAX) bad('the token library is full')
  const name = senderName(ctx)
  return {
    id: mintId('def'),
    ...parseDefFields({
      name: p.name,
      ...(p.imageAssetId === undefined ? {} : { imageAssetId: p.imageAssetId }),
      ...(p.ring === undefined ? {} : { ring: p.ring }),
      size: 'medium',
      disposition: 'friendly',
      kind: 'pc',
      sight: PLAYER_PC_SIGHT,
      ownerIdentityId: ctx.sender.identityId,
      ...(name ? { ownerName: name } : {}),
    }),
  }
}

/** `pc-update {name?, imageAssetId?, ring?}` — the sender's own PC, and every token placed from it. */
function pcUpdate(p: Payload, ctx: Ctx): void {
  const def = requireOwnPc(ctx)
  if (p.name === undefined && p.imageAssetId === undefined && p.ring === undefined) {
    bad('pc-update needs one of: name, imageAssetId, ring')
  }
  const fields: Partial<Token> = {}
  if (p.name !== undefined) fields.name = str(p.name, 'name', NAME_MAX)
  if (p.imageAssetId !== undefined) {
    fields.imageAssetId = p.imageAssetId === null ? null : str(p.imageAssetId, 'imageAssetId', ID_MAX)
  }
  if (p.ring !== undefined) fields.ring = p.ring === null ? undefined : parseRing(p.ring)
  const next = { ...def, ...fields }
  if (fields.ring === undefined && 'ring' in fields) delete next.ring
  writePc(ctx, next, fields)
}

/** `pc-release {}` — the sender lets their PC go; it stays in the library, and on the map, unheld. */
function pcRelease(ctx: Ctx): void {
  const def = requireOwnPc(ctx)
  const next = { ...def }
  delete next.ownerIdentityId
  delete next.ownerName
  writePc(ctx, next, { ownerId: null, ownerIdentityId: undefined, ownerName: undefined })
}

// ─── the D&D Beyond sheet link (Beyond20) ───────────────────────────────────────

/** What `pc-link-sheet` and `pc-sync-sheet` both take off the sheet; absent keys are left alone. */
function sheetFields(p: Payload): Partial<TokenDef> {
  const fields: Partial<TokenDef> = {}
  if (p.name !== undefined) fields.name = str(p.name, 'name', NAME_MAX)
  if (p.hp !== undefined) fields.hp = parseHp(p.hp)
  if (p.ac !== undefined) fields.ac = parseAc(p.ac)
  if (p.speed !== undefined) fields.speed = parseSpeed(p.speed)
  // The sheet's set replaces the token's.
  if (p.conditions !== undefined) fields.conditions = sheetConditions(p.conditions)
  return fields
}

/** Hit points from the sheet above 0 end the death saves; at 0 they end concentration. */
function clearedBySheet(fields: Partial<TokenDef>): Partial<TokenDef> {
  if (!fields.hp) return fields
  return fields.hp.current > 0 ? { ...fields, deathSaves: undefined } : { ...fields, concentration: undefined }
}

/**
 * `pc-link-sheet {sheet, hp?, ac?, speed?, conditions?, name?, replace?}` — the seat's character
 * follows a D&D Beyond sheet. With no character yet it makes one, as `pc-create` does and refused
 * as it is; a character already on another sheet moves to this one only with `replace: true`.
 */
function pcLinkSheet(p: Payload, ctx: Ctx, tableOf: TableOf): void {
  const parsed = parseSheet(p.sheet) ?? bad('sheet needs at least a name')
  // Without an id no sync could ever name it.
  if (!parsed.id) bad('sheet needs an id')
  const replace = p.replace !== undefined && bool(p.replace, 'replace')
  const taken = sheetFields(p)
  const def = ownPcOf(ctx.state, ctx.sender.identityId)
  const same = def?.sheet?.id === parsed.id
  // What the sheet last said of conditions; a relink of the same sheet that says nothing keeps it.
  const conditions = taken.conditions ?? (same ? def?.sheet?.conditions : undefined)
  // A relink of the same sheet keeps the bonuses seen in its rolls; another sheet starts bare.
  const seen = same ? def?.sheet?.stats?.seen : undefined
  const stats = parsed.stats || seen ? { ...parsed.stats, ...(seen ? { seen } : {}) } : undefined
  const sheet: TokenSheet = { ...parsed, ...(conditions ? { conditions } : {}), ...(stats ? { stats } : {}), syncedAt: Date.now() }
  const fields = clearedBySheet({ ...taken, sheet })
  if (def) {
    if (def.sheet && !same) {
      if (!replace) denied(refusalText(PC_OTHER_SHEET, null, 'your character follows another sheet'))
      // Death saves and concentration were the old sheet's.
      return writeIfChanged(ctx, def, { ...fields, deathSaves: undefined, concentration: undefined })
    }
    return writeIfChanged(ctx, def, fields)
  }
  const made = withFields(newPc({ name: fields.name ?? sheet.name }, ctx, tableOf), fields)
  ctx.setState({ ...ctx.state, library: { ...ctx.state.library, [made.id]: made } })
}

/**
 * `pc-sync-sheet {sheetId, hp?, ac?, speed?, conditions?, exhaustion?, classes?, level?, name?,
 * concentration?, deathSaves?}` — the linked sheet spoke. Only for the sheet the character
 * follows; written on the def and every token placed from it, and not at all when nothing changes.
 * `null` clears `concentration` and `deathSaves`.
 */
function pcSyncSheet(p: Payload, ctx: Ctx): void {
  const def = requireOwnPc(ctx)
  const sheetId = str(p.sheetId, 'sheetId', SHEET_ID_MAX)
  if (!def.sheet || def.sheet.id !== sheetId) {
    denied(refusalText(SHEET_NOT_LINKED, null, 'your character does not follow that sheet'))
  }
  const sheet = { ...def.sheet }
  if (p.exhaustion !== undefined) sheet.exhaustion = parseExhaustion(p.exhaustion)
  if (p.classes !== undefined) sheet.classes = parseClasses(p.classes)
  if (p.level !== undefined) sheet.level = parseSheetLevel(p.level)
  // Each part given replaces the stored one; a bad part is dropped. Seen bonuses merge in.
  const given = p.stats === undefined ? undefined : parseSheetStats(p.stats)
  const seen = p.seen === undefined ? sheet.stats?.seen : mergeSeen(sheet.stats?.seen, p.seen)
  if (given || seen !== sheet.stats?.seen) sheet.stats = { ...sheet.stats, ...given, ...(seen ? { seen } : {}) }
  const fields: Partial<TokenDef> = { ...sheetFields(p), sheet }
  if (fields.conditions) sheet.conditions = fields.conditions
  if (p.concentration !== undefined) {
    fields.concentration = p.concentration === null ? undefined : parseConcentration(p.concentration)
  }
  if (p.deathSaves !== undefined) {
    fields.deathSaves = p.deathSaves === null ? undefined : parseDeathSaves(p.deathSaves)
  }
  // A bonus this roll showed is newer than the one the player typed for it.
  const shown = def.bonuses && p.seen !== undefined ? seenKeys(p.seen) : []
  if (shown.some((key) => def.bonuses?.[key] !== undefined)) {
    const left = Object.entries(def.bonuses ?? {}).filter(([key]) => !shown.includes(key))
    fields.bonuses = left.length > 0 ? Object.fromEntries(left) : undefined
  }
  const cleared = clearedBySheet(fields)
  // Nothing new from the sheet writes nothing, not even the time it spoke.
  if (!changes(ctx, def, cleared)) return
  const stamped = { ...cleared, sheet: { ...sheet, syncedAt: Date.now() } }
  writePc(ctx, withFields(def, stamped), stamped)
}

/** `pc-set-bonus {key, bonus}` — the player typed another bonus on the roll pill: kept for that character and that roll. */
function pcSetBonus(p: Payload, ctx: Ctx): void {
  const def = requireOwnPc(ctx)
  const bonuses = { ...def.bonuses, [parseBonusKey(p.key)]: parseTypedBonus(p.bonus) }
  if (Object.keys(bonuses).length > TYPED_BONUSES_MAX) bad(`a character keeps at most ${TYPED_BONUSES_MAX} typed bonuses`)
  writeIfChanged(ctx, def, { bonuses })
}

// ─── death saves ────────────────────────────────────────────────────────────────

type DeathSaves = NonNullable<TokenDef['deathSaves']>

const downed = (t: TokenDef): boolean => !!t.hp && t.hp.current <= 0

/** The count after a save: 10 or more a pass, less a fail, a natural 1 two fails; null for a natural 20, which is back up. */
export function countSave(was: TokenDef['deathSaves'], total: number, nat: 20 | 1 | undefined): DeathSaves | null {
  if (nat === 20) return null
  const { passed, failed } = was ?? { passed: 0, failed: 0 }
  return total >= 10 && nat !== 1 ? { passed: Math.min(3, passed + 1), failed } : { passed, failed: Math.min(3, failed + (nat === 1 ? 2 : 1)) }
}

/** The character a seat plays, as the table holds it now: its token on the scene, else the character itself. */
export function ownCharacter(state: TokensState, sceneId: string | null, identityId: string): Token | TokenDef | undefined {
  const def = ownPcOf(state, identityId)
  const tokens = Object.values((sceneId && state.byScene[sceneId]) || {})
  return tokens.find((t) => def && t.defId === def.id) ?? tokens.find((t) => t.kind === 'pc' && t.ownerId === identityId) ?? def
}

/** `change` on a character at 0 hit points and on its copies that are at 0 too; a token of the DM's changes alone. */
function changeDowned(ctx: Ctx, subject: Token | TokenDef, change: <T extends TokenDef>(t: T) => T): void {
  const { state } = ctx
  const placed = 'defId' in subject
  const row = placed ? (subject.defId ? state.library[subject.defId] : undefined) : subject
  const def = row && (!placed || (row.kind === 'pc' && row.ownerIdentityId)) ? row : undefined
  const byScene: TokensState['byScene'] = {}
  for (const [sceneId, tokens] of Object.entries(state.byScene)) {
    const hit = Object.values(tokens).filter((t) => downed(t) && ((placed && t.id === subject.id) || (def && t.defId === def.id)))
    byScene[sceneId] = hit.length > 0 ? { ...tokens, ...Object.fromEntries(hit.map((t) => [t.id, change(t)])) } : tokens
  }
  ctx.setState({ ...state, library: def && downed(def) ? { ...state.library, [def.id]: change(def) } : state.library, byScene })
}

/** `set-death-saves {id | defId, passed, failed}` — the dots on a card, set by the DM or the character's own player. */
function setDeathSaves(p: Payload, ctx: Ctx): void {
  const saves = parseDeathSaves({ passed: p.passed, failed: p.failed })
  const token = p.defId === undefined ? find(p, ctx).token : undefined
  const subject = token ?? ctx.state.library[str(p.defId, 'defId', ID_MAX)] ?? bad('no such character')
  const holder = token ? token.ownerId : subject.ownerIdentityId
  if (ctx.sender.role !== 'dm' && holder !== ctx.sender.identityId) denied('you may only set the death saves of your own character')
  if (!downed(subject)) bad('only a character at 0 hit points has death saves')
  changeDowned(ctx, subject, (t) => ({ ...t, deathSaves: saves }))
}

/**
 * Internal only: `count-death-save {identityId, total, nat?}` after the table rolled one for a
 * player. A natural 20 puts the character at 1 hit point, unless a linked sheet owns its hit
 * points: then the count goes back to none and the sheet says the rest. A roll by someone who is
 * up, stable or dead counts for nothing.
 */
export const COUNT_DEATH_SAVE = 'count-death-save'
function countDeathSave(p: Payload, ctx: Ctx): void {
  const subject = ownCharacter(ctx.state, ctx.activeSceneId, str(p.identityId, 'identityId', ID_MAX))
  if (!subject || !downed(subject)) return
  const was = subject.deathSaves
  if (was && (was.passed >= 3 || was.failed >= 3)) return
  const saves = countSave(was, num(p.total, 'total'), p.nat === 20 || p.nat === 1 ? p.nat : undefined)
  changeDowned(ctx, subject, (t) => {
    if (saves || subject.sheet) return { ...t, deathSaves: saves ?? { passed: 0, failed: 0 } }
    const up = { ...t, hp: { ...t.hp!, current: 1 } }
    delete up.deathSaves
    return up
  })
}

/** `clear-concentration {defId}` — the DM ends a character's concentration, everywhere it shows. */
function clearConcentration(p: Payload, ctx: Ctx): void {
  const defId = str(p.defId, 'defId', ID_MAX)
  const def = ctx.state.library[defId] ?? bad('no such character')
  writeIfChanged(ctx, def, { concentration: undefined })
}

/** `def` with `fields` laid over it; a field holding `undefined` is removed. */
function withFields(def: TokenDef, fields: Partial<TokenDef>): TokenDef {
  const next = { ...def, ...fields }
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) delete (next as unknown as Record<string, unknown>)[key]
  }
  return next
}

/** Whether the def or any token placed from it does not already hold `fields`. */
function changes(ctx: Ctx, def: TokenDef, fields: Partial<TokenDef>): boolean {
  const entries = Object.entries(fields)
  const differs = (subject: TokenDef) =>
    entries.some(([key, value]) => !sameValue((subject as unknown as Record<string, unknown>)[key], value))
  const placed = Object.values(ctx.state.byScene).flatMap((tokens) => Object.values(tokens).filter((t) => t.defId === def.id))
  return differs(def) || placed.some(differs)
}

/** {@link writePc}, unless the def and every token placed from it already hold `fields`. */
function writeIfChanged(ctx: Ctx, def: TokenDef, fields: Partial<TokenDef>): void {
  if (changes(ctx, def, fields)) writePc(ctx, withFields(def, fields), fields)
}

/** Plain-data equality: what a sheet sends against what is stored. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  const ra = a as Record<string, unknown>
  const rb = b as Record<string, unknown>
  return ka.length === kb.length && ka.every((k) => k in rb && sameValue(ra[k], rb[k]))
}

/** The DM's rectangle of cells, corners in any order; `what` names it in the refusal. */
function parseArea(rect: unknown, what: string): PartyStartArea {
  const r = obj(rect, 'rect')
  const cell = (v: unknown, field: string) => {
    const n = num(v, field)
    if (!Number.isInteger(n)) bad(`${field} must be a whole cell`)
    return n
  }
  const [ax, ay, bx, by] = [cell(r.x0, 'rect.x0'), cell(r.y0, 'rect.y0'), cell(r.x1, 'rect.x1'), cell(r.y1, 'rect.y1')]
  const area: PartyStartArea = { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) }
  if (area.x1 - area.x0 >= PARTY_START_MAX || area.y1 - area.y0 >= PARTY_START_MAX) {
    bad(`${what} is at most ${PARTY_START_MAX} cells a side`)
  }
  return area
}

/** The state without one level's spot; the same state when it has none. */
function withoutLevelSpot(state: TokensState, sceneId: string, levelId: string): TokensState {
  if (!state.levelSpots?.[sceneId]?.[levelId]) return state
  const spots = { ...state.levelSpots[sceneId] }
  delete spots[levelId]
  return { ...state, levelSpots: { ...state.levelSpots, [sceneId]: spots } }
}

/**
 * `set-party-start {sceneId?, rect | null, levelId?}` — the DM's rectangle of cells. On a level
 * with a spot of its own that spot goes: the party start is the level's spot now.
 */
function setPartyStart(p: Payload, ctx: Ctx): void {
  let { state } = ctx
  const sceneId = sceneOf(p, ctx)
  const partyStart = { ...state.partyStart }
  if (p.rect === null) {
    delete partyStart[sceneId]
  } else {
    const area = parseArea(p.rect, 'a party start')
    if (p.levelId !== undefined && p.levelId !== null) {
      area.levelId = str(p.levelId, 'levelId', ID_MAX)
      state = withoutLevelSpot(state, sceneId, area.levelId)
    }
    partyStart[sceneId] = area
  }
  ctx.setState({ ...state, partyStart })
}

/**
 * `set-level-spot {sceneId?, levelId, rect | null}` — where tokens brought to a level land. On the
 * party start's level it is the party start itself that moves, and that one cannot be cleared here.
 */
function setLevelSpot(p: Payload, ctx: Ctx): void {
  const { state } = ctx
  const sceneId = sceneOf(p, ctx)
  const levelId = str(p.levelId, 'levelId', ID_MAX)
  const holdsStart = state.partyStart?.[sceneId]?.levelId === levelId
  if (p.rect === null) {
    if (holdsStart) bad('the party start is that level\'s spot and cannot be cleared here')
    const next = withoutLevelSpot(state, sceneId, levelId)
    if (next !== state) ctx.setState(next)
    return
  }
  const area: PartyStartArea = { ...parseArea(p.rect, 'a level spot'), levelId }
  if (holdsStart) ctx.setState({ ...state, partyStart: { ...state.partyStart, [sceneId]: area } })
  else {
    const spots = { ...state.levelSpots?.[sceneId], [levelId]: area }
    ctx.setState({ ...state, levelSpots: { ...state.levelSpots, [sceneId]: spots } })
  }
}

/** Every cell a token of `size` covers when it stands at a snapped point. */
function cellsUnder(size: Token['size'], x: number, y: number): string[] {
  const side = Math.max(1, SIZE_CELLS[size])
  const [x0, y0] = [Math.floor(x - side / 2), Math.floor(y - side / 2)]
  return Array.from({ length: side * side }, (_, i) => cellKey(x0 + (i % side), y0 + Math.floor(i / side)))
}

/**
 * `bring {levelId, targets?}` — tokens on the live scene land on a level's spot, in one write;
 * with no `targets`, every player character on the scene. One already standing in the spot stays
 * where it is. All of them land or none does.
 */
function bring(p: Payload, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf): void {
  const levelId = str(p.levelId, 'levelId', ID_MAX)
  const sceneId = ctx.activeSceneId ?? bad('there is no live scene to bring tokens on')
  const onScene = Object.values(ctx.state.byScene[sceneId] ?? {})
  const moved = p.targets === undefined ? onScene.filter((t) => t.kind === 'pc') : targetsOf({ sceneId, targets: p.targets }, ctx).tokens
  if (moved.length === 0) bad('There is no character on this map to bring.')
  const area = levelSpotOf(ctx.state, sceneId, levelId)
  if (!area) bad(refusalText(NO_LEVEL_SPOT, levelId, "That level has no spot yet. Draw the level's spot first."))

  const scene = visionOf(sceneId)
  const onLevel = (t: Token) => (scene?.levelOf ? scene.levelOf(t.levelId) === scene.levelOf(levelId) : t.levelId === levelId)
  const inArea = (t: Token) => {
    const [cx, cy] = [Math.floor(t.x), Math.floor(t.y)]
    return cx >= area.x0 && cx <= area.x1 && cy >= area.y0 && cy <= area.y1
  }
  const ids = new Set(moved.map((t) => t.id))
  const stays = new Set(moved.filter((t) => onLevel(t) && inArea(t)).map((t) => t.id))
  const there = onScene.filter((t) => stays.has(t.id) || (!ids.has(t.id) && onLevel(t)))
  const taken = new Set(there.flatMap((t) => cellsUnder(t.size, t.x, t.y)))
  const spots = partySpots({ area }, moved.length)
  const landed = moved.map((t) => {
    if (stays.has(t.id)) return { ...t, levelId }
    const at = spots
      .map((s) => ({ x: snap(s.x, t.size), y: snap(s.y, t.size) }))
      .find((s) => !cellsUnder(t.size, s.x, s.y).some((c) => taken.has(c)) && standsAt(scene, t.size, s.x, s.y, levelId))
    if (!at) bad(refusalText(LEVEL_SPOT_FULL, levelId, "There is not enough free ground on that level's spot."))
    for (const c of cellsUnder(t.size, at.x, at.y)) taken.add(c)
    return grounded({ ...t, ...at, levelId }, sceneId, terrainOf)
  })
  putMoved(ctx, sceneId, landed, visionOf)
}

/**
 * Puts `def` on the scene beside the party (fanned out from the centre of its PC tokens), else in
 * the scene's party start area, on the first free spot it can stand on. Placed as the sender, who
 * is the DM. False when there is no such spot.
 */
function placeBesideParty(def: TokenDef, sceneId: string, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf): boolean {
  const onScene = Object.values(ctx.state.byScene[sceneId] ?? {})
  const area = ctx.state.partyStart?.[sceneId]
  const target = besideParty(onScene) ?? (area ? { area } : null)
  if (!target) return false
  const levelId = targetLevel(target)
  const scene = visionOf(sceneId)
  const taken = new Set(onScene.map((t) => cellKey(t.x, t.y)))
  const spot = partySpots(target, onScene.length + 1).find(
    (s) => !taken.has(cellKey(s.x, s.y)) && standsAt(scene, def.size, s.x, s.y, levelId),
  )
  if (!spot) return false
  place({ sceneId, defId: def.id, x: spot.x, y: spot.y, ...(levelId ? { levelId } : {}) }, ctx, visionOf, terrainOf)
  return true
}

/** `place-pc {defId}` — the DM puts a character that is not on the live scene beside the party, else in its start area. */
function placePc(p: Payload, ctx: Ctx, visionOf: VisionOf, terrainOf: TerrainOf): void {
  const defId = str(p.defId, 'defId', ID_MAX)
  const def = ctx.state.library[defId]
  if (!def || def.kind !== 'pc') bad('no such character')
  const sceneId = ctx.activeSceneId ?? bad('there is no live scene to put the character on')
  if (Object.values(ctx.state.byScene[sceneId] ?? {}).some((t) => t.defId === defId)) bad(alreadyPlaced(def))
  if (!placeBesideParty(def, sceneId, ctx, visionOf, terrainOf)) {
    bad(refusalText(NO_PC_SPOT, defId, `There is no free ground near the party or its start for ${def.name}.`))
  }
}
