// The safety net under the patches: whatever is played, a seat that lays its patches onto the state
// it holds has exactly the snapshot the server would send that seat, after every command. Played at
// random by a DM and two players, and once through the record tests' scripted session.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InitiativeState } from '@dnd/mechanics/initiative'
import type { RollsState } from '@dnd/mechanics/rolls'
import type { TokensState } from '@dnd/mechanics/tokens'
import { DRAG, PREP, SCENE, SCENE_2, SCENE_3, firstHalf, recordMap, secondHalf, startTable } from '../../scripts/record-script'
import { issueToken } from '../auth'
import { startServer, type RunningServer } from '../index'
import { foldingSeat, type FoldingSeat, type SeatOptions } from './seat.fixture'

let server: RunningServer
beforeAll(() => {
  process.env.GAME_SERVER_DATA = mkdtempSync(join(tmpdir(), 'patched-view-'))
})
beforeEach(async () => {
  server = await startServer({ port: 0, trustedPort: 0, heartbeatMs: 1_000_000, dbPath: ':memory:', mirrorRoot: null })
})
afterEach(() => server.close())

/** Three scenes, a started table with fog on the first, a DM and two players whose characters follow a sheet. */
function openTable(options: SeatOptions = {}) {
  const { stores } = server
  const campaignId = stores.campaigns.create('Camp').id
  for (const [id, name, role] of [['dm-1', 'Ann', 'dm'], ['p-1', 'Pim', 'player'], ['p-2', 'Rue', 'player']] as const) {
    stores.identities.mint(id, campaignId, name, role)
  }
  for (const id of [SCENE, SCENE_2, SCENE_3]) {
    stores.maps.insert(id, campaignId, id, recordMap())
    stores.scenes.create(id, campaignId, id, id, JSON.stringify(PREP))
  }
  const sessionId = stores.sessions.createSession(campaignId, 'NET001').id
  stores.sessions.setActiveScene(sessionId, SCENE)
  stores.sessions.setTableFlags(sessionId, { paused: false, movementLocked: false, started: true, playersMakePcs: true, lobbyShowsScene: false, speedLimit: false })
  const seat = (identityId: string, name: string, role: 'dm' | 'player') =>
    foldingSeat(server.sessions, { identityId, name, role, sessionId, campaignId }, options)
  const dm = seat('dm-1', 'Ann', 'dm')
  const players = [seat('p-1', 'Pim', 'player'), seat('p-2', 'Rue', 'player')]
  players.forEach((p, i) => {
    p.command('tokens', 'pc-link-sheet', {
      sheet: {
        id: `sheet-${i}`,
        name: i ? 'Ismark' : 'Bram',
        level: 3,
        classes: [{ name: 'Paladin', level: 2 }, { name: 'Warlock', level: 1 }],
        stats: { proficiency: 2, spellcasting: [{ name: 'Paladin', dc: 13, attack: 5 }, { name: 'Warlock', dc: 13, attack: 5 }] },
      },
      hp: { current: 20, max: 24 },
      ac: 16,
      speed: 30,
    })
  })
  const tokens = () => stores.moduleState.get(campaignId, 'tokens') as TokensState
  for (let i = 0; i < 5; i++) dm.command('tokens', 'place', { sceneId: SCENE, name: `Rat ${i}`, kind: 'monster', x: 4.5 + i, y: 2.5, hp: { max: 10, current: 10 }, ac: 12, speed: 30 })
  dm.command('fog', 'set-on', { sceneId: SCENE, on: true })
  dm.command('fog', 'set-auto-explore', { sceneId: SCENE, autoExplore: true })
  const seats = [dm, ...players]
  for (const s of seats) expect(s.errors).toEqual([])
  return { campaignId, sessionId, dm, players, seats, tokens, state: <T>(module: string) => stores.moduleState.get(campaignId, module) as T | undefined }
}
type Table = ReturnType<typeof openTable>

/** A small seeded generator, so a failing run is the same run again. */
function dice(seed: number) {
  let a = seed
  const next = (): number => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const upTo = (n: number): number => Math.floor(next() * n)
  return { upTo, of: <T>(list: readonly T[]): T | undefined => list[upTo(list.length)], half: () => next() < 0.5 }
}

/** One thing a seat does, chosen at random; returns what it was for the failure's name. */
function act(t: Table, r: ReturnType<typeof dice>): string {
  const sceneId = r.upTo(8) ? t.dm.held().activeSceneId! : r.of([SCENE, SCENE_2])!
  const here = Object.values(t.tokens().byScene[sceneId] ?? {})
  const token = r.of(here)
  const id = token?.id
  const owned = here.find((x) => x.ownerId)
  const player = r.of(t.players)!
  const log = (module: string) => r.of((t.state<{ log?: { id: string }[] }>(module)?.log ?? []).slice(-5))?.id
  const step = () => ({ sceneId, id, x: (token?.x ?? 3) + r.upTo(3) - 1, y: (token?.y ?? 3) + r.upTo(3) - 1 })
  const from = (seat: FoldingSeat, module: string, action: string, payload: unknown): (() => string) => () => {
    seat.command(module, action, payload)
    return `${module}.${action}`
  }
  const dm = (module: string, action: string, payload: unknown) => from(t.dm, module, action, payload)
  const drag = r.of(DRAG)!
  const moves = [
    dm('tokens', 'move', step()),
    from(player, 'tokens', 'move', { sceneId, id: here.find((x) => x.ownerId === player.viewer.identityId)?.id, x: drag[0], y: drag[1] }),
    from(player, 'tokens', 'move', { sceneId, id: here.find((x) => x.ownerId === player.viewer.identityId)?.id, x: 2.5 + r.upTo(14), y: 2.5 + r.upTo(8) }),
  ]
  if (r.half()) return r.of(moves)!()
  return r.of([
    dm('tokens', 'hide', { sceneId, id, hidden: r.half() }),
    dm('tokens', 'damage', { sceneId, targets: [id], amount: 1 + r.upTo(4) }),
    dm('tokens', 'heal', { sceneId, targets: [id], amount: 1 + r.upTo(4) }),
    dm('tokens', 'set-condition', { sceneId, target: id, name: 'prone', on: r.half() }),
    dm('tokens', 'update', { sceneId, id, showHp: r.of(['all', 'dm', 'owner']), notes: `note ${r.upTo(9)}` }),
    dm('tokens', 'delete', { sceneId, id: owned?.id === id ? 'none' : id }),
    dm('tokens', 'place', { sceneId, name: 'Bat', kind: 'monster', x: 2.5 + r.upTo(14), y: 2.5 + r.upTo(8), hp: { max: 5, current: 5 }, hidden: r.half() }),
    dm('tokens', 'set-sight-link', { sceneId, id, otherId: r.of(here)?.id, linked: r.half() }),
    from(player, 'tokens', 'pc-sync-sheet', { sheetId: `sheet-${t.players.indexOf(player)}`, hp: { current: r.upTo(24), max: 24 }, classes: [{ name: 'Paladin', level: 1 + r.upTo(5) }] }),
    dm('doors', 'toggle', { sceneId, id: 'door-mid' }),
    dm('doors', r.half() ? 'lock' : 'unlock', { sceneId, id: 'door-mid' }),
    dm('doors', 'share-line', { lineId: log('doors') }),
    dm('fog', 'share-line', { lineId: log('fog') }),
    dm('fog', 'set-on', { sceneId, on: r.upTo(4) > 0 }),
    dm('fog', r.half() ? 'fog-all' : 'clear-all', { sceneId }),
    dm('fog', 'region-set', { sceneId, levelId: 'level-1', op: r.half() ? 'clear' : 'fog', cells: [[r.upTo(20), r.upTo(10)], [r.upTo(20), r.upTo(10)]] }),
    dm('triggers', 'set-darkness', { sceneId, value: r.upTo(10) / 10 }),
    dm('triggers', 'set-world', { time: r.upTo(24) }),
    dm('triggers', 'fire', { sceneId, triggerId: 'trg-trap' }),
    dm('triggers', 'rearm', { sceneId, triggerId: 'trg-trap' }),
    from(r.of(t.seats)!, 'rolls', 'roll', { formula: '1d20+2', mode: r.of(['public', 'dm', 'blind']) }),
    from(r.of(t.seats)!, 'rolls', 'post', { source: 'manual', mode: r.of(['public', 'gmonly']), formula: '1d6', total: 3 }),
    dm('rolls', 'request', { label: 'Perception', ability: 'wis', targets: r.half() ? null : [player.viewer.identityId] }),
    from(player, 'rolls', 'roll-result', { requestId: r.of(t.state<RollsState>('rolls')?.requests ?? [])?.id }),
    dm('initiative', 'start', { sceneId, entries: here.slice(0, 4).map((x) => ({ name: x.name, kind: x.ownerId ? 'pc' : 'npc', tokenId: x.id, initiative: r.upTo(20) })) }),
    dm('initiative', 'begin', {}),
    dm('initiative', 'next', {}),
    dm('initiative', 'next', {}),
    dm('initiative', 'set', { key: r.of(t.state<InitiativeState>('initiative')?.entries ?? [])?.key, value: r.upTo(20) }),
    dm('initiative', 'end', {}),
    dm('table', 'limit-speed', { on: r.half() }),
    dm('table', 'lock-movement', { on: r.upTo(5) === 0 }),
    dm('story', 'handout-upsert', { id: 'h1', caption: 'Torn map', text: `X marks ${r.upTo(9)}` }),
    dm('story', r.half() ? 'show' : 'hide', { handoutId: 'h1' }),
    dm('pins', 'add', { sceneId, x: 3, y: 3, label: 'Here' }),
    // Not during a fight: an undo there can change who sees a combatant without the DM's turn order
    // (its `unseen` marks) being said again, patches or not.
    ...(t.state<InitiativeState>('initiative')?.status === 'running' ? [] : [() => (t.dm.history('undo'), 'undo'), () => (t.dm.history('redo'), 'redo')]),
    ...(r.upTo(4) ? [] : [dm('scenes', 'activate', { sceneId: r.of([SCENE, SCENE_2]) })]),
  ])!()
}

function same(seats: readonly FoldingSeat[], after: string): void {
  for (const seat of seats) {
    const [held, view] = [seat.held(), seat.view()]
    for (const module of Object.keys(view.modules)) {
      expect(held.modules[module], `${seat.viewer.identityId}: ${module} after ${after}`).toEqual(view.modules[module])
    }
    expect({ ...held, modules: {} }, `${seat.viewer.identityId}: the session after ${after}`).toEqual({ ...view, modules: {} })
  }
}

describe('a patched seat holds the snapshot it would be sent', () => {
  for (const seed of [1, 2, 3]) {
    it(`after every one of 400 random commands (seed ${seed})`, { timeout: 60_000 }, () => {
      const t = openTable()
      same(t.seats, 'the opening')
      const r = dice(seed)
      const did = new Map<string, number>()
      for (let i = 0; i < 400; i++) {
        const errors = t.seats.map((s) => s.errors.length)
        const what = act(t, r)
        same(t.seats, `${what} (command ${i})`)
        if (t.seats.every((s, k) => s.errors.length === errors[k])) did.set(what, (did.get(what) ?? 0) + 1)
      }
      // The run has to have been play, not refusals.
      expect([...did.values()].reduce((a, b) => a + b, 0)).toBeGreaterThan(200)
      expect(did.size).toBeGreaterThan(25)
    })
  }

  it('once it has caught up, however often it stopped reading in 600 random commands', { timeout: 60_000 }, () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    try {
      const t = openTable()
      const lines = vi.spyOn(server.sessions as never as { note: (...args: unknown[]) => void }, 'note')
      const slow = [t.dm, t.players[0]!].map(({ viewer }) => {
        const name = `slow-${viewer.role}`
        server.stores.identities.mint(name, t.campaignId, name, viewer.role)
        return foldingSeat(server.sessions, { identityId: name, name, role: viewer.role, sessionId: t.sessionId, campaignId: t.campaignId }, { prompt: false })
      })
      slow.forEach((s) => s.read())
      const opening = t.dm.frames.length
      const r = dice(4)
      for (let i = 0; i < 600; i++) {
        const what = act(t, r)
        vi.advanceTimersByTime(r.upTo(300))
        // About every three seconds each: long enough to fall behind, often enough to be compared.
        for (const seat of slow) {
          if (r.upTo(20)) continue
          seat.read() // what was waiting; its acknowledgement brings what was held
          seat.read()
          same([seat], `${what} (command ${i})`)
        }
      }
      expect(lines.mock.calls.filter(([, event, more]) => event === 'behind' && (more as { rule: string }).rule === 'ack').length).toBeGreaterThan(10)
      // Some updates were never sent to it (how few it gets in a drag is acks.test.ts's).
      const numbered = (seat: FoldingSeat, from: number) => seat.frames.slice(from).filter((f) => f.n !== undefined).length
      expect(numbered(slow[0]!, 1)).toBeLessThan(numbered(t.dm, opening))
    } finally {
      vi.useRealTimers()
    }
  })

  it('through the scripted session: a drag, a trap, 200 rolls, a handout, undo, a fight, a returning player, a scene switched and one deleted', { timeout: 60_000 }, async () => {
    const t = await startTable(server)
    const seat = (id: string, role: 'dm' | 'player') => {
      server.stores.identities.mint(id, t.campaignId, id, role)
      return foldingSeat(server.sessions, { identityId: id, name: id, role, sessionId: t.sessionId, campaignId: t.campaignId })
    }
    const seats = [seat('w-dm', 'dm'), seat('w-p', 'player')]
    // Looked at each time a seat of the script waits for the server.
    let looks = 0
    let closed = false
    for (const played of [t.dm, t.player]) {
      const sync = played.sync
      played.sync = async () => {
        await sync()
        same(seats, `wait ${++looks} of the script`)
      }
    }
    await firstHalf(server, t)
    // The table is closed at the end of the second half; the last look is the scene deleted before it.
    const end = server.sessions.endSession.bind(server.sessions)
    server.sessions.endSession = (...args) => {
      same(seats, 'the second half')
      closed = true
      end(...args)
    }
    await secondHalf(server, t)
    expect(closed).toBe(true)
    expect(looks).toBeGreaterThan(8)
  })
})

describe('a scene refresh to a seat that acknowledges', () => {
  /** A seat just sat down in the same chair is sent everything whole: what the kept one must hold. */
  const fresh = (t: Table, of: FoldingSeat) =>
    foldingSeat(server.sessions, { identityId: of.viewer.identityId, name: of.you()!.name, role: of.viewer.role, sessionId: t.sessionId, campaignId: t.campaignId }).held()
  const publish = async (t: Table, sceneId: string, map: string) => {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/scenes/${sceneId}/publish`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${issueToken(server.config.secrets.hmacSecret, 'dm-1', t.campaignId, 'dm')}`, 'content-type': 'application/json' },
      body: map,
    })
    expect(res.status).toBe(200)
  }
  /** The door starts closed on the old map and locked on the new one, so its live state is dropped. */
  const relocked = (): string => {
    const map = JSON.parse(recordMap()) as { layers: { children?: { id: string; state?: string }[] }[] }
    for (const layer of map.layers) for (const child of layer.children ?? []) if (child.id === 'door-mid') child.state = 'locked'
    return JSON.stringify(map)
  }

  for (const who of ['the DM', 'a player'] as const) {
    it(`leaves the modules out for ${who}, and what is held then equals a fresh snapshot`, async () => {
      const t = openTable()
      const seat = who === 'the DM' ? t.dm : t.players[0]!
      const act = [
        ['a republish', () => publish(t, SCENE, relocked())],
        ['a republish of a scene not on the table', () => publish(t, SCENE_3, recordMap())],
        ['a scene switch', async () => t.dm.command('scenes', 'activate', { sceneId: SCENE_2 })],
      ] as const
      t.dm.command('doors', 'toggle', { sceneId: SCENE, id: 'door-mid' })
      for (const [what, go] of act) {
        const from = seat.frames.length
        await go()
        const sent = seat.frames.slice(from).filter((f) => f.type === 'session-state')
        expect(sent.length, what).toBeGreaterThan(0)
        for (const f of sent) expect(f, what).toMatchObject({ kept: true, state: { modules: {} } })
        same([seat], what)
      }
      const held = seat.held()
      expect(held).toEqual(fresh(t, seat))
    })
  }

  it('is still whole for a seat that sends no acks', () => {
    const t = openTable({ acks: false })
    const from = t.dm.frames.length
    t.dm.command('scenes', 'activate', { sceneId: SCENE_2 })
    const [snapshot] = t.dm.frames.slice(from).filter((f) => f.type === 'session-state')
    expect(snapshot).not.toHaveProperty('kept')
    expect(Object.keys((snapshot as { state: { modules: object } }).state.modules).length).toBeGreaterThan(5)
    same(t.seats, 'a scene switch')
  })

  it('brings a write that was made without a word: a returning player’s character', () => {
    const t = openTable()
    // As `reattachPc` does: stored straight, then the scenes refreshed.
    const tokens = t.tokens()
    const [defId, def] = Object.entries(tokens.library)[0]!
    server.stores.moduleState.put(t.campaignId, 'tokens', { ...tokens, library: { ...tokens.library, [defId]: { ...def, name: 'Back again' } } })
    server.sessions.refreshScenes(t.campaignId)
    expect(JSON.stringify(t.players[1]!.held().modules.tokens)).toContain('Back again')
    same(t.seats, 'the refresh')
  })

  it('answers a repeated join the same way, and with the whole snapshot when it asks for it in full', () => {
    const t = openTable()
    const [player] = t.players
    const from = player!.frames.length
    player!.join()
    player!.join({ full: true })
    const [kept, whole] = player!.frames.slice(from).filter((f) => f.type === 'session-state')
    expect(kept).toMatchObject({ kept: true, state: { modules: {} } })
    expect(whole).not.toHaveProperty('kept')
    expect((whole as { state: unknown }).state).toEqual(player!.view())
    t.dm.command('tokens', 'move', { sceneId: SCENE, id: Object.keys(t.tokens().byScene[SCENE]!)[0], x: 3.5, y: 5.5 })
    same(t.seats, 'a move after both')
  })
})
