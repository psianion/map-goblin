import { describe, expect, it } from 'vitest'
import {
  BEYOND20_URL,
  campaignChoices,
  campaignInvitationCard,
  campaignSetupConfirmation,
  MAX_INVITATION_MESSAGE,
  NEW_CAMPAIGN,
  readCampaignDraft,
  readCampaignInvitationMessage,
} from './campaign'
import { cardText, componentCount, MAX_COMPONENTS, TONE } from '../lib/card'
import type { Campaign, CampaignInput } from '../db/stores'

const input: CampaignInput = {
  goblinCampaignId: 'camp-1',
  name: 'Testing 01',
  channelId: 'chan-1',
  dmChannelId: 'dm-1',
  roleId: 'role-1',
  dmDiscordId: 'dm-user-1',
}

const ids = new Map([
  ['session', '111'],
  ['campaign', '222'],
])

describe('readCampaignDraft', () => {
  const typed = { name: ' The Sunken Keep ', campaign: NEW_CAMPAIGN }

  it('trims the name and reads the pick: a new campaign, or one the table already has', () => {
    expect(readCampaignDraft(typed)).toEqual({ name: 'The Sunken Keep', pick: NEW_CAMPAIGN })
    expect(readCampaignDraft({ ...typed, campaign: '18358431-cfeb-46c8-b72b-9a9ac33f0eb8' })).toEqual({
      name: 'The Sunken Keep',
      pick: '18358431-cfeb-46c8-b72b-9a9ac33f0eb8',
    })
  })

  it('refuses a name that would not fit and a pick the form could never have offered', () => {
    expect(() => readCampaignDraft({ ...typed, name: '' })).toThrow(/needs a name/)
    expect(() => readCampaignDraft({ ...typed, name: 'a'.repeat(61) })).toThrow(/61 characters/)
    // `:` is the custom-id separator, and a space is never part of one.
    for (const campaign of ['', 'camp:9', 'not an id', 'x'.repeat(61)])
      expect(() => readCampaignDraft({ ...typed, campaign })).toThrow(/Pick a campaign/)
  })
})

describe('campaignChoices', () => {
  const listed = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, name: `Campaign ${i}`, createdAt: 0, updatedAt: i }))

  it('offers "New campaign" first, then the most recently played, inside a select’s 25', () => {
    const choices = campaignChoices(listed)
    expect(choices).toHaveLength(25)
    expect(choices[0]).toEqual({ label: 'New campaign', value: NEW_CAMPAIGN, default: true })
    expect(choices[1]).toEqual({ label: 'Campaign 29', value: 'c29' })
  })

  it('keeps the campaign this channel already runs in the list, and picks it', () => {
    const choices = campaignChoices(listed, 'c0')
    expect(choices).toHaveLength(25)
    expect(choices.find((c) => c.default)).toEqual({ label: 'Campaign 0', value: 'c0', default: true })
    expect(choices[0]).toEqual({ label: 'New campaign', value: NEW_CAMPAIGN })
  })
})

describe('campaignSetupConfirmation — card 5', () => {
  it('says what each channel is for, the role once, and the one next step', () => {
    const spec = campaignSetupConfirmation(
      { ...input, roleId: 'guild-1' },
      { commandIds: ids, guildId: 'guild-1', viewerId: 'dm-user-1' },
    )
    expect(spec).toEqual({
      eyebrow: 'Campaign',
      header: 'Testing 01 is ready',
      subhead: 'DM <@dm-user-1>',
      blocks: [
        [
          '**Players** meet in <#chan-1>. The live board goes up there when a session starts.',
          "**Only you** see <#dm-1>. The table's running record goes there.",
          '**Who can join:** @everyone',
        ].join('\n'),
        { rule: 'line' },
        "When you're ready to play, run </session start:111>.\n-# To change channels or who can join, use </campaign settings:222>.",
      ],
    })
    // No id, and no thumbnail.
    expect(cardText(spec)).not.toContain('camp-1')
    expect(spec.thumb).toBeUndefined()
  })

  it('names a narrower role by mention, and links the D&D Beyond page only when there is one', () => {
    const text = cardText(campaignSetupConfirmation(input, { commandIds: ids, guildId: 'guild-1' }))
    expect(text).toContain('**Who can join:** <@&role-1>')
    expect(text).not.toContain('D&D Beyond')
    const linked = campaignSetupConfirmation({ ...input, ddbUrl: 'https://www.dndbeyond.com/campaigns/1' }, { commandIds: ids })
    expect(cardText(linked)).toContain('https://www.dndbeyond.com/campaigns/1')
  })

  it('says only the DM sees the DM channel when someone else ran setup', () => {
    const text = cardText(campaignSetupConfirmation(input, { commandIds: ids, viewerId: 'admin-7' }))
    expect(text).toContain("**Only the DM** sees <#dm-1>. The table's running record goes there.")
    expect(text).not.toContain('Only you')
  })

  it('prints the commands as code until their ids are known', () => {
    const text = cardText(campaignSetupConfirmation(input, { commandIds: new Map() }))
    expect(text).toContain('run `/session start`.')
    expect(text).toContain('use `/campaign settings`.')
  })
})

describe('readCampaignInvitationMessage', () => {
  it('trims the message, reads blank as none, and refuses one that would not fit', () => {
    expect(readCampaignInvitationMessage({ message: '  Bring snacks.  ' })).toBe('Bring snacks.')
    expect(readCampaignInvitationMessage({ message: '   ' })).toBeNull()
    expect(readCampaignInvitationMessage({})).toBeNull()
    expect(() => readCampaignInvitationMessage({ message: 'a'.repeat(MAX_INVITATION_MESSAGE + 1) })).toThrow(
      /1001 characters/,
    )
  })
})

describe('campaignInvitationCard', () => {
  const NOW = Date.UTC(2026, 11, 20, 12)
  const NEXT = Date.UTC(2026, 11, 27, 19)
  const keep: Campaign = {
    ...input,
    name: 'The Sunken Keep',
    nextSessionAt: null,
    serviceToken: null,
    playerToken: null,
    ddbUrl: null,
  }
  const ddb = 'https://www.dndbeyond.com/campaigns/join/1234567'
  const invitation = (over: Partial<Parameters<typeof campaignInvitationCard>[0]> = {}) =>
    campaignInvitationCard({ campaign: keep, message: null, now: NOW, ...over })

  it('heads the card with the campaign and names the DM without notifying them', () => {
    const spec = invitation({ thumb: 'attachment://thumb-campaign.png' })
    expect(spec).toMatchObject({ eyebrow: 'Invitation', header: 'The Sunken Keep', subhead: 'Run by <@dm-user-1>', noPing: true })
    expect(spec.pingRole).toBeUndefined()
    expect(cardText(spec)).not.toContain('camp-1')
  })

  it('shows the cover across the top and no tile beside the header when the campaign has one', () => {
    const spec = invitation({ cover: 'attachment://campaign-cover.png', thumb: 'attachment://thumb-campaign.png' })
    expect(spec.cover).toEqual({ url: 'attachment://campaign-cover.png', alt: 'The Sunken Keep cover' })
    expect(spec.media).toBeUndefined()
    expect(spec.thumb).toBeUndefined()
  })

  it('without a cover, carries the parchment tile beside the header and no picture above it', () => {
    const spec = invitation({ thumb: 'attachment://thumb-campaign.png' })
    expect(spec.thumb).toBe('attachment://thumb-campaign.png')
    expect(spec.cover).toBeUndefined()
    expect(spec.media).toBeUndefined()
  })

  it('links D&D Beyond only when a link is stored', () => {
    const linked = invitation({ campaign: { ...keep, ddbUrl: ddb } })
    expect(linked.blocks).toContainEqual({
      text: '**Join the campaign on D&D Beyond**, so your character sheet is part of it.',
      link: { label: 'D&D Beyond', url: ddb },
    })
    expect(cardText(invitation())).not.toContain('D&D Beyond')
  })

  it('always names Beyond20 as optional, linked to its own page', () => {
    expect(invitation().blocks).toContainEqual({
      text: "-# Optional · the Beyond20 browser extension sends your sheet's rolls to the table.",
      link: { label: 'Beyond20', url: BEYOND20_URL },
    })
  })

  it('with a table open: says so, links the live join link, and reads as live', () => {
    const spec = invitation({ joinUrl: 'https://table.example/join/AB2CD3' })
    expect(spec.blocks).toContainEqual({
      text: '**The table is open.** Come in whenever you are ready.',
      link: { label: 'Join the table', url: 'https://table.example/join/AB2CD3' },
    })
    expect(spec.accent).toBe(TONE.live)
  })

  it('with no table open: says where the link will come, and carries no dead link', () => {
    const spec = invitation()
    expect(spec.blocks).toContain(
      '**The table** opens when the DM starts a session. The join link will be posted in this channel.',
    )
    expect(cardText(spec)).not.toContain('Join the table')
    expect(cardText(spec)).not.toContain('/join/')
    expect(spec.accent).toBe(TONE.ink)
  })

  it("quotes the DM's message when there is one, and leaves it out when there is not", () => {
    expect(invitation({ message: 'Session zero is Friday.\nBring a level 3 character.' }).blocks).toContain(
      '> Session zero is Friday.\n> Bring a level 3 character.',
    )
    expect(invitation().blocks?.some((block) => typeof block === 'string' && block.startsWith('>'))).toBe(false)
  })

  it('shows the next session as a Discord timestamp, and nothing for none or one already past', () => {
    const at = Math.floor(NEXT / 1000)
    expect(invitation({ campaign: { ...keep, nextSessionAt: NEXT } }).blocks).toContain(
      `**Next session** · <t:${at}:F> · <t:${at}:R>`,
    )
    expect(cardText(invitation())).not.toContain('Next session')
    expect(cardText(invitation({ campaign: { ...keep, nextSessionAt: NOW - 1 } }))).not.toContain('Next session')
  })

  it('calls the member role only when one is handed in, and otherwise pings nobody', () => {
    const called = invitation({ pingRole: 'role-1' })
    expect(called.blocks?.[0]).toBe("<@&role-1>, you're invited to play.")
    expect(called).toMatchObject({ noPing: true, pingRole: 'role-1' })

    const quiet = invitation()
    expect(quiet.blocks?.[0]).toBe("You're invited to play.")
    expect(cardText(quiet)).not.toContain('<@&')
    expect(cardText(quiet)).not.toContain('@everyone')
    expect(quiet.pingRole).toBeUndefined()
  })

  it('fits in one message with everything on it', () => {
    const full = invitation({
      campaign: { ...keep, ddbUrl: ddb, nextSessionAt: NEXT },
      message: 'Welcome.',
      cover: 'attachment://campaign-cover.png',
      joinUrl: 'https://table.example/join/AB2CD3',
      pingRole: 'role-1',
    })
    expect(componentCount(full)).toBeLessThanOrEqual(MAX_COMPONENTS)
  })
})
