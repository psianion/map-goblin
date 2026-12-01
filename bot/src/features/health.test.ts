import { describe, expect, it } from 'vitest'
import { HEALTH_ACCENT_BAD, HEALTH_ACCENT_OK, statusCard, tableHost, type StatusInput } from './health'
import { cardText } from '../lib/card'
import type { TableHealth } from '../goblin/live-session'

const NOW = 1_700_000_000_000
const MINUTE = 60_000

const table: TableHealth = {
  campaignId: 'camp-1',
  joinUrl: 'https://table.goodgobl.in/join/AB2CD3',
  campaignName: 'Testing 01',
  sceneName: 'Goblin Warren',
  players: 3,
  seats: 4,
  dmConnected: true,
  connected: true,
  attempts: 0,
  startedAt: NOW - 44 * MINUTE,
}

const base: StatusInput = {
  tableHost: 'table.goodgobl.in',
  tableUp: true,
  downSince: null,
  campaign: { name: 'Testing 01', setUp: true },
  table,
  commandIds: new Map([['ping', '333']]),
  now: NOW,
}

describe('statusCard — card 6', () => {
  it('reads healthy as four plain lines, one per thing a DM cares about', () => {
    const card = statusCard(base)
    expect(card).toEqual({
      accent: HEALTH_ACCENT_OK,
      eyebrow: 'Status · Testing 01',
      header: 'Ready to play',
      subhead: 'Checked <t:1700000000:R>',
      blocks: [
        [
          '**Discord** · connected',
          '**The table** · table.goodgobl.in is up',
          '**Campaign** · Testing 01 is set up',
          '**Session** · open for 44 minutes · 3 of 4 players at the table',
        ].join('\n'),
      ],
    })
  })

  it("names what is wrong when the table can't be reached, and what that means for the players", () => {
    const card = statusCard({ ...base, tableUp: false, downSince: NOW - 5 * MINUTE })
    expect(card).toEqual({
      accent: HEALTH_ACCENT_BAD,
      eyebrow: 'Status · Testing 01',
      header: "The table can't be reached",
      subhead: "table.goodgobl.in isn't answering. Players can't join or see the map until it's back.",
      blocks: [
        [
          '**Discord** · connected',
          '**The table** · not answering since <t:1699999700:t>',
          '**Campaign** · Testing 01 is set up',
          '**Session** · open, but players are cut off',
        ].join('\n'),
      ],
      footer: 'Run </ping:333> again in a minute to check.',
    })
  })

  it('says so when no session is open, or the channel has no campaign', () => {
    const quiet = cardText(statusCard({ ...base, table: undefined }))
    expect(quiet).toContain('**Session** · none open right now')
    const elsewhere = statusCard({ ...base, campaign: null, table: undefined })
    expect(elsewhere.eyebrow).toBe('Status')
    expect(cardText(elsewhere)).toContain('**Campaign** · none in this channel')
    const unfinished = cardText(statusCard({ ...base, campaign: { name: 'Testing 01', setUp: false } }))
    expect(unfinished).toContain("**Campaign** · Testing 01 isn't finished — run `/campaign setup` again")
  })

  it('never shows an address, a port, memory, versions or a build', () => {
    const all = [statusCard(base), statusCard({ ...base, tableUp: false, downSince: NOW })].map(cardText).join('\n')
    expect(all).not.toMatch(/https?:|127\.0\.0\.1|:\d{4}\b|MB|node|build|seat|observer|db\b/i)
  })

  it('names the table by its public host only', () => {
    expect(tableHost('https://table.goodgobl.in/')).toBe('table.goodgobl.in')
    expect(tableHost('http://localhost:5602')).toBe('localhost:5602')
  })
})
