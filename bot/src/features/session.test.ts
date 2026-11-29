import { describe, expect, it } from 'vitest'
import { cardText, componentCount, MAX_COMPONENTS, TONE } from '../lib/card'
import { container } from '../lib/ui'
import type { LiveView, SeatView } from '../goblin/session-stats'
import {
  durationLabel,
  elapsedLabel,
  joinUrl,
  liveSessionBoard,
  previouslyOnCard,
  sessionClosedBoard,
  sessionEndedReply,
  sessionRecapCard,
  sessionStartedReply,
} from './session'
import type { SessionRecap } from '../db/stores'

const recap: SessionRecap = {
  scenes: ['Cragmaw Hideout', 'The Vault'],
  doorsOpened: 4,
  durationMs: 2 * 3_600_000 + 13 * 60_000,
  players: ['Zed', 'Mira'],
  peakPlayers: 3,
  calendarLine: 'Day 37 — The Long Winter',
}

const text = cardText

describe('joinUrl', () => {
  it('builds the shared table link and tolerates a trailing slash', () => {
    expect(joinUrl('https://table.example', 'AB2CD3')).toBe('https://table.example/join/AB2CD3')
    expect(joinUrl('https://table.example/', 'AB2CD3')).toBe('https://table.example/join/AB2CD3')
  })
})

describe('durationLabel', () => {
  it('reads like a recap line, not a stopwatch', () => {
    expect(durationLabel(0)).toBe('under a minute')
    expect(durationLabel(59_000)).toBe('under a minute')
    expect(durationLabel(47 * 60_000)).toBe('47m')
    expect(durationLabel(2 * 3_600_000)).toBe('2h')
    expect(durationLabel(2 * 3_600_000 + 13 * 60_000)).toBe('2h 13m')
  })
})

describe('elapsedLabel', () => {
  it('hands Discord a relative timestamp so the clock costs no edits', () => {
    expect(elapsedLabel(1_700_000_000_000)).toBe('<t:1700000000:R>')
  })
})

describe('liveSessionBoard — layout 1B', () => {
  const STARTED = 1_700_000_000_000
  const AWAY = 1_700_000_300_000
  const FIGHT = 1_700_000_600_000
  const base = {
    campaignName: 'Testing 01',
    dmDiscordId: 'dm-1',
    joinUrl: 'https://table.example/join/AB2CD3',
    startedAt: STARTED,
    calendarLine: 'Day 1',
  }
  const PROFILES: Record<string, { className: string; level: number }> = {
    Nettle: { className: 'Rogue', level: 3 },
    Moss: { className: 'Druid', level: 3 },
    Fenwick: { className: 'Fighter', level: 3 },
    Willow: { className: 'Wizard', level: 3 },
  }
  const profileOf = (seat: SeatView) => (seat.character ? PROFILES[seat.character.name] : undefined)

  const seat = (
    member: string,
    character: string,
    hp: [number, number] | null,
    over: Partial<SeatView> = {},
  ): SeatView => ({
    identityId: `id-${member}`,
    name: member,
    discord: { id: `d-${member}`, name: member },
    connected: true,
    character: { name: character, conditions: [], ...(hp ? { hp: { current: hp[0], max: hp[1] } } : {}) },
    ...over,
  })

  const nettle = seat('aino', 'Nettle', [14, 22], {
    character: { name: 'Nettle', hp: { current: 14, max: 22 }, conditions: [], avatar: 'https://www.dndbeyond.com/avatars/nettle.png' },
  })
  const moss = seat('jonas', 'Moss', [21, 21])
  const fenwick = (hp: number) =>
    seat('ravi', 'Fenwick', [hp, 31], {
      discord: { id: 'd-ravi', name: 'ravi', avatar: 'https://cdn.discordapp.com/avatars/9/ravi.png' },
      character: { name: 'Fenwick', hp: { current: hp, max: 31 }, conditions: ['poisoned'] },
    })
  const willow = seat('leena', 'Willow', [17, 17], { connected: false, awaySince: AWAY })

  const live = (players: SeatView[], fight: LiveView['fight'] = null): LiveView => ({
    players,
    sceneName: 'Goblin Warren',
    sceneId: 'scene-1',
    dmConnected: true,
    fight,
  })

  it('reads while exploring: the scene heads it, and a block per player', () => {
    const spec = liveSessionBoard({ ...base, profileOf, live: live([nettle, moss, fenwick(28), willow]) })
    expect(spec).toEqual({
      accent: TONE.live,
      eyebrow: 'Live · Testing 01',
      header: 'Goblin Warren',
      subhead: 'DM <@dm-1> · started <t:1700000000:R> · Day 1',
      noPing: true,
      blocks: [
        {
          text: '**Nettle** · Rogue 3\n-# Played by <@d-aino>\n▰▰▰▰▰▰▱▱▱▱ 14/22 HP',
          thumb: 'https://www.dndbeyond.com/avatars/nettle.png',
          alt: 'Nettle portrait',
        },
        { rule: 'gap' },
        // No sheet picture and no Discord avatar: a block with no picture at all.
        '**Moss** · Druid 3\n-# Played by <@d-jonas>\n▰▰▰▰▰▰▰▰▰▰ 21/21 HP',
        { rule: 'gap' },
        {
          text: '**Fenwick** · Fighter 3\n-# Played by <@d-ravi>\n▰▰▰▰▰▰▰▰▰▱ 28/31 HP · `Poisoned`',
          thumb: 'https://cdn.discordapp.com/avatars/9/ravi.png',
          alt: 'Fenwick portrait',
        },
        { rule: 'gap' },
        '**Willow** · Wizard 3\n-# Played by <@d-leena> · stepped away <t:1700000300:R>\n▰▰▰▰▰▰▰▰▰▰ 17/17 HP',
      ],
      footer: 'Every @name signed in with Discord · 3 at the table, 1 away',
      action: { label: 'Join the table', url: 'https://table.example/join/AB2CD3' },
    })
    expect(spec.thumb).toBeUndefined()
  })

  it('reads in a fight: the round heads it, turn order on top, the current turn marked', () => {
    const entries = [
      { key: 'e1', name: 'Nettle', kind: 'pc' as const, identityId: 'id-aino', initiative: 19 },
      { key: 'e2', name: 'Fenwick', kind: 'pc' as const, identityId: 'id-ravi', initiative: 17 },
      { key: 'e3', name: 'Goblins', kind: 'npc' as const, initiative: 12 },
      { key: 'e4', name: 'Moss', kind: 'pc' as const, identityId: 'id-jonas', initiative: 9 },
      { key: 'e5', name: 'Willow', kind: 'pc' as const, identityId: 'id-leena', initiative: 6 },
    ]
    const spec = liveSessionBoard({
      ...base,
      profileOf,
      live: live([nettle, moss, fenwick(21), willow], { round: 2, turn: 1, startedAt: FIGHT, entries }),
    })
    expect(spec.eyebrow).toBe('Live · Testing 01 · Goblin Warren')
    expect(spec.header).toBe('Round 2')
    expect(spec.subhead).toBe("**Fenwick's turn** · DM <@dm-1> · fight started <t:1700000600:R>")
    expect(spec.blocks).toEqual([
      'Nettle › **Fenwick** › Goblins › Moss › Willow',
      { rule: 'line' },
      {
        text: '**Nettle** · Rogue 3\n-# Played by <@d-aino>\n▰▰▰▰▰▰▱▱▱▱ 14/22 HP',
        thumb: 'https://www.dndbeyond.com/avatars/nettle.png',
        alt: 'Nettle portrait',
      },
      { rule: 'line' },
      {
        text: '### Fenwick · their turn\n-# Fighter 3 · played by <@d-ravi>\n▰▰▰▰▰▰▰▱▱▱ 21/31 HP · `Poisoned`',
        thumb: 'https://cdn.discordapp.com/avatars/9/ravi.png',
        alt: 'Fenwick portrait',
      },
      { rule: 'line' },
      // Enemies by name only.
      "**Goblins**\n-# The DM's turn",
      { rule: 'gap' },
      '**Moss** · Druid 3\n-# Played by <@d-jonas>\n▰▰▰▰▰▰▰▰▰▰ 21/21 HP',
      { rule: 'gap' },
      '**Willow** · Wizard 3\n-# Played by <@d-leena> · stepped away <t:1700000300:R>\n▰▰▰▰▰▰▰▰▰▰ 17/17 HP',
    ])
    expect(spec.footer).toBe('Next: Goblins, then Moss · every @name signed in with Discord')
    expect(spec.action).toEqual({ label: 'Join the table', url: 'https://table.example/join/AB2CD3' })
  })

  it('reads class and level from the linked sheet first, the bot record second, and a bare level last', () => {
    const withSheet = (name: string, extra: Partial<NonNullable<SeatView['character']>>): SeatView =>
      seat('ravi', name, null, { character: { name, conditions: [], ...extra } })
    const board = (s: SeatView) => liveSessionBoard({ ...base, profileOf, live: live([s]) }).blocks
    // The sheet wins over the bot's own record (Fenwick is a Fighter 3 there).
    expect(board(withSheet('Fenwick', { classes: 'Paladin 4 / Warlock 1', level: 5 }))).toEqual([
      '**Fenwick** · Paladin 4 / Warlock 1\n-# Played by <@d-ravi>',
    ])
    // A sheet that names no class leaves the bot's record in place.
    expect(board(withSheet('Fenwick', { level: 5 }))).toEqual(['**Fenwick** · Fighter 3\n-# Played by <@d-ravi>'])
    // With no record either, the sheet's level still shows.
    expect(board(withSheet('Stranger', { level: 5 }))).toEqual(['**Stranger** · Level 5\n-# Played by <@d-ravi>'])
  })

  it('reads a guest as played by a guest, and claims no sign-in for them', () => {
    const guest: SeatView = { identityId: 'id-g', name: 'Bram', connected: true, character: { name: 'Bramble', conditions: [] } }
    const spec = liveSessionBoard({ ...base, live: live([guest]) })
    expect(spec.blocks).toEqual(['**Bramble**\n-# Played by a guest'])
    expect(spec.footer).toBe('1 at the table')
  })

  it('leaves the hit points off a token that hides them, conditions still shown', () => {
    const hidden = seat('ravi', 'Fenwick', null, { character: { name: 'Fenwick', conditions: ['poisoned', 'prone'] } })
    expect(liveSessionBoard({ ...base, profileOf, live: live([hidden]) }).blocks).toEqual([
      '**Fenwick** · Fighter 3\n-# Played by <@d-ravi>\n`Poisoned` `Prone`',
    ])
    expect(text(liveSessionBoard({ ...base, live: live([hidden]) }))).not.toContain('HP')
  })

  it('says when a member is seated but has no character on the map yet', () => {
    const bare: SeatView = { identityId: moss.identityId, name: moss.name, discord: moss.discord, connected: true }
    expect(liveSessionBoard({ ...base, live: live([bare]) }).blocks).toEqual([
      '**jonas**\n-# No character yet · played by <@d-jonas>',
    ])
  })

  it('falls back to one line each after seven players, and never outgrows one message', () => {
    const many = Array.from({ length: 12 }, (_, i) =>
      seat(`p${i + 1}`, `Hero ${i + 1}`, [10, 10], {
        discord: { id: `d-p${i + 1}`, name: `p${i + 1}`, avatar: `https://cdn.discordapp.com/avatars/${i}/a.png` },
        ...(i === 11 ? { connected: false } : {}),
      }),
    )
    const spec = liveSessionBoard({ ...base, live: live(many) })
    const blocks = spec.blocks ?? []
    expect(blocks.filter((b) => typeof b === 'object' && 'thumb' in b)).toHaveLength(7)
    expect(blocks.at(-1)).toBe(
      [
        '**Hero 8** · 10/10 HP · <@d-p8>',
        '**Hero 9** · 10/10 HP · <@d-p9>',
        '**Hero 10** · 10/10 HP · <@d-p10>',
        '**Hero 11** · 10/10 HP · <@d-p11>',
        '**Hero 12** · 10/10 HP · <@d-p12> _away_',
      ].join('\n'),
    )
    expect(blocks.at(-2)).toEqual({ rule: 'line' })
    expect(componentCount(spec)).toBeLessThanOrEqual(MAX_COMPONENTS)

    // And in a fight, where enemies take room too, it gives up portraits before it breaks.
    const entries = [
      ...many.map((p, i) => ({ key: `e${i}`, name: p.character!.name, kind: 'pc' as const, identityId: p.identityId, initiative: 20 - i })),
      ...Array.from({ length: 6 }, (_, i) => ({ key: `g${i}`, name: `Goblin ${i + 1}`, kind: 'npc' as const, initiative: 3 })),
    ]
    const fight = liveSessionBoard({ ...base, live: live(many, { round: 1, turn: 0, startedAt: FIGHT, entries }) })
    expect(componentCount(fight)).toBeLessThanOrEqual(MAX_COMPONENTS)
    expect(() => container(fight)).not.toThrow()
    expect(text(fight)).toContain('Goblin 6')
  })

  it('names the DM without notifying them, and says so plainly when the table is empty', () => {
    const spec = liveSessionBoard({ ...base, live: { ...live([]), sceneName: null, sceneId: null } })
    expect(spec.noPing).toBe(true)
    expect(spec.header).toBe('The DM is still setting the stage')
    expect(spec.blocks).toEqual(['_The benches are empty. First one in picks the good chair._'])
    expect(spec.footer).toBeUndefined()
  })
})

describe('recap embeds', () => {
  it('reports scenes, doors, duration, players and the world date', () => {
    const spec = sessionRecapCard('The Sunken Keep', recap, 1_700_000_000_000)
    const body = text(spec)
    expect(spec.subhead).toBe('Played **2h 13m** · closed <t:1700000000:R>')
    expect(body).toContain('Cragmaw Hideout → The Vault')
    expect(body).toContain('**Doors opened** · 4')
    expect(body).toContain('**Peak table** · 3 players')
    expect(body).toContain('**Time at the table** · 2h 13m')
    expect(body).toContain('> Zed')
    expect(body).toContain('Day 37 — The Long Winter')
  })

  it('reuses the same body for "Previously on…", dated only when the row was closed', () => {
    const spec = previouslyOnCard('The Sunken Keep', recap, 1_700_000_000_000)
    expect(spec.header).toBe('Previously on…')
    expect(spec.subhead).toBe('Last session <t:1700000000:R>')
    expect(text(spec)).toContain('Cragmaw Hideout → The Vault')
    expect(previouslyOnCard('The Sunken Keep', recap, null).subhead).toBeUndefined()
  })

  it('leaves the closed board a stub, not a second copy of the recap', () => {
    const spec = sessionClosedBoard('The Sunken Keep', recap)
    expect(spec.header).toBe('The table has closed')
    const body = text(spec)
    expect(body).toContain('Played **2h 13m**. The recap is posted below.')
    expect(body).not.toContain('Cragmaw Hideout')
  })

  it('does not pretend an empty table had scenes or players', () => {
    const body = text(
      sessionRecapCard(
        'The Sunken Keep',
        {
          scenes: [],
          doorsOpened: 0,
          durationMs: 0,
          players: [],
          peakPlayers: 0,
          calendarLine: 'Day 1',
        },
        1_700_000_000_000,
      ),
    )
    expect(body).toContain('never left the doorstep')
    expect(body).toContain('Nobody sat down')
    expect(body).toContain('**Peak table** · 0 players')
  })
})

describe('the DM\'s own replies', () => {
  it('card 4: names the campaign, both places to look, and takes the DM in as the DM', () => {
    expect(
      sessionStartedReply('Testing 01', 'player-chan', 'dm-chan', 'https://table.example/host?signin=abc'),
    ).toEqual({
      accent: TONE.live,
      eyebrow: 'Session · Testing 01',
      header: 'The table is open',
      blocks: [
        'Players join from the board in <#player-chan> and sign in with Discord.\nEverything that happens at the table is written to a thread in <#dm-chan>.',
      ],
      action: { label: 'Open the table', url: 'https://table.example/host?signin=abc' },
    })
    expect(text(sessionEndedReply(recap, 'player-chan'))).toBe(
      'Session\n**Table closed** after 2h 13m.\nThe recap is posted in <#player-chan>.',
    )
  })
})
