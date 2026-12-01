// Pure assembly for /ping — card 6, worded for a DM: Discord, the table by its public address,
// the campaign, the session. command-registry.ts gathers the facts (and writes the machine
// details to the log instead); nothing in this file talks to Discord or the server.

import { slashMention, TONE, type ContainerSpec } from '../lib/card'
import type { TableHealth } from '../goblin/live-session'

export const HEALTH_ACCENT_OK = TONE.live
export const HEALTH_ACCENT_BAD = TONE.alert

export interface StatusInput {
  /** The table's public address, host only — `table.goodgobl.in`. */
  tableHost: string
  /** The table's health route answered. */
  tableUp: boolean
  /** When the table was first found not answering, while it still is. */
  downSince: number | null
  /** The campaign this channel runs, if any; `setUp` once the bot holds its seats. */
  campaign: { name: string; setUp: boolean } | null
  /** That campaign's open session, when one is running. */
  table?: TableHealth
  commandIds: ReadonlyMap<string, string>
  now?: number
}

/** `https://table.goodgobl.in/` → `table.goodgobl.in`: how the table is named to people. */
export function tableHost(publicTableUrl: string): string {
  try {
    return new URL(publicTableUrl).host
  } catch {
    return publicTableUrl
  }
}

/** "44 minutes", "2 hours 5 minutes" — said, not abbreviated. */
function spoken(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'under a minute'
  const unit = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return unit(minutes, 'minute')
  return rest === 0 ? unit(hours, 'hour') : `${unit(hours, 'hour')} ${unit(rest, 'minute')}`
}

function sessionLine(input: StatusInput, now: number): string {
  const table = input.table
  if (!table) return '**Session** · none open right now'
  if (!input.tableUp) return '**Session** · open, but players are cut off'
  const seated = `${table.players} of ${table.seats} player${table.seats === 1 ? '' : 's'} at the table`
  return `**Session** · open for ${spoken(now - table.startedAt)} · ${seated}`
}

function campaignLine(campaign: StatusInput['campaign']): string {
  if (!campaign) return '**Campaign** · none in this channel'
  return campaign.setUp
    ? `**Campaign** · ${campaign.name} is set up`
    : `**Campaign** · ${campaign.name} isn't finished — run \`/campaign setup\` again`
}

export function statusCard(input: StatusInput): ContainerSpec {
  const now = input.now ?? Date.now()
  const stamp = (ms: number, style: 't' | 'R'): string => `<t:${Math.floor(ms / 1000)}:${style}>`
  const lines = [
    '**Discord** · connected',
    input.tableUp
      ? `**The table** · ${input.tableHost} is up`
      : `**The table** · not answering since ${stamp(input.downSince ?? now, 't')}`,
    campaignLine(input.campaign),
    sessionLine(input, now),
  ].join('\n')
  return {
    accent: input.tableUp ? HEALTH_ACCENT_OK : HEALTH_ACCENT_BAD,
    eyebrow: input.campaign ? `Status · ${input.campaign.name}` : 'Status',
    header: input.tableUp ? 'Ready to play' : "The table can't be reached",
    subhead: input.tableUp
      ? `Checked ${stamp(now, 'R')}`
      : `${input.tableHost} isn't answering. Players can't join or see the map until it's back.`,
    blocks: [lines],
    ...(input.tableUp ? {} : { footer: `Run ${slashMention(input.commandIds, 'ping')} again in a minute to check.` }),
  }
}
