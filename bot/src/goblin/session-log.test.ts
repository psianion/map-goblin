import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROTOCOL_VERSION, type GoblinEvent } from './observer'
import { AWAY_GRACE_MS, chunkLines, createSessionLog, mapNames, type LogLine } from './session-log'

const noNames = (): undefined => undefined

const snapshot = (modules: Record<string, unknown> = {}): GoblinEvent => ({
  type: 'session-state',
  state: {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 'sess-1',
    campaignId: 'camp-1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Cragmaw Hideout', mapId: 'map-1' }],
    players: [],
    modules,
  },
})

const roll = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  at: 1_000,
  playerName: 'Willow',
  visibility: 'public',
  ...over,
})

describe('createSessionLog', () => {
  it('seeds from the first snapshot without speaking — the campaign tail is history', () => {
    const log = createSessionLog(noNames)
    expect(log.apply(snapshot({ rolls: { log: [roll('r1')] } }))).toEqual([])
    // The same entry on a later frame stays seen.
    expect(log.apply({ type: 'rolls', state: { log: [roll('r1')] } })).toEqual([])
  })

  it('speaks a new entry exactly once across repeated frames', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const first = log.apply({ type: 'rolls', state: { log: [roll('r1', { total: 17 })] } })
    expect(first).toHaveLength(1)
    expect(first[0].text).toContain('**Willow**')
    expect(first[0].text).toContain('**17**')
    // The module state is cumulative — the next update carries r1 again, plus r2.
    const second = log.apply({
      type: 'rolls',
      state: { log: [roll('r1', { total: 17 }), roll('r2', { at: 2_000, total: 3 })] },
    })
    expect(second).toHaveLength(1)
    expect(second[0].text).toContain('**3**')
  })

  it('speaks the unseen tail of a resync snapshot — a brief disconnect eats nothing', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot({ rolls: { log: [roll('r1')] } }))
    const resync = log.apply(snapshot({ rolls: { log: [roll('r1'), roll('r2', { at: 2_000 })] } }))
    expect(resync).toHaveLength(1)
  })

  it('formats a roll with character, title, math and the private mark', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const [line] = log.apply({
      type: 'rolls',
      state: {
        log: [
          roll('r1', {
            characterName: 'Karlach',
            title: 'Stealth',
            total: 14,
            formula: '1d20+3',
            breakdown: '11+3',
            visibility: 'private',
          }),
        ],
      },
    })
    // A seat the roster never named: the character leads and the player's name closes the line.
    expect(line.text).toBe('<t:1:t> 🔒 **Karlach** Stealth, private · **14** `1d20+3 = 11+3` · Willow')
  })

  it('quotes the spell card under the roll, line by line', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const [line] = log.apply({
      type: 'rolls',
      state: { log: [roll('r1', { title: 'Fire Bolt', description: 'Evocation cantrip\nRange: 120 ft' })] },
    })
    // Per-line `>`, not `>>>`: a chunk holds many lines and the card must not swallow them.
    expect(line.text).toContain('\n> Evocation cantrip\n> Range: 120 ft')
  })

  it('reads a roll saved before the sheet link exactly as it always did', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const [line] = log.apply({
      type: 'rolls',
      state: { log: [roll('r1', { characterName: 'Nettle', title: 'Perception', total: 17, formula: '1d20+5', breakdown: '12+5' })] },
    })
    expect(line.text).toBe('<t:1:t> 🎲 **Nettle** Perception · **17** `1d20+5 = 12+5` · Willow')
  })

  it('names a sheet roll from its kind and subject', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const said = (kind: string, subject?: string, title = 'Beyond20 title') =>
      log.apply({
        type: 'rolls',
        state: { log: [roll(`r-${kind}-${subject}`, { characterName: 'Nettle', kind, subject, title, total: 9 })] },
      })[0].text
    expect(said('skill', 'Perception')).toBe('<t:1:t> 🎲 **Nettle** Perception check · **9** · Willow')
    expect(said('ability', 'Strength')).toContain('**Nettle** Strength check')
    expect(said('save', 'Dexterity')).toContain('**Nettle** Dexterity save')
    expect(said('attack', 'Longsword')).toContain('**Nettle** Longsword attack')
    expect(said('spell', 'Fireball')).toContain('**Nettle** casts Fireball')
    expect(said('item', 'Potion of Healing')).toContain('**Nettle** uses Potion of Healing')
    expect(said('trait', 'Second Wind')).toContain('**Nettle** uses Second Wind')
    expect(said('initiative')).toContain('**Nettle** initiative ·')
    expect(said('death-save')).toContain('**Nettle** death save')
    expect(said('hit-dice')).toContain('**Nettle** hit dice')
    // Without a subject the label still reads.
    expect(said('save')).toContain('**Nettle** saving throw')
    // Kinds that carry their own text keep the roll's own title.
    expect(said('chat', undefined, 'Hello')).toContain('**Nettle** Hello')
    expect(said('table', undefined, 'Wild Magic')).toContain('**Nettle** Wild Magic')
  })

  it('writes sheet notes that are whole sentences as they are, and a table that starts or goes back to the lobby', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot({ table: { started: false } }))
    const [cond, link] = log.apply({
      type: 'rolls',
      state: {
        log: [
          roll('c1', { characterName: 'Mikko S', kind: 'sheet-hp', text: 'Mikko S is now Poisoned', visibility: 'private' }),
          roll('c2', { at: 2_000, characterName: 'Dunn', kind: 'sheet-hp', text: "Moss (tester) linked Kneel's sheet to Dunn", visibility: 'private' }),
        ],
      },
    })
    expect(cond.text).toBe('<t:1:t> *Mikko S is now Poisoned*')
    expect(link.text).toBe("<t:2:t> *Moss (tester) linked Kneel's sheet to Dunn*")
    expect(log.apply({ type: 'table', state: { started: true } })[0].text).toContain('**The table has started**')
    expect(log.apply({ type: 'table', state: { started: true } })).toEqual([])
    expect(log.apply({ type: 'table', state: { started: false } })[0].text).toContain('**Back to the lobby**')
  })

  it('reads a Discord roll with its title, total and faces', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const [line] = log.apply({
      type: 'rolls',
      state: { log: [roll('d1', { playerName: 'Mikko | Barbarian', title: 'rolled 1d20+2 in Discord:', total: 6, breakdown: '1d20[4]+2' })] },
    })
    expect(line.text).toBe('<t:1:t> 🎲 **Mikko | Barbarian** rolled 1d20+2 in Discord · **6** `1d20[4]+2`')
  })

  it('keeps the label on a private sheet roll', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const [line] = log.apply({
      type: 'rolls',
      state: { log: [roll('r1', { characterName: 'Nettle', kind: 'skill', subject: 'Stealth', total: 14, visibility: 'private' })] },
    })
    expect(line.text).toBe('<t:1:t> 🔒 **Nettle** Stealth check, private · **14** · Willow')
  })

  it('writes the sheet hit-point note to the DM thread only, in the quiet register', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const lines = log.apply({
      type: 'rolls',
      state: {
        log: [
          roll('r1', { characterName: 'Nettle', kind: 'sheet-hp', text: "Nettle's sheet now reads 14/22, down 8", visibility: 'private' }),
          roll('r2', { at: 2_000, characterName: 'Moss', kind: 'sheet-hp', text: 'sheet now reads 21/21, up 3' }),
        ],
      },
    })
    expect(lines).toEqual([
      { at: 1_000, text: "<t:1:t> *Nettle's sheet now reads 14/22, down 8*", to: 'thread' },
      { at: 2_000, text: "<t:2:t> *Moss's sheet now reads 21/21, up 3*", to: 'thread' },
    ])
  })

  it('renders door and fog lines with the name when it has one, degraded when not', () => {
    const names = new Map([['door-1', 'the Oak Door']])
    const log = createSessionLog((id) => names.get(id))
    log.apply(snapshot())
    const entry = (id: string, action: string, targetId?: string) => ({
      id,
      at: 1_000,
      actor: 'Willow',
      action,
      sceneId: 'scene-1',
      targetId,
    })
    const [named] = log.apply({ type: 'doors', state: { byScene: {}, log: [entry('d1', 'opened', 'door-1')] } })
    expect(named.text).toContain('Willow opened the Oak Door')
    const [unnamed] = log.apply({ type: 'fog', state: { log: [entry('f1', 'revealed-room', 'room-9')] } })
    expect(unnamed.text).toContain('Willow revealed a room')
    // An action this build has no words for is dropped, not half-printed.
    expect(log.apply({ type: 'doors', state: { byScene: {}, log: [entry('d2', 'levitated')] } })).toEqual([])
  })

  it('prints trigger lines as written and presence and scene lines in the quiet register', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const [trigger] = log.apply({
      type: 'triggers',
      state: { byScene: { 'scene-1': { log: [{ id: 't1', at: 1_000, text: 'A dart flies from the wall!' }] } } },
    })
    expect(trigger.text).toContain('*A dart flies from the wall!*')
    const [joined] = log.apply({
      type: 'player-joined',
      player: { identityId: 'p1', name: 'Zed', role: 'player', connected: true },
    })
    expect(joined.text).toContain('*Zed joined the table*')
    const [scene] = log.apply({ type: 'scene-changed', sceneId: 'scene-1' })
    expect(scene.text).toContain('**Scene: Cragmaw Hideout**')
    // A scene the snapshot never named still prints, by id.
    expect(log.apply({ type: 'scene-changed', sceneId: 'scene-9' })[0].text).toContain('scene-9')
  })

  const card = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    at: 1_000,
    kicker: 'place' as const,
    title: 'The Sunken Shrine',
    body: 'Water to the knee.\nSomething moves.',
    sceneId: 'scene-1',
    ...over,
  })

  it('never re-posts the Journal cards the join snapshot carries — they are last session', () => {
    const log = createSessionLog(noNames)
    expect(
      log.apply(snapshot({ triggers: { journal: [card('j1'), card('j2'), card('j3')] } })),
    ).toEqual([])
    // And the same cards riding the next triggers update stay seen.
    expect(log.apply({ type: 'triggers', state: { journal: [card('j1'), card('j2'), card('j3')] } })).toEqual([])
  })

  it('speaks a shared Journal card to the party once, kicker and quoted body', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot({ triggers: { journal: [card('j1')] } }))
    const lines = log.apply({ type: 'triggers', state: { journal: [card('j1'), card('j2')] } })
    expect(lines).toHaveLength(1)
    expect(lines[0].to).toBe('party')
    expect(lines[0].text).toContain('📜 **Place — The Sunken Shrine**')
    // Quoted per line, never `>>>`.
    expect(lines[0].text).toContain('\n> Water to the knee.\n> Something moves.')
    expect(lines[0].text).toContain('<t:1:t>')
    // The very same event again says nothing.
    expect(log.apply({ type: 'triggers', state: { journal: [card('j1'), card('j2')] } })).toEqual([])
  })

  it('labels every kicker and keeps trigger text in the thread', () => {
    const log = createSessionLog(noNames)
    log.apply(snapshot())
    const lines = log.apply({
      type: 'triggers',
      state: {
        byScene: { 'scene-1': { log: [{ id: 't1', at: 900, text: 'A dart flies!' }] } },
        journal: [
          card('j1', { kicker: 'person', title: 'Sildar' }),
          card('j2', { kicker: 'missive', title: 'Ransom' }),
          card('j3', { kicker: 'lore', title: 'The Spellforge' }),
        ],
      },
    })
    expect(lines.map((line) => line.to)).toEqual(['thread', 'party', 'party', 'party'])
    expect(lines.slice(1).map((line) => line.text.split('\n')[0])).toEqual([
      '<t:1:t> 📜 **Person — Sildar**',
      '<t:1:t> 📜 **Missive — Ransom**',
      '<t:1:t> 📜 **Lore — The Spellforge**',
    ])
  })
})

describe('createSessionLog — the line grammar: time, mark, who, what, result, member', () => {
  const T = 1_700_000_000_000
  const at = '<t:1700000000:t>'
  const mikko = {
    identityId: 'id-dm',
    name: 'DM',
    role: 'dm' as const,
    connected: true,
    discord: { id: 'd-mikko', name: 'Mikko' },
  }
  const aino = {
    identityId: 'id-aino',
    name: 'Aino',
    role: 'player' as const,
    connected: true,
    discord: { id: 'd-aino', name: 'Aino' },
  }
  const leena = { ...aino, identityId: 'id-leena', name: 'Leena', discord: { id: 'd-leena', name: 'Leena' } }
  const moss = { identityId: 'id-moss', name: 'Moss', role: 'player' as const, connected: true }
  const pcToken = (id: string, name: string, ownerId: string) => ({
    id,
    name,
    x: 0,
    y: 0,
    size: 'medium',
    disposition: 'friendly',
    hidden: false,
    kind: 'pc' as const,
    ownerId,
  })
  const tokens = {
    byScene: {
      'scene-1': {
        t1: pcToken('t1', 'Nettle', 'id-aino'),
        t2: pcToken('t2', 'Willow', 'id-leena'),
        t3: pcToken('t3', 'Bramble', 'id-moss'),
      },
    },
  }

  /** A log already past its first snapshot, with Mikko, Aino and Moss seated. Lines it writes
   * later (a seat that stayed away past the grace) land in `later`. */
  function seated() {
    vi.useFakeTimers({ now: T })
    const later: LogLine[] = []
    const log = createSessionLog(
      (id) => (id === 'door-1' ? 'Chief Door' : undefined),
      (lines) => later.push(...lines),
    )
    log.apply({
      type: 'session-state',
      state: {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-1',
        campaignId: 'camp-1',
        activeSceneId: 'scene-1',
        scenes: [{ id: 'scene-1', name: 'Goblin Warren', mapId: 'map-1' }],
        players: [mikko, aino, moss],
        modules: { tokens },
      },
    })
    return Object.assign(log, { later })
  }
  afterEach(() => vi.useRealTimers())

  const text = (lines: { text: string }[]): string[] => lines.map((line) => line.text)
  const away = <P extends object>(player: P) => ({ ...player, connected: false })

  it('names who came and went by member, and the character they play', () => {
    const log = seated()
    expect(text(log.apply({ type: 'player-joined', player: leena }))).toEqual([`${at} *<@d-leena> joined as Willow*`])
    // A leave waits out the grace, then reads at the time they went.
    expect(log.apply({ type: 'player-left', player: away(leena) })).toEqual([])
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    expect(text(log.later.splice(0))).toEqual([`${at} *<@d-leena> stepped away from Willow*`])

    const stampAt = (ms: number) => `<t:${(T + ms) / 1000}:t>`
    log.apply({ type: 'player-left', player: away(mikko) })
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    expect(text(log.later.splice(0))).toEqual([`${stampAt(AWAY_GRACE_MS)} *<@d-mikko> stepped away*`])
    expect(text(log.apply({ type: 'player-joined', player: mikko }))).toEqual([
      `${stampAt(2 * AWAY_GRACE_MS)} *<@d-mikko> joined as DM*`,
    ])

    // A guest is named by their seat; a member with no character yet just joins.
    log.apply({ type: 'player-left', player: away(moss) })
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    log.later.splice(0)
    expect(text(log.apply({ type: 'player-joined', player: moss }))[0]).toContain('*Moss joined as Bramble*')
    const newcomer = { ...aino, identityId: 'id-new', name: 'Ravi', discord: { id: 'd-ravi', name: 'Ravi' } }
    expect(text(log.apply({ type: 'player-joined', player: newcomer }))[0]).toContain('*<@d-ravi> joined the table*')
    log.apply({ type: 'player-left', player: away(newcomer) })
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    expect(text(log.later)[0]).toContain('*<@d-ravi> stepped away*')
  })

  it('writes no join for a seat already at the table — a second tab is not an arrival', () => {
    const log = seated()
    for (let i = 0; i < 100; i++) {
      expect(log.apply({ type: 'player-joined', player: aino })).toEqual([])
      expect(log.apply({ type: 'player-joined', player: mikko })).toEqual([])
    }
    vi.advanceTimersByTime(AWAY_GRACE_MS * 2)
    expect(log.later).toEqual([])
  })

  it('writes neither the leave nor the return when the seat is back within the grace', () => {
    const log = seated()
    for (let i = 0; i < 50; i++) {
      expect(log.apply({ type: 'player-left', player: away(aino) })).toEqual([])
      vi.advanceTimersByTime(AWAY_GRACE_MS - 1)
      expect(log.apply({ type: 'player-joined', player: aino })).toEqual([])
    }
    vi.advanceTimersByTime(AWAY_GRACE_MS * 2)
    expect(log.later).toEqual([])

    // Back by a resync snapshot rather than a join counts the same.
    log.apply({ type: 'player-left', player: away(moss) })
    log.apply({
      type: 'session-state',
      state: {
        protocolVersion: PROTOCOL_VERSION,
        sessionId: 'sess-1',
        campaignId: 'camp-1',
        activeSceneId: 'scene-1',
        scenes: [],
        players: [mikko, aino, moss],
        modules: { tokens },
      },
    })
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    expect(log.later).toEqual([])
  })

  it('drops a pending leave when stopped', () => {
    const log = seated()
    log.apply({ type: 'player-left', player: away(aino) })
    log.stop()
    vi.advanceTimersByTime(AWAY_GRACE_MS)
    expect(log.later).toEqual([])
  })

  it("never announces the bot's own seats", () => {
    const log = seated()
    const bot = { identityId: 'bot', name: 'Goblin Bot', role: 'dm' as const, connected: true }
    expect(log.apply({ type: 'player-joined', player: bot })).toEqual([])
    expect(log.apply({ type: 'player-left', player: bot })).toEqual([])
  })

  it('writes the scene as a chapter mark', () => {
    const log = seated()
    expect(text(log.apply({ type: 'scene-changed', sceneId: 'scene-1' }))).toEqual([`${at} **Scene: Goblin Warren**`])
  })

  it('leads a roll with the character and its label, and closes it with the member', () => {
    const log = seated()
    const rolled = log.apply({
      type: 'rolls',
      state: {
        log: [
          { id: 'r1', at: T, identityId: 'id-aino', playerName: 'Aino', title: 'Stealth', total: 17, formula: '1d20+5', breakdown: '12 + 5', visibility: 'public' },
          // The PC's name comes off the token when the roll carries none.
          { id: 'r2', at: T, identityId: 'id-aino', playerName: 'Aino', total: 9, formula: '1d20', visibility: 'public' },
          // A private roll swaps the die for the lock, in the same spot.
          { id: 'r3', at: T, identityId: 'id-dm', playerName: 'DM', title: 'Perception', total: 4, formula: '1d20+2', breakdown: '2 + 2', visibility: 'private' },
          // A guest's line closes on their seat's name.
          { id: 'r4', at: T, identityId: 'id-moss', playerName: 'Moss', characterName: 'Bramble', title: 'Athletics', total: 11, formula: '1d20+1', visibility: 'public' },
        ],
      },
    })
    expect(text(rolled)).toEqual([
      `${at} 🎲 **Nettle** Stealth · **17** \`1d20+5 = 12 + 5\` · <@d-aino>`,
      `${at} 🎲 **Nettle** · **9** \`1d20\` · <@d-aino>`,
      `${at} 🔒 **DM** Perception, private · **4** \`1d20+2 = 2 + 2\` · <@d-mikko>`,
      `${at} 🎲 **Bramble** Athletics · **11** \`1d20+1\` · Moss`,
    ])
  })

  it('quotes a line of text with no dice, and carries no die', () => {
    const log = seated()
    const [said] = log.apply({
      type: 'rolls',
      state: {
        log: [
          {
            id: 'r1',
            at: T,
            identityId: 'id-dm',
            playerName: 'DM',
            text: 'Torchlight dies ten feet in. Somewhere ahead, something is chewing.',
            visibility: 'public',
          },
        ],
      },
    })
    expect(said.text).toBe(`${at} **DM** · <@d-mikko>\n> Torchlight dies ten feet in. Somewhere ahead, something is chewing.`)
  })

  it('closes a door line with the member who opened it', () => {
    const log = seated()
    const [opened] = log.apply({
      type: 'doors',
      state: { byScene: {}, log: [{ id: 'l1', at: T, actor: 'DM', action: 'opened', sceneId: 'scene-1', targetId: 'door-1' }] },
    })
    expect(opened.text).toBe(`${at} *DM opened Chief Door* · <@d-mikko>`)
  })

  it('writes the fight start and each new round from the initiative state, and nothing twice', () => {
    const log = seated()
    const entries = [
      { key: 'e1', name: 'Nettle', kind: 'pc' as const, identityId: 'id-aino', initiative: 19 },
      { key: 'e2', name: 'Fenwick', kind: 'pc' as const, initiative: 17 },
      { key: 'e3', name: 'Goblins', kind: 'npc' as const, initiative: 12 },
    ]
    const serverLine = (id: string, words: string) => ({ id, at: T, text: words })
    // Gathering says only what the server wrote.
    expect(
      text(
        log.apply({
          type: 'initiative',
          state: { status: 'gathering', round: 0, turn: 0, entries, log: [serverLine('i1', 'An encounter begins — roll initiative.')] },
        }),
      ),
    ).toEqual([`${at} *An encounter begins — roll initiative.*`])
    // The order locks: the bot's own line, and not the server's sentence for the same moment.
    expect(
      text(
        log.apply({
          type: 'initiative',
          state: {
            status: 'running',
            round: 1,
            turn: 0,
            entries,
            log: [serverLine('i2', 'Initiative order: Nettle, Fenwick and Goblins. Round 1 — Nettle\'s turn.')],
          },
        }),
      ),
    ).toEqual([`${at} **Fight started.** Nettle 19 · Fenwick 17 · Goblins 12`])
    // A turn inside the round is the server's quiet line.
    expect(
      text(
        log.apply({
          type: 'initiative',
          state: { status: 'running', round: 1, turn: 1, entries, log: [serverLine('i3', "Fenwick's turn.")] },
        }),
      ),
    ).toEqual([`${at} *Fenwick's turn.*`])
    // A new round is a chapter mark, with whose turn it is.
    expect(
      text(
        log.apply({
          type: 'initiative',
          state: { status: 'running', round: 2, turn: 1, entries, log: [serverLine('i4', "Round 2 — Fenwick's turn.")] },
        }),
      ),
    ).toEqual([`${at} **Round 2** · Fenwick's turn`])
    // The same state again says nothing.
    expect(log.apply({ type: 'initiative', state: { status: 'running', round: 2, turn: 1, entries } })).toEqual([])
  })

  it('leaves out a combatant no player is sent, until one is', () => {
    const log = seated()
    const lurker = { key: 'e2', name: 'Lurker', kind: 'npc' as const, initiative: 15, unseen: true as const }
    const nettle = { key: 'e1', name: 'Nettle', kind: 'pc' as const, identityId: 'id-aino', initiative: 19 }
    const say = (state: object) => text(log.apply({ type: 'initiative', state }))
    expect(
      say({ status: 'gathering', round: 0, turn: 0, entries: [nettle, lurker], log: [{ id: 'i1', at: T, text: 'Lurker rolls initiative: 15', unseen: true }] }),
    ).toEqual([])
    expect(say({ status: 'running', round: 1, turn: 0, entries: [nettle, lurker] })).toEqual([`${at} **Fight started.** Nettle 19`])
    // Its turn opens a round with no name.
    expect(say({ status: 'running', round: 2, turn: 1, entries: [nettle, lurker] })).toEqual([`${at} **Round 2**`])
    // A player is sent it: it joins, once.
    const shown = { ...lurker, unseen: undefined }
    expect(say({ status: 'running', round: 2, turn: 1, entries: [nettle, shown] })).toEqual([`${at} *Lurker joins the fight.*`])
    expect(say({ status: 'running', round: 2, turn: 1, entries: [nettle, lurker] })).toEqual([])
    expect(say({ status: 'running', round: 2, turn: 1, entries: [nettle, shown] })).toEqual([])
  })

  it('monsters shown as the fight begins are in its order, not joining it', () => {
    const log = seated()
    const nettle = { key: 'e1', name: 'Nettle', kind: 'pc' as const, identityId: 'id-aino', initiative: 19 }
    const goblin = { key: 'e2', name: 'Goblin 1', kind: 'npc' as const, initiative: 12 }
    const say = (state: object) => text(log.apply({ type: 'initiative', state }))
    expect(say({ status: 'gathering', round: 0, turn: 0, entries: [nettle, { ...goblin, unseen: true as const }] })).toEqual([])
    // As the server sends them: shown first, then the running order.
    expect(say({ status: 'gathering', round: 0, turn: 0, entries: [nettle, goblin] })).toEqual([])
    expect(say({ status: 'running', round: 1, turn: 0, entries: [nettle, goblin] })).toEqual([`${at} **Fight started.** Nettle 19 · Goblin 1 12`])
    expect(say({ status: 'running', round: 1, turn: 1, entries: [nettle, goblin] })).toEqual([])
  })

  it('does not announce a fight that was already running when the bot sat down', () => {
    vi.useFakeTimers({ now: T })
    const log = createSessionLog(noNames)
    const running = { status: 'running' as const, round: 3, turn: 0, entries: [{ key: 'e1', name: 'Nettle', initiative: 19 }] }
    expect(log.apply(snapshot({ initiative: running }))).toEqual([])
    expect(log.apply({ type: 'initiative', state: running })).toEqual([])
  })
})

describe('mapNames', () => {
  it('indexes room labels and door names off dungeon layers', () => {
    const doc = {
      layers: [
        {
          type: 'dungeon',
          rooms: [
            { id: 'room-1', name: 'Chapel of the Pale Flame', number: 1, anchor: [5, 5] },
            { id: 'room-2', name: 'Room 2', anchor: [15, 5] },
          ],
          children: [
            { childType: 'door', id: 'door-1', name: 'the Oak Door' },
            { childType: 'shape', id: 'shape-1', name: 'nope' },
          ],
        },
        { type: 'assets', rooms: [{ id: 'x', name: 'never' }] },
      ],
    }
    const names = mapNames(doc)
    expect(names.get('room-1')).toBe('1 · Chapel of the Pale Flame')
    expect(names.get('room-2')).toBe('Room 2')
    expect(names.get('door-1')).toBe('the Oak Door')
    expect(names.has('shape-1')).toBe(false)
    expect(names.has('x')).toBe(false)
  })

  it('shrugs at garbage', () => {
    expect(mapNames(null).size).toBe(0)
    expect(mapNames({ layers: [{ type: 'dungeon', rooms: [{ id: 1, name: '' }] }] }).size).toBe(0)
  })
})

describe('chunkLines', () => {
  it('keeps everything in one chunk when it fits', () => {
    expect(chunkLines(['a', 'b'])).toEqual(['a\nb'])
  })

  it('breaks between lines, never inside one', () => {
    const chunks = chunkLines(['aaaa', 'bbbb', 'cccc'], 9)
    expect(chunks).toEqual(['aaaa\nbbbb', 'cccc'])
  })

  it('returns nothing for nothing', () => {
    expect(chunkLines([])).toEqual([])
  })
})
