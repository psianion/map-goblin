// Pure reply formatting for `/campaign setup`. The upsert itself is one store call in
// command-registry.ts — nothing here touches the DB or discord.js.

import type { CampaignInput } from '../db/stores'
import type { GoblinCampaign } from '../goblin/rest'
import { userInput } from '../lib/errors'
import { slashMention, type ContainerSpec } from '../lib/card'

/** Long enough for a campaign name, short enough to head a card. */
export const MAX_CAMPAIGN_NAME = 60

/** The setup form's "start one" answer. No campaign id the server mints looks like it. */
export const NEW_CAMPAIGN = 'new'

/** A string select holds 25 options, and "New campaign" is one of them. */
const MAX_CHOICES = 25

export interface CampaignChoice {
  label: string
  value: string
  default?: boolean
}

/**
 * What the setup form offers: "New campaign", then the table's campaigns by name, most recently
 * changed first. The campaign this channel already runs is always among them, and picked, so
 * re-running setup lands on the same campaign rather than a second one.
 */
export function campaignChoices(campaigns: GoblinCampaign[], currentId?: string): CampaignChoice[] {
  const recent = [...campaigns].sort((a, b) => b.updatedAt - a.updatedAt)
  let shown = recent.slice(0, MAX_CHOICES - 1)
  const current = currentId ? recent.find((c) => c.id === currentId) : undefined
  if (current && !shown.includes(current)) shown = [...shown.slice(0, MAX_CHOICES - 2), current]
  return [
    { label: 'New campaign', value: NEW_CAMPAIGN, ...(current ? {} : { default: true }) },
    ...shown.map((c) => ({
      label: (c.name || 'Untitled campaign').slice(0, 100),
      value: c.id,
      ...(c === current ? { default: true } : {}),
    })),
  ]
}

/** The typed name and the picked campaign of the `/campaign setup` form, checked at the trust
 * boundary. The id ends up inside an owner-stamped custom id, where `:` is the separator and 100
 * characters is the whole budget — so its shape is settled here rather than at the send that would fail. */
export function readCampaignDraft(fields: Record<string, string>): { name: string; pick: string } {
  const name = (fields.name ?? '').trim()
  const pick = (fields.campaign ?? '').trim()
  if (!name) throw userInput('A campaign needs a name.')
  if (name.length > MAX_CAMPAIGN_NAME)
    throw userInput(`That name is ${name.length} characters — keep it to ${MAX_CAMPAIGN_NAME}.`)
  if (!/^[^\s:]{1,60}$/.test(pick)) throw userInput('Pick a campaign from the list, or "New campaign".')
  return { name, pick }
}

/** A campaign that already holds one or more of the channels a setup asked for. */
export interface ChannelHolder {
  name: string
  channelIds: string[]
}

/** The question a setup collision asks before anything moves. Channels are mentions, so
 * Discord shows their names. */
export function campaignMoveQuestion(newName: string, holders: ChannelHolder[]): ContainerSpec {
  const mentions = (ids: string[]): string => ids.map((id) => `<#${id}>`).join(' and ')
  const held = holders
    .map((h) => `${mentions(h.channelIds)} ${h.channelIds.length > 1 ? 'belong' : 'belongs'} to **${h.name}**`)
    .join(' and ')
  const total = holders.reduce((sum, h) => sum + h.channelIds.length, 0)
  return {
    eyebrow: 'Campaign setup',
    blocks: [
      `${held}.\nMove ${total === 1 ? 'it' : 'them'} to **${newName}**?`,
      `-# The other campaign keeps its history and loses the link until you set it up again.`,
    ],
  }
}

/** The registration landed; finishing it on the table did not (plan §11 M5). Says so plainly,
 * because the fix is to run the same command again — not to undo anything. */
export function campaignSetupTokenFailure(campaign: CampaignInput): string {
  return [
    `**${campaign.name}** is saved, but I couldn't finish setting it up on the table.`,
    'Nothing is lost — run `/campaign setup` again once the table is back.',
  ].join('\n')
}

export interface ConfirmationOptions {
  /** Deployed command ids, so the next step is a chip to click. */
  commandIds: ReadonlyMap<string, string>
  /** The server's id, which is also its @everyone role's. */
  guildId?: string | null
  headline?: string
  /** Who ran the command and reads the card. Unless it is the DM, the DM channel is "the DM's". */
  viewerId?: string
}

/**
 * Card 5: each channel by what it is for, who may join (once, as Discord names it), and the one
 * next step. No id: nothing here is for the machine.
 */
export function campaignSetupConfirmation(campaign: CampaignInput, options: ConfirmationOptions): ContainerSpec {
  const everyone = !!options.guildId && campaign.roleId === options.guildId
  const mention = (command: string): string => slashMention(options.commandIds, command)
  const onlyWho = options.viewerId === campaign.dmDiscordId ? '**Only you** see' : '**Only the DM** sees'
  return {
    eyebrow: 'Campaign',
    header: options.headline ?? `${campaign.name} is ready`,
    subhead: `DM <@${campaign.dmDiscordId}>`,
    blocks: [
      [
        `**Players** meet in <#${campaign.channelId}>. The live board goes up there when a session starts.`,
        `${onlyWho} <#${campaign.dmChannelId}>. The table's running record goes there.`,
        `**Who can join:** ${everyone ? '@everyone' : `<@&${campaign.roleId}>`}`,
        ...(campaign.ddbUrl ? [`**D&D Beyond** · [the campaign page](${campaign.ddbUrl})`] : []),
      ].join('\n'),
      { rule: 'line' },
      `When you're ready to play, run ${mention('session start')}.\n-# To change channels or who can join, use ${mention('campaign settings')}.`,
    ],
  }
}
