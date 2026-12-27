// The moments of a record: each kind on a small night of its own, against a map of two rooms and
// two floors.
import { describe, expect, it } from 'vitest'
import { beatsOf, nightStats, type Beat, type BeatGeo, type BeatRow } from './beats'
import type { JournalChange } from './record'

const S = 'scene'
const HALL = { name: 'Main Hall', bounds: { x: 10, y: 0, w: 10, h: 10 }, levelId: 'ground' }

/** Rooms by id; the fake fog simply lists the rooms it holds. */
const geoWith = (rooms: Record<string, { name: string; number?: number }> = {}): BeatGeo => ({
  roomsHeld: (_map, fog) => Object.keys(fog.cleared ?? {}),
  room: (_map, id) => (id === 'hall' ? HALL : rooms[id] ? { ...HALL, ...rooms[id] } : null),
  roomAt: (_map, _level, x) => (x >= 10 ? 'hall' : null),
  door: (_map, id) =>
    id === 'vault'
      ? { name: 'Vault door', x: 4, y: 5, secret: false, startsOpen: false }
      : { name: 'Double 3', x: 10, y: 5, secret: id === 'secret', startsOpen: id === 'ajar' },
  level: (_map, id) => ({ id: id ?? 'ground', name: id === 'upper' ? 'Second Floor' : 'First Floor', order: id === 'upper' ? 2 : 1 }),
})

const token = (id: string, name: string, ownerId: string | null, more: Record<string, unknown> = {}) => ({
  id, name, ownerId, x: 1, y: 1, hidden: false, kind: ownerId ? 'pc' : 'monster', hp: { current: 10, max: 10 }, ...more,
})
const START = {
  tokens: {
    byScene: { [S]: { nettle: token('nettle', 'Nettle', 'aino'), orla: token('orla', 'Orla', 'cato'), broom: token('broom', 'Haunted Broom', null) } },
  },
  fog: { byScene: { [S]: { on: true, cleared: { start: 1 } } } },
  doors: { byScene: {} },
  rolls: { log: [{ id: 'old', total: 3, identityId: 'aino', visibility: 'public' }] },
  triggers: { byScene: { [S]: { log: [] } }, journal: [] },
  story: { handouts: [{ id: 'h1', caption: 'The letter at the gate' }], shown: null, titleCard: null, journal: [] },
  initiative: { status: 'idle', sceneId: null, round: 0, turn: 0, entries: [], log: [] },
  table: { started: true, paused: false },
}

/** A night a second at a time, unless a row says when. */
function night(modules: Record<string, unknown> = START) {
  const rows: BeatRow[] = []
  let at = 0
  const row = (kind: string, body: unknown, seat: string | null = null, wait = 5000) => {
    at += rows.length === 0 ? 0 : wait
    rows.push({ seq: rows.length, at, kind, seat, sceneId: S, body })
    return n
  }
  const n = {
    rows,
    row,
    write: (name: string, changes: Record<string, JournalChange[]>, seat: string | null = 'aino', wait?: number) => {
      const [module, action] = name.split('.')
      return row('write', { module, action, role: seat === 'dm' ? 'dm' : 'player', changes }, seat, wait)
    },
    move: (id: string, x: number, y: number, wait = 100, action = 'move') =>
      n.write(`tokens.${action}`, { tokens: [{ path: ['byScene', S, id, 'x'], after: x }, { path: ['byScene', S, id, 'y'], after: y }] }, 'aino', wait),
    set: (id: string, path: string[], after: unknown, action = 'update') =>
      n.write(`tokens.${action}`, { tokens: [{ path: ['byScene', S, id, ...path], after }] }, 'dm'),
    door: (id: string, state: Record<string, boolean>, fog?: string[], seat = 'aino') =>
      n.write(
        'doors.toggle',
        {
          doors: [{ path: ['byScene', S, id], after: { open: false, locked: false, revealed: true, ...state } }],
          ...(fog ? { fog: [{ path: ['byScene', S, 'cleared'], after: Object.fromEntries(fog.map((r) => [r, 1])) }] } : {}),
        },
        seat,
      ),
    roll: (line: Record<string, unknown>, wait?: number) =>
      n.write('rolls.roll', { rolls: [{ path: ['log'], drop: 0, add: [{ id: `r${rows.length}`, identityId: 'aino', playerName: 'Aino', visibility: 'public', mode: 'public', ...line }] }] }, String(line.identityId ?? 'aino'), wait),
    fight: (state: Record<string, unknown>, action = 'next') =>
      n.write(`initiative.${action}`, { initiative: Object.entries(state).map(([key, after]) => ({ path: [key], after })) }, 'dm'),
    beats: (geo = geoWith()): Beat[] => beatsOf(rows, geo).slice(1),
  }
  return row('open', {
    campaignId: 'c',
    modules,
    scenes: [{ id: S, name: 'The house', mapId: 'map' }, { id: 'S2', name: 'The cellar', mapId: 'map-2' }],
    activeSceneId: S,
    players: [
      { identityId: 'aino', name: 'Aino', role: 'player', connected: true },
      { identityId: 'cato', name: 'Cato', role: 'player', connected: true },
      { identityId: 'dm', name: 'Dana', role: 'dm', connected: true },
      { identityId: 'spare', name: 'Sam', role: 'player', connected: true },
    ],
  })
}
const said = (beats: readonly Beat[]) => beats.map((b) => b.text)

describe('walks', () => {
  it('makes one walk of twenty samples, with its route simplified', () => {
    const n = night()
    for (let i = 1; i <= 10; i++) n.move('nettle', 1 + i * 0.5, 1)
    for (let i = 1; i <= 10; i++) n.move('nettle', 6, 1 + i * 0.5)
    const beats = n.beats()
    expect(beats).toHaveLength(1)
    expect(beats[0]).toMatchObject({ kind: 'walk', id: '1', seq: [1, 20], weight: 1, tokens: ['nettle'], levelId: 'ground', text: '', focus: { x: 1, y: 1, w: 5, h: 5 } })
    expect(beats[0]!.paths).toEqual({ nettle: [[1, 1], [6, 1], [6, 6]] })
  })

  it('drops a cancelled drag and parts walks three seconds apart', () => {
    expect(night().move('nettle', 5, 1).move('nettle', 1, 1).beats()).toEqual([])
    expect(night().move('nettle', 5, 1).move('nettle', 6, 1, 2999).beats()).toHaveLength(1)
    expect(night().move('nettle', 5, 1).move('nettle', 6, 1, 3000).beats()).toHaveLength(2)
  })

  it('names the room a walk ends in only when it is another one with a name', () => {
    expect(said(night().move('nettle', 12, 1).beats())).toEqual(['Nettle made for the Main Hall.'])
    expect(said(night().move('nettle', 12, 1).move('nettle', 14, 1, 9000).beats())).toEqual(['Nettle made for the Main Hall.', ''])
    const coded = { ...geoWith({ code: { name: '2A' } }), roomAt: (_m: string, _l: string | undefined, x: number) => (x >= 10 ? 'code' : null) }
    const [beat] = night().move('nettle', 12, 1).beats(coded)
    expect(beat).toMatchObject({ text: '', facts: { room: { id: 'code', code: '2A' } } })
  })

  it('takes characters who walked at the same time as one walk, and leaves monsters their own', () => {
    const n = night().move('nettle', 2, 1).move('orla', 2, 2).move('broom', 3, 3).move('nettle', 12, 1).move('orla', 12, 2)
    const walks = n.beats()
    expect(walks.map((w) => w.tokens)).toEqual([['nettle', 'orla'], ['broom']])
    expect(walks[0]).toMatchObject({ seq: [1, 5], text: 'Nettle and Orla made for the Main Hall.' })
    expect(Object.keys(walks[0]!.paths!)).toEqual(['nettle', 'orla'])
  })
})

describe('doors and rooms', () => {
  it('joins a door and the room behind it, and leaves a door onto nothing new alone', () => {
    const n = night().door('d1', { open: true }, ['start', 'hall']).door('vault', { open: true }).door('d1', { open: false })
    const beats = n.beats()
    expect(beats).toMatchObject([
      { kind: 'door', weight: 3, text: 'Nettle opened a door and found the Main Hall.', tokens: ['nettle'], facts: { rooms: [{ id: 'hall', name: 'Main Hall' }] } },
      { kind: 'door', weight: 2, text: 'Nettle opened the Vault door.', facts: { door: 'Vault door' } },
    ])
  })

  it('names the rooms a clearing found, once, and never the ones held when the record opened', () => {
    const clear = (n: ReturnType<typeof night>, ...rooms: string[]) =>
      n.write('fog.region-set', { fog: [{ path: ['byScene', S, 'cleared'], after: Object.fromEntries(rooms.map((r) => [r, 1])) }] }, 'dm')
    const n = night()
    clear(n, 'start', 'hall')
    clear(n, 'start')
    clear(n, 'start', 'hall', 'code', 'blank')
    const beats = n.beats(geoWith({ code: { name: '2A' }, blank: { name: '' } }))
    expect(said(beats)).toEqual(['The party found the Main Hall.', 'The party found 2 new rooms.'])
    expect(beats[0]).toMatchObject({ kind: 'reveal', weight: 3, focus: HALL.bounds, levelId: 'ground' })
    expect(beats[1]!.facts).toEqual({ rooms: [{ id: 'code', code: '2A' }, { id: 'blank' }] })
  })

  it('counts the ground the table starts on as already held', () => {
    const lobby = night({ ...START, table: { started: false } }).write(
      'table.start',
      { table: [{ path: ['started'], after: true }], fog: [{ path: ['byScene', S, 'cleared'], after: { start: 1, hall: 1 } }] },
      'dm',
    )
    expect(lobby.move('nettle', 5, 1).beats().map((b) => b.kind)).toEqual(['walk'])
  })

  it('finds a hidden door, and takes a door the map draws open as open', () => {
    const n = night().door('secret', { revealed: true }).door('ajar', { open: true })
    expect(n.beats()).toMatchObject([{ kind: 'secret-door', weight: 3, text: 'Nettle found a hidden door.' }])
  })

  it('calls the actor by character, seat or as the DM', () => {
    const n = night().door('d1', { open: true }, undefined, 'spare').door('d2', { open: true }, undefined, 'dm')
    expect(said(n.beats())).toEqual(['Sam opened a door.', 'The DM opened a door.'])
  })

  it('still gives beats when the map is gone', () => {
    const none: BeatGeo = { roomsHeld: () => [], room: () => null, roomAt: () => null, door: () => null, level: () => null }
    expect(said(night().door('d1', { open: true }, ['hall']).move('nettle', 5, 1).beats(none))).toEqual(['Nettle opened a door.', ''])
  })
})

describe('undo', () => {
  it('removes the walk or the door it put back, and a redo brings it again', () => {
    const n = night().move('nettle', 5, 1).door('d1', { open: true }, ['start', 'hall'])
    n.write('doors.undo', {
      doors: [{ path: ['byScene', S, 'd1', 'open'], after: false }],
      fog: [{ path: ['byScene', S, 'cleared'], after: { start: 1 } }],
    }, 'dm')
    expect(n.beats().map((b) => b.kind)).toEqual(['walk'])
    n.move('nettle', 1, 1, 100, 'undo')
    expect(n.beats()).toEqual([])
    n.move('nettle', 5, 1, 100, 'redo')
    n.write('doors.redo', {
      doors: [{ path: ['byScene', S, 'd1', 'open'], after: true }],
      fog: [{ path: ['byScene', S, 'cleared'], after: { start: 1, hall: 1 } }],
    }, 'dm')
    expect(n.beats().map((b) => b.kind)).toEqual(['walk', 'door'])
  })

  it('leaves an earlier beat alone when a later change to the same thing is undone', () => {
    const n = night().door('d1', { open: true }).door('d1', { open: false }).door('d1', { open: true })
    n.write('doors.undo', { doors: [{ path: ['byScene', S, 'd1', 'open'], after: false }] }, 'dm')
    expect(n.beats().map((b) => b.id)).toEqual(['1'])
  })
})

describe('rolls', () => {
  it('weighs a natural 20 or 1 as a chapter and joins the damage to its attack', () => {
    const n = night()
      .roll({ title: 'Shortbow', total: 26, nat: 20, formula: '1d20+6', breakdown: '20 + 6' })
      .roll({ title: 'Arrow damage', total: 5, formula: '1d6+4' }, 20_000)
      .roll({ total: 9, formula: '1d20+2' })
      .roll({ total: 7, formula: '1d8+3' }, 20_001)
    const beats = n.beats()
    expect(said(beats)).toEqual(['Nettle rolled Shortbow: 26, 5 damage.', 'Nettle rolled 9.', 'Nettle rolled 7.'])
    expect(beats[0]).toMatchObject({ weight: 3, seq: [1, 2], facts: { who: 'Nettle', token: 'nettle', nat: 20, dice: '20 + 6', damage: [{ seq: 2, total: 5 }] } })
    expect(beats[1]!.weight).toBe(2)
  })

  it('gathers the answers to a call, which stays the DM\'s until it is shared', () => {
    const request = { id: 'q1', label: 'Perception check', dc: 13, results: [], shared: false }
    const answer = (identityId: string, total: number) => ({ identityId, playerName: identityId, total, breakdown: '1 + 1' })
    const log = (id: string, identityId: string, more = {}) => ({ path: ['log'], drop: 0, add: [{ id, identityId, requestId: 'q1', visibility: 'private', mode: 'dm', total: 1, ...more }] })
    const n = night()
      .write('rolls.request', { rolls: [{ path: ['requests'], after: [request] }] }, 'dm')
      .write('rolls.roll-result', { rolls: [log('a', 'aino', { nat: 20 }), { path: ['requests'], after: [{ ...request, results: [answer('aino', 21)] }] }] })
      .write('rolls.roll-result', { rolls: [log('b', 'cato'), { path: ['requests'], after: [{ ...request, results: [answer('aino', 21), answer('cato', 9)] }] }] }, 'cato')
    expect(n.beats()).toMatchObject([
      { kind: 'roll-call', weight: 2, seq: [1, 3], secret: true, text: 'Perception: Nettle 21, Orla 9.', facts: { subject: 'Perception', dc: 13, results: [{ seq: 2, nat: 20 }, { seq: 3 }] } },
    ])
    n.write('rolls.share-request', {
      rolls: [log('c', 'dm', { total: undefined, text: 'Perception: 21, 9' }), { path: ['requests'], after: [{ ...request, results: [answer('aino', 21), answer('cato', 9)], shared: true }] }],
    }, 'dm')
    const [call, ...rest] = n.beats()
    expect(call!.secret).toBeUndefined()
    expect(rest).toEqual([])
  })
})

describe('a fight', () => {
  const entries = [
    { key: 'a', name: 'Nettle', kind: 'pc', tokenId: 'nettle' },
    { key: 'b', name: 'Haunted Broom', kind: 'npc', tokenId: 'broom' },
  ]
  it('runs from its start to its end, round before turn, with who went down', () => {
    const n = night()
      .fight({ status: 'gathering', entries }, 'start')
      .fight({ status: 'running', round: 1 }, 'begin')
      .fight({ turn: 1 })
      .set('nettle', ['hp', 'current'], 0, 'damage')
      .fight({ turn: 0, round: 2 })
      .set('nettle', ['hp', 'current'], 4, 'heal')
      .set('broom', ['hp', 'current'], 0, 'damage')
      .fight({ status: 'idle', round: 0, turn: 0, entries: [] }, 'end')
    const beats = n.beats()
    expect(said(beats)).toEqual([
      'A fight broke out: Nettle and Haunted Broom.',
      "Nettle's turn.",
      "Haunted Broom's turn.",
      'Nettle went down.',
      'Round 2.',
      "Nettle's turn.",
      'Nettle was back up.',
      'Haunted Broom went down.',
      'The fight ended after 2 rounds.',
    ])
    expect(beats.map((b) => b.weight)).toEqual([3, 1, 1, 3, 2, 1, 2, 3, 3])
    expect(beats[4]!.id).toBe('5')
    expect(beats[5]!.id).toBe('5.2')
    const one = { name: 'Nettle', token: 'nettle', count: 1 }
    expect(nightStats(beats)).toMatchObject({ fights: 1, rounds: 2, down: [one], healed: [one], died: [{ name: 'Haunted Broom', token: 'broom', count: 1 }] })
    // A card is the DM's own words: nothing of the night to count.
    expect(nightStats([...beats, { ...beats[0]!, id: 'card-a', kind: 'card', facts: {} }])).toEqual(nightStats(beats))
  })
})

describe('what the DM shows', () => {
  it('reads aloud, hands over and shows a title, one beat each', () => {
    const card = { id: 'j1', kicker: 'place', title: '1 · 1A', body: 'A gate.', sceneId: S, sourceRoomId: 'code' }
    const n = night()
      .write('story.share-readaloud', { triggers: [{ path: ['journal'], after: [card] }, { path: ['byScene', S, 'log'], after: [{ id: 'l1', toPlayers: true, text: 'shared' }] }] }, 'dm')
      .write('story.show', { story: [{ path: ['shown'], after: { handoutId: 'h1', shownAt: 5, dismissed: [] } }] }, 'dm')
      .write('story.dismiss', { story: [{ path: ['shown', 'dismissed'], after: [{ id: 'aino', name: 'Aino' }] }] })
      .write('story.title-show', { story: [{ path: ['titleCard'], after: { text: 'The house on the hill', shownAt: 6, dismissed: [] } }] }, 'dm')
    expect(n.beats(geoWith({ code: { name: '1A' } }))).toMatchObject([
      { kind: 'read-aloud', weight: 3, text: 'The DM read aloud.', facts: { title: '1 · 1A', body: 'A gate.', room: { code: '1A' } } },
      { kind: 'handout', weight: 3, text: 'The DM handed over the letter at the gate.' },
      { kind: 'title', weight: 3, text: 'The house on the hill' },
    ])
  })

  it('places a title card shown in the lobby at the first row in play, and nothing else from it', () => {
    const n = night({ ...START, table: { started: false } })
      .write('story.title-show', { story: [{ path: ['titleCard'], after: { text: 'Tonight', shownAt: 6, dismissed: [] } }] }, 'dm')
      .door('d1', { open: true })
      .write('table.start', { table: [{ path: ['started'], after: true }] }, 'dm')
    expect(n.beats()).toMatchObject([{ kind: 'title', seq: [3, 3], text: 'Tonight' }])
  })

  it('says a line for the players in its own words, and nothing for one that is only the DM\'s', () => {
    const lines = [{ id: 'l1', toPlayers: true, text: 'Night falls.' }, { id: 'l2', toPlayers: false, text: 'Room key popped' }]
    expect(said(night().write('triggers.x', { triggers: [{ path: ['byScene', S, 'log'], after: lines }] }, 'dm').beats())).toEqual(['Night falls.'])
  })
})

describe('where the party is', () => {
  it('goes up when most of its characters have, and a tie stays', () => {
    const n = night().set('nettle', ['levelId'], 'upper', 'set-token-level')
    expect(n.beats()).toEqual([])
    n.set('orla', ['levelId'], 'upper', 'set-token-level')
    expect(n.beats()).toMatchObject([{ kind: 'level', weight: 2, levelId: 'upper', text: 'The party went up to the Second Floor.' }])
  })

  it('moves to another scene, but not for a new map of the same one', () => {
    const n = night().row('scene', { sceneId: S, mapId: 'map-b' }).row('scene', { sceneId: 'S2', mapId: 'map-2' })
    expect(said(n.beats())).toEqual(['The story moved to The cellar.'])
  })

  it('starts a sitting after more than thirty minutes', () => {
    const sittings = (wait: number) => beatsOf(night().row('mark', { mark: { kind: 'clear', id: '*templates' } }, null, wait).rows, geoWith()).filter((b) => b.kind === 'sitting')
    expect(sittings(30 * 60_000)).toHaveLength(1)
    expect(sittings(31 * 60_000)).toMatchObject([{ id: '0', weight: 3, text: '' }, { id: '1' }])
  })
})

describe('what the players did not see', () => {
  const secrets = (n: ReturnType<typeof night>) => n.beats().map((b) => [b.kind, b.secret === true])
  it('marks a hidden token, a private roll, a line for one player, a hidden turn and an unfound secret door', () => {
    const hidden = { ...START, tokens: { byScene: { [S]: { broom: token('broom', 'Haunted Broom', null, { hidden: true }) } } } }
    expect(secrets(night(hidden).move('broom', 5, 1).set('broom', ['hp', 'current'], 0))).toEqual([['walk', true], ['down', true]])
    expect(secrets(night().roll({ total: 23, visibility: 'private', mode: 'gmonly' }).roll({ total: 3 }))).toEqual([['roll', true], ['roll', false]])
    expect(secrets(night().write('triggers.x', { triggers: [{ path: ['byScene', S, 'log'], after: [{ id: 'l', toPlayers: false, forIdentityId: 'aino', text: 'You resist.' }] }] }))).toEqual([['trigger', true]])
    const entries = [{ key: 'b', name: 'Haunted Broom', kind: 'npc', tokenId: 'broom' }]
    const fight = night(hidden).fight({ status: 'gathering', entries }, 'start').fight({ status: 'running', round: 1 }, 'begin')
    expect(fight.beats()).toMatchObject([{ kind: 'fight-start', text: 'A fight broke out.' }, { kind: 'turn', secret: true }])
    expect(secrets(night().door('secret', { open: true, revealed: false }))).toEqual([['door', true]])
  })
})
