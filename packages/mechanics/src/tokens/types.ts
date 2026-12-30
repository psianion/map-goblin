// Token shapes (§2.2). Two levels: a campaign-scoped library of defs (D12) and the
// scene-scoped instances placed from them (D5). An instance copies the def's fields at
// place time and keeps `defId` only as provenance, so deleting a def never orphans a
// token that is already on the table.

import type { Viewer } from '../contract'
import type { WalkGrid } from './walk'

export type TokenSize = 'tiny' | 'small' | 'medium' | 'large' | 'huge' | 'gargantuan'

/** Width in grid cells — 1 world unit == 1 cell (D13). */
export const SIZE_CELLS: Record<TokenSize, number> = {
  tiny: 0.5,
  small: 1,
  medium: 1,
  large: 2,
  huge: 3,
  gargantuan: 4,
}

export type Disposition = 'friendly' | 'neutral' | 'hostile'

/** Table v2: what a token stands for. A `pc` belongs to a seat; npc and monster to the DM. */
export type TokenKind = 'pc' | 'npc' | 'monster'
/** When a token's name shows on the map. */
export type Nameplate = 'hover' | 'always' | 'never'
/** Who is sent a token's hit points: the DM alone, the DM and the owner, or everyone. */
export type HpVisibility = 'dm' | 'owner' | 'all'

/** A timed effect (Bless, Hold Person): ticks down once per round, dropped at zero. */
export interface TokenEffect {
  name: string
  roundsLeft: number
}

/**
 * The player's D&D Beyond character sheet, captured off a Beyond20 payload and linked by
 * player confirmation (never silent auto-bind). Display/link data only — untrusted, never
 * re-derived from or used for anything but showing it. Every field past `name` is optional
 * and dropped on its own when bad.
 */
export interface TokenSheet {
  name: string
  id?: string
  url?: string
  avatar?: string
  /** At most 6; `name` ≤ 40, `level` 1..20. */
  classes?: { name: string; level: number }[]
  /** 1..20. */
  level?: number
  /** ≤ 40. */
  race?: string
  /** 0..10. */
  exhaustion?: number
  /**
   * The conditions as the sheet last sent them (filtered and lower-cased like the token's).
   * A record of what the sheet said; the token's own `conditions` are the live set.
   */
  conditions?: string[]
  /** When the link was made or a sync last wrote, in ms since the epoch; set by the server. */
  syncedAt?: number
  /** Sent to the DM and the character's own seat only. */
  stats?: SheetStats
}

export type AbilityKey = 'str' | 'dex' | 'con' | 'int' | 'wis' | 'cha'

/** Numbers off the linked sheet and its rolls. Display only, never recomputed, never trusted. */
export interface SheetStats {
  /** As the sheet sent them: score 1..30, mod -5..10. */
  abilities?: Partial<Record<AbilityKey, { score: number; mod: number }>>
  /** 2..6. */
  proficiency?: number
  /** Per casting class, at most 6: name ≤ 40, dc 1..40, attack -10..30. */
  spellcasting?: { name: string; dc?: number; attack?: number }[]
  /** Bonuses seen in the character's own rolls. Skill names lower-cased, ≤ 40, at most 30; values -20..40. */
  seen?: {
    skills?: Record<string, number>
    /** How the sheet called a skill's proficiency in that roll ("Expertise"), ≤ 40. */
    proficiencies?: Record<string, string>
    checks?: Partial<Record<AbilityKey, number>>
    saves?: Partial<Record<AbilityKey, number>>
    initiative?: number
  }
}

/** Where a character's typed bonus for a roll is kept: `skill:sleightofhand`, `check:dex`, `save:dex`, `initiative`. */
export const bonusKey = (kind: 'skill' | 'check' | 'save' | 'initiative', name = ''): string =>
  kind === 'initiative' ? kind : `${kind}:${name.toLowerCase().replace(/[^a-z]/g, '').slice(0, 40)}`

/** Library entry (campaign-scoped). */
export interface TokenDef {
  id: string
  /** ≤ 60 chars. */
  name: string
  imageAssetId: string | null
  size: TokenSize
  disposition: Disposition
  /**
   * Null is a token that is not looking at anything. `range` is how far this token's line of
   * sight is swept; unlit ground within it is seen only with `visionMode: 'darkvision'`.
   * `angle` is schema only — cones are a v1 non-goal.
   */
  sight: { range: number; angle: number; visionMode: 'normal' | 'darkvision' } | null
  /** Schema only until S3. */
  light: { dim: number; bright: number; color: string; angle: number } | null
  /**
   * Pack-sourced art (PR3 of the prep layer): resolved client-side from the installed
   * pack's atlas. Wins over `imageAssetId` when both are somehow present. Optional so
   * every row written before it existed reads unchanged.
   */
  packAsset?: { packId: string; assetId: string }
  /*
   * Table v2 (plan 4.3). Every field below is optional on the type so a row written before
   * them reads unchanged; `normalizeTokenDef` fills the defaults, and every write through
   * `parseDefFields` stores them.
   */
  /** Default `npc`. */
  kind?: TokenKind
  /** Absent = no hit points tracked. `current` is clamped to `0..max`; `temp` 1..9999, absent = none. */
  hp?: { current: number; max: number; temp?: number }
  ac?: number
  /** Feet per round. */
  speed?: number
  /** Passive Perception, for the Character sheet (board 5). */
  passive?: number
  /** Default `hover`. */
  nameplate?: Nameplate
  /** Default `dm`. */
  showHp?: HpVisibility
  /** Members of the initiative module's CONDITIONS, each at most once. Default none. */
  conditions?: string[]
  /** Default none. */
  effects?: TokenEffect[]
  /** A PC def's player: placing the def hands the token to this seat. */
  ownerIdentityId?: string
  /** The player's name, so a rejoin under the same name re-attaches the PC (plan 4.3). */
  ownerName?: string
  /** The token's ring: `#rrggbb`, or `none` for no ring. Absent draws the disposition ring. */
  ring?: string
  /**
   * The sheet this character follows (`pc-link-sheet`). On the character, so it exists in the
   * lobby before a token is placed; placed tokens carry it like every def field. A token saved
   * with its own `sheet` (the older per-token link) keeps it.
   */
  sheet?: TokenSheet
  /** The spell this character is concentrating on, ≤ 60. Seen by everyone. */
  concentration?: string
  /** Death saves while at 0 hit points, each 0..3. Hidden wherever `hp` is. */
  deathSaves?: { passed: number; failed: number }
  /**
   * Bonuses the player typed on the roll pill (`pc-set-bonus`), by {@link bonusKey}, -40..40. A
   * roll from the linked sheet that shows the same bonus takes the typed one away, so the newer
   * wins. Sent to the DM and the character's own seat only.
   */
  bonuses?: Record<string, number>
}

/** Placed instance (scene-scoped). */
export interface Token extends TokenDef {
  /** Provenance; the def's fields are already copied onto the instance. */
  defId: string | null
  /** World units == grid cells. */
  x: number
  y: number
  /**
   * Height above the map's ground, in cells (1 world unit == 1 cell, D13): the plateau, pit,
   * stairs or ramp the token stands on, set by the server on every place and move.
   */
  elevation: number
  /** The DM set `elevation` by hand on the token card: moves leave it alone until unpinned. */
  elevationPinned?: boolean
  /** Draw order within the token overlay. */
  z: number
  /** DM-only visibility — redacted out of every non-DM view (D4). */
  hidden: boolean
  /** Spawned hidden by an encounter: shown when its fight begins. The DM's own Hide or Show clears it. */
  revealOnBegin?: true
  /** identityId of the claiming player. */
  ownerId: string | null
  /**
   * S3 P4 §4 — the other tokens in this scene whose sight is shared with this one. Symmetric
   * and maintained by `set-sight-link` on both ends; absent ≡ no links. Scene-scoped, so it
   * lives on the instance and never on the def a token was placed from.
   */
  sharesSightWith?: string[]
  /**
   * The map level the token stands on (`set-token-level`). Absent, or naming a level the map no
   * longer has = Level 1, the map's last stored level (`tokenLevelId`).
   * A seat sees the level its token stands on, and only the tokens on that level.
   */
  levelId?: string
  /**
   * The DM's table speed in feet. It wins over `speed` until cleared (`speedOf`), and no sheet
   * sync or type edit touches it.
   */
  speedOverride?: number
}

/** Where the turn of the token whose turn it is began: what the speed limit counts from. */
export interface TurnStart {
  tokenId: string
  x: number
  y: number
  /** Cells walked before (x, y): the DM moved the token in the middle of its turn. */
  spent: number
}

/** The cells a token can reach this turn, each as its low corner, x and y in turn. */
export interface TokenReach {
  tokenId: string
  /** Within its speed. */
  near: number[]
  /** Past that, within a Dash. */
  far: number[]
  /** Its speed, and the side of a square, in feet. */
  speed: number
  cellFeet: number
  /**
   * The squares it can stand on: `near` then `far` for a token one cell wide, else `at`, one
   * square per spot (the up-left of the middle ones for an even width). In step with them, the
   * feet walked this turn to stop there and the place in the list of the square it is reached
   * from. The first is the square the walk starts on, reached from itself.
   */
  feet: number[]
  from: number[]
  at?: number[]
  /** With `at`: how many of its squares the token fits; the rest are only walked through. */
  stands?: number
  /** Shut off from its turn's start since: the walk starts where the token stands. */
  cutOff?: true
}

/** Where the party appears when the table starts: a rectangle of cells, corners inclusive. */
export interface PartyStartArea {
  x0: number
  y0: number
  x1: number
  y1: number
  levelId?: string
}

export interface TokensState {
  library: Record<string, TokenDef>
  byScene: Record<string, Record<string, Token>>
  /** The DM's party start area per scene. Absent on rows written before it; never sent to players. */
  partyStart?: Record<string, PartyStartArea>
  /**
   * Where tokens land when the DM brings them to a level, per scene and level; each area carries
   * its `levelId`. The party start's level has none: that area is its spot (`levelSpotOf`). Absent
   * on rows written before it; never sent to players.
   */
  levelSpots?: Record<string, Record<string, PartyStartArea>>
  /** Per scene with a fight running (`turn-start`). Never sent to players. */
  turnStart?: Record<string, TurnStart>
  /**
   * Never stored, only in a seat's copy while a fight runs, by token id: a player's own tokens in
   * the turn order, and for the DM the token whose turn it is.
   */
  reach?: Record<string, TokenReach>
}

/** Why a player's character command was refused, at the head of the message. */
export const PC_TAKEN = 'pc-taken'
export const PC_ALREADY_OWNED = 'pc-already-owned'
export const PLAYER_PCS_OFF = 'player-pcs-off'
export const NO_OWN_PC = 'no-own-pc'
/** The DM's `place-pc` found no free ground near the party or its start area. */
export const NO_PC_SPOT = 'no-pc-spot'
/** The DM's `bring`: the level has no spot drawn, or its spot has no free ground for them all. */
export const NO_LEVEL_SPOT = 'no-level-spot'
export const LEVEL_SPOT_FULL = 'level-spot-full'
/** `pc-link-sheet`: the character already follows another sheet; resend with `replace: true`. */
export const PC_OTHER_SHEET = 'pc-other-sheet'
/** `pc-sync-sheet`: the character does not follow that sheet. */
export const SHEET_NOT_LINKED = 'sheet-not-linked'

/**
 * What the fog rules say about one scene (S3 D3/D6/D8). The sets are the server's — it
 * owns the map geometry and the fog/door state, computes these once per mutation and
 * caches them; this module only asks. Room membership is decided by the point, so a token
 * straddling a boundary belongs to whichever room holds its centre.
 */
export interface SceneVision {
  /** The room whose polygon contains the point; `null` outside every room (D6). */
  roomAt(x: number, y: number): string | null
  /**
   * Table fix pass §2.3 — solid things decide. Why a player's token may not stand at `to`, or
   * walk there from `from` (null = a place, no walk), on the walk grid of its level; null when
   * it may. Present wherever the scene has a map frame; it is the whole move rule there, the
   * straight-line crossing test included. `step`: `to` is one step from `from`, which has to cross
   * the edge between the two cells; a way round does not count.
   */
  walkRefusal?(token: Token, to: { x: number; y: number }, from: { x: number; y: number } | null, step?: boolean): string | null
  /**
   * Fog rework — is this spot ground the players have, on this level (absent = the map's first)?
   * With fog off it answers true everywhere; on, only for cleared cells. It is the whole of the
   * token rule (a token is sent when it stands on known ground, or is the seat's own) and the
   * move rule where the scene has no walk grid.
   */
  known(levelId: string | undefined, x: number, y: number): boolean
  /** The level a token's `levelId` puts it on: its own when the map has it, else Level 1. */
  levelOf?(levelId: string | undefined): string
  /** What a token walks on, for counting its steps. Absent or null where `walkRefusal` is absent. */
  walkGround?(token: Token): WalkGround | null
}

/** One level's walk grid as the players have it. */
export interface WalkGround {
  grid: WalkGrid
  /** Whether the players have the ground of a cell. */
  known(i: number): boolean
  /** Differs whenever `known` could answer differently. */
  knownKey: string
  /** Feet across one cell. */
  cellFeet: number
}

/** The fight running on a scene: whose turn it is, and every token in the turn order. */
export interface Fight {
  turnTokenId: string | null
  tokenIds: ReadonlySet<string>
}
/** Null when no fight is running on the scene; one still rolling initiative is not running. */
export type FightOf = (sceneId: string) => Fight | null

/**
 * Why a space refused a token, as a stable prefix on the refusal message.
 *
 * The wire's `code` is `invalid-command` for every rejection, so — exactly as the doors
 * module already does with `door-locked` — the discriminator is a constant at the head of
 * the text. The sentence after it still reads as English and still contains "cannot be
 * occupied", which is what the shipped client gates on, so an old client keeps working and
 * a new one can match the prefix.
 */
export const MOVE_BLOCKED = 'move-blocked'
export const ROOM_UNEXPLORED = 'room-unexplored'
export const OUTSIDE_MAP = 'outside-map'
/** The spot is ground, but rock or a wall fills the cell. */
export const SOLID_GROUND = 'solid-ground'
/** The speed limit: a player's move off turn, and one past a Dash. The sentence after is shown as it is. */
export const NOT_YOUR_TURN = 'not-your-turn'
export const TOO_FAR = 'too-far'

/** Internal: the server clears every effect timer on a scene when its encounter ends. */
export const CLEAR_EFFECTS = 'clear-effects'

/**
 * `null` = no map to judge the scene by, which hides nothing — also the default when no
 * lookup is wired at all. `redact` passes the viewer it is redacting for; the command
 * callers omit it.
 */
export type VisionOf = (sceneId: string, viewer?: Viewer) => SceneVision | null

/**
 * Which tokens a seat's level shows: a predicate over a token's `levelId`, or null when the
 * scene has one level (or no map), which shows every token. The server answers it from the
 * seat's viewed level (`viewedLevel`, triggers).
 */
/**
 * The ground a scene's tokens stand on (plateaus, plan §7): how high a point is, and whether a
 * straight move from one point to another crosses a raised edge whose crossing kind refuses
 * it. The server answers it from the scene's map and the live crossing rules; null on a scene
 * with no map, where every point is level ground and nothing refuses.
 */
export interface SceneTerrain {
  elevationAt(x: number, y: number, levelId?: string): number
  /** The refusal message for a player's move, or null when it may go. */
  crossingRefusal(from: { x: number; y: number }, to: { x: number; y: number }, levelId?: string): string | null
}
export type TerrainOf = (sceneId: string) => SceneTerrain | null

export type LevelFilterOf = (sceneId: string, viewer: Viewer) => ((levelId: string | undefined) => boolean) | null

/**
 * Table v2 — the DM's pause and movement lock (the `table` module). A player's `move` is
 * refused while either is on; the DM's never is. Null when nothing is wired, which is "off".
 *
 * Table lobby pass: `started` (players are on the map; false is the lobby), `playersMakePcs`
 * (a player may make their own character) and `lobbyShowsScene` (the lobby shows the scene's
 * name and picture), all on the session's row beside the other two.
 */
export interface TableFlags {
  paused: boolean
  movementLocked: boolean
  started: boolean
  playersMakePcs: boolean
  lobbyShowsScene: boolean
  /** In a fight, players move on their own turn and no farther than a Dash. */
  speedLimit: boolean
}
export type TableOf = (scope: { campaignId: string; sessionId: string }) => TableFlags | null
