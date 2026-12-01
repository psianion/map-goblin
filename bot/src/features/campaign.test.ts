import { describe, expect, it } from 'vitest'
import { campaignChoices, campaignSetupConfirmation, NEW_CAMPAIGN, readCampaignDraft } from './campaign'
import { cardText } from '../lib/card'
import type { CampaignInput } from '../db/stores'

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
