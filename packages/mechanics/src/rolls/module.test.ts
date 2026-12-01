import { describe, expect, it } from 'vitest'
import type { PlayerInfo } from '@dnd/core/src/shared/protocol'
import type { ModuleContext } from '../contract'
import { MAX_LOG, rollsModule } from './module'
import type { RollEvent, RollPost, RollsState } from './types'

const ALICE: PlayerInfo = { identityId: 'alice', name: 'Alice', role: 'player', connected: true }
const BOB: PlayerInfo = { identityId: 'bob', name: 'Bob', role: 'player', connected: true }
const DM: PlayerInfo = { identityId: 'dm', name: 'Deb', role: 'dm', connected: true }
const BOT: PlayerInfo = { identityId: 'bot', name: 'Goblin Bot', role: 'dm', connected: true, service: true }
/** A person who named their seat like the bot: the name alone earns nothing. */
const FAKE_BOT: PlayerInfo = { identityId: 'fake', name: 'Goblin Bot (player)', role: 'player', connected: true }

/** A ModuleContext that just records what setState was handed. */
function harness(sender: PlayerInfo = ALICE, state: RollsState = { log: [] }) {
  const ctx: ModuleContext<RollsState> = {
    campaignId: 'c1',
    sessionId: 's1',
    activeSceneId: null,
    sender: { role: sender.role, identityId: sender.identityId, ...(sender.service ? { service: true as const } : {}) },
    players: [ALICE, BOB, DM, BOT, FAKE_BOT],
    state,
    setState: (next) => {
      ctx.state = next
    },
    broadcast: () => {
      throw new Error('rolls must never broadcast state directly (D3)')
    },
  }
  const post = (payload: unknown) => rollsModule.handler('post', payload, ctx)
  return { ctx, post }
}

const PUBLIC_MANUAL: RollPost = { source: 'manual', text: 'stealth 17', visibility: 'public' }

describe('rolls.post validation', () => {
  it('rejects a missing or unknown source', () => {
    const { post, ctx } = harness()
    expect(post({ visibility: 'public' })).toMatchObject({ code: 'invalid-command' })
    expect(post({ source: 'roll20', visibility: 'public' })).toMatchObject({
      code: 'invalid-command',
    })
    expect(post(undefined)).toMatchObject({ code: 'invalid-command' })
    expect(ctx.state.log).toHaveLength(0)
  })

  it("accepts 'discord' — the bot forwarding a /roll over its own seat", () => {
    const { post, ctx } = harness()
    expect(post({ source: 'discord', characterName: 'Zed', total: 17, visibility: 'public' })).toBeUndefined()
    expect(ctx.state.log[0]).toMatchObject({ source: 'discord', characterName: 'Zed', total: 17 })
  })

  it("credits a Discord roll to the member the bot names, and only on the bot's own seat", () => {
    const fromBot = harness(BOT)
    expect(fromBot.post({ source: 'discord', playerName: 'Mikko | Barbarian', total: 6, visibility: 'public' })).toBeUndefined()
    expect(fromBot.ctx.state.log[0]).toMatchObject({ source: 'discord', playerName: 'Mikko | Barbarian' })
    // Any other seat keeps its own name: attribution is never client-supplied.
    const fromPlayer = harness(ALICE)
    expect(fromPlayer.post({ source: 'discord', playerName: 'Mikko | Barbarian', total: 6, visibility: 'public' })).toBeUndefined()
    expect(fromPlayer.ctx.state.log[0]).toMatchObject({ playerName: 'Alice' })
    const manual = harness(BOT)
    manual.post({ source: 'manual', playerName: 'Mikko', text: 'hi', visibility: 'public' })
    expect(manual.ctx.state.log[0]).toMatchObject({ playerName: 'Goblin Bot' })
  })

  it("trusts the bot's service mark, never a seat named like the bot", () => {
    const fake = harness(FAKE_BOT)
    expect(fake.post({ source: 'discord', playerName: 'Alice', total: 20, visibility: 'public' })).toBeUndefined()
    expect(fake.ctx.state.log[0]).toMatchObject({ identityId: 'fake', playerName: 'Goblin Bot (player)' })
    const real = harness(BOT)
    expect(real.post({ source: 'discord', playerName: 'Mikko', total: 3, visibility: 'public' })).toBeUndefined()
    expect(real.ctx.state.log[0]).toMatchObject({ identityId: 'bot', playerName: 'Mikko' })
  })

  it('rejects an unknown visibility', () => {
    const { post } = harness()
    expect(post({ source: 'manual', text: 'hi' })).toMatchObject({ code: 'invalid-command' })
    expect(post({ source: 'manual', visibility: 'dm-only' })).toMatchObject({
      code: 'invalid-command',
    })
  })

  it.each([
    ['characterName', 60],
    ['title', 100],
    ['formula', 100],
    ['breakdown', 200],
    ['text', 200],
    ['description', 2000],
  ])('caps %s at %i characters', (field, max) => {
    const { post, ctx } = harness()
    const base = { source: 'manual', visibility: 'public' }
    expect(post({ ...base, [field]: 'x'.repeat(max) })).toBeUndefined()
    expect(post({ ...base, [field]: 'x'.repeat(max + 1) })).toMatchObject({
      code: 'invalid-command',
    })
    expect(post({ ...base, [field]: 42 })).toMatchObject({ code: 'invalid-command' })
    // Only the in-cap one landed.
    expect(ctx.state.log).toHaveLength(1)
  })

  it('accepts a 2000-char description and lands it on the event', () => {
    const { post, ctx } = harness()
    const description = 'x'.repeat(2000)
    expect(post({ source: 'manual', visibility: 'public', description })).toBeUndefined()
    expect(ctx.state.log[0]).toMatchObject({ description })
  })

  it('rejects a non-finite total and keeps a finite one', () => {
    const { post, ctx } = harness()
    const base = { source: 'dndbeyond', visibility: 'public' }
    expect(post({ ...base, total: Number.NaN })).toMatchObject({ code: 'invalid-command' })
    expect(post({ ...base, total: Number.POSITIVE_INFINITY })).toMatchObject({
      code: 'invalid-command',
    })
    expect(post({ ...base, total: '17' })).toMatchObject({ code: 'invalid-command' })
    expect(post({ ...base, total: 0 })).toBeUndefined()
    expect(ctx.state.log).toEqual([expect.objectContaining({ total: 0 })])
  })

  it('ignores fields the client is not allowed to set', () => {
    const { post, ctx } = harness()
    post({ ...PUBLIC_MANUAL, id: 'forged', at: 1, identityId: 'bob', playerName: 'Bob' })
    expect(ctx.state.log[0]).toMatchObject({ id: expect.not.stringMatching(/^forged$/) })
    expect(ctx.state.log[0].identityId).toBe('alice')
    expect(ctx.state.log[0].playerName).toBe('Alice')
  })
})

describe('rolls.post minting', () => {
  it('stamps id/at/identity/playerName from the sender and roster', () => {
    const before = Date.now()
    const { post, ctx } = harness(BOB)
    expect(post(PUBLIC_MANUAL)).toBeUndefined()
    const [event] = ctx.state.log
    expect(event.id).toBeTruthy()
    expect(event.at).toBeGreaterThanOrEqual(before)
    expect(event).toMatchObject({
      identityId: 'bob',
      playerName: 'Bob',
      source: 'manual',
      text: 'stealth 17',
      visibility: 'public',
    })
  })

  it('falls back to "Someone" when the sender is off the roster', () => {
    const ghost: PlayerInfo = { ...ALICE, identityId: 'ghost', name: 'Ghost' }
    const { post, ctx } = harness({ ...ghost, name: 'Ghost' })
    // harness lists ALICE/BOB/DM only, so 'ghost' has no roster entry.
    post(PUBLIC_MANUAL)
    expect(ctx.state.log[0].playerName).toBe('Someone')
  })

  it('mints distinct ids for rolls in the same millisecond', () => {
    const { post, ctx } = harness()
    for (let i = 0; i < 20; i += 1) post(PUBLIC_MANUAL)
    expect(new Set(ctx.state.log.map((e) => e.id)).size).toBe(20)
  })

  it('drops empty optional strings instead of storing them', () => {
    const { post, ctx } = harness()
    post({ source: 'manual', visibility: 'public', text: '', title: '' })
    expect(ctx.state.log[0]).not.toHaveProperty('text')
    expect(ctx.state.log[0]).not.toHaveProperty('title')
  })
})

describe('rolls log trimming', () => {
  it(`keeps only the most recent ${MAX_LOG}`, () => {
    const { post, ctx } = harness()
    for (let i = 0; i < MAX_LOG + 25; i += 1) post({ ...PUBLIC_MANUAL, text: `roll ${i}` })
    expect(ctx.state.log).toHaveLength(MAX_LOG)
    expect(ctx.state.log[0].text).toBe('roll 25')
    expect(ctx.state.log.at(-1)?.text).toBe(`roll ${MAX_LOG + 24}`)
  })

  it('never mutates the state it was handed', () => {
    const state: RollsState = { log: [] }
    const { post, ctx } = harness(ALICE, state)
    post(PUBLIC_MANUAL)
    expect(state.log).toHaveLength(0)
    expect(ctx.state.log).toHaveLength(1)
  })
})

describe('rolls redact', () => {
  const event = (over: Partial<RollEvent>): RollEvent => ({
    id: over.id ?? 'e',
    at: 0,
    identityId: 'alice',
    playerName: 'Alice',
    source: 'manual',
    visibility: 'public',
    ...over,
  })
  const state: RollsState = {
    log: [
      event({ id: 'alice-public', identityId: 'alice', visibility: 'public' }),
      event({ id: 'alice-private', identityId: 'alice', visibility: 'private' }),
      event({ id: 'bob-private', identityId: 'bob', visibility: 'private' }),
    ],
  }
  const ids = (role: 'dm' | 'player', identityId: string) =>
    rollsModule.redact?.(state, { role, identityId }).log.map((e) => e.id)

  it('shows the roller their own whispers', () => {
    expect(ids('player', 'alice')).toEqual(['alice-public', 'alice-private'])
  })

  it('hides other players whispers', () => {
    expect(ids('player', 'bob')).toEqual(['alice-public', 'bob-private'])
    expect(ids('player', 'carol')).toEqual(['alice-public'])
  })

  it('shows the DM everything', () => {
    expect(ids('dm', 'dm')).toEqual(['alice-public', 'alice-private', 'bob-private'])
  })

  it('is pure and idempotent', () => {
    const viewer = { role: 'player' as const, identityId: 'bob' }
    const once = rollsModule.redact!(state, viewer)
    const twice = rollsModule.redact!(once, viewer)
    expect(twice).toEqual(once)
    expect(state.log).toHaveLength(3)
  })
})

describe('rolls.post sheet fields (Beyond20 kind and what it carries)', () => {
  const ATTACK = {
    source: 'dndbeyond',
    visibility: 'public',
    title: 'Longsword: Attack',
    total: 17,
    kind: 'attack',
    subject: 'Longsword',
    nat: 20,
    toHit: 17,
    damage: [
      { amount: 9, type: 'slashing', crit: true },
      { amount: 3, type: 'fire' },
    ],
  }

  it('keeps kind, subject, nat, toHit and damage on the line', () => {
    const { post, ctx } = harness()
    expect(post(ATTACK)).toBeUndefined()
    expect(ctx.state.log[0]).toMatchObject({
      kind: 'attack',
      subject: 'Longsword',
      nat: 20,
      toHit: 17,
      damage: [{ amount: 9, type: 'slashing', crit: true }, { amount: 3, type: 'fire' }],
    })
  })

  it('keeps a spell’s facts and a shown card', () => {
    const { post, ctx } = harness()
    const spell = { levelSchool: '1st-level Enchantment', castAt: '2nd', range: '90 ft', duration: '1 minute', concentration: true, ritual: false }
    expect(post({ source: 'dndbeyond', visibility: 'public', kind: 'spell', subject: 'Bless', spell })).toBeUndefined()
    // A false flag is left out, like an empty string.
    expect(ctx.state.log[0]!.spell).toEqual({ levelSchool: '1st-level Enchantment', castAt: '2nd', range: '90 ft', duration: '1 minute', concentration: true })
    const card = { what: 'item', name: 'Bag of Holding', facts: ['Wondrous item', 'Uncommon'], image: 'https://www.dndbeyond.com/avatars/1/2.png' }
    expect(post({ source: 'dndbeyond', visibility: 'public', kind: 'shown', card })).toBeUndefined()
    expect(ctx.state.log[1]!.card).toEqual(card)
  })

  it.each([
    ['an unknown kind', { kind: 'cantrip' }],
    ['a subject over 40', { subject: 'x'.repeat(41) }],
    ['nat other than 20 or 1', { nat: 19 }],
    ['a toHit that is not a number', { toHit: '17' }],
    ['more than 8 damage lines', { damage: Array.from({ length: 9 }, () => ({ amount: 1 })) }],
    ['a damage amount that is not whole', { damage: [{ amount: 2.5 }] }],
    ['a damage type over 20', { damage: [{ amount: 2, type: 'x'.repeat(21) }] }],
    ['a spell fact over 40', { spell: { range: 'x'.repeat(41) } }],
    ['a card off kind shown', { kind: 'spell', card: { what: 'spell', name: 'Bless', facts: [] } }],
    ['a card name over 100', { kind: 'shown', card: { what: 'spell', name: 'x'.repeat(101), facts: [] } }],
    ['more than 6 card facts', { kind: 'shown', card: { what: 'spell', name: 'Bless', facts: Array(7).fill('a') } }],
    ['a card fact over 60', { kind: 'shown', card: { what: 'spell', name: 'Bless', facts: ['x'.repeat(61)] } }],
    ['a card picture off D&D Beyond', { kind: 'shown', card: { what: 'item', name: 'Bag', facts: [], image: 'https://dndbeyond.com.evil.test/a.png' } }],
    ['a card picture over http', { kind: 'shown', card: { what: 'item', name: 'Bag', facts: [], image: 'http://www.dndbeyond.com/a.png' } }],
  ])('refuses %s, and posts nothing', (_name, extra) => {
    const { post, ctx } = harness()
    expect(post({ ...PUBLIC_MANUAL, ...extra })).toMatchObject({ code: 'invalid-command' })
    expect(ctx.state.log).toHaveLength(0)
  })

  it('keeps a sheet’s hit-point line with the DM, whatever mode the client sent', () => {
    const { post, ctx } = harness()
    const line = { source: 'dndbeyond', kind: 'sheet-hp', text: 'Thalia: 14/22 hit points' }
    expect(post({ ...line, mode: 'public' })).toBeUndefined()
    expect(post({ ...line, visibility: 'public' })).toBeUndefined()
    expect(post({ ...line, mode: 'blind' })).toBeUndefined()
    for (const e of ctx.state.log) expect(e).toMatchObject({ mode: 'gmonly', visibility: 'private' })
    expect(rollsModule.redact!(ctx.state, { role: 'player', identityId: 'alice' }).log).toHaveLength(0)
    expect(rollsModule.redact!(ctx.state, { role: 'dm', identityId: 'dm' }).log).toHaveLength(3)
  })

  it('a blind roll keeps what was rolled and cuts the results', () => {
    const { post, ctx } = harness()
    post({ ...ATTACK, visibility: undefined, mode: 'blind' })
    const [mine] = rollsModule.redact!(ctx.state, { role: 'player', identityId: 'alice' }).log
    expect(mine).toMatchObject({ blind: true, kind: 'attack', subject: 'Longsword' })
    for (const cut of ['nat', 'toHit', 'damage', 'total'] as const) expect(mine![cut]).toBeUndefined()
  })

  it('reads a line saved before the fields existed', () => {
    const old: RollEvent = { id: 'r1', at: 1, identityId: 'alice', playerName: 'Alice', source: 'dndbeyond', visibility: 'public', title: 'Stealth', total: 12 }
    const { post, ctx } = harness(ALICE, { log: [old] })
    expect(post(PUBLIC_MANUAL)).toBeUndefined()
    expect(ctx.state.log[0]).toEqual(old)
    expect(rollsModule.redact!(ctx.state, { role: 'player', identityId: 'bob' }).log[0]).toEqual(old)
  })
})
