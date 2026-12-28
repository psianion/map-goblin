// Sessions, presence, heartbeat — the behaviour contracts in spec §2.5.

import type { ClientMessage, MarkEvent, PlayerInfo, ServerMessage, SessionState } from '@dnd/core/src/shared/protocol'
import type { CommandError, Viewer } from '@dnd/mechanics/contract'
import { TABLE_NOT_STARTED_ERROR, TABLE_PAUSED_ERROR } from '@dnd/mechanics/table'
import type { TableFlags } from '@dnd/mechanics/tokens'
import { PROTOCOL_VERSION, SEAT_TAKEN_CLOSE_CODE } from '../config'
import type { Vision } from '../fog/vision'
import type { Journal } from '../modules/journal'
import type { ModuleRegistry } from '../modules/registry'
import { Broadcaster, buildRedactor, type Redactor } from './Broadcaster'
import type { ClientConnection } from './ClientConnection'
import { CommandRouter } from './CommandRouter'
import { markEvent, parseMark, standing } from './marks'
import type { NetLog } from './netLog'

/** A round trip or a page standing still this long is a `lag` line in the net log. */
const LAG_MS = 2000

interface Session {
  id: string
  campaignId: string
  /** Survives disconnects — identity is retained with `connected: false` (§2.5). */
  players: Map<string, PlayerInfo>
  clients: Set<ClientConnection>
  /** A DM has joined at least once, so a later DM join is a *re*connect. */
  dmSeen: boolean
  /** Table fix pass, decision d: the templates standing on the table, sent to every later join. */
  templates: readonly MarkEvent[]
}

/** A picture of what the players see, as the DM's tab drew it. */
export interface ViewPicture {
  bytes: Buffer
  mime: string
  sceneId: string
  at: number
}

/** One entry of a `SceneSource` list — `visibleToPlayers` never reaches the wire itself (#47 D5); `snapshot` reads it to decide who gets told the scene exists at all. */
export interface SceneEntry {
  id: string
  name: string
  mapId: string
  visibleToPlayers: boolean
}

/** Where a snapshot's scene list comes from — boot backs it with SceneStore/SessionStore. */
export type SceneSource = (session: {
  id: string
  campaignId: string
}) => { scenes: readonly SceneEntry[]; activeSceneId: SessionState['activeSceneId'] }

export interface SessionManagerOptions {
  /** Ping period. Default 15s (§2.5). */
  heartbeatMs?: number
  /** Unanswered pings tolerated before the socket is dropped. Default 2 (§2.5). */
  missedPongLimit?: number
  /** Test seam only — the D5 no-bypass test passes a spy. Defaults to `buildRedactor`. */
  redact?: Redactor
  /** S3 — what the fog answers; without it a fog reveal carries no map delta (D5). */
  vision?: Vision
  /** Defaults to no scenes: a SessionManager without a database has nothing to list. */
  scenes?: SceneSource
  /**
   * Is this session still open? Defaults to yes — a SessionManager without a database has
   * nothing that could have ended behind its back.
   */
  sessionActive?: (sessionId: string) => boolean
  /** Has this identity been banned since it connected? Defaults to no, for the same reason. */
  isBanned?: (identityId: string) => boolean
  /**
   * Table v2 — the session row's pause and movement lock, and the lobby's flags. When a session
   * opens in this process the `table` slice is set from it (internal `table.sync`), so the
   * seats are shown the row.
   */
  tableFlags?: (sessionId: string) => TableFlags | null
  /** Table reset — whether the session holds a Start snapshot; synced into the `table` slice beside the row's flags. */
  startedOnce?: (sessionId: string) => boolean
  /** Called with the live scene when a session opens in this process, before anyone is sent a snapshot. */
  sceneLive?: (at: { campaignId: string; sessionId: string; sceneId: string }) => void
  /** The campaign's own name, for the lobby header (`SessionState.campaignName`). */
  campaignName?: (campaignId: string) => string | null
  /** The campaign's cover asset id, for the lobby header (`SessionState.coverAssetId`). */
  coverAssetId?: (campaignId: string) => string | null
  /** The session record: seats, marks, scene changes and the end. Without one nothing is recorded. */
  journal?: Pick<Journal, 'seat' | 'mark' | 'scene' | 'close'>
  /** Where slow, hidden and dropped seats are written down. Without one nothing is. */
  netLog?: Pick<NetLog, 'write'>
}

export class SessionManager {
  private readonly sessions = new Map<string, Session>()
  private readonly connections = new Set<ClientConnection>()
  private readonly missedPongLimit: number
  private readonly timer: NodeJS.Timeout
  private readonly broadcaster: Broadcaster
  private readonly router: CommandRouter
  private readonly scenes: SceneSource
  private readonly sessionActive: (sessionId: string) => boolean
  private readonly isBanned: (identityId: string) => boolean
  private readonly tableFlags: NonNullable<SessionManagerOptions['tableFlags']>
  private readonly startedOnce: NonNullable<SessionManagerOptions['startedOnce']>
  private readonly sceneLive: NonNullable<SessionManagerOptions['sceneLive']>
  private readonly campaignName: NonNullable<SessionManagerOptions['campaignName']>
  private readonly coverAssetId: NonNullable<SessionManagerOptions['coverAssetId']>
  private readonly journal: SessionManagerOptions['journal']
  private readonly netLog: SessionManagerOptions['netLog']
  /** The identities whose last ping said the tab was hidden; kept over a reconnect. */
  private readonly hiddenSeats = new Set<string>()

  constructor(
    /** Already populated — boot owns which modules exist (§2.3.8). */
    private readonly modules: ModuleRegistry,
    {
      heartbeatMs = 15_000,
      missedPongLimit = 2,
      redact,
      vision,
      scenes = () => ({ scenes: [], activeSceneId: null }),
      sessionActive = () => true,
      isBanned = () => false,
      tableFlags = () => null,
      startedOnce = () => false,
      sceneLive = () => {},
      campaignName = () => null,
      coverAssetId = () => null,
      journal,
      netLog,
    }: SessionManagerOptions = {},
  ) {
    this.journal = journal
    this.netLog = netLog
    this.missedPongLimit = missedPongLimit
    this.scenes = scenes
    this.sessionActive = sessionActive
    this.isBanned = isBanned
    this.tableFlags = tableFlags
    this.startedOnce = startedOnce
    this.sceneLive = sceneLive
    this.campaignName = campaignName
    this.coverAssetId = coverAssetId
    this.timer = setInterval(() => this.heartbeat(), heartbeatMs)
    this.timer.unref()

    this.broadcaster = new Broadcaster(
      (id) => this.sessions.get(id)?.clients ?? [],
      redact ?? buildRedactor(modules, vision),
    )
    this.router = new CommandRouter(modules, this.broadcaster)
  }

  /** Takes ownership of a freshly upgraded socket. The client is not in a session until it joins. */
  accept(conn: ClientConnection): void {
    this.connections.add(conn)
    conn.onMessage(
      (msg) => this.handleMessage(conn, msg),
      (reason) => this.broadcaster.sendTo(conn, { type: 'error', code: 'invalid-command', message: reason }),
    )
    conn.onBehind((rule) => this.note(conn, 'behind', { rule }))
    conn.onDrained(() => this.catchUp(conn))
    conn.onHeldDue(() => this.broadcaster.sendHeld(conn))
    conn.onCaughtUp(() => {
      this.note(conn, 'caught-up', { rule: 'ack' })
      this.broadcaster.sendHeld(conn)
    })
    conn.onClose((code) => {
      this.note(conn, 'drop', { reason: 'closed', code, silentS: silentFor(conn) })
      this.connections.delete(conn)
      this.leave(conn)
    })
  }

  close(): void {
    clearInterval(this.timer)
    for (const conn of this.connections) conn.terminate()
    this.connections.clear()
    this.sessions.clear()
  }

  /**
   * HTTP ended the session (§2.3). Tell the table before dropping it — the sockets close
   * next, and `leave()` finds nothing left to announce, which is the point: a session that
   * ended is not a table full of people who all disconnected.
   *
   * Table reset: `next` is the session opened in its place. Only DM seats are told it (the
   * bot's DM socket is one); a player gets the plain end, so the old group never sees the link.
   */
  endSession(sessionId: string, next?: { sessionId: string; inviteCode: string }): void {
    this.modules.forgetHistory(sessionId)
    const session = this.sessions.get(sessionId)
    this.journal?.close(sessionId, session?.campaignId)
    if (!session) return
    this.modules.flushSaves(session.campaignId)
    if (next) {
      for (const client of session.clients) {
        this.broadcaster.sendTo(client, client.identity.role === 'dm' ? { type: 'session-ended', next } : { type: 'session-ended' })
      }
    } else {
      this.broadcaster.broadcast(sessionId, { type: 'session-ended' })
    }
    this.sessions.delete(sessionId)
    for (const client of session.clients) client.close()
  }

  /** The seats of a live table, connected or not; empty when nobody has joined it yet. */
  seatsOf(sessionId: string): PlayerInfo[] {
    return [...(this.sessions.get(sessionId)?.players.values() ?? [])]
  }

  /**
   * Bot step B — hand a `view-request` to one DM seat a person holds, never the bot's own DM
   * socket. The identity it went to, or null when no such seat is connected.
   */
  requestView(sessionId: string, request: { requestId: string; sceneId: string; viewToken: string }): string | null {
    const session = this.sessions.get(sessionId)
    if (!session) return null
    let dm: ClientConnection | null = null
    for (const client of session.clients) {
      if (client.identity.role === 'dm' && !client.identity.service) dm = client
    }
    if (!dm) return null
    this.broadcaster.sendTo(dm, { type: 'view-request', ...request })
    return dm.identity.identityId
  }

  /**
   * The live table as `viewer` is shown it, the snapshot a `join` would answer, without a seat
   * joining: nothing is added to the roster or the record. Null when the table is not live here.
   */
  viewSnapshot(sessionId: string, viewer: Viewer): SessionState | null {
    const session = this.sessions.get(sessionId)
    return session ? this.snapshot(session, viewer) : null
  }

  /**
   * Table fix pass F1 — a table that carries on is switched to another scene through the dock's
   * own `scenes.activate`, sent as the server, so every seat hears it the way it hears the DM.
   */
  activateScene(sessionId: string, campaignId: string, sceneId: string): CommandError | null {
    return this.modules.dispatch('scenes', 'activate', { sceneId }, {
      campaignId,
      sessionId,
      activeSceneId: sceneId,
      sender: { role: 'dm', identityId: 'server' },
      players: this.seatsOf(sessionId),
      broadcast: (msg) => this.broadcaster.broadcast(sessionId, msg),
    })
  }

  /**
   * A handout sent, shown or removed from Handouts while the table is live: the dock's own
   * command, said to every seat. Recorded for undo, because undo keeps `handouts` as one value:
   * a write it did not know of would be wiped by undoing the step before it.
   */
  runStory(sessionId: string, campaignId: string, action: string, payload: unknown, dmId: string): CommandError | null {
    const refused = this.modules.dispatchRecorded('story', action, payload, {
      campaignId,
      sessionId,
      activeSceneId: this.scenes({ id: sessionId, campaignId }).activeSceneId,
      sender: { role: 'dm', identityId: dmId },
      players: this.seatsOf(sessionId),
      broadcast: (msg) => this.broadcaster.broadcast(sessionId, msg),
    })
    if (!refused) this.router.sayHistory(sessionId)
    return refused
  }

  /**
   * Table reset — Reset map: the scene's play cleared out of every module, each change said to
   * every seat like a write, then Back to lobby as the DM, so the existing rule takes down any
   * handout and title card. The map stays loaded. The DM's undo buttons hear the cleared history.
   */
  resetScene(sessionId: string, campaignId: string, sceneId: string, dmId: string): void {
    const ctx = {
      campaignId,
      sessionId,
      activeSceneId: this.scenes({ id: sessionId, campaignId }).activeSceneId,
      sender: { role: 'dm' as const, identityId: dmId },
      players: this.seatsOf(sessionId),
      broadcast: (msg: ServerMessage) => this.broadcaster.broadcast(sessionId, msg),
    }
    this.modules.resetScene(sceneId, ctx)
    const refused = this.modules.dispatch('table', 'start', { on: false }, ctx)
    if (refused) console.warn(`[table] back to lobby after a map reset refused: ${refused.message}`)
    this.router.sayHistory(sessionId)
  }

  /**
   * The DM banned someone (§2.3). Their token stays signed and their socket stays open
   * until told otherwise, so say otherwise — the upgrade refuses the next one.
   */
  disconnectIdentity(identityId: string): void {
    for (const conn of this.connections) {
      if (conn.identity.identityId === identityId) conn.close()
    }
  }

  /**
   * The DM removed a saved seat. On every live table of the campaign its sockets are told and
   * hung up the way a banned seat's are, it leaves the roster without a "left" line, and every
   * other seat is re-sent the table so the DM's roster drops it. The upgrade refuses it next time.
   */
  removeSeat(campaignId: string, identityId: string): void {
    const live = [...this.sessions.values()].filter((session) => session.campaignId === campaignId)
    // Off the roster first, so `leave()` finds no seat to announce when the sockets close.
    for (const session of live) session.players.delete(identityId)
    for (const conn of this.connections) {
      if (conn.identity.identityId !== identityId) continue
      this.broadcaster.sendTo(conn, { type: 'error', code: 'banned', message: 'you have been removed from this table' })
      conn.close()
    }
    for (const session of live) {
      for (const conn of session.clients) {
        const player = session.players.get(conn.identity.identityId)
        if (!player) continue
        this.broadcaster.sendTo(conn, { type: 'session-state', state: this.snapshot(session, conn.identity), you: player })
      }
    }
  }

  private handleMessage(conn: ClientConnection, msg: ClientMessage): void {
    // Checked per frame rather than at upgrade only: a ban has to reach the socket someone
    // is already holding, not just the one they open next.
    if (this.isBanned(conn.identity.identityId)) {
      this.broadcaster.sendTo(conn, { type: 'error', code: 'banned', message: 'you have been removed from this table' })
      conn.close()
      return
    }

    if (msg.type === 'join') {
      // Patches are the client's to ask for; anything that leaves the flag out gets every update whole.
      conn.patches = msg.patches === true
      conn.acks = conn.patches && msg.acks === true
      return this.join(conn, msg.protocolVersion, msg.full === true)
    }

    // Nothing before the handshake: a socket that skipped `join` skipped the protocol
    // gate (D8) with it, and must not be able to broadcast into a session it never
    // entered. Membership *is* the handshake — `join` is what puts a conn in `clients`.
    const session = this.sessions.get(conn.identity.sessionId)
    if (!session?.clients.has(conn)) {
      this.broadcaster.sendTo(conn, {
        type: 'error',
        code: 'unauthorized',
        message: 'join before sending anything else',
      })
      conn.close()
      return
    }


    switch (msg.type) {
      case 'ping':
        this.notePing(conn, msg)
        return this.broadcaster.sendTo(conn, { type: 'pong', t: msg.t })
      case 'command':
        // ponytail: `scenes()` is two prepared statements and runs per command, including
        // 10 Hz token drags. Cache it on the Session if a profile ever says to.
        return this.router.handle(conn, msg, {
          activeSceneId: this.scenes(session).activeSceneId,
          players: [...session.players.values()],
        })
      case 'mark': {
        // v6 — relayed, never stored: a mark is a gesture, not state (plan 4.3). A table in the
        // lobby, or paused, takes no gesture from a player's seat either (the registry refuses commands).
        if (conn.identity.role !== 'dm') {
          const flags = this.tableFlags(session.id)
          if (flags && !flags.started) return this.broadcaster.sendTo(conn, { type: 'error', ...TABLE_NOT_STARTED_ERROR })
          if (flags?.paused) return this.broadcaster.sendTo(conn, { type: 'error', ...TABLE_PAUSED_ERROR })
        }
        const parsed = parseMark(msg.mark, conn.identity.role)
        if ('error' in parsed) {
          return this.broadcaster.sendTo(conn, { type: 'error', code: 'invalid-command', message: parsed.error })
        }
        const event = markEvent(parsed.mark, parsed.ttlMs, conn.identity.identityId, this.scenes(session).activeSceneId)
        this.journal?.mark(session.id, session.campaignId, event)
        session.templates = standing(session.templates, event)
        return this.broadcaster.broadcast(session.id, { type: 'mark', event })
      }
      case 'history':
        // Undo is the DM's, refused to a player the way a DM-only command is.
        if (conn.identity.role !== 'dm') {
          return this.broadcaster.sendTo(conn, {
            type: 'error',
            code: 'unauthorized',
            message: `role '${conn.identity.role}' may not ${msg.op}`,
          })
        }
        return this.router.history(conn, msg.op, {
          activeSceneId: this.scenes(session).activeSceneId,
          players: [...session.players.values()],
        })
      case 'ack':
        return conn.acknowledge(msg.n)
      case 'resync': {
        // The module whole again, redacted for this seat; its patches follow on from it.
        const state = this.modules.readState(session.campaignId, msg.module)
        if (state === undefined) return
        conn.sent.delete(msg.module)
        return this.broadcaster.sendTo(conn, { type: 'state-update', module: msg.module, state })
      }
    }
  }

  private join(conn: ClientConnection, protocolVersion: number, full: boolean): void {
    if (protocolVersion !== PROTOCOL_VERSION) {
      // D8 — reject rather than guess at an unknown wire shape.
      this.broadcaster.sendTo(conn, {
        type: 'error',
        code: 'protocol-mismatch',
        message: `server speaks protocol ${PROTOCOL_VERSION}, client sent ${protocolVersion}`,
      })
      conn.close()
      return
    }

    const { identityId, name, role, sessionId, campaignId, discord } = conn.identity
    // A socket that upgraded while the table was open, then sat there through the DM
    // ending it, must not be able to `join` it back into existence: `sessionFor` creates
    // on miss, so without this the first frame after `endSession` resurrects the session.
    if (!this.sessionActive(sessionId)) {
      this.broadcaster.sendTo(conn, { type: 'session-ended' })
      conn.close()
      return
    }

    const session = this.sessionFor(sessionId, campaignId)
    const again = session.clients.has(conn)
    if (again && full) this.note(conn, 'catch-up-asked')
    if (!again) this.note(conn, 'join', { started: this.tableFlags(sessionId)?.started ?? null })
    // Read before the supersede below, so a DM opening a second tab is not a *re*connect.
    const dmReturning = role === 'dm' && session.dmSeen && !hasConnectedDm(session)

    // One identity, one live socket. A second tab — or a reconnect that raced the old
    // socket's close — supersedes the previous one, which leaves the roster *before* it is
    // closed so `leave()` finds nothing to announce: the identity never went anywhere.
    // Re-joining on the same socket is a snapshot refresh (§2.4.3) and skips all of this.
    // Its own close code tells the old tab not to reconnect, which would take the seat back.
    for (const other of session.clients) {
      if (other !== conn && other.identity.identityId === identityId) {
        session.clients.delete(other)
        other.close(SEAT_TAKEN_CLOSE_CODE, 'seat-taken')
      }
    }

    const player: PlayerInfo = {
      identityId,
      name,
      role,
      connected: true,
      ...(discord ? { discord } : {}),
      ...(conn.identity.service ? { service: true as const } : {}),
    }
    // A second tab, or a snapshot refresh on the same socket, is not a seat joining.
    if (!session.players.get(identityId)?.connected) this.journal?.seat(sessionId, campaignId, player, 'join')
    session.players.set(identityId, player)
    session.clients.add(conn)
    if (role === 'dm') session.dmSeen = true

    if (again && !full) this.resay(session, conn, player)
    else this.broadcaster.sendTo(conn, { type: 'session-state', state: this.snapshot(session, conn.identity), you: player })
    if (role === 'dm') this.router.sayHistory(sessionId)
    // The templates standing on the table, after the snapshot, so the seat has a scene to put them on.
    for (const event of session.templates) this.broadcaster.sendTo(conn, { type: 'mark', event })
    this.broadcaster.broadcast(session.id, { type: 'player-joined', player }, conn)
    if (dmReturning) this.broadcaster.broadcast(session.id, { type: 'dm-reconnected' })
  }

  /**
   * The table said again to a seat that already holds it. One that sends acks keeps its modules: it is
   * sent the session's own fields, and whatever changed in a module as a difference. Any other gets
   * the whole snapshot.
   */
  private resay(session: Session, conn: ClientConnection, you: PlayerInfo): void {
    if (!conn.acks) {
      return this.broadcaster.sendTo(conn, { type: 'session-state', state: this.snapshot(session, conn.identity), you })
    }
    this.broadcaster.sendTo(conn, { type: 'session-state', state: { ...this.described(session, conn.identity), modules: {} }, you, kept: true })
    for (const [module, state] of Object.entries(this.modules.readAll(session.campaignId))) {
      this.broadcaster.sendTo(conn, { type: 'state-update', module, state })
    }
  }

  /** The one snapshot a seat gets in place of the updates it was too slow for. */
  private catchUp(conn: ClientConnection): void {
    const session = this.sessions.get(conn.identity.sessionId)
    const player = session?.players.get(conn.identity.identityId)
    if (!session?.clients.has(conn) || !player) return
    this.broadcaster.sendTo(conn, { type: 'session-state', state: this.snapshot(session, conn.identity), you: player, catchUp: true })
    this.note(conn, 'caught-up', { rule: 'bytes' })
  }

  /** One net log line about a seat: never its name, its token or its address. */
  private note(conn: ClientConnection, event: string, fields: Record<string, unknown> = {}): void {
    const { sessionId, role, service, identityId } = conn.identity
    this.netLog?.write({
      at: new Date().toISOString(),
      event,
      session: sessionId,
      role: service ? 'service' : role,
      seat: identityId.slice(0, 8),
      ...fields,
      bufferedAmount: conn.bufferedAmount,
    })
  }

  private notePing(conn: ClientConnection, { rtt = 0, hidden, stall = 0 }: Extract<ClientMessage, { type: 'ping' }>): void {
    const { identityId } = conn.identity
    if (hidden !== undefined && hidden !== this.hiddenSeats.has(identityId)) {
      if (hidden) this.hiddenSeats.add(identityId)
      else this.hiddenSeats.delete(identityId)
      this.note(conn, 'hidden', { hidden })
    }
    if (rtt >= LAG_MS || stall >= LAG_MS) this.note(conn, 'lag', { roundTripMs: rtt, hidden, stallMs: stall })
  }

  private leave(conn: ClientConnection): void {
    const session = this.sessions.get(conn.identity.sessionId)
    // Never joined, or already reaped: nothing to announce.
    if (!session?.clients.delete(conn)) return

    const player = session.players.get(conn.identity.identityId)
    if (player) {
      player.connected = false
      this.journal?.seat(session.id, session.campaignId, player, 'leave')
      this.broadcaster.broadcast(session.id, { type: 'player-left', player })
    }
    // Session stays alive read-only; players just see the banner (§2.5).
    if (conn.identity.role === 'dm' && !hasConnectedDm(session)) {
      this.broadcaster.broadcast(session.id, { type: 'dm-disconnected' })
    }
    // ponytail: in-memory only, so an empty session is dropped. A3 persists sessions
    // and identities to SQLite, at which point this becomes a state transition instead.
    // The last seat gone: a drag it left held is written now rather than on its timer.
    if (session.clients.size === 0) {
      this.modules.flushSaves(session.campaignId)
      this.sessions.delete(session.id)
    }
  }

  /**
   * #47 — REST scene mutations (rename, visibility, publish, reorder, delete, upload) land
   * here so a live table hears about them without anyone rejoining: every connected client
   * is told the table again (`resay`), exactly what a re-`join` would have answered.
   * `changedSceneId` names a scene whose *map content* changed (re-publish); a session
   * currently playing it is also told `scene-changed`, which is what makes clients drop
   * their map and refetch it.
   *
   * ponytail: deleting the scene being played leaves canvases on the dead map until the DM
   * activates another — the snapshot's activeSceneId fallback keeps the list right, and a
   * DM deleting the live scene is about to switch anyway.
   */
  refreshScenes(campaignId: string, changedSceneId?: string): void {
    for (const session of this.sessions.values()) {
      if (session.campaignId !== campaignId) continue
      for (const conn of session.clients) {
        const player = session.players.get(conn.identity.identityId)
        if (player) this.resay(session, conn, player)
      }
      // A scene delete empties the undo history; the DM seats' buttons hear it here.
      this.router.sayHistory(session.id)
      const { scenes, activeSceneId } = this.scenes(session)
      // A republish of the live scene, or a delete that moved the table off it, is a scene row.
      this.journal?.scene(session.id, campaignId, activeSceneId)
      if (changedSceneId && activeSceneId === changedSceneId) {
        const changed = scenes.find((s) => s.id === changedSceneId)
        if (changed) {
          this.broadcaster.broadcast(session.id, {
            type: 'scene-changed',
            sceneId: changedSceneId,
            mapId: changed.mapId,
          })
        }
      }
    }
  }

  /**
   * A prep write (`PUT /scenes/:id/prep`, or a republish whose file carries prep) lands
   * here: every DM seat at the campaign's table is told that scene's prep changed. This
   * sends no snapshot and no `scene-changed`, so on its own no map is dropped or refetched. Prep is the DM's alone, so a player
   * is never sent it.
   */
  prepChanged(campaignId: string, sceneId: string): void {
    for (const session of this.sessions.values()) {
      if (session.campaignId !== campaignId) continue
      for (const conn of session.clients) {
        if (conn.identity.role === 'dm') this.broadcaster.sendTo(conn, { type: 'prep-changed', sceneId })
      }
    }
  }

  private heartbeat(): void {
    for (const conn of this.connections) {
      if (conn.missedPongs >= this.missedPongLimit) {
        this.note(conn, 'drop', { reason: 'missed-pongs', silentS: silentFor(conn) })
        conn.terminate()
      } else conn.ping()
    }
  }

  private sessionFor(id: string, campaignId: string): Session {
    const existing = this.sessions.get(id)
    if (existing) return existing

    const session: Session = { id, campaignId, players: new Map(), clients: new Set(), dmSeen: false, templates: [] }
    this.sessions.set(id, session)
    this.syncTable(session)
    const { activeSceneId } = this.scenes(session)
    if (activeSceneId) this.sceneLive({ campaignId, sessionId: id, sceneId: activeSceneId })
    return session
  }

  /** Table v2 — the `table` slice set from the session's row, before anyone is sent a snapshot. */
  private syncTable(session: Session): void {
    const flags = this.tableFlags(session.id)
    if (!flags) return
    const error = this.modules.dispatchInternal('table', 'sync', { ...flags, startedOnce: this.startedOnce(session.id) }, {
      campaignId: session.campaignId,
      sessionId: session.id,
      activeSceneId: null,
      sender: { role: 'dm', identityId: 'server' },
      players: [],
      broadcast: (msg) => this.broadcaster.broadcast(session.id, msg),
    })
    if (error) console.warn(`[table] sync refused: ${error.message}`)
  }

  /** Scenes and the active one are read fresh: an upload between joins must show up. */
  private snapshot(session: Session, viewer: Viewer): SessionState {
    return { ...this.described(session, viewer), modules: this.modules.snapshotModules(session.campaignId, viewer) }
  }

  /** Everything of a snapshot but the modules. */
  private described(session: Session, viewer: Viewer): Omit<SessionState, 'modules'> {
    const { scenes, activeSceneId } = this.scenes(session)
    const campaignName = this.campaignName(session.campaignId)
    const coverAssetId = this.coverAssetId(session.campaignId)
    return {
      protocolVersion: PROTOCOL_VERSION,
      sessionId: session.id,
      campaignId: session.campaignId,
      ...(campaignName ? { campaignName } : {}),
      ...(coverAssetId ? { coverAssetId } : {}),
      // #47 D5 — the DM sees the whole library; a player sees only what has been
      // published/made visible to them. The currently active scene still loads either
      // way (fog and door redaction are what actually gate its content) — this only
      // gates which *other* scenes a player can tell exist before the DM switches to one.
      // The active scene is always in a player's list — they are looking at it,
      // and hiding its entry only broke the name lookup ("No scene" in the
      // status bar). visibleToPlayers keeps gating the rest of the library.
      scenes: (viewer.role === 'dm'
        ? scenes
        : scenes.filter((s) => s.visibleToPlayers || s.id === activeSceneId)
      ).map(({ id, name, mapId }) => ({ id, name, mapId })),
      activeSceneId,
      players: [...session.players.values()],
    }
  }
}

/** Seconds since the seat's last message, to a tenth. */
function silentFor(conn: ClientConnection): number {
  return Math.round((Date.now() - conn.lastMessageAt) / 100) / 10
}

function hasConnectedDm(session: Session): boolean {
  for (const client of session.clients) if (client.identity.role === 'dm') return true
  return false
}
