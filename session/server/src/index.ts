// Boot: config → db → http → ws upgrade → SessionManager.

import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Socket } from 'node:net'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { GameModule } from '@dnd/mechanics/contract'
import { PLAYER_DOOR_REACH, doorsModule } from '@dnd/mechanics/doors'
import { fogModule } from '@dnd/mechanics/fog'
import { createInitiativeModule } from '@dnd/mechanics/initiative'
import { pinsModule } from '@dnd/mechanics/pins'
import { soundModule } from '@dnd/mechanics/sound'
import { rollsModule } from '@dnd/mechanics/rolls'
import { storyModule } from '@dnd/mechanics/story'
import { tokensModule, type TokensState } from '@dnd/mechanics/tokens'
import { crossingsModule, type CrossingsState } from '@dnd/mechanics/crossings'
import { triggersModule } from '@dnd/mechanics/triggers'
import { WebSocketServer } from 'ws'
import { checkSeat, ensureAdminPass } from './auth'
import { loadConfig, type Config } from './config'
import { openDb } from './db/db'
import { createStores, type Stores } from './db/stores'
import { autoExplore } from './fog/autoExplore'
import { ensureClipperReady } from './fog/clipperBoot'
import { createVision } from './fog/vision'
import { createTerrain } from './fog/terrain'
import { createDiscordApi, type DiscordApi } from './discord'
import { clientAddress, createRequestHandler, discordRedirectUri } from './http'
import type { FetchLike, LookupLike } from './sheetPicture'
import { createMirror, mirrorRootFor } from './mirror'
import { ensurePartyStart, partyPlacement, partyStartOnSwitch } from './party'
import { afterWrites, effectsClear, effectsTick, hiddenCombatants } from './modules/effectsTick'
import { deathSaves } from './modules/deathSaves'
import { runningFight, turnStarts } from './modules/speedLimit'
import { Journal } from './modules/journal'
import { pingModule } from './modules/ping'
import { ModuleRegistry } from './modules/registry'
import { scenesModule } from './modules/scenes'
import { backToLobby, sessionTable, startSnapshot } from './modules/table'
import { createTriggerDeps } from './triggers/prepResolver'
import { ClientConnection, type Identity } from './ws/ClientConnection'
import { NetLog } from './ws/netLog'
import { SessionManager, type SessionManagerOptions } from './ws/SessionManager'

/**
 * The largest legal ClientMessage is a `command` whose payload is a few fields; `ws`
 * otherwise defaults to a 100MiB frame, which is 100MiB any token holder can hand to
 * JSON.parse. Heavy payloads go over HTTP (§2.3) — nothing on this socket is big.
 */
const MAX_WS_PAYLOAD_BYTES = 256 * 1024

/**
 * D6 — the only thing accepted at upgrade is a session token in `?token=`. The token says
 * who you are; the database says whether that still means anything: an identity that has
 * been banned, or a session that has ended, gets no socket no matter how well signed its
 * token is.
 */
export function authenticateUpgrade(
  req: IncomingMessage,
  hmacSecret: string,
  stores: Stores,
): Identity | null {
  const params = new URL(req.url ?? '/', 'http://localhost').searchParams
  const seat = checkSeat(hmacSecret, stores, params.get('token'))
  if (!seat) return null
  const { identity, session } = seat

  stores.identities.touchLastSeen(identity.id)
  return {
    identityId: identity.id,
    name: identity.name,
    // The row wins over the claim — see requireSession in http.ts.
    role: identity.role,
    sessionId: session.id,
    campaignId: session.campaign_id,
    // Read off the row, so the roster shows the account as of this sign-in.
    ...(identity.discord_id && identity.discord_name
      ? {
          discord: {
            id: identity.discord_id,
            name: identity.discord_name,
            ...(identity.discord_avatar ? { avatar: identity.discord_avatar } : {}),
          },
        }
      : {}),
    ...(identity.service === 1 ? { service: true as const } : {}),
  }
}

export interface StartOptions extends SessionManagerOptions {
  /** Overrides PORT. 0 binds an ephemeral port — that is how the tests run. */
  port?: number
  /** Overrides TRUSTED_PORT; 0 is ephemeral, as above. */
  trustedPort?: number
  /** Overrides the configured database path. Tests pass `:memory:`. */
  dbPath?: string
  /** Registered alongside the built-ins — the seam a test module arrives through. */
  modules?: readonly GameModule[]
  /** Overrides where each scene's .ggvtt is mirrored; null mirrors nothing. Default: `maps/`
   *  beside the database, and nothing for `:memory:` (decision 14). */
  mirrorRoot?: string | null
  /** Stands in for Discord when sign-in is configured; tests pass a fake so nothing reaches the network. */
  discord?: DiscordApi
  /** Stands in for `fetch` on the sheet portrait copy; tests pass a fake so nothing reaches the network. */
  sheetFetch?: FetchLike
  /** Stands in for the host lookup on the sheet portrait copy; tests pass a fake so nothing reaches DNS. */
  sheetLookup?: LookupLike
  /** Overrides how long an ask for the players' view waits for the DM's tab; tests pass a short one. */
  viewWaitMs?: number
}

export interface RunningServer {
  port: number
  /** Null when no trusted listener was asked for. */
  trustedPort: number | null
  sessions: SessionManager
  stores: Stores
  config: Config
  /** The session record; `flush` saves the rows still waiting. */
  journal: Pick<Journal, 'flush'>
  close(): Promise<void>
}

export async function startServer(options: StartOptions = {}): Promise<RunningServer> {
  const config = loadConfig()
  const db = openDb(options.dbPath ?? config.dbPath)
  const stores = createStores(db)
  ensureAdminPass(stores.passes)

  // Blocks accepting connections on Clipper2 loading, not on any request reaching the fog
  // module — so `sceneMap.ts`'s `index()` stays synchronous and its `isClipperReady()` gate
  // sees "ready" for the life of the process rather than racing the first scene lookup.
  await ensureClipperReady()

  // Rooms, doors and who may see what: one cache behind every fog answer the server gives
  // (S3 §2.3). The three modules below take their map lookups from it.
  const vision = createVision(stores)

  // §2.3.8 — the whole module table. Rolls and tokens register here the same way, from
  // @dnd/mechanics; nothing else in the server changes when they do (D2).
  // Table v2 adds the effect-timer tick on a turned round beside the fog's auto-explore.
  // Table v2: the DM's pause and movement lock, read off the session's row (migration 006),
  // which the table module writes through. A pause refuses every player command at dispatch,
  // and so does a table still in its lobby (009) but for the lobby's own. Starting the table
  // puts the party on the map (`partyPlacement`), and a scene switched to gets a party start
  // area when it has none, with the seated characters following on a started table (`partyStartOnSwitch`).
  const table = sessionTable(stores)
  // The session record: every write the registry reports, and the seats, marks and scene changes
  // the session manager sees. Bound late to both, which are built from it below.
  let sessionsRef: SessionManager | null = null
  const journal = new Journal({
    stores,
    statesOf: (campaignId) => modules.readAll(campaignId),
    playersOf: (sessionId) => sessionsRef?.seatsOf(sessionId) ?? [],
  })
  const modules: ModuleRegistry = new ModuleRegistry(
    stores.moduleState,
    afterWrites(
      // First, so a scene switch is recorded before anything the switch itself writes.
      journal.afterWrite,
      autoExplore(vision),
      effectsTick,
      effectsClear,
      turnStarts,
      deathSaves,
      hiddenCombatants,
      partyPlacement(vision, table.flagsOf),
      partyStartOnSwitch(vision, table.flagsOf),
      // After the party is placed, so the Start snapshot is the table as Start left it.
      startSnapshot(table.flagsOf, stores),
      backToLobby(table.flagsOf),
    ),
    table.seatGate,
    journal.written,
  )
  modules.register(pingModule)
  // Bound late: the session manager is built from the finished registry below.
  modules.register(scenesModule(stores, (campaignId) => sessionsRef?.refreshScenes(campaignId)))
  modules.register(rollsModule)
  // Plateaus (plan §7): a token's height off the ground under it, and the raised edges a
  // player's move may not cross, with the DM's live crossing rules.
  const terrainOf = createTerrain(
    vision.sceneMapOf,
    (campaignId) => stores.moduleState.get(campaignId, 'crossings') as CrossingsState | undefined,
  )
  // Built before initiative, which reads its redaction (S1); registered below in its old place.
  const tokens = tokensModule(
    vision.visionOf,
    vision.levelFilterOf,
    terrainOf,
    table.tableOf,
    runningFight(stores.moduleState, (sceneId) => vision.sceneMapOf(sceneId)?.campaignId),
  )
  // End turn belongs to whoever holds the combatant's token now (a PC claimed after it joined).
  modules.register(
    createInitiativeModule({
      tokenOwnerOf: (campaignId, sceneId, tokenId) =>
        (stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined)?.byScene?.[sceneId]?.[tokenId]?.ownerId ?? null,
      // Table fix pass F22 and S1: a combatant's row goes where its token goes — not to a seat
      // that is not sent the token (hidden, out of sight, in a room it has not been shown).
      tokensWithheldOf: (sceneId, viewer) => {
        const campaignId = stores.scenes.get(sceneId)?.campaign_id
        const state = campaignId ? (stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined) : undefined
        const all = state?.byScene?.[sceneId]
        if (!state || !all || !tokens.redact) return null
        const shown = tokens.redact(state, viewer).byScene[sceneId] ?? {}
        return new Set(Object.keys(all).filter((id) => !(id in shown)))
      },
      // The DM's copy marks what no seated player is sent (the bot keeps it out of Discord). A
      // seat counts while it holds its place, connected or not, so a reload flips nothing.
      tokensUnseenOf: (sceneId) => {
        const campaignId = stores.scenes.get(sceneId)?.campaign_id
        const state = campaignId ? (stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined) : undefined
        const all = state?.byScene?.[sceneId]
        if (!campaignId || !state || !all || !tokens.redact) return null
        const session = stores.sessions.getActiveByCampaign(campaignId)
        const seats = session ? (sessionsRef?.seatsOf(session.id) ?? []) : []
        const unseen = new Set(Object.keys(all))
        for (const seat of seats) {
          if (seat.role !== 'player' || seat.service || !unseen.size) continue
          const shown = tokens.redact(state, { role: 'player', identityId: seat.identityId }).byScene[sceneId] ?? {}
          for (const id of Object.keys(shown)) unseen.delete(id)
        }
        return unseen
      },
      onBegin: (ids, ctx) => {
        const error = modules.dispatchInternal('tokens', 'reveal', { ids }, ctx)
        if (error) console.warn(`[initiative] reveal at begin refused: ${error.message}`)
      },
    }),
  )
  // The movement lock (and the pause) stop a player's move through the tokens module's seam.
  modules.register(tokens)
  modules.register(table.module)
  modules.register(pinsModule)
  modules.register(soundModule)
  // Read-aloud goes out through the triggers module's existing share path; story journals it.
  modules.register(
    storyModule({
      shareReadAloud: (roomId, sceneId, ctx) =>
        modules.dispatch('triggers', 'share-card', { roomId, sceneId }, ctx)?.message ?? null,
    }),
  )
  modules.register(crossingsModule)
  modules.register(
    fogModule(vision.frameOf, vision.levelsOf, vision.floorOnOf),
  )
  // Table fix pass, decision b: a player opens a door one of their own tokens stands beside.
  modules.register(
    doorsModule(vision.doorsOf, vision.playerDoors, (campaignId, sceneId, identityId, doorId) => {
      const door = vision.sceneMapOf(sceneId)?.doors.find((d) => d.id === doorId)
      const tokens = (stores.moduleState.get(campaignId, 'tokens') as TokensState | undefined)?.byScene[sceneId] ?? {}
      return (
        !!door &&
        Object.values(tokens).some(
          (t) =>
            t.ownerId === identityId &&
            !t.hidden &&
            Math.hypot(t.x - door.position[0], t.y - door.position[1]) <= PLAYER_DOOR_REACH,
        )
      )
    }),
  )
  // Shared with http.ts's GET .../prep (F3): one memoized instance so the DM's prep panel
  // and the live cascade resolve the same scene's triggers off the same cache. The registry
  // handle is what lets a fired encounter materialize (internal tokens.spawn /
  // initiative.seed dispatches — the same door triggers.event comes in through).
  const triggerDeps = createTriggerDeps(stores, vision.sceneMapOf, modules)
  // The Lighting pass's two reads of the map: every placed light (`set-lights-all`), and which
  // of them a player's copy keeps (their live edits ship only for those).
  modules.register(
    triggersModule({
      ...triggerDeps,
      lightIdsOf: (_campaignId, sceneId) =>
        vision.sceneMapOf(sceneId)?.lights.filter((l) => !l.darkness).map((l) => l.id) ?? [],
      keptLightsOf: (sceneId) => vision.keptLightsOf(sceneId),
      keptRoomsOf: (sceneId) => vision.keptRoomsOf(sceneId),
    }),
  )
  for (const module of options.modules ?? []) modules.register(module)

  // Beside the database, so it outlives the container; a database in memory has no such place.
  const dbPath = options.dbPath ?? config.dbPath
  const netLog = dbPath === ':memory:' ? undefined : new NetLog(resolve(dirname(dbPath), 'net-log.jsonl'))
  const sessions: SessionManager = new SessionManager(modules, {
    vision,
    // Scene metadata is whatever the campaign has published; the active one is session state.
    scenes: ({ id, campaignId }) => {
      // #47 — flat drag-order (D4): `sort_index` is the whole ordering rule.
      const scenes = stores.scenes.listByCampaign(campaignId).map((scene) => ({
        id: scene.id,
        name: scene.name,
        mapId: scene.map_id,
        visibleToPlayers: scene.visible_to_players === 1,
      }))
      return {
        scenes,
        // A session with no explicit choice falls back to the first scene rather than
        // leaving every client on "Waiting for the DM to pick a scene…" forever. The
        // fallback is computed per snapshot rather than written at upload time so a scene
        // published before anyone opened the table still lights it up.
        //
        // It stays the *first* on purpose: an in-session import must not move the table off
        // the scene being played (D6 — switching scenes is a deliberate `scenes:activate`).
        // Which scene the host wizard set the table up with is not guessed from this order —
        // the wizard names it, and `openSession` writes it down.
        activeSceneId: stores.sessions.get(id)?.active_scene_id ?? scenes[0]?.id ?? null,
      }
    },
    // The upgrade checked both of these once; these are the same questions asked again for
    // a socket that is already open, because a ban or a closed table has to bite a client
    // that is sitting there rather than reconnecting.
    sessionActive: (id) => stores.sessions.get(id)?.active === 1,
    isBanned: (identityId) => stores.identities.isBanned(identityId),
    tableFlags: table.flagsOf,
    startedOnce: (sessionId) => stores.sessionStart.has(sessionId),
    // A table opened again in this process (a restart, or the first join) gets the live scene's
    // party start area if it has none; a scene switch gets it through `partyStartOnSwitch`.
    sceneLive: (at) => ensurePartyStart(modules, vision, at),
    campaignName: (campaignId) => stores.campaigns.get(campaignId)?.name ?? null,
    coverAssetId: (campaignId) => stores.campaigns.get(campaignId)?.cover_asset_id ?? null,
    journal,
    netLog,
    ...options,
  })
  sessionsRef = sessions
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD_BYTES })
  // Trust is a property of the listener a socket arrived on, not of a port number: the
  // tests bind ephemeral ports, and a socket remembers nothing else about where it came in.
  const trustedSockets = new WeakSet<Socket>()
  const trusted = (socket: Socket): boolean => trustedSockets.has(socket)
  const mirrorRoot = options.mirrorRoot !== undefined ? options.mirrorRoot : mirrorRootFor(options.dbPath ?? config.dbPath)
  const handler = createRequestHandler({
    hmacSecret: config.secrets.hmacSecret,
    stores,
    sessionManager: sessions,
    vision,
    modules,
    triggerDeps,
    trusted,
    mirror: mirrorRoot === null ? null : createMirror(mirrorRoot, stores),
    journal,
    // Built once. Without the application's id and secret, sign-in is off whatever is passed.
    discord: config.discord
      ? {
          clientId: config.discord.clientId,
          api: options.discord ?? createDiscordApi(config.discord, () => discordRedirectUri() ?? ''),
        }
      : null,
    ...(options.sheetFetch ? { sheetFetch: options.sheetFetch } : {}),
    ...(options.sheetLookup ? { sheetLookup: options.sheetLookup } : {}),
    ...(options.viewWaitMs === undefined ? {} : { viewWaitMs: options.viewWaitMs }),
  })
  const http = createServer(handler)
  const trustedPort = options.trustedPort ?? config.trustedPort
  const trustedHttp = trustedPort === null ? null : createServer(handler)
  trustedHttp?.on('connection', (socket: Socket) => trustedSockets.add(socket))

  for (const server of [http, trustedHttp]) {
    server?.on('upgrade', (req, socket, head) => {
      const identity = authenticateUpgrade(req, config.secrets.hmacSecret, stores)
      if (!identity) {
        console.warn(`ws: upgrade refused from ${clientAddress(req, trusted)}`)
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n')
        socket.destroy()
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => sessions.accept(new ClientConnection(ws, identity)))
    })
  }

  const listen = (server: Server, on: number): Promise<number> =>
    new Promise<number>((ready) =>
      server.listen(on, config.host || undefined, () => {
        const address = server.address()
        ready(typeof address === 'object' && address !== null ? address.port : on)
      }),
    )
  const port = await listen(http, options.port ?? config.port)
  const boundTrustedPort = trustedHttp && trustedPort !== null ? await listen(trustedHttp, trustedPort) : null
  console.log(
    `game-server listening on :${port}` + (boundTrustedPort === null ? '' : ` (trusted :${boundTrustedPort})`),
  )

  return {
    port,
    trustedPort: boundTrustedPort,
    sessions,
    stores,
    config,
    journal,
    close: async () => {
      sessions.close() // terminates live sockets so http.close() can actually settle
      wss.close()
      for (const server of [http, trustedHttp]) {
        if (!server) continue
        server.closeAllConnections() // ...and so does a keep-alive socket nobody is using
        await new Promise<void>((done) => server.close(() => done()))
      }
      journal.flush()
      // A drag's last held steps, before the database goes.
      stores.moduleState.flush()
      db.close()
      await netLog?.flush()
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void startServer().then((server) => {
    // A stop (a deploy, Ctrl+C) shuts the table down in order: the sockets, the record, the
    // module state a drag still held, then the database.
    const stop = (): void => void server.close().finally(() => process.exit(0))
    process.once('SIGTERM', stop)
    process.once('SIGINT', stop)
  })
}
