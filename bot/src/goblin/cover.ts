// The campaign's cover: one wide picture the game server keeps per campaign, shown on the
// bot's campaign cards. Read fresh for every card, because the table site can change or remove
// it at any time. A card never fails over a picture — anything that goes wrong reading the
// cover gives the parchment tile instead.

import type { Campaign } from '../db/stores'
import { log } from '../lib/log'
import type { AttachedFile } from '../lib/ui'
import { placeholderThumb } from '../render/placeholder'
import { freshSeats, type SeatDeps } from './seat'

/** The game server's own cap on a cover. */
export const MAX_COVER_BYTES = 2 * 1024 * 1024

/** What a picture is, read off its first bytes — the server decides the same way, so a file's
 * name or declared type counts for nothing. Undefined for anything but png, jpeg or webp. */
export function coverType(bytes: Buffer): { mime: string; ext: string } | undefined {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return { mime: 'image/png', ext: 'png' }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' }
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP')
    return { mime: 'image/webp', ext: 'webp' }
  return undefined
}

/** The picture a campaign card shows, as a file for the same message and the url pointing at it. */
export interface CampaignBanner {
  file: AttachedFile
  url: string
  /** True for the campaign's own cover, false for the parchment tile standing in for one. */
  cover: boolean
}

/** A cover's bytes as an attachment. Undefined when they are not a picture a card can show. */
export function coverBanner(bytes: Buffer): CampaignBanner | undefined {
  const type = coverType(bytes)
  if (!type) return undefined
  const name = `campaign-cover.${type.ext}`
  return { file: { name, data: bytes }, url: `attachment://${name}`, cover: true }
}

/** The campaign's cover when the server has one, else the parchment tile. Never throws. */
export async function campaignBanner(campaign: Campaign, deps: SeatDeps): Promise<CampaignBanner> {
  try {
    const token = (await freshSeats(campaign, deps)).serviceToken
    const found = token ? await deps.goblin.getCover(token, campaign.goblinCampaignId) : null
    const banner = found ? coverBanner(found.bytes) : undefined
    if (banner) return banner
  } catch (error) {
    log.info('campaign cover unavailable, showing the tile', { campaign: campaign.goblinCampaignId, error: String(error) })
  }
  return { ...placeholderThumb('campaign'), cover: false }
}
