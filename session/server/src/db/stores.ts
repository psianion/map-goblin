// Prepared statements behind small classes. Rows come back exactly as stored
// (snake_case, SQLite's 0/1 for booleans) — a mapping layer would buy nothing here.

import { randomUUID } from 'node:crypto'
import type { Role } from '@dnd/core/src/shared/protocol'
import { countEdits, type SittingEdits } from '@dnd/mechanics/record/edits'
import type { TableFlags } from '@dnd/mechanics/tokens'
import type { Statement } from 'better-sqlite3'
import type { Database } from './db'

/** D7 — `.mapbuilder` files reach 20MB on the wire; anything past that we do not accept. */
export const MAX_MAP_BYTES = 20 * 1024 * 1024

/**
 * The same map *unpacked*, which is the form we store and hand back.
 *
 * A `.mapbuilder` carries the DM's imported pictures base64'd inside its JSON, and base64
 * of already-compressed PNG bytes gzips back down to roughly what it started as — so the
 * decompressed document runs well over the wire cap while the upload itself is comfortably
 * under it. Held at 20MB, three imported images were enough to have a perfectly good map
 * refused as unreadable. 3.2x the wire cap: room for the art, still a bounded expansion
 * ratio rather than an open invitation to a zip bomb.
 */
export const MAX_MAP_JSON_BYTES = 64 * 1024 * 1024

/** D11 — a token portrait, not a wallpaper. */
export const MAX_ASSET_BYTES = 2 * 1024 * 1024

export interface Campaign {
  id: string
  name: string
  created_at: number
  updated_at: number
  /** Migration 015: the `assets` row holding the campaign's cover, or null for none. */
  cover_asset_id: string | null
}

export interface MapRow {
  id: string
  campaign_id: string
  name: string
  /** The `.mapbuilder` JSON, verbatim. */
  data: string
  size_bytes: number
  imported_at: number
}

/** What the scene list needs — the same row without the multi-megabyte `data` blob. */
export type MapMeta = Omit<MapRow, 'data'>

export interface SessionRow {
  id: string
  campaign_id: string
  invite_code: string
  active_scene_id: string | null
  /** SQLite boolean: 1 while the session is live, 0 once ended. */
  active: number
  created_at: number
  /** SQLite boolean (migration 006): the DM has paused the table. */
  paused: number
  /** SQLite boolean (migration 006): players may not move their tokens. */
  movement_locked: number
  /** SQLite boolean (migration 009): players are on the map; 0 is the lobby. */
  started: number
  /** SQLite boolean (migration 009): a player may make their own character. */
  players_make_pcs: number
  /** SQLite boolean (migration 009): the lobby shows the scene's name and picture. */
  lobby_shows_scene: number
  /** SQLite boolean (migration 016): in a fight, players move on their turn, up to a Dash. */
  speed_limit: number
}

export interface Identity {
  id: string
  campaign_id: string
  name: string
  role: Role
  banned: number
  last_seen: number | null
  /** Migration 011: the Discord account this seat signed in with; all three null for a guest. */
  discord_id: string | null
  discord_name: string | null
  /** A full image address, or null for an account with no picture. */
  discord_avatar: string | null
  /** SQLite boolean (migration 012): one of the bot's own seats, never a person. */
  service: number
}

/** Migration 011: the Discord server a campaign plays in. */
export interface CampaignDiscordRow {
  campaign_id: string
  guild_id: string
  guild_name: string
  dm_discord_id: string
  /** SQLite boolean: a player may still join by name alone. */
  allow_guests: number
  updated_at: number
}

export interface Pass {
  id: string
  /** null = server admin pass (D6); otherwise the campaign it authorizes. */
  campaign_id: string | null
  token_hash: string
  /** null = never expires. */
  expires_at: number | null
}

export class CampaignStore {
  readonly #insert
  readonly #get
  readonly #list
  readonly #touch
  readonly #db
  /** Prepared on first use: a database migrated only part of the way has no cover column yet. */
  #setCover: Statement<[string | null, string]> | undefined

  constructor(db: Database) {
    this.#db = db
    this.#insert = db.prepare<[string, string, number, number]>(
      'INSERT INTO campaigns (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)',
    )
    this.#get = db.prepare<[string], Campaign>('SELECT * FROM campaigns WHERE id = ?')
    this.#list = db.prepare<[], Campaign>('SELECT * FROM campaigns ORDER BY updated_at DESC')
    this.#touch = db.prepare<[number, string]>('UPDATE campaigns SET updated_at = ? WHERE id = ?')
  }

  create(name: string): Campaign {
    const campaign: Campaign = { id: randomUUID(), name, created_at: Date.now(), updated_at: Date.now(), cover_asset_id: null }
    this.#insert.run(campaign.id, campaign.name, campaign.created_at, campaign.updated_at)
    return campaign
  }

  get(id: string): Campaign | undefined {
    return this.#get.get(id)
  }

  list(): Campaign[] {
    return this.#list.all()
  }

  /** Marks the campaign as touched — call after anything that changes what it contains. */
  touch(id: string): void {
    this.#touch.run(Date.now(), id)
  }

  /** Points the campaign at its cover's asset row, or at none with null. */
  setCover(id: string, assetId: string | null): void {
    this.#setCover ??= this.#db.prepare<[string | null, string]>('UPDATE campaigns SET cover_asset_id = ? WHERE id = ?')
    this.#setCover.run(assetId, id)
  }
}

export class MapStore {
  readonly #insert
  readonly #get
  readonly #list
  readonly #db

  constructor(db: Database) {
    this.#db = db
    this.#insert = db.prepare<[string, string, string, string, number, number]>(
      'INSERT INTO maps (id, campaign_id, name, data, size_bytes, imported_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    this.#get = db.prepare<[string], MapRow>('SELECT * FROM maps WHERE id = ?')
    // Deliberately not `SELECT *`: the scene list must not drag 20MB blobs into memory.
    this.#list = db.prepare<[string], MapMeta>(
      'SELECT id, campaign_id, name, size_bytes, imported_at FROM maps WHERE campaign_id = ? ORDER BY imported_at',
    )
  }

  /**
   * @throws if `data` exceeds {@link MAX_MAP_JSON_BYTES}. `data` is the unpacked JSON, so
   * this is the unpacked cap, not the wire one. The size is measured here rather than
   * trusted from the caller — a caller-supplied count is a cap you can lie past, and it
   * would also let `size_bytes` disagree with what is actually stored.
   */
  insert(id: string, campaignId: string, name: string, data: string): MapRow {
    const size_bytes = Buffer.byteLength(data, 'utf8')
    if (size_bytes > MAX_MAP_JSON_BYTES) {
      throw new Error(
        `map too large: ${size_bytes} bytes exceeds the ${MAX_MAP_JSON_BYTES} byte limit`,
      )
    }
    const row: MapRow = { id, campaign_id: campaignId, name, data, size_bytes, imported_at: Date.now() }
    this.#insert.run(row.id, row.campaign_id, row.name, row.data, row.size_bytes, row.imported_at)
    return row
  }

  get(id: string): MapRow | undefined {
    return this.#get.get(id)
  }

  /** Metadata only — fetch the payload with {@link get} when a client actually renders it. */
  listByCampaign(campaignId: string): MapMeta[] {
    return this.#list.all(campaignId)
  }

  /**
   * A map row no scene points at any more: the one a republish replaced, or a deleted scene's.
   * A row a session's record names stays: it is the map as that session saw it.
   */
  delete(id: string): void {
    // Prepared here for the same reason as below: the record's table is migration 010. A republish is rare.
    this.#db.prepare<[string]>('DELETE FROM maps WHERE id = ? AND id NOT IN (SELECT map_id FROM session_maps)').run(id)
  }

  /** The startup sweep: every row no scene references and no session's record names. Returns how many went. */
  deleteUnreferenced(): number {
    // Prepared here, not in the constructor: a store can be opened on a database that
    // predates the scenes table (the migration tests do).
    return this.#db
      .prepare('DELETE FROM maps WHERE id NOT IN (SELECT map_id FROM scenes) AND id NOT IN (SELECT map_id FROM session_maps)')
      .run().changes
  }
}

export interface SceneRow {
  id: string
  campaign_id: string
  /** The map row this scene currently renders — the part re-publish repoints. */
  map_id: string
  name: string
  /** Flat drag-order (D4 of #47 — no chapters/acts). Dense per campaign, ascending. */
  sort_index: number
  /** SQLite boolean: 0 (default, hidden) until the DM opts a scene into the player list. */
  visible_to_players: number
  created_at: number
  updated_at: number
  /** DM-authored trigger prep (M3), JSON-encoded `ScenePrep` — null until the DM has any. */
  prep: string | null
}

/**
 * Scenes (#47): a scene is a published snapshot with its own id, distinct from the map
 * row backing it. `id` never changes after creation — fog, tokens, doors and
 * `sessions.active_scene_id` are all keyed by it — only `map_id` moves, which is what
 * lets a re-publish update a scene in place instead of orphaning it under a fresh id.
 */
export class SceneStore {
  readonly #db
  readonly #insert
  readonly #get
  readonly #list
  readonly #nextSort
  readonly #republish
  readonly #rename
  readonly #setVisible
  readonly #setSort
  readonly #setPrep
  readonly #delete

  constructor(db: Database) {
    this.#db = db
    this.#insert = db.prepare<[string, string, string, string, number, number, number, string | null]>(
      `INSERT INTO scenes (id, campaign_id, map_id, name, sort_index, created_at, updated_at, prep)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    this.#get = db.prepare<[string], SceneRow>('SELECT * FROM scenes WHERE id = ?')
    this.#list = db.prepare<[string], SceneRow>(
      'SELECT * FROM scenes WHERE campaign_id = ? ORDER BY sort_index',
    )
    this.#nextSort = db.prepare<[string], { n: number }>(
      'SELECT COALESCE(MAX(sort_index), -1) + 1 AS n FROM scenes WHERE campaign_id = ?',
    )
    this.#republish = db.prepare<[string, number, string]>(
      'UPDATE scenes SET map_id = ?, updated_at = ? WHERE id = ?',
    )
    this.#rename = db.prepare<[string, number, string]>(
      'UPDATE scenes SET name = ?, updated_at = ? WHERE id = ?',
    )
    this.#setVisible = db.prepare<[number, number, string]>(
      'UPDATE scenes SET visible_to_players = ?, updated_at = ? WHERE id = ?',
    )
    this.#setSort = db.prepare<[number, string]>('UPDATE scenes SET sort_index = ? WHERE id = ?')
    this.#setPrep = db.prepare<[string | null, number, string]>(
      'UPDATE scenes SET prep = ?, updated_at = ? WHERE id = ?',
    )
    this.#delete = db.prepare<[string]>('DELETE FROM scenes WHERE id = ?')
  }

  /**
   * `id` is the map's own freshly-minted id in the common "upload = publish" path
   * (http.ts's `uploadMap`), which is what lets an existing sceneId keep meaning the
   * same thing it always did. A scene published any other way mints its own.
   */
  create(id: string, campaignId: string, mapId: string, name: string, prep: string | null = null): SceneRow {
    const sortIndex = (this.#nextSort.get(campaignId) as { n: number }).n
    const now = Date.now()
    this.#insert.run(id, campaignId, mapId, name, sortIndex, now, now, prep)
    return {
      id,
      campaign_id: campaignId,
      map_id: mapId,
      name,
      sort_index: sortIndex,
      visible_to_players: 0,
      created_at: now,
      updated_at: now,
      prep,
    }
  }

  get(id: string): SceneRow | undefined {
    return this.#get.get(id)
  }

  listByCampaign(campaignId: string): SceneRow[] {
    return this.#list.all(campaignId)
  }

  /** Re-publish (#47 D1): repoints at a new map row without moving the scene's own id. */
  republish(id: string, mapId: string): void {
    this.#republish.run(mapId, Date.now(), id)
  }

  /** M3 — the handler decides keep-vs-overwrite; this always writes what it is given. */
  setPrep(id: string, prep: string | null): void {
    this.#setPrep.run(prep, Date.now(), id)
  }

  rename(id: string, name: string): void {
    this.#rename.run(name, Date.now(), id)
  }

  setVisibleToPlayers(id: string, visible: boolean): void {
    this.#setVisible.run(visible ? 1 : 0, Date.now(), id)
  }

  /** Bulk flat reorder (#47 D4) — `order` is every scene id for the campaign, in the new order. */
  reorder(order: readonly string[]): void {
    this.#db.transaction(() => {
      order.forEach((id, index) => this.#setSort.run(index, id))
    })()
  }

  delete(id: string): void {
    this.#delete.run(id)
  }
}

export class SessionStore {
  readonly #db
  readonly #insert
  readonly #byId
  readonly #byCode
  readonly #activeByCampaign
  readonly #setScene
  readonly #clearScene
  readonly #end
  readonly #endCampaign

  constructor(db: Database) {
    this.#db = db
    this.#insert = db.prepare<[string, string, string, number]>(
      // A new table opens in the lobby (migration 009), showing the scene; a row from before it
      // keeps running.
      'INSERT INTO sessions (id, campaign_id, invite_code, active, created_at, started, players_make_pcs, lobby_shows_scene) VALUES (?, ?, ?, 1, ?, 0, 1, 1)',
    )
    this.#byId = db.prepare<[string], SessionRow>('SELECT * FROM sessions WHERE id = ?')
    this.#byCode = db.prepare<[string], SessionRow>(
      'SELECT * FROM sessions WHERE invite_code = ? AND active = 1',
    )
    this.#activeByCampaign = db.prepare<[string], SessionRow>(
      'SELECT * FROM sessions WHERE campaign_id = ? AND active = 1',
    )
    this.#setScene = db.prepare<[string | null, string]>(
      'UPDATE sessions SET active_scene_id = ? WHERE id = ?',
    )
    this.#clearScene = db.prepare<[string]>(
      'UPDATE sessions SET active_scene_id = NULL WHERE active_scene_id = ?',
    )
    this.#end = db.prepare<[string]>('UPDATE sessions SET active = 0 WHERE id = ?')
    this.#endCampaign = db.prepare<[string]>(
      'UPDATE sessions SET active = 0 WHERE campaign_id = ? AND active = 1',
    )
  }

  /** Starting a session ends whatever was still running for that campaign. */
  createSession(campaignId: string, inviteCode: string): SessionRow {
    const row: SessionRow = {
      id: randomUUID(),
      campaign_id: campaignId,
      invite_code: inviteCode,
      active_scene_id: null,
      active: 1,
      created_at: Date.now(),
      paused: 0,
      movement_locked: 0,
      started: 0,
      players_make_pcs: 1,
      lobby_shows_scene: 1,
      speed_limit: 0,
    }
    this.#db.transaction(() => {
      this.#endCampaign.run(campaignId)
      this.#insert.run(row.id, row.campaign_id, row.invite_code, row.created_at)
    })()
    return row
  }

  /** Ended sessions included — the caller decides whether `active` still matters. */
  get(id: string): SessionRow | undefined {
    return this.#byId.get(id)
  }

  /** Active sessions only — a code from an ended session resolves to nothing (§2.3: 404). */
  getByInviteCode(code: string): SessionRow | undefined {
    return this.#byCode.get(code)
  }

  getActiveByCampaign(campaignId: string): SessionRow | undefined {
    return this.#activeByCampaign.get(campaignId)
  }

  /** Every running table — the server's one-time passes at start read it. */
  listActive(): SessionRow[] {
    return this.#db.prepare<[], SessionRow>('SELECT * FROM sessions WHERE active = 1').all()
  }

  setActiveScene(sessionId: string, sceneId: string | null): void {
    this.#setScene.run(sceneId, sessionId)
  }

  /**
   * Table v2 — the DM's pause and movement lock (migration 006), the lobby's three flags (009)
   * and the speed limit (016), written by the `table` module.
   */
  setTableFlags(sessionId: string, flags: TableFlags): void {
    this.#db
      .prepare<[number, number, number, number, number, number, string]>(
        'UPDATE sessions SET paused = ?, movement_locked = ?, started = ?, players_make_pcs = ?, lobby_shows_scene = ?, speed_limit = ? WHERE id = ?',
      )
      .run(
        flags.paused ? 1 : 0,
        flags.movementLocked ? 1 : 0,
        flags.started ? 1 : 0,
        flags.playersMakePcs ? 1 : 0,
        flags.lobbyShowsScene ? 1 : 0,
        flags.speedLimit ? 1 : 0,
        sessionId,
      )
  }

  /** #47 — a deleted scene stops being anyone's active one, in whatever session had it. */
  clearActiveScene(sceneId: string): void {
    this.#clearScene.run(sceneId)
  }

  endSession(sessionId: string): void {
    this.#end.run(sessionId)
  }
}

export class IdentityStore {
  readonly #insert
  readonly #get
  readonly #ban
  readonly #touch
  readonly #byCampaignAndRole
  readonly #list
  readonly #byDiscord
  readonly #setDiscord
  readonly #rename
  readonly #service
  readonly #remove

  constructor(db: Database) {
    this.#remove = db.prepare<[string]>('DELETE FROM identities WHERE id = ?')
    this.#rename = db.prepare<[string, string]>('UPDATE identities SET name = ? WHERE id = ?')
    this.#insert = db.prepare<[string, string, string, string, number]>(
      'INSERT INTO identities (id, campaign_id, name, role, service) VALUES (?, ?, ?, ?, ?)',
    )
    this.#service = db.prepare<[string, string], Identity>(
      'SELECT * FROM identities WHERE campaign_id = ? AND role = ? AND service = 1 AND banned = 0 LIMIT 1',
    )
    this.#byDiscord = db.prepare<[string, string, string], Identity>(
      'SELECT * FROM identities WHERE campaign_id = ? AND role = ? AND discord_id = ?',
    )
    this.#setDiscord = db.prepare<[string, string, string | null, string]>(
      'UPDATE identities SET discord_id = ?, discord_name = ?, discord_avatar = ? WHERE id = ?',
    )
    this.#get = db.prepare<[string], Identity>('SELECT * FROM identities WHERE id = ?')
    this.#ban = db.prepare<[string]>('UPDATE identities SET banned = 1 WHERE id = ?')
    this.#touch = db.prepare<[number, string]>('UPDATE identities SET last_seen = ? WHERE id = ?')
    // A banned DM identity is not a candidate to reuse — its token would just be refused
    // the moment it was spent (N10, see `requireSession`'s banned check).
    this.#byCampaignAndRole = db.prepare<[string, string], Identity>(
      'SELECT * FROM identities WHERE campaign_id = ? AND role = ? AND banned = 0 LIMIT 1',
    )
    this.#list = db.prepare<[string], Identity>('SELECT * FROM identities WHERE campaign_id = ?')
  }

  /** `id` comes from the caller because A4 signs it into the session token as it mints one. */
  mint(id: string, campaignId: string, name: string, role: Role, service = false): Identity {
    this.#insert.run(id, campaignId, name, role, service ? 1 : 0)
    return {
      id,
      campaign_id: campaignId,
      name,
      role,
      banned: 0,
      last_seen: null,
      discord_id: null,
      discord_name: null,
      discord_avatar: null,
      service: service ? 1 : 0,
    }
  }

  get(id: string): Identity | undefined {
    return this.#get.get(id)
  }

  /** The bot's own unbanned seat in this role, if it has one yet. */
  findService(campaignId: string, role: Role): Identity | undefined {
    return this.#service.get(campaignId, role)
  }

  /** The seat this Discord account holds in this role, banned or not (the caller refuses a ban). */
  findByDiscord(campaignId: string, role: Role, discordId: string): Identity | undefined {
    return this.#byDiscord.get(campaignId, role, discordId)
  }

  setDiscord(id: string, discord: { discordId: string; name: string; avatar: string | null }): void {
    this.#setDiscord.run(discord.discordId, discord.name, discord.avatar, id)
  }

  /** A seat's display name, refreshed from Discord on every sign-in. */
  rename(id: string, name: string): void {
    this.#rename.run(name, id)
  }

  /** The campaign's existing, unbanned holder of this role, if any (N10 — dm-token reuse). */
  findByCampaignAndRole(campaignId: string, role: Role): Identity | undefined {
    return this.#byCampaignAndRole.get(campaignId, role)
  }

  listByCampaign(campaignId: string): Identity[] {
    return this.#list.all(campaignId)
  }

  ban(id: string): void {
    this.#ban.run(id)
  }

  /** A seat gone for good: its token is refused from then on, the way an unknown one is. */
  remove(id: string): void {
    this.#remove.run(id)
  }

  /** An identity the server has never heard of is not banned — it is simply unknown. */
  isBanned(id: string): boolean {
    return this.get(id)?.banned === 1
  }

  touchLastSeen(id: string): void {
    this.#touch.run(Date.now(), id)
  }
}

export class PassStore {
  readonly #insert
  readonly #byHash
  readonly #serverAdmin

  constructor(db: Database) {
    this.#insert = db.prepare<[string, string | null, string, number | null]>(
      'INSERT INTO passes (id, campaign_id, token_hash, expires_at) VALUES (?, ?, ?, ?)',
    )
    this.#byHash = db.prepare<[string, number], Pass>(
      'SELECT * FROM passes WHERE token_hash = ? AND (expires_at IS NULL OR expires_at > ?)',
    )
    this.#serverAdmin = db.prepare<[], Pass>('SELECT * FROM passes WHERE campaign_id IS NULL LIMIT 1')
  }

  create(tokenHash: string, campaignId: string | null, expiresAt: number | null): Pass {
    const pass: Pass = { id: randomUUID(), campaign_id: campaignId, token_hash: tokenHash, expires_at: expiresAt }
    this.#insert.run(pass.id, pass.campaign_id, pass.token_hash, pass.expires_at)
    return pass
  }

  /** Expiry is checked in SQL, so an expired pass is indistinguishable from no pass. */
  findValidByHash(tokenHash: string): Pass | undefined {
    return this.#byHash.get(tokenHash, Date.now())
  }

  /** Has the server admin pass been minted yet? Answers "is this the first run?" (D6). */
  hasServerAdmin(): boolean {
    return this.#serverAdmin.get() !== undefined
  }
}

export interface AssetRow {
  id: string
  campaign_id: string
  mime: string
  bytes: Buffer
  size: number
  created_at: number
}

/** D11 — image blobs modules point an id at (token portraits today). */
export class AssetStore {
  readonly #insert
  readonly #get
  readonly #list
  readonly #delete

  constructor(db: Database) {
    this.#list = db.prepare<[string], AssetRow>('SELECT * FROM assets WHERE campaign_id = ? ORDER BY created_at')
    this.#insert = db.prepare<[string, string, string, Buffer, number, number]>(
      'INSERT INTO assets (id, campaign_id, mime, bytes, size, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    this.#get = db.prepare<[string], AssetRow>('SELECT * FROM assets WHERE id = ?')
    this.#delete = db.prepare<[string]>('DELETE FROM assets WHERE id = ?')
  }

  /** Size is measured here, not trusted from the caller — same reason as MapStore.insert. */
  insert(id: string, campaignId: string, mime: string, bytes: Buffer): AssetRow {
    const row: AssetRow = {
      id,
      campaign_id: campaignId,
      mime,
      bytes,
      size: bytes.length,
      created_at: Date.now(),
    }
    this.#insert.run(row.id, row.campaign_id, row.mime, row.bytes, row.size, row.created_at)
    return row
  }

  get(id: string): AssetRow | undefined {
    return this.#get.get(id)
  }

  /** Every asset a campaign holds, bytes included — the campaign export reads them all. */
  listByCampaign(campaignId: string): AssetRow[] {
    return this.#list.all(campaignId)
  }

  /** Removes one asset row; an id that is not there is not an error. */
  delete(id: string): void {
    this.#delete.run(id)
  }
}

/** ~480px of webp or jpeg: a card picture, not a second copy of the map. */
export const MAX_THUMBNAIL_BYTES = 300 * 1024

export interface ThumbnailRow {
  map_id: string
  mime: string
  bytes: Buffer
  created_at: number
}

/** A 64px grey picture for the players' lobby, nowhere near a readable map. */
export const MAX_BACKDROP_BYTES = 20 * 1024

/**
 * Migration 007 — one picture per map row, gone with the row (ON DELETE CASCADE). Migration
 * 013 — the lobby backdrop made from it, kept and removed the same way.
 */
export class ThumbnailStore {
  readonly #put
  readonly #get
  readonly #mapIds
  readonly #campaignOf
  readonly #putBackdrop
  readonly #getBackdrop

  constructor(db: Database) {
    this.#putBackdrop = db.prepare<[string, string, Buffer, number]>(
      'INSERT OR REPLACE INTO map_backdrops (map_id, mime, bytes, created_at) VALUES (?, ?, ?, ?)',
    )
    this.#getBackdrop = db.prepare<[string], ThumbnailRow>('SELECT * FROM map_backdrops WHERE map_id = ?')
    this.#campaignOf = db.prepare<[string], { campaign_id: string }>('SELECT campaign_id FROM maps WHERE id = ?')
    this.#put = db.prepare<[string, string, Buffer, number]>(
      'INSERT OR REPLACE INTO map_thumbnails (map_id, mime, bytes, created_at) VALUES (?, ?, ?, ?)',
    )
    this.#get = db.prepare<[string], ThumbnailRow>('SELECT * FROM map_thumbnails WHERE map_id = ?')
    this.#mapIds = db.prepare<[string], { map_id: string }>(
      'SELECT t.map_id FROM map_thumbnails t JOIN maps m ON m.id = t.map_id WHERE m.campaign_id = ?',
    )
  }

  /** The campaign a map row belongs to, without reading the map itself. */
  campaignOf(mapId: string): string | undefined {
    return this.#campaignOf.get(mapId)?.campaign_id
  }

  put(mapId: string, mime: string, bytes: Buffer): void {
    this.#put.run(mapId, mime, bytes, Date.now())
  }

  get(mapId: string): ThumbnailRow | undefined {
    return this.#get.get(mapId)
  }

  putBackdrop(mapId: string, mime: string, bytes: Buffer): void {
    this.#putBackdrop.run(mapId, mime, bytes, Date.now())
  }

  backdrop(mapId: string): ThumbnailRow | undefined {
    return this.#getBackdrop.get(mapId)
  }

  /** The map rows in a campaign that have a picture — the scene list's flag. */
  mapIdsInCampaign(campaignId: string): Set<string> {
    return new Set(this.#mapIds.all(campaignId).map((r) => r.map_id))
  }
}

/** How long a streamed write may wait in memory before it is written (`putSoon`). */
export const HOLD_MS = 1000

/**
 * D5 — one row per `(campaign_id, module)`. State is opaque JSON: the registry knows what
 * shape it is, this class only knows how to keep it. Written on every `setState`, except the
 * steps of a move still streaming in (a drag), which wait in memory a moment (`putSoon`).
 */
export class ModuleStateStore {
  readonly #get
  readonly #put
  readonly #list
  #revision = 0
  /** Streamed writes not in the database yet, by campaign and module. */
  readonly #held = new Map<string, { campaignId: string; moduleId: string; state: unknown; timer: NodeJS.Timeout }>()

  constructor(db: Database) {
    this.#list = db.prepare<[string], { module: string; state: string }>(
      'SELECT module, state FROM module_state WHERE campaign_id = ? ORDER BY module',
    )
    this.#get = db.prepare<[string, string], { state: string }>(
      'SELECT state FROM module_state WHERE campaign_id = ? AND module = ?',
    )
    this.#put = db.prepare<[string, string, string]>(
      `INSERT INTO module_state (campaign_id, module, state) VALUES (?, ?, ?)
       ON CONFLICT (campaign_id, module) DO UPDATE SET state = excluded.state`,
    )
  }

  /**
   * undefined = never written, which is the registry's cue to seed `initialState`. A held write
   * reads back at once, as a copy, the way a row is parsed fresh for every reader.
   */
  get(campaignId: string, moduleId: string): unknown {
    const held = this.#held.get(heldKey(campaignId, moduleId))
    if (held) return structuredClone(held.state)
    const row = this.#get.get(campaignId, moduleId)
    return row === undefined ? undefined : JSON.parse(row.state)
  }

  /** Written now; a streamed write still held for the same slice is superseded. */
  put(campaignId: string, moduleId: string, state: unknown): void {
    this.#drop(heldKey(campaignId, moduleId))
    this.#put.run(campaignId, moduleId, JSON.stringify(state))
    this.#revision++
  }

  /**
   * One step of a move still streaming in: readable at once, written within `HOLD_MS`, so a
   * drag's ten steps a second cost the database one write a second. The step that ends the
   * drag is a `put` (or a `flush`), which lands it.
   */
  putSoon(campaignId: string, moduleId: string, state: unknown): void {
    const key = heldKey(campaignId, moduleId)
    const held = this.#held.get(key)
    if (held) {
      held.state = state
    } else {
      const timer = setTimeout(() => this.#write(key), HOLD_MS)
      timer.unref()
      this.#held.set(key, { campaignId, moduleId, state, timer })
    }
    this.#revision++
  }

  /** Every held write written now: for one campaign, one slice of it, or all of them. */
  flush(campaignId?: string, moduleId?: string): void {
    for (const [key, held] of this.#held) {
      if (campaignId !== undefined && held.campaignId !== campaignId) continue
      if (moduleId !== undefined && held.moduleId !== moduleId) continue
      this.#write(key)
    }
  }

  #write(key: string): void {
    const held = this.#drop(key)
    if (!held) return
    try {
      this.#put.run(held.campaignId, held.moduleId, JSON.stringify(held.state))
    } catch (err) {
      // A timer that outlived its database (a test tearing down) has nowhere to write to.
      console.warn(`[state] held ${held.moduleId} write was not saved`, err)
    }
  }

  #drop(key: string): { campaignId: string; moduleId: string; state: unknown } | undefined {
    const held = this.#held.get(key)
    if (!held) return undefined
    clearTimeout(held.timer)
    this.#held.delete(key)
    return held
  }

  /** Every module's slice for a campaign, by module name — the campaign export's state.json. */
  listByCampaign(campaignId: string): Record<string, unknown> {
    const rows = Object.fromEntries(this.#list.all(campaignId).map((row) => [row.module, JSON.parse(row.state)]))
    for (const held of this.#held.values()) {
      if (held.campaignId === campaignId) rows[held.moduleId] = structuredClone(held.state)
    }
    return rows
  }

  /**
   * Writes so far. S3's fog cache keys itself on this: every answer it holds is derived
   * from module state, so "nothing has been written since" is exactly "still valid", and
   * there is no invalidation call anyone can forget to make.
   */
  get revision(): number {
    return this.#revision
  }
}

const heldKey = (campaignId: string, moduleId: string): string => `${campaignId}\u0000${moduleId}`

export interface JournalRow {
  session_id: string
  seq: number
  at: number
  kind: string
  /** The identity that caused the row, when there is one. */
  seat: string | null
  scene_id: string | null
  /** JSON; its shape is the row kind's (modules/journal.ts). */
  body: string
}

/** One session's record as the replay list names it: when it began, and the span of its rows. */
export interface RecordSummary {
  session_id: string
  created_at: number
  /** SQLite boolean: the session is still open. */
  active: number
  rows: number
  first_at: number
  last_at: number
}

/**
 * Migration 010 — the session record: rows in `seq` order per session, and the map rows a
 * session's record names. This class only keeps them; modules/journal.ts says what they hold.
 */
export class JournalStore {
  readonly #append
  readonly #appendMany
  readonly #nextSeq
  readonly #rows
  readonly #pin
  readonly #pinned
  readonly #summaries

  constructor(db: Database) {
    this.#append = db.prepare<[string, number, number, string, string | null, string | null, string]>(
      'INSERT INTO session_journal (session_id, seq, at, kind, seat, scene_id, body) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    this.#appendMany = db.transaction((rows: readonly JournalRow[]) => {
      for (const r of rows) this.#append.run(r.session_id, r.seq, r.at, r.kind, r.seat, r.scene_id, r.body)
    })
    this.#nextSeq = db.prepare<[string], { n: number }>(
      'SELECT COALESCE(MAX(seq), -1) + 1 AS n FROM session_journal WHERE session_id = ?',
    )
    this.#rows = db.prepare<[string], JournalRow>('SELECT * FROM session_journal WHERE session_id = ? ORDER BY seq')
    this.#pin = db.prepare<[string, string]>('INSERT OR IGNORE INTO session_maps (session_id, map_id) VALUES (?, ?)')
    this.#pinned = db.prepare<[string, string], { n: number }>(
      'SELECT 1 AS n FROM session_maps WHERE session_id = ? AND map_id = ?',
    )
    this.#summaries = db.prepare<[string], RecordSummary>(
      `SELECT s.id AS session_id, s.created_at, s.active, COUNT(*) AS rows, MIN(j.at) AS first_at, MAX(j.at) AS last_at
       FROM session_journal j JOIN sessions s ON s.id = j.session_id
       WHERE s.campaign_id = ?
       GROUP BY s.id
       ORDER BY s.created_at DESC`,
    )
  }

  /** Every row in one commit, or none of them. */
  appendMany(rows: readonly JournalRow[]): void {
    this.#appendMany(rows)
  }

  /** The seq the session's next row takes: 0 for a session with no record yet. */
  nextSeq(sessionId: string): number {
    return (this.#nextSeq.get(sessionId) as { n: number }).n
  }

  rows(sessionId: string): JournalRow[] {
    return this.#rows.all(sessionId)
  }

  /** Keeps a map row for the session's record (MapStore leaves a pinned row alone). */
  pin(sessionId: string, mapId: string): void {
    this.#pin.run(sessionId, mapId)
  }

  /** Whether the session's record names this map row. */
  pinned(sessionId: string, mapId: string): boolean {
    return this.#pinned.get(sessionId, mapId) !== undefined
  }

  /** The campaign's sessions that have a record, newest first. */
  summaries(campaignId: string): RecordSummary[] {
    return this.#summaries.all(campaignId)
  }
}

/** Migration 011: which Discord server a campaign is linked to, and whether guests may join. */
export class CampaignDiscordStore {
  readonly #get
  readonly #byDm
  readonly #put
  readonly #allowGuests

  constructor(db: Database) {
    this.#get = db.prepare<[string], CampaignDiscordRow>('SELECT * FROM campaign_discord WHERE campaign_id = ?')
    this.#byDm = db.prepare<[string], CampaignDiscordRow>(
      'SELECT * FROM campaign_discord WHERE dm_discord_id = ? ORDER BY updated_at DESC, campaign_id',
    )
    // A relink keeps the DM's guest switch as it was.
    this.#put = db.prepare<[string, string, string, string, number]>(
      `INSERT INTO campaign_discord (campaign_id, guild_id, guild_name, dm_discord_id, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (campaign_id) DO UPDATE SET
         guild_id = excluded.guild_id, guild_name = excluded.guild_name,
         dm_discord_id = excluded.dm_discord_id, updated_at = excluded.updated_at`,
    )
    this.#allowGuests = db.prepare<[number, number, string]>(
      'UPDATE campaign_discord SET allow_guests = ?, updated_at = ? WHERE campaign_id = ?',
    )
  }

  get(campaignId: string): CampaignDiscordRow | undefined {
    return this.#get.get(campaignId)
  }

  /** Every campaign this Discord account is the DM of, the latest linked first. */
  listByDm(discordId: string): CampaignDiscordRow[] {
    return this.#byDm.all(discordId)
  }

  put(campaignId: string, link: { guildId: string; guildName: string; dmDiscordId: string }): void {
    this.#put.run(campaignId, link.guildId, link.guildName, link.dmDiscordId, Date.now())
  }

  /** False when the campaign has no link to switch. */
  setAllowGuests(campaignId: string, allow: boolean): boolean {
    return this.#allowGuests.run(allow ? 1 : 0, Date.now(), campaignId).changes > 0
  }
}

/** Landing-page waitlist (P5a) — email + when, nothing else. */
export class WaitlistStore {
  readonly #insert

  constructor(db: Database) {
    // ON CONFLICT DO NOTHING rather than a SELECT-then-INSERT: the unique index is the
    // only thing that needs to know whether this email is already in, and `changes`
    // says so atomically — no race between two submissions of the same address.
    this.#insert = db.prepare<[string, string, number]>(
      `INSERT INTO waitlist (id, email, created_at) VALUES (?, ?, ?)
       ON CONFLICT (email) DO NOTHING`,
    )
  }

  /** `email` is caller-normalized (trimmed, lowercased) — this class just stores it. */
  add(email: string): { duplicate: boolean } {
    const result = this.#insert.run(randomUUID(), email, Date.now())
    return { duplicate: result.changes === 0 }
  }
}

/** What a session's first Start saved (migration 014): every module's state, and the scene it started on. */
export interface StartState {
  activeSceneId: string | null
  modules: Record<string, unknown>
}

/** Table reset — the Start snapshot, one row per session, never replaced. */
export class SessionStartStore {
  readonly #has
  readonly #get
  readonly #insert

  constructor(db: Database) {
    this.#has = db.prepare<[string], { one: number }>('SELECT 1 AS one FROM session_start_state WHERE session_id = ?')
    this.#get = db.prepare<[string], { body: string }>('SELECT body FROM session_start_state WHERE session_id = ?')
    this.#insert = db.prepare<[string, number, string]>(
      `INSERT INTO session_start_state (session_id, at, body) VALUES (?, ?, ?)
       ON CONFLICT (session_id) DO NOTHING`,
    )
  }

  has(sessionId: string): boolean {
    return this.#has.get(sessionId) !== undefined
  }

  get(sessionId: string): StartState | undefined {
    const row = this.#get.get(sessionId)
    return row === undefined ? undefined : (JSON.parse(row.body) as StartState)
  }

  /** The first save for a session stands; a later one is dropped. */
  save(sessionId: string, state: StartState): void {
    this.#insert.run(sessionId, Date.now(), JSON.stringify(state))
  }
}

/** Migration 017 — the DM's edits of a record's sittings, one row per sitting that has any. */
export class SessionEditsStore {
  readonly #list
  readonly #put
  readonly #drop

  constructor(db: Database) {
    this.#list = db.prepare<[string], { sitting_first_seq: number; body: string }>(
      'SELECT sitting_first_seq, body FROM session_edits WHERE session_id = ?',
    )
    this.#put = db.prepare<[string, number, string, number]>(
      `INSERT INTO session_edits (session_id, sitting_first_seq, body, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (session_id, sitting_first_seq) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
    )
    this.#drop = db.prepare<[string, number]>('DELETE FROM session_edits WHERE session_id = ? AND sitting_first_seq = ?')
  }

  /** By the first seq of the sitting. */
  of(sessionId: string): Record<number, SittingEdits> {
    return Object.fromEntries(this.#list.all(sessionId).map((r) => [r.sitting_first_seq, JSON.parse(r.body) as SittingEdits]))
  }

  /** A sitting with no edits left keeps no row. */
  put(sessionId: string, firstSeq: number, edits: SittingEdits): void {
    if (countEdits(edits) === 0) this.#drop.run(sessionId, firstSeq)
    else this.#put.run(sessionId, firstSeq, JSON.stringify(edits), Date.now())
  }
}

/** Migration 018 — one shared sitting. */
export interface ShareRow {
  session_id: string
  sitting_first_seq: number
  key: string
  /** JSON: the edits the cut was made with. */
  edits: string
  unmatched: number
  last_seq: number
  /** JSON: the players' cut (modules/playersCut.ts). */
  body: string
  created_at: number
  updated_at: number
}

/** What a share is made of, each time it is made. */
export type ShareCut = Pick<ShareRow, 'edits' | 'unmatched' | 'last_seq' | 'body'>

/** Migration 018 — the players' links. Only a live one is ever read: a stopped one is gone to everybody. */
export class SessionSharesStore {
  readonly #live
  readonly #insert
  readonly #update
  readonly #stop
  readonly #updatedAt
  readonly #body

  constructor(db: Database) {
    this.#live = db.prepare<[string], Omit<ShareRow, 'body'>>(
      `SELECT session_id, sitting_first_seq, key, edits, unmatched, last_seq, created_at, updated_at
       FROM session_shares WHERE session_id = ? AND revoked_at IS NULL`,
    )
    this.#insert = db.prepare<[string, string, number, string, string, number, number, string, number, number]>(
      `INSERT INTO session_shares (id, session_id, sitting_first_seq, key, edits, unmatched, last_seq, body, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    this.#update = db.prepare<[string, number, number, string, number, string, number]>(
      `UPDATE session_shares SET edits = ?, unmatched = ?, last_seq = ?, body = ?, updated_at = MAX(?, updated_at + 1)
       WHERE session_id = ? AND sitting_first_seq = ? AND revoked_at IS NULL`,
    )
    this.#stop = db.prepare<[number, string, number]>(
      "UPDATE session_shares SET revoked_at = ?, body = '' WHERE session_id = ? AND sitting_first_seq = ? AND revoked_at IS NULL",
    )
    this.#updatedAt = db.prepare<[string], { updated_at: number }>('SELECT updated_at FROM session_shares WHERE key = ? AND revoked_at IS NULL')
    this.#body = db.prepare<[string], { body: string }>('SELECT body FROM session_shares WHERE key = ? AND revoked_at IS NULL')
  }

  /** The session's live shares, without their bodies. */
  live(sessionId: string): Omit<ShareRow, 'body'>[] {
    return this.#live.all(sessionId)
  }

  /** The caller has seen that the sitting has no live share. */
  create(sessionId: string, firstSeq: number, key: string, cut: ShareCut): void {
    const now = Date.now()
    this.#insert.run(randomUUID(), sessionId, firstSeq, key, cut.edits, cut.unmatched, cut.last_seq, cut.body, now, now)
  }

  /** The same link, made again. False when the sitting is not shared. */
  update(sessionId: string, firstSeq: number, cut: ShareCut): boolean {
    return this.#update.run(cut.edits, cut.unmatched, cut.last_seq, cut.body, Date.now(), sessionId, firstSeq).changes > 0
  }

  stop(sessionId: string, firstSeq: number): boolean {
    return this.#stop.run(Date.now(), sessionId, firstSeq).changes > 0
  }

  updatedAt(key: string): number | undefined {
    return this.#updatedAt.get(key)?.updated_at
  }

  body(key: string): string | undefined {
    return this.#body.get(key)?.body
  }
}

export interface Stores {
  campaigns: CampaignStore
  maps: MapStore
  scenes: SceneStore
  sessions: SessionStore
  identities: IdentityStore
  passes: PassStore
  assets: AssetStore
  thumbnails: ThumbnailStore
  moduleState: ModuleStateStore
  waitlist: WaitlistStore
  journal: JournalStore
  campaignDiscord: CampaignDiscordStore
  sessionStart: SessionStartStore
  sessionEdits: SessionEditsStore
  sessionShares: SessionSharesStore
  /** `fn` in one database transaction: every write in it lands, or none does. */
  transaction<T>(fn: () => T): T
}

/** One prepared-statement set per open database — boot calls this once (src/index.ts). */
export function createStores(db: Database): Stores {
  return {
    campaigns: new CampaignStore(db),
    maps: new MapStore(db),
    scenes: new SceneStore(db),
    sessions: new SessionStore(db),
    identities: new IdentityStore(db),
    passes: new PassStore(db),
    assets: new AssetStore(db),
    thumbnails: new ThumbnailStore(db),
    moduleState: new ModuleStateStore(db),
    waitlist: new WaitlistStore(db),
    journal: new JournalStore(db),
    campaignDiscord: new CampaignDiscordStore(db),
    sessionStart: new SessionStartStore(db),
    sessionEdits: new SessionEditsStore(db),
    sessionShares: new SessionSharesStore(db),
    transaction: (fn) => db.transaction(fn)(),
  }
}
