import { describe, expect, it } from 'vitest'
import { campaignBanner, coverBanner, coverType } from './cover'
import type { GoblinRest } from './rest'
import { openDb } from '../db/db'
import { createCampaigns, type Campaign } from '../db/stores'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBPVP8 ')])
const GIF = Buffer.from('GIF89a......')

/** A seat shaped the way the game server signs one, a week from expiry, so no mint is needed. */
const seat = (label: string): string =>
  `${Buffer.from(JSON.stringify({ exp: Date.now() + 7 * 24 * 60 * 60 * 1000 })).toString('base64url')}.${label}`

const unused = (): never => {
  throw new Error('not used in this test')
}

function harness(getCover: GoblinRest['getCover'], tokens: 'fresh' | 'none' = 'fresh') {
  const campaigns = createCampaigns(openDb(':memory:'))
  campaigns.upsert({
    goblinCampaignId: 'camp-1',
    name: 'The Sunken Keep',
    channelId: 'player-chan',
    dmChannelId: 'dm-chan',
    dmDiscordId: 'dm-1',
    roleId: 'role-1',
  })
  const campaign: Campaign =
    tokens === 'fresh' ? campaigns.setTokens('camp-1', seat('dm'), seat('player')) : campaigns.byId('camp-1')!
  const asked: string[] = []
  const goblin: GoblinRest = {
    // A campaign with no seats has to mint first; here the table refuses, as a down one would.
    mintServiceToken: () => Promise.reject(new Error('ECONNREFUSED')),
    getScenes: unused,
    openSession: unused,
    endSession: unused,
    getMap: unused,
    getAsset: unused,
    health: unused,
    listCampaigns: unused,
    createCampaign: unused,
    linkDiscord: unused,
    dmLink: unused,
    requestView: unused,
    closingPicture: unused,
    getCover: async (token, campaignId) => {
      asked.push(`${token.split('.')[1]}/${campaignId}`)
      return getCover(token, campaignId)
    },
    setCover: unused,
    baseUrl: 'http://goblin.test',
  }
  return { campaign, asked, deps: { goblin, goblinAdminPass: 'admin-pass', campaigns } }
}

describe('coverType', () => {
  it('reads png, jpeg and webp off the bytes, and nothing else', () => {
    expect(coverType(PNG)).toEqual({ mime: 'image/png', ext: 'png' })
    expect(coverType(JPEG)).toEqual({ mime: 'image/jpeg', ext: 'jpg' })
    expect(coverType(WEBP)).toEqual({ mime: 'image/webp', ext: 'webp' })
    for (const other of [GIF, Buffer.from('%PDF-1.7'), Buffer.alloc(0)]) expect(coverType(other)).toBeUndefined()
  })
})

describe('coverBanner', () => {
  it('names the attachment after the picture it is', () => {
    expect(coverBanner(JPEG)).toMatchObject({ url: 'attachment://campaign-cover.jpg', file: { name: 'campaign-cover.jpg' }, cover: true })
    expect(coverBanner(GIF)).toBeUndefined()
  })
})

describe('campaignBanner', () => {
  it("is the campaign's cover when the server has one, read with the DM seat", async () => {
    const { campaign, asked, deps } = harness(async () => ({ bytes: PNG, mime: 'image/png' }))
    const banner = await campaignBanner(campaign, deps)
    expect(asked).toEqual(['dm/camp-1'])
    expect(banner).toMatchObject({ cover: true, url: 'attachment://campaign-cover.png', file: { name: 'campaign-cover.png' } })
    expect([...banner.file.data]).toEqual([...PNG])
  })

  it('is the parchment tile when the campaign has no cover', async () => {
    const { campaign, deps } = harness(async () => null)
    expect(await campaignBanner(campaign, deps)).toMatchObject({
      cover: false,
      url: 'attachment://thumb-campaign.png',
      file: { name: 'thumb-campaign.png' },
    })
  })

  it('falls back to the tile when reading the cover fails, never throwing', async () => {
    const down = harness(() => Promise.reject(new Error('ECONNREFUSED')))
    expect(await campaignBanner(down.campaign, down.deps)).toMatchObject({ cover: false, url: 'attachment://thumb-campaign.png' })

    // The seat cannot even be minted: no cover is asked for, and the card still gets its tile.
    const noSeat = harness(async () => ({ bytes: PNG, mime: 'image/png' }), 'none')
    expect(await campaignBanner(noSeat.campaign, noSeat.deps)).toMatchObject({ cover: false })
    expect(noSeat.asked).toEqual([])

    // Bytes that are not a picture a card can show.
    const odd = harness(async () => ({ bytes: GIF, mime: 'image/gif' }))
    expect(await campaignBanner(odd.campaign, odd.deps)).toMatchObject({ cover: false })
  })
})
