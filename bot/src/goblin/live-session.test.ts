import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSessionRunner, throttle, EMBED_EDIT_MS } from './live-session'
import { AWAY_GRACE_MS } from './session-log'
import { PROTOCOL_VERSION, type GoblinEvent, type Observer } from './observer'
import type { GoblinRest } from './rest'
import { openDb } from '../db/db'
import { createCalendar, createCampaigns, createCharacters, createSessions, type Campaign } from '../db/stores'
import { cardText } from '../lib/card'
import type { AttachedFile, ContainerSpec } from '../lib/ui'
import { playerMap } from '../render/__fixtures__/two-rooms'
import { placeholderThumb } from '../render/placeholder'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const unused = (): never => {
  throw new Error('not used in this test')
}

interface Posted {
  channelId: string
  spec: ContainerSpec
  files?: AttachedFile[]
}

interface Edited extends Posted {
  messageId: string
}

function harness(
  over: {
    openSession?: GoblinRest['openSession']
    getMap?: GoblinRest['getMap']
    getAsset?: GoblinRest['getAsset']
    /** Fires synchronously while an announce() is "in flight" — before its promise resolves
     *  and before the caller learns the message id — so a test can model an observer event
     *  landing during that Discord round-trip. */
    onAnnounce?: (spec: ContainerSpec) => void
    createThread?: (channelId: string, name: string) => Promise<{ threadId: string } | undefined>
    /** What the DM's tab answers when asked for a picture. Not available when left out. */
    requestView?: GoblinRest['requestView']
    /** The picture the table closed with. None when left out. */
    closingPicture?: GoblinRest['closingPicture']
    /** Holds a board edit open after it was sent, to model Discord's round-trip. */
    editGate?: (files: AttachedFile[] | undefined) => Promise<void> | undefined
    /** The replay card's picture. The parchment tile when left out, as for a campaign with no cover. */
    campaignBanner?: (campaign: Campaign) => Promise<{ file: AttachedFile; url: string }>
    watcher?: Parameters<typeof createSessionRunner>[0]['watcher']
  } = {},
) {
  const warn = vi.fn()
  const db = openDb(':memory:')
  const campaigns = createCampaigns(db)
  campaigns.upsert({
    goblinCampaignId: 'camp-1',
    name: 'The Sunken Keep',
    channelId: 'player-chan',
    dmChannelId: 'dm-chan',
    dmDiscordId: 'dm-1',
    roleId: 'role-1',
  })
  const campaign: Campaign = campaigns.setTokens('camp-1', 'dm-token', 'player-token')
  const sessions = createSessions(db)
  const characters = createCharacters(db)

  const posted: Posted[] = []
  const edited: Edited[] = []
  const observers: {
    emit: (event: GoblinEvent) => void
    stopped: () => boolean
    /** What the bot ran on the table through this seat — initiative arrives this way. */
    sent: { module: string; action: string; payload: unknown }[]
  }[] = []
  const endCalls: string[] = []
  const threads: { channelId: string; name: string }[] = []
  const archived: string[] = []

  const runner = createSessionRunner({
    publicTableUrl: 'https://table.example',
    rest: {
      mintServiceToken: unused,
      getScenes: unused,
      openSession:
        over.openSession ??
        (async (_token, campaignId) => ({ sessionId: 'sess-1', campaignId, inviteCode: 'AB2CD3' })),
      endSession: async (_token, sessionId) => {
        endCalls.push(sessionId)
      },
      getMap: over.getMap ?? unused,
      getAsset: over.getAsset ?? unused,
      health: unused,
      listCampaigns: unused,
      createCampaign: unused,
      linkDiscord: unused,
      dmLink: unused,
      requestView: over.requestView ?? (async () => 'not-available'),
      closingPicture: over.closingPicture ?? (async () => null),
      getCover: unused,
      setCover: unused,
      baseUrl: 'http://goblin.test',
    },
    sessions,
    calendar: createCalendar(db),
    characters,
    announce: async (channelId, spec, files) => {
      over.onAnnounce?.(spec)
      posted.push({ channelId, spec, files })
      return { messageId: `msg-${posted.length}` }
    },
    edit: async (channelId, messageId, spec, files) => {
      edited.push({ channelId, messageId, spec, files })
      await over.editGate?.(files)
    },
    createThread:
      over.createThread ??
      (async (channelId, name) => {
        threads.push({ channelId, name })
        return { threadId: `thread-${threads.length}` }
      }),
    archiveThread: async (threadId) => {
      archived.push(threadId)
    },
    createObserver: () => {
      const listeners = new Set<(event: GoblinEvent) => void>()
      let stopped = false
      const sent: { module: string; action: string; payload: unknown }[] = []
      observers.push({
        emit: (event) => listeners.forEach((l) => l(event)),
        stopped: () => stopped,
        sent,
      })
      const observer: Observer = {
        subscribe: (listener) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        command: (module, action, payload) => {
          if (stopped) return false
          sent.push({ module, action, payload })
          return true
        },
        state: () => ({ connected: !stopped, attempts: 0 }),
        stop: () => {
          stopped = true
          listeners.clear()
        },
      }
      return observer
    },
    campaignById: campaigns.byId,
    campaignBanner: over.campaignBanner ?? (async () => placeholderThumb('campaign')),
    watcher: over.watcher,
    logger: { warn, info: vi.fn() },
  })

  return { runner, campaign, campaigns, sessions, characters, posted, edited, observers, endCalls, threads, archived, warn }
}

const snapshot: GoblinEvent = {
  type: 'session-state',
  state: {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-1',
    campaignId: 'camp-1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Cragmaw Hideout', mapId: 'map-1' }],
    players: [{ identityId: 'p1', name: 'Zed', role: 'player', connected: true }],
  },
}

/** The first one is only a baseline — a door is counted on the closed → open transition. */
const doorsEvent = (open: boolean): GoblinEvent => ({
  type: 'doors',
  state: { byScene: { 'scene-1': { d1: { open, locked: false, revealed: true } } } },
})

const text = cardText

/** Finalize is kicked off by a synchronous event; its posts are a promise chain. */
const settle = (): Promise<void> => vi.advanceTimersByTimeAsync(0).then(() => {})

/** The session-end card — the only message that carries the replay link. */
const replayCards = (posted: Posted[]): Posted[] => posted.filter((p) => p.spec.action?.label === 'Watch the replay')

describe('the watcher', () => {
  it('is told every frame of a live table and its end, once', async () => {
    const seen: string[] = []
    const { runner, campaign, observers } = harness({
      watcher: {
        event: (row, event) => seen.push(`${row.goblinSessionId} ${event.type}`),
        ended: (id) => seen.push(`${id} over`),
      },
    })
    await runner.start(campaign)
    observers[0].emit({ type: 'closed', fatal: false }) // a dropped socket is not a frame
    observers[0].emit(snapshot)
    observers[0].emit(doorsEvent(true))
    await runner.end(campaign)
    expect(seen).toEqual(['sess-1 session-state', 'sess-1 doors', 'sess-1 over'])
  })
})

describe('throttle', () => {
  it('runs the first call at once and the last one at the end of the window', () => {
    const run = vi.fn()
    const throttled = throttle(1_000, run)

    throttled.call()
    expect(run).toHaveBeenCalledTimes(1)

    throttled.call()
    throttled.call()
    throttled.call()
    expect(run).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(1_000)
    // Three calls in one window collapse into the one trailing run that shows the newest state.
    expect(run).toHaveBeenCalledTimes(2)

    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('drops a pending trailing run when cancelled', () => {
    const run = vi.fn()
    const throttled = throttle(1_000, run)
    throttled.call()
    throttled.call()
    throttled.cancel()
    vi.advanceTimersByTime(10_000)
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('session runner', () => {
  it('opens the table, posts the board and stores the row', async () => {
    const { runner, campaign, sessions, posted } = harness()
    const { session, joinLink } = await runner.start(campaign, 'scene-1')

    expect(joinLink).toBe('https://table.example/join/AB2CD3')
    expect(session.goblinSessionId).toBe('sess-1')
    expect(sessions.byId('sess-1')?.endedAt).toBeNull()
    expect(sessions.byId('sess-1')?.liveMessageId).toBe('msg-1')
    expect(posted).toHaveLength(1)
    expect(posted[0].channelId).toBe('player-chan')
    expect(text(posted[0].spec)).toContain('https://table.example/join/AB2CD3')
  })

  it('does not lead with a recap when the last table left one', async () => {
    const { runner, campaign, sessions, posted } = harness()
    sessions.start('sess-0', 'camp-1', 'ZZ9ZZ9')
    sessions.finish('sess-0', {
      scenes: ['The Vault'],
      doorsOpened: 3,
      durationMs: 3_600_000,
      players: ['Zed'],
      peakPlayers: 1,
      calendarLine: 'Day 12',
    })
    posted.length = 0

    await runner.start(campaign)
    expect(posted).toHaveLength(1)
    expect(posted[0].spec.eyebrow).toBe('Live · The Sunken Keep')
  })

  it('edits the board in place, at most once per window', async () => {
    const { runner, campaign, observers, edited } = harness()
    await runner.start(campaign)

    observers[0].emit(snapshot)
    expect(edited).toHaveLength(1)
    expect(edited[0].messageId).toBe('msg-1')
    expect(text(edited[0].spec)).toContain('Zed')

    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-1' })
    observers[0].emit({ type: 'player-joined', player: { identityId: 'p2', name: 'Mira', role: 'player', connected: true } })
    expect(edited).toHaveLength(1)

    vi.advanceTimersByTime(EMBED_EDIT_MS)
    expect(edited).toHaveLength(2)
    // The trailing edit carries the newest state, not the one that scheduled it.
    expect(text(edited[1].spec)).toContain('Mira')
  })

  it('shows the scene from the initial session-state snapshot, with no scene option at start', async () => {
    // The observer's session-state snapshot reliably beats the Discord round-trip that posts
    // the board — a local socket vs. a remote HTTP call. This fires it mid-flight, before the
    // live message id is known, which is exactly the race the fix has to survive.
    const { runner, campaign, edited, observers } = harness({
      onAnnounce: (spec) => {
        if (spec.eyebrow?.startsWith('Live ·')) observers[0]?.emit(snapshot)
      },
    })
    await runner.start(campaign) // no sceneId option passed
    vi.advanceTimersByTime(EMBED_EDIT_MS)

    expect(edited).toHaveLength(1)
    expect(text(edited[0].spec)).toContain('Cragmaw Hideout')

    // A later scene-changed still updates it, even to a scene the snapshot never named.
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    vi.advanceTimersByTime(EMBED_EDIT_MS)
    expect(text(edited.at(-1)!.spec)).toContain('scene-2')
  })

  it('finishes on the server\'s session-ended: counters stored, replay card posted, observer stopped', async () => {
    const { runner, campaign, sessions, posted, edited, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    observers[0].emit({
      type: 'doors',
      state: { byScene: { 'scene-1': { d1: { open: false, locked: false, revealed: true } } } },
    })
    observers[0].emit({
      type: 'doors',
      state: { byScene: { 'scene-1': { d1: { open: true, locked: false, revealed: true } } } },
    })
    observers[0].emit({ type: 'session-ended' })
    await settle()

    const row = sessions.byId('sess-1')!
    expect(row.endedAt).not.toBeNull()
    expect(row.recap).toMatchObject({ scenes: ['Cragmaw Hideout'], doorsOpened: 1, players: ['Zed'] })
    // No recap message is written or remembered: the one thing posted is the replay card.
    expect(posted.some((p) => p.spec.eyebrow?.includes('recap'))).toBe(false)
    expect(replayCards(posted)).toHaveLength(1)
    // The board stops advertising a table that is over — one line, no link.
    expect(text(edited.at(-1)!.spec)).toBe('Session · The Sunken Keep\nTable closed after under a minute.')
    expect(edited.at(-1)!.spec.action).toBeUndefined()
    // The map picture goes: no media in the spec, and an empty file list replaces the attachments.
    expect(edited.at(-1)!.spec.media).toBeUndefined()
    expect(edited.at(-1)!.files).toEqual([])
    expect(observers[0].stopped()).toBe(true)
  })

  it('follows a table reset: recap for the old session, a new started card, and the runner on the new one', async () => {
    const { runner, campaign, sessions, posted, edited, observers, threads } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    posted.length = 0

    observers[0].emit({ type: 'session-ended', next: { sessionId: 'sess-2', inviteCode: 'NE2W3X' } })
    await settle()

    // The old session finishes as any ended table does.
    expect(sessions.byId('sess-1')!.endedAt).not.toBeNull()
    expect(replayCards(posted)).toHaveLength(1)
    expect(text(edited.at(-1)!.spec)).toBe('Session · The Sunken Keep\nTable closed after under a minute.')
    expect(observers[0].stopped()).toBe(true)

    // Then a plain card in the player channel, with the new link and nothing internal.
    const reset = posted.find((p) => p.spec.header === 'The table is open again')!
    expect(reset.channelId).toBe('player-chan')
    expect(text(reset.spec)).toContain('The DM reset the table. New table link: https://table.example/join/NE2W3X')
    expect(text(reset.spec)).not.toMatch(/sess-|camp-|token|goblin\.test/)
    expect(posted.indexOf(reset)).toBeGreaterThan(posted.indexOf(replayCards(posted)[0]))

    // The new session is watched: its row, its board with the new link, its thread.
    const row = sessions.byId('sess-2')!
    expect(row.endedAt).toBeNull()
    expect(row.inviteCode).toBe('NE2W3X')
    const board = posted.find((p) => p.spec.eyebrow === 'Live · The Sunken Keep')!
    expect(board.channelId).toBe('player-chan')
    expect(text(board.spec)).toContain('https://table.example/join/NE2W3X')
    expect(row.liveMessageId).toBe(`msg-${posted.indexOf(board) + 1}`)
    expect(threads).toHaveLength(2)
    expect(observers).toHaveLength(2)
    expect(observers[1].stopped()).toBe(false)

    // The runner now answers for the new table: its events reach the new board, and a later
    // end closes the new session, not the old one.
    observers[1].emit(snapshot)
    expect(edited.at(-1)!.messageId).toBe(row.liveMessageId)
    observers[1].emit({ type: 'session-ended' })
    await settle()
    expect(sessions.byId('sess-2')!.endedAt).not.toBeNull()
    expect(sessions.live()).toHaveLength(0)
  })

  // ── last_played stamping (finalize's name-match heuristic) ─────────────────────────────

  it('stamps last_played for characters whose name matches a session player', async () => {
    const { runner, campaign, characters, observers } = harness()
    const zed = characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'Zed', className: 'Fighter', level: 1 })
    const mira = characters.create({ discordId: 'user-2', campaignId: 'camp-1', name: 'Mira', className: 'Cleric', level: 1 })
    await runner.start(campaign)
    observers[0].emit(snapshot) // player 'Zed', per the fixture
    observers[0].emit({ type: 'session-ended' })
    await settle()

    expect(characters.byId(zed.id)?.lastPlayed).not.toBeNull()
    // No player in the recap named Mira — the heuristic never touches an unmatched character.
    expect(characters.byId(mira.id)?.lastPlayed).toBeNull()
  })

  it('matches names case-insensitively', async () => {
    const { runner, campaign, characters, observers } = harness()
    const zed = characters.create({ discordId: 'user-1', campaignId: 'camp-1', name: 'ZED', className: 'Fighter', level: 1 })
    await runner.start(campaign)
    observers[0].emit(snapshot)
    observers[0].emit({ type: 'session-ended' })
    await settle()

    expect(characters.byId(zed.id)?.lastPlayed).not.toBeNull()
  })

  it('ends from the DM command and cannot end the same table twice', async () => {
    const { runner, campaign, sessions, posted, observers, endCalls } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)

    const recap = await runner.end(campaign)
    // Told to the server first — it is the authority on the table being over.
    expect(endCalls).toEqual(['sess-1'])
    expect(recap.scenes).toEqual(['Cragmaw Hideout'])
    expect(replayCards(posted)).toHaveLength(1)
    expect(sessions.byId('sess-1')?.endedAt).not.toBeNull()
    // The observer is stopped, so the server's own `session-ended` echo lands on nobody, and
    // the row is no longer live for a second command either.
    expect(observers[0].stopped()).toBe(true)
    await expect(runner.end(campaign)).rejects.toThrow(/no session running/i)
  })

  it('waits for the one replay card when the server\'s session-ended echo races the DM command', async () => {
    const { runner, campaign, sessions, posted, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)

    // The end call is still telling the server when the server's broadcast lands: two
    // finalize calls in one tick. The DM's reply must not resolve ahead of the card.
    const ending = runner.end(campaign)
    observers[0].emit({ type: 'session-ended' })
    const recap = await ending
    const recaps = () => replayCards(posted)
    expect(recaps()).toHaveLength(1)
    expect(sessions.byId('sess-1')?.endedAt).not.toBeNull()
    expect(recap.scenes).toEqual(['Cragmaw Hideout'])
    await settle()
    expect(recaps()).toHaveLength(1)
  })

  it('refuses to end a campaign with no table running', async () => {
    const { runner, campaign } = harness()
    await expect(runner.end(campaign)).rejects.toThrow(/no session running/i)
  })

  it('resumes a live row on boot and keeps editing the board it already posted', () => {
    const { runner, sessions, observers, edited } = harness()
    sessions.start('sess-old', 'camp-1', 'QQ7QQ7')
    sessions.setLiveMessageId('sess-old', 'msg-old')
    sessions.saveStats('sess-old', { scenes: ['The Vault'], doorsOpened: 4, players: ['Zed'], peakPlayers: 2 })

    runner.resume()
    expect(observers).toHaveLength(1)
    observers[0].emit(snapshot)
    expect(edited.at(-1)?.messageId).toBe('msg-old')
    expect(sessions.byId('sess-old')?.endedAt).toBeNull()

    // The evening's count carried over the restart and kept going.
    observers[0].emit(doorsEvent(false))
    observers[0].emit(doorsEvent(true))
    expect(sessions.byId('sess-old')?.stats).toEqual({
      scenes: ['The Vault', 'Cragmaw Hideout'],
      doorsOpened: 5,
      players: ['Zed'],
      peakPlayers: 2,
    })
  })

  it('a fresh session starts its counters at zero and writes them as they change', async () => {
    const { runner, campaign, sessions, observers } = harness()
    await runner.start(campaign)
    expect(sessions.byId('sess-1')?.stats).toBeNull()

    observers[0].emit(snapshot)
    observers[0].emit(doorsEvent(false))
    observers[0].emit(doorsEvent(true))
    expect(sessions.byId('sess-1')?.stats).toEqual({
      scenes: ['Cragmaw Hideout'],
      doorsOpened: 1,
      players: ['Zed'],
      peakPlayers: 1,
    })
  })

  it('finalizes a resumed session the server closed while the bot was down', async () => {
    const { runner, sessions, observers, posted } = harness()
    sessions.start('sess-old', 'camp-1', 'QQ7QQ7')
    runner.resume()

    // The upgrade refuses a token whose session has ended, so the socket never opens.
    observers[0].emit({ type: 'closed', fatal: false })
    observers[0].emit({ type: 'closed', fatal: false })
    expect(sessions.byId('sess-old')?.endedAt).toBeNull()
    observers[0].emit({ type: 'closed', fatal: false })
    await settle()

    expect(sessions.byId('sess-old')?.endedAt).not.toBeNull()
    expect(replayCards(posted)).toHaveLength(1)
  })

  // ── session end: one replay card, DM channel only ──────────────────────────────────────

  it("posts one card with the replay link in the DM channel only, and the players' board closes to a stub", async () => {
    const { runner, campaign, posted, edited, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    posted.length = 0
    await runner.end(campaign)

    const cards = replayCards(posted)
    expect(cards).toHaveLength(1)
    expect(cards[0].channelId).toBe('dm-chan')
    expect(cards[0].spec.action).toEqual({ label: 'Watch the replay', url: 'https://table.example/replay/sess-1' })
    expect(cards[0].files?.map((f) => f.name)).toEqual(['thumb-campaign.png'])
    // Nothing at all reaches the players' channel but the board's own edit — and that has no link.
    expect(posted.filter((p) => p.channelId === 'player-chan')).toHaveLength(0)
    expect(edited.at(-1)!.channelId).toBe('player-chan')
    expect(JSON.stringify(edited.at(-1)!.spec)).not.toContain('replay')
  })

  it("carries the campaign's cover on the replay card when it has one", async () => {
    const cover = { file: { name: 'campaign-cover.png', data: Buffer.from([1]) }, url: 'attachment://campaign-cover.png' }
    const { runner, campaign, posted, observers } = harness({ campaignBanner: async () => cover })
    await runner.start(campaign)
    observers[0].emit(snapshot)
    await runner.end(campaign)

    const [card] = replayCards(posted)
    expect(card.spec.thumb).toBe('attachment://campaign-cover.png')
    expect(card.files?.map((f) => f.name)).toEqual(['campaign-cover.png'])
  })

  it('writes no map picture and no recap message, even when the map is reachable', async () => {
    const asked: string[] = []
    const { runner, campaign, posted, observers } = harness({
      getMap: async (token, sceneId) => {
        asked.push(token + '/' + sceneId)
        return playerMap
      },
    })
    await runner.start(campaign)
    observers[0].emit(snapshot)
    await runner.end(campaign)

    expect(asked).not.toContain('player-token/scene-1')
    expect(posted.some((p) => p.files?.some((f) => f.name === 'map.png'))).toBe(false)
  })

  it('still closes the board when the replay card cannot be posted', async () => {
    const { runner, campaign, edited, observers, warn } = harness({
      onAnnounce: (spec) => {
        if (spec.action?.label === 'Watch the replay') throw new Error('missing access')
      },
    })
    await runner.start(campaign)
    observers[0].emit(snapshot)
    await runner.end(campaign)

    expect(warn).toHaveBeenCalledWith('replay card post failed', expect.anything())
    expect(text(edited.at(-1)!.spec)).toContain('Table closed after')
  })

  it('holds the encounter for /initiative and sends commands through the live seat', async () => {
    const { runner, campaign, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    expect(runner.encounter('camp-1')).toBeUndefined()

    observers[0].emit({
      type: 'initiative',
      state: { status: 'gathering', entries: [{ key: 'e1', name: 'Zed', initiative: null }] },
    })
    expect(runner.encounter('camp-1')?.entries).toEqual([{ key: 'e1', name: 'Zed', initiative: null }])
    expect(runner.encounter('camp-nope')).toBeUndefined()

    expect(runner.command('camp-1', 'initiative', 'set', { key: 'e1', value: 17 })).toBe(true)
    expect(observers[0].sent).toEqual([
      { module: 'initiative', action: 'set', payload: { key: 'e1', value: 17 } },
    ])
    // Nothing watching that campaign: the caller has to hear "it did not land".
    expect(runner.command('camp-nope', 'initiative', 'set', { key: 'e1', value: 17 })).toBe(false)
  })

  // ── the session log thread ──────────────────────────────────────────────────────────────

  const rollEvent = (id: string, total: number, at = 1_000): GoblinEvent => ({
    type: 'rolls',
    state: { log: [{ id, at, playerName: 'Zed', total, visibility: 'public' }] },
  })

  it('opens a thread under the DM channel and mirrors table log lines into it', async () => {
    const { runner, campaign, sessions, threads, posted, observers } = harness()
    await runner.start(campaign)

    expect(threads).toEqual([{ channelId: 'dm-chan', name: expect.stringContaining('Session AB2CD3') }])
    expect(sessions.byId('sess-1')?.logThreadId).toBe('thread-1')

    observers[0].emit(snapshot)
    observers[0].emit(rollEvent('r1', 17))
    await settle()

    const threadPosts = posted.filter((p) => p.channelId === 'thread-1')
    expect(threadPosts).toHaveLength(1)
    expect(text(threadPosts[0].spec)).toContain('**Zed**')
    expect(text(threadPosts[0].spec)).toContain('**17**')
    // Lines close on a member's mention; the thread must not ping them for it.
    expect(threadPosts[0].spec.noPing).toBe(true)
  })

  it("shows each seat's member, PC token and record on the board, with no thumbnail file", async () => {
    const { runner, campaign, characters, posted, edited, observers } = harness()
    characters.create({ discordId: 'd-aino', campaignId: 'camp-1', name: 'Nettle', className: 'Rogue', level: 3 })
    await runner.start(campaign)
    // The board itself goes up bare: no thumbnail, so nothing for an edit to keep attached.
    expect(posted[0].files ?? []).toEqual([])
    expect(posted[0].spec.thumb).toBeUndefined()

    const aino = { identityId: 'p1', name: 'Aino', role: 'player' as const, connected: true, discord: { id: 'd-aino', name: 'Aino' } }
    const state = (snapshot as Extract<GoblinEvent, { type: 'session-state' }>).state
    observers[0].emit({
      ...snapshot,
      state: {
        ...state,
        players: [aino],
        modules: {
          tokens: {
            byScene: {
              'scene-1': {
                t1: {
                  id: 't1', name: 'Nettle', x: 1, y: 1, size: 'medium', disposition: 'friendly', hidden: false,
                  kind: 'pc', ownerId: 'p1', hp: { current: 14, max: 22 }, showHp: 'all',
                },
              },
            },
          },
        },
      },
    })
    const board = text(edited.at(-1)!.spec)
    expect(board).toContain('**Nettle** · Rogue 3')
    expect(board).toContain('Played by <@d-aino>')
    expect(board).toContain('14/22 HP')

    // The member's seat is what `/initiative` asks for; a stranger has none.
    expect(runner.seatOf('camp-1', 'd-aino')).toBe('p1')
    expect(runner.seatOf('camp-1', 'd-nobody')).toBeUndefined()

    observers[0].emit({ type: 'player-left', player: { ...aino, connected: false } })
    expect(runner.health()[0]).toMatchObject({ players: 0, seats: 1 })
  })

  it('never replays the campaign tail the join snapshot carries', async () => {
    const { runner, campaign, posted, observers } = harness()
    await runner.start(campaign)
    observers[0].emit({
      ...snapshot,
      state: {
        ...(snapshot as Extract<GoblinEvent, { type: 'session-state' }>).state,
        modules: { rolls: { log: [{ id: 'old-1', at: 5, playerName: 'Zed', total: 20, visibility: 'public' }] } },
      },
    })
    vi.advanceTimersByTime(EMBED_EDIT_MS * 2)
    await settle()
    expect(posted.filter((p) => p.channelId === 'thread-1')).toHaveLength(0)
  })

  it('batches a busy window into one trailing post', async () => {
    const { runner, campaign, posted, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    observers[0].emit(rollEvent('r1', 17))
    await settle()
    observers[0].emit(rollEvent('r2', 3, 2_000))
    observers[0].emit(rollEvent('r3', 9, 3_000))
    vi.advanceTimersByTime(EMBED_EDIT_MS)
    await settle()

    const threadPosts = posted.filter((p) => p.channelId === 'thread-1')
    expect(threadPosts).toHaveLength(2)
    // The trailing post carries both lines that landed inside the window, in table order.
    expect(text(threadPosts[1].spec)).toContain('**3**')
    expect(text(threadPosts[1].spec)).toContain('**9**')
  })

  it('posts a stepped-away line once the grace has passed, and nothing for a quick return', async () => {
    const { runner, campaign, posted, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    const zed = { identityId: 'p1', name: 'Zed', role: 'player' as const, connected: true }
    const threadText = () => posted.filter((p) => p.channelId === 'thread-1').map((p) => text(p.spec)).join('\n')

    // Two tabs fighting over one seat: a hundred leaves and joins, all inside the grace.
    for (let i = 0; i < 100; i++) {
      observers[0].emit({ type: 'player-left', player: { ...zed, connected: false } })
      observers[0].emit({ type: 'player-joined', player: zed })
    }
    vi.advanceTimersByTime(AWAY_GRACE_MS + EMBED_EDIT_MS)
    await settle()
    expect(threadText()).not.toContain('Zed')

    observers[0].emit({ type: 'player-left', player: { ...zed, connected: false } })
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    await settle()
    expect(threadText()).toContain('*Zed stepped away*')
  })

  it('posts a shared Journal card to the party channel and the thread', async () => {
    const { runner, campaign, posted, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    const journal = [{ id: 'j1', at: 1_000, kicker: 'place' as const, title: 'The Shrine', body: 'Water to the knee.' }]
    observers[0].emit({ type: 'triggers', state: { journal } })
    await settle()

    // The party reads it where they read everything else…
    const party = posted.filter((p) => p.channelId === 'player-chan' && p.spec.eyebrow?.startsWith('Journal'))
    expect(party).toHaveLength(1)
    expect(party[0].spec.eyebrow).toBe('Journal · The Sunken Keep')
    expect(text(party[0].spec)).toContain('📜 **Place — The Shrine**')
    expect(text(party[0].spec)).toContain('> Water to the knee.')
    // …and the thread stays the full record.
    const threadPosts = posted.filter((p) => p.channelId === 'thread-1')
    expect(threadPosts).toHaveLength(1)
    expect(text(threadPosts[0].spec)).toContain('**Place — The Shrine**')

    // The same state again is not a second card.
    observers[0].emit({ type: 'triggers', state: { journal } })
    vi.advanceTimersByTime(EMBED_EDIT_MS * 2)
    await settle()
    expect(posted.filter((p) => p.spec.eyebrow?.startsWith('Journal'))).toHaveLength(1)
  })

  it('drains, says the session ended and archives the thread on end', async () => {
    const { runner, campaign, posted, archived, observers } = harness()
    await runner.start(campaign)
    observers[0].emit(snapshot)
    observers[0].emit(rollEvent('r1', 17))
    await settle()
    await runner.end(campaign)

    const threadPosts = posted.filter((p) => p.channelId === 'thread-1')
    expect(text(threadPosts.at(-1)!.spec)).toContain('Session ended')
    expect(archived).toEqual(['thread-1'])
  })

  it('resumes into the thread it already opened, never a new one', async () => {
    const { runner, sessions, threads, posted, observers } = harness()
    sessions.start('sess-old', 'camp-1', 'QQ7QQ7')
    sessions.setLogThreadId('sess-old', 'thread-old')
    runner.resume()

    observers[0].emit(snapshot)
    observers[0].emit(rollEvent('r1', 17))
    await settle()

    expect(threads).toHaveLength(0)
    expect(posted.filter((p) => p.channelId === 'thread-old')).toHaveLength(1)
  })

  it('runs the session without a thread when the channel cannot hold one', async () => {
    const { runner, campaign, posted, edited, observers } = harness({ createThread: async () => undefined })
    await runner.start(campaign)
    observers[0].emit(snapshot)
    observers[0].emit(rollEvent('r1', 17))
    vi.advanceTimersByTime(EMBED_EDIT_MS * 2)
    await settle()

    // No thread, no post — and the board keeps working as if nothing happened.
    expect(posted.filter((p) => p.channelId.startsWith('thread'))).toHaveLength(0)
    expect(edited.length).toBeGreaterThan(0)
  })

  it('refuses to start without a game-server token', async () => {
    const { runner, campaigns } = harness()
    const untokened = campaigns.upsert({
      goblinCampaignId: 'camp-2',
      name: 'Untokened',
      channelId: 'chan-2',
      dmChannelId: 'dm-2',
      dmDiscordId: 'dm-2',
      roleId: 'role-2',
    })
    await expect(runner.start(untokened)).rejects.toThrow(/campaign setup/)
  })
})

// ── the map picture: /map, the board, the scene card and the end card ─────────────────────

const shot = (label: string, sceneId = 'scene-1'): Awaited<ReturnType<GoblinRest['requestView']>> => ({
  bytes: Buffer.from(label),
  mime: 'image/webp',
  sceneId,
})

/** A table that asks, in turn, for what the answers list; then nothing is available. */
function pictures(...answers: Awaited<ReturnType<GoblinRest['requestView']>>[]) {
  const asked = vi.fn(async () => answers.shift() ?? ('not-available' as const))
  return { asked, requestView: asked as unknown as GoblinRest['requestView'] }
}

const twoScenes: GoblinEvent = {
  type: 'session-state',
  state: {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-1',
    campaignId: 'camp-1',
    activeSceneId: 'scene-1',
    scenes: [
      { id: 'scene-1', name: 'Cragmaw Hideout', mapId: 'map-1' },
      { id: 'scene-2', name: 'The Vault', mapId: 'map-2' },
    ],
    players: [{ identityId: 'p1', name: 'Zed', role: 'player', connected: true }],
  },
}

const inLobby: GoblinEvent = {
  type: 'session-state',
  state: { ...(twoScenes as { state: object }).state, modules: { table: { started: false } } } as never,
}

const sceneCards = (posted: Posted[]): Posted[] => posted.filter((p) => p.spec.eyebrow?.startsWith('Scene ·'))

describe('session runner — the map picture', () => {
  it('answers /map with a fresh picture and the scene name', async () => {
    const { requestView } = pictures(shot('first'))
    const { runner, campaign, observers } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    const found = await runner.mapPicture(campaign)

    expect(found).not.toBe('no-session')
    expect(found).not.toBe('not-available')
    if (typeof found === 'string') return
    expect(found.sceneName).toBe('Cragmaw Hideout')
    expect(found.picture.mime).toBe('image/webp')
  })

  it('says there is no table when none is open, and not available when the DM tab has nothing', async () => {
    const { runner, campaign, observers } = harness()
    expect(await runner.mapPicture(campaign)).toBe('no-session')
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    expect(await runner.mapPicture(campaign)).toBe('not-available')
  })

  it('reuses a picture of the same scene under fifteen seconds old, and asks again after that or on another scene', async () => {
    const { requestView, asked } = pictures(shot('a'), shot('b'), shot('c', 'scene-2'), shot('d', 'scene-2'))
    const { runner, campaign, observers } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(inLobby)
    observers[0].emit({ type: 'table', state: { started: true } })
    await settle()
    expect(asked).toHaveBeenCalledTimes(1) // the one taken as the table started

    await runner.mapPicture(campaign)
    vi.advanceTimersByTime(14_000)
    await runner.mapPicture(campaign)
    expect(asked).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(2_000)
    await runner.mapPicture(campaign)
    expect(asked).toHaveBeenCalledTimes(2)

    // A picture of another scene is never handed out as this one.
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    await settle()
    expect(asked).toHaveBeenCalledTimes(3)
    await runner.mapPicture(campaign)
    expect(asked).toHaveBeenCalledTimes(3)
  })

  it('shares one request between everyone who asks while it is out', async () => {
    const { requestView, asked } = pictures(shot('a'))
    const { runner, campaign, observers } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(inLobby)
    const [one, two] = await Promise.all([runner.mapPicture(campaign), runner.mapPicture(campaign)])
    expect(asked).toHaveBeenCalledTimes(1)
    expect(one).toEqual(two)
  })

  it('puts the picture on the board once the table leaves its lobby, and keeps it through later edits', async () => {
    const { requestView, asked } = pictures(shot('board'))
    const { runner, campaign, observers, edited } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(inLobby)
    await settle()
    expect(asked).not.toHaveBeenCalled() // nothing to draw in a lobby

    observers[0].emit({ type: 'table', state: { started: true } })
    await settle()
    const withPicture = edited.at(-1)!
    expect(withPicture.files?.map((f) => f.data.toString())).toEqual(['board'])
    expect(withPicture.spec.media).toEqual([
      { url: `attachment://${withPicture.files![0].name}`, alt: 'The map as the players see it' },
    ])

    // An ordinary refresh keeps pointing at the same picture and sends no file.
    observers[0].emit({ type: 'player-joined', player: { identityId: 'p2', name: 'Mira', role: 'player', connected: true } })
    vi.advanceTimersByTime(EMBED_EDIT_MS)
    const later = edited.at(-1)!
    expect(later).not.toBe(withPicture)
    expect(later.files).toBeUndefined()
    expect(later.spec.media).toEqual(withPicture.spec.media)
  })

  it('shows no picture on the board when the table has none to give', async () => {
    const { runner, campaign, observers, edited } = harness()
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await settle()
    vi.advanceTimersByTime(EMBED_EDIT_MS)
    expect(edited.every((e) => e.spec.media === undefined && e.files === undefined)).toBe(true)
  })

  it('posts a scene card with the new picture when the party moves, and refreshes the board', async () => {
    const { requestView } = pictures(shot('start'), shot('vault', 'scene-2'))
    const { runner, campaign, observers, posted, edited } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await settle()
    posted.length = 0
    vi.advanceTimersByTime(1_000)
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    await settle()

    const cards = sceneCards(posted)
    expect(cards).toHaveLength(1)
    expect(cards[0].channelId).toBe('player-chan')
    expect(cards[0].spec.blocks).toEqual(['The party moves to The Vault.'])
    expect(cards[0].files?.map((f) => f.data.toString())).toEqual(['vault'])
    expect(cards[0].spec.media?.[0]).toMatchObject({ url: `attachment://${cards[0].files![0].name}` })
    expect(edited.at(-1)!.files?.map((f) => f.data.toString())).toEqual(['vault'])
  })

  it('posts the scene card without a picture when none is available', async () => {
    const { runner, campaign, observers, posted } = harness()
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    await settle()

    const cards = sceneCards(posted)
    expect(cards).toHaveLength(1)
    expect(cards[0].spec.blocks).toEqual(['The party moves to The Vault.'])
    expect(cards[0].spec.media).toBeUndefined()
    expect(cards[0].files).toBeUndefined()
  })

  it('posts no scene card for the first scene, for the same scene again, or while the table is in its lobby', async () => {
    const { runner, campaign, observers, posted } = harness()
    await runner.start(campaign)
    // Before any snapshot the scene is the first one.
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-1' })
    observers[0].emit(inLobby)
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    observers[0].emit({ type: 'table', state: { started: true } })
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    await settle()
    expect(sceneCards(posted)).toHaveLength(0)
  })

  it('ends with the picture the table closed with, asked for once, after the table ended, whoever ended it', async () => {
    for (const from of ['discord', 'table', 'reset'] as const) {
      const { requestView, asked } = pictures(shot('old'))
      const closing = vi.fn(async (_token: string, _sessionId: string) => ({ bytes: Buffer.from('party'), mime: 'image/webp', sceneId: 'scene-1' }))
      const { runner, campaign, observers, posted, endCalls } = harness({ requestView, closingPicture: closing })
      await runner.start(campaign)
      observers[0].emit(twoScenes)
      await settle()
      closing.mockImplementationOnce(async () => {
        expect(endCalls).toHaveLength(from === 'discord' ? 1 : 0)
        return { bytes: Buffer.from('party'), mime: 'image/webp', sceneId: 'scene-1' }
      })
      if (from === 'discord') await runner.end(campaign)
      else {
        observers[0].emit({ type: 'session-ended', ...(from === 'reset' ? { next: { sessionId: 'sess-2', inviteCode: 'ZZ9' } } : {}) })
        await settle()
      }
      const card = replayCards(posted)[0]
      expect(card.files!.some((f) => f.data.toString() === 'party')).toBe(true)
      expect(card.files!.some((f) => f.data.toString() === 'old')).toBe(false)
      expect(card.spec.media).toHaveLength(1)
      expect(closing).toHaveBeenCalledTimes(1)
      expect(closing.mock.calls[0]![1]).toBe('sess-1')
      // The board's own picture was the only one the bot asked the DM's tab for.
      expect(asked).toHaveBeenCalledTimes(1)
    }
  })

  it('falls back to the last picture it kept when the closing one cannot be read', async () => {
    const { requestView } = pictures(shot('kept'))
    const { runner, campaign, observers, posted } = harness({
      requestView,
      closingPicture: async () => {
        throw new Error('gone')
      },
    })
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await settle()
    await runner.end(campaign)

    const card = replayCards(posted)[0]
    expect(card.files!.some((f) => f.data.toString() === 'kept')).toBe(true)
    expect(card.spec.media).toHaveLength(1)
  })

  it('uses the last kept picture when the table is closed from the table itself', async () => {
    const { requestView, asked } = pictures(shot('kept'))
    const { runner, campaign, observers, posted } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await settle()
    observers[0].emit({ type: 'session-ended' })
    await settle()

    expect(asked).toHaveBeenCalledTimes(1)
    expect(replayCards(posted)[0].files!.some((f) => f.data.toString() === 'kept')).toBe(true)
  })

  it('has no picture on the end card when there never was one', async () => {
    const { runner, campaign, observers, posted } = harness()
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await runner.end(campaign)

    const card = replayCards(posted)[0]
    expect(card.spec.media).toBeUndefined()
    expect(card.files?.map((f) => f.name)).toEqual(['thumb-campaign.png'])
  })

  it('drops the picture when the session finalises', async () => {
    const { requestView } = pictures(shot('kept'))
    const { runner, campaign, observers } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await settle()
    expect(await runner.mapPicture(campaign)).not.toBe('no-session')
    await runner.end(campaign)
    expect(await runner.mapPicture(campaign)).toBe('no-session')
  })
})

describe('session runner — pictures racing the table', () => {
  const deferred = <T,>() => {
    let resolve!: (value: T) => void
    const promise = new Promise<T>((r) => (resolve = r))
    return { promise, resolve }
  }
  type View = Awaited<ReturnType<GoblinRest['requestView']>>

  it('asks again for the new scene when the request in flight was for the old one', async () => {
    const first = deferred<View>()
    const asked = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(async () => shot('vault', 'scene-2'))
    const { runner, campaign, observers, posted, edited } = harness({ requestView: asked as never })
    await runner.start(campaign)
    observers[0].emit(twoScenes) // the table is open: a picture of scene-1 is out
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    await settle()
    expect(asked).toHaveBeenCalledTimes(1)

    first.resolve(shot('hideout', 'scene-1'))
    await settle()
    expect(asked).toHaveBeenCalledTimes(2)
    const cards = sceneCards(posted)
    expect(cards).toHaveLength(1)
    expect(cards[0].files?.map((f) => f.data.toString())).toEqual(['vault'])
    expect(edited.flatMap((e) => e.files ?? []).map((f) => f.data.toString())).toEqual(['vault'])
  })

  it('never hands out a picture the table says is of another scene', async () => {
    const { requestView } = pictures(shot('start'), shot('stale', 'scene-1'))
    const { runner, campaign, observers, posted } = harness({ requestView })
    await runner.start(campaign)
    observers[0].emit(twoScenes)
    await settle()
    vi.advanceTimersByTime(1_000)
    observers[0].emit({ type: 'scene-changed', sceneId: 'scene-2' })
    await settle()

    const cards = sceneCards(posted)
    expect(cards).toHaveLength(1)
    expect(cards[0].files).toBeUndefined()
    expect(await runner.mapPicture(campaign)).toBe('not-available')
  })

  it('keeps the picture on a board edit that races the picture edit', async () => {
    const gate = deferred<void>()
    const { requestView } = pictures(shot('board'))
    const { runner, campaign, observers, edited } = harness({
      requestView,
      editGate: (files) => (files ? gate.promise : undefined),
    })
    await runner.start(campaign)
    observers[0].emit(inLobby)
    await settle()
    observers[0].emit({ type: 'table', state: { started: true } })
    await settle()
    const withPicture = edited.find((e) => e.files)!
    observers[0].emit({ type: 'player-joined', player: { identityId: 'p2', name: 'Mira', role: 'player', connected: true } })
    vi.advanceTimersByTime(EMBED_EDIT_MS)
    await settle()
    const refresh = edited.at(-1)!
    expect(refresh).not.toBe(withPicture)
    expect(refresh.spec.media).toEqual(withPicture.spec.media)
    gate.resolve()
  })
})

describe('session runner — handouts shown to the table', () => {
  const handout = { id: 'h1', caption: 'A note', text: 'Meet me at dusk.' }
  const shown = (shownAt: number, audience: 'all' | string[] = 'all', handouts = [handout]): GoblinEvent => ({
    type: 'story',
    state: { handouts, shown: { handoutId: 'h1', audience, shownAt } },
  })
  const cards = (posted: Posted[]): Posted[] => posted.filter((p) => p.spec.eyebrow?.startsWith('Handout ·'))

  it('posts one card per showing to everyone, with caption and text, and nothing for chosen players or edits', async () => {
    const { runner, campaign, observers, posted } = harness()
    await runner.start(campaign)
    // A handout already on show when the bot joined is history.
    observers[0].emit({
      type: 'session-state',
      state: { ...(snapshot as { state: object }).state, modules: { story: { handouts: [handout], shown: { handoutId: 'h1', audience: 'all', shownAt: 1 } } } } as never,
    })
    observers[0].emit(shown(1))
    expect(cards(posted)).toHaveLength(0)

    observers[0].emit(shown(2))
    await settle()
    expect(cards(posted)).toHaveLength(1)
    expect(cards(posted)[0].channelId).toBe('player-chan')
    expect(text(cards(posted)[0].spec)).toContain('A note')
    expect(text(cards(posted)[0].spec)).toContain('Meet me at dusk.')

    // An edit of the handout (same showing) posts nothing; neither does a seat-only showing.
    observers[0].emit(shown(2, 'all', [{ ...handout, text: 'Meet me at dawn.' }]))
    observers[0].emit(shown(3, ['p1']))
    await settle()
    expect(cards(posted)).toHaveLength(1)

    // Shown to everyone again is a new showing.
    observers[0].emit(shown(4))
    await settle()
    expect(cards(posted)).toHaveLength(2)
  })

  it('attaches the handout picture when it has one', async () => {
    const { runner, campaign, observers, posted } = harness({
      getAsset: async () => ({ bytes: Buffer.from('png'), mime: 'image/png' }),
    })
    await runner.start(campaign)
    observers[0].emit(snapshot)
    observers[0].emit(shown(2, 'all', [{ ...handout, assetId: 'a1' } as typeof handout]))
    await settle()
    const [card] = cards(posted)
    expect(card.spec.media).toHaveLength(1)
    expect(card.files?.some((f) => f.name === 'a1.png')).toBe(true)
  })
})
