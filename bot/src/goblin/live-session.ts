// The one place a live table is orchestrated: open on the server, post the board, keep it
// current from the observer's stream, and finish exactly once however the table ends.
//
// Discord-free by construction — `announce`/`edit` are injected callbacks and the observer
// factory is too, so the whole lifecycle runs in a unit test with no socket and no gateway.

import type {
  BotSession,
  Calendar,
  Campaign,
  Characters,
  SessionCounters,
  SessionRecap,
  Sessions,
} from '../db/stores'
import { calendarLine } from '../features/calendar'
import {
  joinUrl,
  liveSessionBoard,
  previouslyOnCard,
  sessionClosedBoard,
  sessionRecapCard,
} from '../features/session'
import { userInput } from '../lib/errors'
import { log as defaultLog } from '../lib/log'
import type { AttachedFile, ContainerSpec } from '../lib/ui'
import { mapSvg, type MapToken, type RegionMask } from '../render/map-svg'
import { placeholderThumb } from '../render/placeholder'
import { rasterize } from '../render/raster'
import type { DoorFlags, InitiativeState, Observer } from './observer'
import type { GoblinRest } from './rest'
import { chunkLines, createSessionLog, mapNames, type LogLine } from './session-log'
import { createSessionStats, type SeatView, type SessionStats } from './session-stats'

/** Plan §8: at most one edit per five seconds, so a busy table cannot spend the rate limit. */
export const EMBED_EDIT_MS = 5_000

/** How many failed connects a *resumed* session tolerates before it is presumed over. The
 * WS upgrade refuses a token whose session has ended, so this is what "the server closed the
 * table while the bot was down" looks like from here. */
const RESUME_GIVE_UP = 3

export interface SessionRunnerDeps {
  publicTableUrl: string
  rest: GoblinRest
  sessions: Sessions
  calendar: Calendar
  characters: Characters
  announce: (
    channelId: string,
    spec: ContainerSpec,
    files?: AttachedFile[],
  ) => Promise<{ messageId: string } | undefined>
  edit: (channelId: string, messageId: string, spec: ContainerSpec) => Promise<void>
  /** The session's log thread under the DM channel. Undefined when the channel cannot hold
   * one — the session then simply runs without a thread. */
  createThread: (channelId: string, name: string) => Promise<{ threadId: string } | undefined>
  archiveThread: (threadId: string) => Promise<void>
  /** Injected so tests drive a fake socket and index.ts owns the `ws` dependency. */
  createObserver: (token: string) => Observer
  campaignById: (campaignId: string) => Campaign | undefined
  throttleMs?: number
  logger?: Pick<typeof defaultLog, 'warn' | 'info'>
}

export interface SessionRunner {
  start: (campaign: Campaign, sceneId?: string) => Promise<{ session: BotSession; joinLink: string }>
  /** The DM's `/session end`. The observer's `session-ended` reaches the same finalize. */
  end: (campaign: Campaign) => Promise<SessionRecap>
  /** Boot: pick the live rows back up (plan §11 M5). */
  resume: () => void
  stopAll: () => void
  /** What the observer currently knows about a campaign's table — the scene the recap draws,
   * the tokens it overlays, the doors as the table left them, and the swept ground a player
   * sheet is cut to. Undefined when no session is being watched. */
  liveState: (
    campaignId: string,
  ) =>
    | { sceneId: string | null; tokens: MapToken[]; doors: Record<string, DoorFlags>; region?: RegionMask }
    | undefined
  /** The encounter the table is running, if any — what `/initiative` resolves a name against. */
  encounter: (campaignId: string) => InitiativeState | undefined
  /** The table seat a Discord member signed in to, if they did — its identityId. */
  seatOf: (campaignId: string, discordId: string) => string | undefined
  /** Runs a command on that campaign's table through the seat the observer holds. False means
   * there was nothing live to say it through, so the caller must not claim it landed. */
  command: (campaignId: string, module: string, action: string, payload: unknown) => boolean
  /** One row per watched table — what /ping shows under "Tables". */
  health: () => TableHealth[]
}

export interface TableHealth {
  campaignId: string
  /** The shared `/join/<code>` link for the running table. */
  joinUrl: string
  campaignName: string
  sceneName: string | null
  /** Player seats at the table right now. */
  players: number
  /** Every player seat of this session, here or stepped away. */
  seats: number
  dmConnected: boolean
  connected: boolean
  attempts: number
  startedAt: number
}

/** The recap's map file name; `media` references it as `attachment://` (plan §7). */
export const SNAPSHOT_FILE = 'map.png'

/** "Session AB2CD3 — Aug 18": the code the table joined with, so the DM channel's thread
 * list reads as a campaign history. */
export const threadName = (row: BotSession): string =>
  `Session ${row.inviteCode ?? row.goblinSessionId.slice(0, 6)} — ${new Date(row.startedAt).toLocaleDateString(
    'en-US',
    { month: 'short', day: 'numeric' },
  )}`

interface Running {
  campaign: Campaign
  startedAt: number
  joinUrl: string
  stats: SessionStats
  observer: Observer
  refresh: Throttled
  logFlush: Throttled
  /** Only set for a resumed session: a live one has a socket that already worked. */
  deadTries: number | null
  /** The last initiative snapshot, kept whole so `/initiative` matches against the same roster
   * the table is looking at. Undefined until an encounter starts. */
  encounter: InitiativeState | undefined
  /** Flushes a refresh that fired — and found no live message id yet, so did nothing — before
   *  the initial announce() finished. The observer's own snapshot routinely beats that Discord
   *  round-trip, and without this the throttle's one guaranteed leading edge is spent on
   *  nothing, silently, with nothing left to retry it until the next unrelated event. */
  flushIfMissed: () => void
  /** The log-thread twin of flushIfMissed: lines that arrived before the thread existed. */
  flushLogIfMissed: () => void
  /** Everything still buffered, posted now — finalize's last write before archiving. */
  drainLog: () => Promise<void>
  /** Drops the stepped-away lines still waiting out their grace. */
  stopLog: () => void
}

export function createSessionRunner(deps: SessionRunnerDeps): SessionRunner {
  const logger = deps.logger ?? defaultLog
  const running = new Map<string, Running>()

  // The seat on the campaign handed in, not a fresh one: keeping it alive is the caller's job
  // (goblin/seat.ts) — /session start goes through freshSeats, and index.ts refreshes every
  // live campaign's row before calling resume().
  function tokenOf(campaign: Campaign): string {
    if (!campaign.serviceToken)
      throw userInput('This campaign has no game-server token yet — run `/campaign setup` again.')
    return campaign.serviceToken
  }

  function boardFor(campaign: Campaign, row: BotSession, stats: SessionStats): ContainerSpec {
    return liveSessionBoard({
      campaignName: campaign.name,
      dmDiscordId: campaign.dmDiscordId,
      joinUrl: joinUrl(deps.publicTableUrl, row.inviteCode ?? ''),
      startedAt: row.startedAt,
      calendarLine: calendarLine(deps.calendar.get(campaign.goblinCampaignId)),
      live: stats.live(),
      profileOf: (seat) => profileOf(campaign, seat),
    })
  }

  /**
   * Class and level off the bot's own record for the seat's member — the one whose name is the
   * token's, else their only character here (how `/roll` picks one). A guest has no member.
   */
  function profileOf(campaign: Campaign, seat: SeatView): { className: string; level: number } | undefined {
    if (!seat.discord) return undefined
    const mine = deps.characters.byOwner(campaign.goblinCampaignId, seat.discord.id)
    const named = seat.character && mine.find((c) => c.name.toLowerCase() === seat.character!.name.toLowerCase())
    const record = named ?? (mine.length === 1 ? mine[0] : undefined)
    return record ? { className: record.className, level: record.level } : undefined
  }

  function attach(campaign: Campaign, row: BotSession, resumed: boolean): Running {
    // A resumed row carries the evening's counters back in; a fresh one has none and starts
    // at zero. Either way the live view waits for the next snapshot.
    const stats = createSessionStats(row.startedAt, row.stats ?? undefined)
    let savedStats = JSON.stringify(countersOf(stats))
    /** Every counter change, straight to the row: a restart is the only thing this defends
     * against, and it can happen between any two events. */
    const saveStats = (): void => {
      const counters = countersOf(stats)
      const json = JSON.stringify(counters)
      if (json === savedStats) return
      savedStats = json
      deps.sessions.saveStats(row.goblinSessionId, counters)
    }
    let missedBeforeReady = false
    const refresh = throttle(deps.throttleMs ?? EMBED_EDIT_MS, () => {
      const current = deps.sessions.byId(row.goblinSessionId)
      if (!current?.liveMessageId) {
        missedBeforeReady = true
        return
      }
      if (current.endedAt !== null) return
      void deps.edit(campaign.channelId, current.liveMessageId, boardFor(campaign, current, stats)).catch(
        (error: unknown) => logger.warn('live board edit failed', { error: String(error) }),
      )
    })

    // The thread's feed. Door and fog lines carry ids; the words need the DM map's names, so
    // each scene's document is fetched once, in the background — a line that lands before its
    // map reads as "a door", the same degraded sentence a player without the name would get.
    const names = new Map<string, string>()
    const namedScenes = new Set<string>()
    const loadNames = async (sceneId: string | null): Promise<void> => {
      if (!sceneId || namedScenes.has(sceneId)) return
      namedScenes.add(sceneId)
      try {
        const doc = await deps.rest.getMap(tokenOf(campaign), sceneId)
        for (const [id, name] of mapNames(doc)) names.set(id, name)
      } catch (error) {
        logger.warn('log name lookup failed', { scene: sceneId, error: String(error) })
      }
    }
    const logBuffer: LogLine[] = []
    // A seat that stayed away past the grace is written when the grace runs out, not on an event.
    const sessionLog = createSessionLog(
      (id) => names.get(id),
      (lines) => {
        logBuffer.push(...lines)
        logFlush.call()
      },
    )
    // Lines close on the member's mention, so the thread is posted with pings off.
    const postLogLines = async (threadId: string, lines: LogLine[]): Promise<void> => {
      const texts = lines.sort((a, b) => a.at - b.at).map((line) => line.text)
      for (const block of chunkLines(texts)) await deps.announce(threadId, { blocks: [block], noPing: true })
    }
    // A shared Journal card is the one line the party is meant to read, and the thread lives
    // under the DM channel — so the card also goes to the campaign channel, one container each,
    // unthrottled: cards arrive one per DM command, not in bursts like dice.
    const postParty = async (lines: LogLine[]): Promise<void> => {
      for (const line of lines) {
        // Its own copy of the book, because a thumbnail may only point at a file on the same
        // message — and each card is its own message.
        const book = placeholderThumb('journal')
        await deps.announce(
          campaign.channelId,
          {
            eyebrow: `Journal · ${campaign.name}`,
            header: 'From the table',
            subhead: `Shared by the DM · <t:${Math.floor(line.at / 1000)}:R>`,
            thumb: book.url,
            thumbAlt: 'Party journal',
            blocks: [line.text],
            footer: '`/note` writes it into the party journal · `/recall` finds it again',
          },
          [book.file],
        )
      }
    }
    let logMissedThread = false
    const logFlush = throttle(deps.throttleMs ?? EMBED_EDIT_MS, () => {
      const threadId = deps.sessions.byId(row.goblinSessionId)?.logThreadId
      if (!threadId) {
        logMissedThread = true
        return
      }
      void postLogLines(threadId, logBuffer.splice(0)).catch((error: unknown) =>
        logger.warn('log thread post failed', { error: String(error) }),
      )
    })

    const observer = deps.createObserver(tokenOf(campaign))
    const entry: Running = {
      campaign,
      startedAt: row.startedAt,
      joinUrl: joinUrl(deps.publicTableUrl, row.inviteCode ?? ''),
      stats,
      observer,
      refresh,
      logFlush,
      deadTries: resumed ? 0 : null,
      encounter: undefined,
      flushIfMissed: () => {
        if (missedBeforeReady) refresh.call()
      },
      flushLogIfMissed: () => {
        if (logMissedThread) logFlush.call()
      },
      drainLog: async () => {
        const threadId = deps.sessions.byId(row.goblinSessionId)?.logThreadId
        if (threadId && logBuffer.length) await postLogLines(threadId, logBuffer.splice(0))
      },
      stopLog: () => sessionLog.stop(),
    }
    running.set(row.goblinSessionId, entry)

    observer.subscribe((event) => {
      if (event.type === 'closed') {
        if (event.fatal) void finalize(campaign, row.goblinSessionId)
        // A resumed session whose socket never opens is a table the server already closed:
        // the upgrade refuses a token bound to a campaign with no active session.
        else if (entry.deadTries !== null && ++entry.deadTries >= RESUME_GIVE_UP) {
          logger.info('gave up resuming session', { session: row.goblinSessionId, attempts: entry.deadTries })
          void finalize(campaign, row.goblinSessionId)
        }
        return
      }
      // Any frame at all proves the table is still there.
      entry.deadTries = null
      if (event.type === 'session-state') {
        logger.info('session-state snapshot received', {
          session: row.goblinSessionId,
          activeSceneId: event.state.activeSceneId,
          players: event.state.players?.length ?? 0,
        })
      }
      stats.apply(event)
      saveStats()
      if (event.type === 'initiative') entry.encounter = event.state
      // Every scene the snapshot lists, not just the active one: a resumed runner comes back on
      // whatever scene the table is on now, and a door on any other scene would otherwise read
      // as "a door" for the rest of the session. `namedScenes` makes each fetch happen once.
      if (event.type === 'session-state') {
        void loadNames(event.state.activeSceneId)
        for (const scene of event.state.scenes ?? []) void loadNames(scene.id)
      }
      if (event.type === 'scene-changed') void loadNames(event.sceneId)
      const lines = sessionLog.apply(event)
      if (lines.length) {
        const party = lines.filter((line) => line.to === 'party')
        if (party.length)
          void postParty(party).catch((error: unknown) =>
            logger.warn('journal card post failed', { error: String(error) }),
          )
        logBuffer.push(...lines)
        logFlush.call()
      }
      if (event.type === 'session-ended') void finalize(campaign, row.goblinSessionId)
      else refresh.call()
    })

    return entry
  }

  /**
   * Ends the session exactly once, whoever asked. `/session end`, the observer's
   * `session-ended` and the give-up path all arrive here; the `ended_at IS NULL` guard in the
   * store decides which of them measured the table.
   */
  // `/session end` and the server's own `session-ended` broadcast both land here within the
  // same tick; the second caller waits on the first's promise instead of returning the stored
  // recap while the first is still posting it — so the DM's "recap posted" reply is true.
  const finalizing = new Map<string, Promise<SessionRecap>>()
  function finalize(campaign: Campaign, sessionId: string): Promise<SessionRecap> {
    const pending = finalizing.get(sessionId)
    if (pending) return pending
    const promise = finalizeOnce(campaign, sessionId).finally(() => finalizing.delete(sessionId))
    finalizing.set(sessionId, promise)
    return promise
  }

  async function finalizeOnce(campaign: Campaign, sessionId: string): Promise<SessionRecap> {
    const entry = running.get(sessionId)
    entry?.refresh.cancel()
    entry?.logFlush.cancel()
    entry?.stopLog()
    entry?.observer.stop()
    running.delete(sessionId)

    const before = deps.sessions.byId(sessionId)
    if (before?.endedAt !== null && before?.recap) return before.recap

    // No entry means nothing was watching (a row finished without an observer) — the stored
    // counters are then all this recap can be built from.
    const stats = entry?.stats ?? createSessionStats(before?.startedAt ?? Date.now(), before?.stats ?? undefined)
    const recap: SessionRecap = {
      ...stats.recap(Date.now()),
      calendarLine: calendarLine(deps.calendar.get(campaign.goblinCampaignId)),
    }
    const row = deps.sessions.finish(sessionId, recap)
    logger.info('session finalized', {
      session: sessionId,
      doors: recap.doorsOpened,
      scenes: recap.scenes.length,
      durationMs: recap.durationMs,
    })

    // ponytail: last_played by exact (case-insensitive) name match against the recap's player
    // list — nickname sync (features/nickname.ts) keeps table display names lined up with
    // character names often enough to be useful. Ceiling: a player whose nickname doesn't match
    // their character name is silently skipped. Proper fix is an identity mapping once
    // Discord-auth joins exist and a session player can be tied to a discord_id directly.
    const playerNames = new Set(recap.players.map((name) => name.toLowerCase()))
    const played = deps.characters
      .byCampaign(campaign.goblinCampaignId)
      .filter((c) => playerNames.has(c.name.toLowerCase()))
    if (played.length) deps.characters.touchLastPlayed(played.map((c) => c.id), row.endedAt ?? Date.now())

    // The thread gets its last lines, a closing word, and the archive — before the recap, so
    // the recap stays the campaign channel's final word, and best-effort all the way down: a
    // thread that cannot be closed out is not worth losing a recap over.
    if (row.logThreadId) {
      await entry
        ?.drainLog()
        .catch((error: unknown) => logger.warn('log thread drain failed', { error: String(error) }))
      await deps
        .announce(row.logThreadId, { blocks: ['*Session ended.*'] })
        .catch((error: unknown) => logger.warn('log thread close-out failed', { error: String(error) }))
      await deps
        .archiveThread(row.logThreadId)
        .catch((error: unknown) => logger.warn('log thread archive failed', { error: String(error) }))
    }

    // The evening's last map, inside the recap rather than beside it (plan §7). The render
    // reaches the game server, so it is the one part of a recap that can fail — and a lost
    // recap would be a far worse trade than a recap without a picture.
    const snapshot = await snapshotOf(campaign, entry?.stats).catch((error: unknown) => {
      logger.warn('recap map snapshot failed', { error: String(error) })
      return undefined
    })
    const banner = placeholderThumb('campaign')
    const spec = sessionRecapCard(campaign.name, recap, row.endedAt ?? Date.now(), banner.url)
    const sent = await deps.announce(
      campaign.channelId,
      snapshot
        ? { ...spec, media: [{ url: `attachment://${SNAPSHOT_FILE}`, alt: 'The map as the party left it' }] }
        : spec,
      snapshot ? [snapshot, banner.file] : [banner.file],
    )
    if (sent) deps.sessions.setRecapMessageId(sessionId, sent.messageId)
    // The board stops claiming a table that is over — a stub, not a second copy of the recap.
    // No thumbnail: the board was posted without an attachment for one to point at.
    if (row.liveMessageId) {
      await deps
        .edit(campaign.channelId, row.liveMessageId, sessionClosedBoard(campaign.name, recap))
        .catch((error: unknown) => logger.warn('live board close-out failed', { error: String(error) }))
    }
    return recap
  }

  /**
   * The final *player-visible* map: fetched with the campaign's player-role token, so the
   * server's redactor decides what the party is allowed to keep looking at after the table
   * closes (plan §4). Undefined when there is nothing to draw or no seat to draw it from.
   */
  async function snapshotOf(campaign: Campaign, stats: SessionStats | undefined): Promise<AttachedFile | undefined> {
    const sceneId = stats?.live().sceneId
    if (!sceneId || !campaign.playerToken) return undefined
    const doc = await deps.rest.getMap(campaign.playerToken, sceneId)
    const svg = mapSvg(doc, {
      tokens: stats?.tokens(sceneId),
      doors: stats?.doors(sceneId),
      region: stats?.region(sceneId),
    })
    return { name: SNAPSHOT_FILE, data: rasterize(svg) }
  }

  return {
    start: async (campaign, sceneId) => {
      const opened = await deps.rest.openSession(tokenOf(campaign), campaign.goblinCampaignId, sceneId)
      const row = deps.sessions.start(opened.sessionId, campaign.goblinCampaignId, opened.inviteCode)

      const banner = placeholderThumb('campaign')
      const previous = deps.sessions.lastEnded(campaign.goblinCampaignId)
      if (previous?.recap)
        await deps.announce(
          campaign.channelId,
          previouslyOnCard(campaign.name, previous.recap, previous.endedAt, banner.url),
          [banner.file],
        )

      const entry = attach(campaign, row, false)
      const sent = await deps.announce(campaign.channelId, boardFor(campaign, row, entry.stats))
      if (sent) {
        deps.sessions.setLiveMessageId(row.goblinSessionId, sent.messageId)
        entry.flushIfMissed()
      }
      // The session thread, under the DM channel: every table log line lands in it, private
      // rolls and secret doors included, which is exactly why it is not in the player channel.
      const thread = await deps
        .createThread(campaign.dmChannelId, threadName(row))
        .catch((error: unknown) => {
          logger.warn('log thread creation failed', { error: String(error) })
          return undefined
        })
      if (thread) {
        deps.sessions.setLogThreadId(row.goblinSessionId, thread.threadId)
        entry.flushLogIfMissed()
      }
      logger.info('session opened', { campaign: campaign.goblinCampaignId, session: row.goblinSessionId })
      return { session: row, joinLink: joinUrl(deps.publicTableUrl, opened.inviteCode) }
    },

    end: async (campaign) => {
      const row = deps.sessions.live().find((s) => s.campaignId === campaign.goblinCampaignId)
      if (!row) throw userInput("There's no session running for this campaign.")
      // Told to the server first: it is the authority, and its `session-ended` broadcast is
      // what tells the players' clients. Finalizing anyway means a server that already
      // closed the table (or never heard) still leaves a recap behind.
      await deps.rest
        .endSession(tokenOf(campaign), row.goblinSessionId)
        .catch((error: unknown) => logger.warn('end session call failed', { error: String(error) }))
      return finalize(campaign, row.goblinSessionId)
    },

    resume: () => {
      for (const row of deps.sessions.live()) {
        const campaign = deps.campaignById(row.campaignId)
        if (!campaign?.serviceToken) continue
        logger.info('resuming session observer', { session: row.goblinSessionId })
        attach(campaign, row, true)
      }
    },

    stopAll: () => {
      for (const entry of running.values()) {
        entry.refresh.cancel()
        entry.logFlush.cancel()
        entry.observer.stop()
      }
      running.clear()
    },

    liveState: (campaignId) => {
      const entry = watching(campaignId)
      if (!entry) return undefined
      const sceneId = entry.stats.live().sceneId
      return {
        sceneId,
        tokens: sceneId ? entry.stats.tokens(sceneId) : [],
        doors: sceneId ? entry.stats.doors(sceneId) : {},
        region: sceneId ? entry.stats.region(sceneId) : undefined,
      }
    },

    encounter: (campaignId) => watching(campaignId)?.encounter,

    seatOf: (campaignId, discordId) =>
      watching(campaignId)
        ?.stats.live()
        .players.find((seat) => seat.discord?.id === discordId)?.identityId,

    command: (campaignId, module, action, payload) =>
      watching(campaignId)?.observer.command(module, action, payload) ?? false,

    health: () =>
      [...running.values()].map((entry) => {
        const live = entry.stats.live()
        return {
          campaignId: entry.campaign.goblinCampaignId,
          joinUrl: entry.joinUrl,
          campaignName: entry.campaign.name,
          sceneName: live.sceneName,
          players: live.players.filter((seat) => seat.connected).length,
          seats: live.players.length,
          dmConnected: live.dmConnected,
          ...entry.observer.state(),
          startedAt: entry.startedAt,
        }
      }),
  }

  /** The one session being watched for a campaign — a campaign runs at most one table. */
  function watching(campaignId: string): Running | undefined {
    for (const entry of running.values()) {
      if (entry.campaign.goblinCampaignId === campaignId) return entry
    }
    return undefined
  }
}

/** The recap's cumulative half — what the row stores while the table is still running. */
function countersOf(stats: SessionStats): SessionCounters {
  const { scenes, doorsOpened, players, peakPlayers } = stats.recap(0)
  return { scenes, doorsOpened, players, peakPlayers }
}

export interface Throttled {
  call: () => void
  cancel: () => void
}

/**
 * Leading edge plus a trailing edge: the first change shows at once, and the last one always
 * lands, with at most one call per window in between. That trailing run is the whole point —
 * dropping it would leave the board frozen on whatever state happened to be mid-window.
 */
export function throttle(ms: number, run: () => void): Throttled {
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | null = null

  const fire = (): void => {
    timer = null
    last = Date.now()
    run()
  }

  return {
    call: () => {
      if (timer) return // a trailing run is already booked; it will see the newest state
      const wait = last + ms - Date.now()
      if (wait <= 0) fire()
      else timer = setTimeout(fire, wait)
    },
    cancel: () => {
      if (timer) clearTimeout(timer)
      timer = null
    },
  }
}
