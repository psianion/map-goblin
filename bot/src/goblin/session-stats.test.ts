import { describe, expect, it } from 'vitest'
import { createSessionStats, type SessionStats } from './session-stats'
import { PROTOCOL_VERSION, type DoorsState, type GoblinEvent, type SessionState, type WireToken } from './observer'

const SCENES = [
  { id: 'scene-1', name: 'Cragmaw Hideout', mapId: 'map-1' },
  { id: 'scene-2', name: 'The Vault', mapId: 'map-2' },
]

const state = (over: Partial<SessionState> = {}): SessionState => ({
  protocolVersion: PROTOCOL_VERSION,
  sessionId: 'sess-1',
  campaignId: 'camp-1',
  activeSceneId: 'scene-1',
  scenes: SCENES,
  players: [],
  ...over,
})

const player = (name: string, connected = true) =>
  ({ identityId: `id-${name}`, name, role: 'player' as const, connected })

const doors = (byScene: DoorsState['byScene']): GoblinEvent => ({ type: 'doors', state: { byScene } })
const door = (open: boolean) => ({ open, locked: false, revealed: true })

function feed(events: GoblinEvent[], startedAt = 0) {
  const stats = createSessionStats(startedAt)
  events.forEach((event) => stats.apply(event))
  return stats
}

/** Who is at the table right now, by seat name. */
const here = (stats: SessionStats): string[] => stats.live().players.filter((p) => p.connected).map((p) => p.name)

describe('session stats', () => {
  it('names the scenes the table visited, in order, once each', () => {
    const stats = feed([
      { type: 'session-state', state: state() },
      { type: 'scene-changed', sceneId: 'scene-2' },
      { type: 'scene-changed', sceneId: 'scene-1' },
    ])
    expect(stats.recap(0).scenes).toEqual(['Cragmaw Hideout', 'The Vault'])
    expect(stats.live().sceneName).toBe('Cragmaw Hideout')
  })

  it('tracks who is here now and everyone who was, with the peak', () => {
    const stats = feed([
      { type: 'session-state', state: state({ players: [player('Zed')] }) },
      { type: 'player-joined', player: player('Mira') },
      { type: 'player-joined', player: player('Bolt') },
      { type: 'player-left', player: player('Mira', false) },
    ])
    expect(here(stats)).toEqual(['Zed', 'Bolt'])
    // Mira stepped away: still a seat on the board, no longer at the table.
    expect(stats.live().players.map((p) => p.name)).toEqual(['Zed', 'Mira', 'Bolt'])
    const recap = stats.recap(0)
    expect(recap.players).toEqual(['Zed', 'Mira', 'Bolt'])
    expect(recap.peakPlayers).toBe(3)
  })

  it('keeps the DM out of the player list and off to the side', () => {
    const dm = { identityId: 'dm', name: 'The DM', role: 'dm' as const, connected: true }
    const stats = feed([{ type: 'session-state', state: state({ players: [dm, player('Zed')] }) }])
    expect(here(stats)).toEqual(['Zed'])
    expect(stats.live().dmConnected).toBe(true)
    stats.apply({ type: 'dm-disconnected' })
    expect(stats.live().dmConnected).toBe(false)
    stats.apply({ type: 'dm-reconnected' })
    expect(stats.live().dmConnected).toBe(true)
  })

  it('leaves its own two seats off the roster entirely', () => {
    // Both of the bot's own seats are named this by the server.
    const botDm = { identityId: 'bot-dm', name: 'Goblin Bot', role: 'dm' as const, connected: true }
    const botPlayer = { identityId: 'bot-p', name: 'Goblin Bot', role: 'player' as const, connected: true }
    const stats = feed([
      { type: 'session-state', state: state({ players: [botDm, botPlayer, player('Zed')] }) },
      { type: 'player-joined', player: botPlayer },
      { type: 'player-left', player: botDm },
    ])
    expect(stats.live().players.map((p) => p.name)).toEqual(['Zed'])
    expect(stats.recap(0).players).toEqual(['Zed'])
    expect(stats.recap(0).peakPlayers).toBe(1)
    // And the bot's own DM seat does not get to report the DM as present, nor its departure
    // as the DM leaving — the human DM never connected here.
    expect(stats.live().dmConnected).toBe(false)
  })

  it('ignores a second bot seat coming and going while the human DM is at the table', () => {
    // Any further seat the server mints for the bot is named after the same stem. Its
    // arrival and departure are not the DM's.
    const second = { identityId: 'bot-2', name: 'Goblin Bot', role: 'dm' as const, connected: true }
    const stats = feed([
      {
        type: 'session-state',
        state: state({
          players: [{ identityId: 'dm', name: 'The DM', role: 'dm' as const, connected: true }, second, player('Zed')],
        }),
      },
      { type: 'player-joined', player: second },
      { type: 'player-left', player: second },
    ])
    expect(here(stats)).toEqual(['Zed'])
    expect(stats.live().dmConnected).toBe(true)
  })

  it('resumes from a seed: cumulative counters continue, the live view does not', () => {
    const stats = createSessionStats(0, {
      scenes: ['The Vault'],
      doorsOpened: 4,
      players: ['Zed', 'Mira'],
      peakPlayers: 2,
    })
    stats.apply({ type: 'session-state', state: state({ players: [player('Zed')] }) })
    stats.apply(doors({ 'scene-1': { d1: door(false) } }))
    stats.apply(doors({ 'scene-1': { d1: door(true) } }))

    const recap = stats.recap(0)
    expect(recap.doorsOpened).toBe(5)
    expect(recap.scenes).toEqual(['The Vault', 'Cragmaw Hideout'])
    expect(recap.players).toEqual(['Zed', 'Mira'])
    // Seeded peak survives a smaller present set; who is here now is the snapshot's word.
    expect(recap.peakPlayers).toBe(2)
    expect(here(stats)).toEqual(['Zed'])
  })

  it('starts at zero with no seed', () => {
    expect(feed([]).recap(0)).toMatchObject({ scenes: [], doorsOpened: 0, players: [], peakPlayers: 0 })
  })

  it('counts a door only on a closed → open transition it actually watched', () => {
    const stats = feed([
      { type: 'session-state', state: state() },
      // First state is a baseline: `d2` is already open and was not opened on our watch.
      doors({ 'scene-1': { d1: door(false), d2: door(true) } }),
      doors({ 'scene-1': { d1: door(true), d2: door(true) } }),
      // Closing and re-opening the same door is two visits through the same doorway.
      doors({ 'scene-1': { d1: door(false), d2: door(true) } }),
      doors({ 'scene-1': { d1: door(true), d2: door(true) } }),
    ])
    expect(stats.recap(0).doorsOpened).toBe(2)
  })

  it('counts doors per scene, not per door id', () => {
    const stats = feed([
      { type: 'session-state', state: state() },
      doors({ 'scene-1': { d1: door(false) }, 'scene-2': { d1: door(false) } }),
      doors({ 'scene-1': { d1: door(true) }, 'scene-2': { d1: door(true) } }),
    ])
    expect(stats.recap(0).doorsOpened).toBe(2)
  })

  it('re-baselines doors across a reconnect rather than counting the gap', () => {
    const stats = feed([
      { type: 'session-state', state: state() },
      doors({ 'scene-1': { d1: door(false), d2: door(false) } }),
      doors({ 'scene-1': { d1: door(true), d2: door(false) } }),
      // The socket dropped. What happened while it was gone is unknowable, so the snapshot
      // resets the baseline and the doors that opened meanwhile are not counted.
      { type: 'session-state', state: state() },
      doors({ 'scene-1': { d1: door(true), d2: door(true) } }),
    ])
    expect(stats.recap(0).doorsOpened).toBe(1)
  })

  it('lets a reconnect snapshot replace the live view without erasing the recap', () => {
    const stats = feed([
      { type: 'session-state', state: state({ players: [player('Zed'), player('Mira')] }) },
      { type: 'scene-changed', sceneId: 'scene-2' },
      // Comes back with a different roster on a different scene — the live view is the
      // snapshot's, the recap is still the whole evening's.
      { type: 'session-state', state: state({ activeSceneId: 'scene-1', players: [player('Bolt')] }) },
    ])
    expect(stats.live().players.map((p) => p.name)).toEqual(['Bolt'])
    expect(stats.live().sceneName).toBe('Cragmaw Hideout')
    const recap = stats.recap(0)
    expect(recap.players).toEqual(['Zed', 'Mira', 'Bolt'])
    expect(recap.scenes).toEqual(['Cragmaw Hideout', 'The Vault'])
    expect(recap.peakPlayers).toBe(2)
  })

  it('takes the doors baseline from a snapshot that carries one', () => {
    const stats = feed([
      {
        type: 'session-state',
        state: state({ modules: { doors: { byScene: { 'scene-1': { d1: door(false) } } } } }),
      },
      doors({ 'scene-1': { d1: door(true) } }),
    ])
    // No blind first update: the snapshot said the door was shut, so opening it counts.
    expect(stats.recap(0).doorsOpened).toBe(1)
  })

  it('measures the table from start to end and never goes negative', () => {
    const stats = feed([], 1_000)
    expect(stats.recap(1_000 + 90 * 60_000).durationMs).toBe(90 * 60_000)
    expect(stats.recap(0).durationMs).toBe(0)
  })
})

describe('session stats — who is who at the table', () => {
  const aino = {
    identityId: 'id-aino',
    name: 'Aino',
    role: 'player' as const,
    connected: true,
    discord: { id: 'discord-aino', name: 'Aino', avatar: 'https://cdn.discordapp.com/avatars/1/a.png' },
  }
  const pc = (over: Partial<WireToken> = {}): WireToken => ({
    id: 'tok-nettle',
    name: 'Nettle',
    x: 1,
    y: 1,
    size: 'medium',
    disposition: 'friendly',
    hidden: false,
    kind: 'pc',
    ownerId: 'id-aino',
    hp: { current: 14, max: 22 },
    showHp: 'all',
    conditions: ['poisoned'],
    ...over,
  })
  const tokens = (scene: Record<string, WireToken>): GoblinEvent => ({ type: 'tokens', state: { byScene: { 'scene-1': scene } } })

  it('reads a seat as its Discord member and the PC token it owns on the active scene', () => {
    const stats = feed([
      { type: 'session-state', state: state({ players: [aino] }) },
      tokens({
        'tok-nettle': pc({ sheet: { name: 'Nettle', avatar: 'https://www.dndbeyond.com/avatars/nettle.png' } }),
        // Someone else's, and a monster the DM placed: neither is Aino's character.
        'tok-other': pc({ id: 'tok-other', name: 'Moss', ownerId: 'id-jonas' }),
        'tok-gob': pc({ id: 'tok-gob', name: 'Goblin', kind: 'monster', ownerId: null }),
      }),
    ])
    expect(stats.live().players).toEqual([
      {
        identityId: 'id-aino',
        name: 'Aino',
        connected: true,
        discord: aino.discord,
        character: {
          name: 'Nettle',
          hp: { current: 14, max: 22 },
          conditions: ['poisoned'],
          avatar: 'https://www.dndbeyond.com/avatars/nettle.png',
        },
      },
    ])
  })

  it('names a seat by the character it picked before that character is on the map, and the placed token once it is', () => {
    const picked = { name: 'Gendry', kind: 'pc' as const, ownerIdentityId: 'id-aino', conditions: [] }
    const library = { 'def-gendry': picked, 'def-free': { name: 'Nobody', kind: 'pc' as const } }
    const stats = feed([
      { type: 'session-state', state: state({ players: [aino] }) },
      { type: 'tokens', state: { library, byScene: {} } },
    ])
    expect(stats.live().players[0].character).toEqual({ name: 'Gendry', conditions: [] })

    stats.apply({ type: 'tokens', state: { library, byScene: { 'scene-1': { t: pc() } } } })
    expect(stats.live().players[0].character).toMatchObject({ name: 'Nettle', hp: { current: 14, max: 22 } })

    // Let go of, it is nobody's again.
    stats.apply({ type: 'tokens', state: { library: { 'def-gendry': { ...picked, ownerIdentityId: undefined } }, byScene: { 'scene-1': {} } } })
    expect(stats.live().players[0].character).toBeUndefined()
  })

  it('keeps hit points off the seat unless the token shows them to everyone', () => {
    for (const showHp of ['dm', 'owner', undefined] as const) {
      const stats = feed([{ type: 'session-state', state: state({ players: [aino] }) }, tokens({ t: pc({ showHp }) })])
      expect(stats.live().players[0].character).toEqual({ name: 'Nettle', conditions: ['poisoned'] })
    }
  })

  it('carries the linked sheet\'s classes and level, and nothing for a character with no sheet', () => {
    const read = (token: WireToken) =>
      feed([{ type: 'session-state', state: state({ players: [aino] }) }, tokens({ t: token })]).live().players[0].character
    expect(
      read(pc({ sheet: { name: 'Nettle', classes: [{ name: 'Rogue', level: 3 }, { name: 'Wizard', level: 2 }], level: 5 } })),
    ).toMatchObject({ classes: 'Rogue 3 / Wizard 2', level: 5 })
    expect(read(pc({ sheet: { name: 'Nettle', level: 4 } }))).toEqual({
      name: 'Nettle',
      hp: { current: 14, max: 22 },
      conditions: ['poisoned'],
      level: 4,
    })
    // Bad entries are dropped on their own; a sheet with none left reads as no classes.
    const odd = [{ name: '', level: 2 }, { name: 'Bard', level: Number.NaN }, null] as unknown as { name: string; level: number }[]
    expect(read(pc({ sheet: { name: 'Nettle', classes: odd } }))).toEqual({
      name: 'Nettle',
      hp: { current: 14, max: 22 },
      conditions: ['poisoned'],
    })
    expect(read(pc())).toEqual({ name: 'Nettle', hp: { current: 14, max: 22 }, conditions: ['poisoned'] })
  })

  it('remembers when a seat stepped away, and forgets it when they come back', () => {
    let now = 5_000
    const stats = createSessionStats(0, undefined, () => now)
    stats.apply({ type: 'session-state', state: state({ players: [aino] }) })
    now = 9_000
    stats.apply({ type: 'player-left', player: { ...aino, connected: false } })
    expect(stats.live().players[0]).toMatchObject({ connected: false, awaySince: 9_000 })
    stats.apply({ type: 'player-joined', player: aino })
    expect(stats.live().players[0].connected).toBe(true)
    expect(stats.live().players[0].awaySince).toBeUndefined()
  })

  it('a guest seat has no member and no character until it owns a token', () => {
    const stats = feed([{ type: 'session-state', state: state({ players: [player('Moss')] }) }])
    expect(stats.live().players).toEqual([{ identityId: 'id-Moss', name: 'Moss', connected: true }])
  })

  it('carries the running fight: round, turn and order, dated from when it was first seen', () => {
    let now = 1_000
    const stats = createSessionStats(0, undefined, () => now)
    const entries = [
      { key: 'e1', name: 'Nettle', kind: 'pc' as const, identityId: 'id-aino', initiative: 19 },
      { key: 'e2', name: 'Goblins', kind: 'npc' as const, initiative: 12 },
    ]
    stats.apply({ type: 'initiative', state: { status: 'gathering', round: 0, turn: 0, entries } })
    expect(stats.live().fight).toBeNull()

    now = 2_000
    stats.apply({ type: 'initiative', state: { status: 'running', round: 1, turn: 0, entries } })
    now = 3_000
    stats.apply({ type: 'initiative', state: { status: 'running', round: 2, turn: 1, entries } })
    expect(stats.live().fight).toEqual({ round: 2, turn: 1, startedAt: 2_000, entries })

    stats.apply({ type: 'initiative', state: { status: 'idle', round: 0, turn: 0, entries: [] } })
    expect(stats.live().fight).toBeNull()
  })

  it('picks the fight up from a snapshot', () => {
    const entries = [{ key: 'e1', name: 'Nettle', kind: 'pc' as const, initiative: 19 }]
    const stats = feed([
      { type: 'session-state', state: state({ modules: { initiative: { status: 'running', round: 3, turn: 0, entries } } }) },
    ])
    expect(stats.live().fight).toMatchObject({ round: 3, turn: 0, entries })
  })

  it('leaves a combatant no player is sent off the board, and names nobody on its turn', () => {
    const stats = createSessionStats(0, undefined, () => 1_000)
    const nettle = { key: 'e1', name: 'Nettle', kind: 'pc' as const, initiative: 19 }
    const lurker = { key: 'e2', name: 'Lurker', kind: 'npc' as const, initiative: 15, unseen: true as const }
    const fenwick = { key: 'e3', name: 'Fenwick', kind: 'pc' as const, initiative: 12 }
    stats.apply({ type: 'initiative', state: { status: 'running', round: 1, turn: 1, entries: [nettle, lurker, fenwick] } })
    // Nobody current; the listed one before it, so "next" reads on to Fenwick.
    expect(stats.live().fight).toMatchObject({ turn: 0, hiddenTurn: true, entries: [nettle, fenwick] })
    stats.apply({ type: 'initiative', state: { status: 'running', round: 1, turn: 2, entries: [nettle, lurker, fenwick] } })
    expect(stats.live().fight).toEqual({ round: 1, turn: 1, startedAt: 1_000, entries: [nettle, fenwick] })
  })
})
