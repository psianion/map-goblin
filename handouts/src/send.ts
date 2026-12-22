// A card on its way to a table: who sees each side, the picture's size, and what this browser
// remembers of what it sent.

import { cardTitle, type Card } from './cards.ts'
import { TableError, type Entry, type TableApi } from './table.ts'

export type Sees = 'players' | 'gm'
/** Front and back. */
export type Choices = [Sees, Sees]
export const FIRST_CHOICES: Choices = ['players', 'gm']

export const NAME_MAX = 80
export const titleOnTable = (card: Card) => cardTitle(card).slice(0, NAME_MAX).trim()

const ID_MAX = 64
export const handoutId = (card: string) => (`card-${card}`.length > ID_MAX ? card : `card-${card}`)

/** Whether nobody but the DM would see any of it. */
export const isGmOnly = (card: Card, sees: Choices) => sees[0] === 'gm' && (!card.twoSided || sees[1] === 'gm')

/** The handout a card becomes. Its face is a side players may see, whenever there is one. */
export function handoutFor(card: Card, caption: string, sees: Choices, [front, back]: string[]) {
  const base = { id: handoutId(card.id), caption, card: card.id }
  const gm = (side: 0 | 1) => (sees[side] === 'gm' ? { gmOnly: true } : {})
  if (!card.twoSided) return { ...base, assetId: front, ...gm(0) }
  if (isGmOnly(card, sees)) return { ...base, assetId: front, back: { assetId: back }, gmOnly: true }
  if (sees[0] === 'gm') return { ...base, assetId: back, back: { assetId: front, gmOnly: true } }
  return { ...base, assetId: front, back: { assetId: back, ...gm(1) } }
}

// ─── The picture ────────────────────────────────────────────

/** The game server's limit on one picture. */
const PICTURE_MAX = 2 * 1024 * 1024
const STEPS = [[3, 0.9], [3, 0.8], [2, 0.9], [2, 0.8]]
export const TOO_LARGE = 'This card is too large to send. Remove a picture or shorten it.'
export class TooLarge extends Error {}

/** One side at a size the server takes. A browser that can't write WebP answers with a PNG; it gets JPEG instead. */
export async function pictureFor(encode: (type: string, scale: number, quality: number) => Promise<Blob>): Promise<Blob> {
  const smallest = async (type: string): Promise<Blob | null> => {
    for (const [scale, quality] of STEPS) {
      const picture = await encode(type, scale, quality)
      if (picture.type !== type) return null
      if (picture.size <= PICTURE_MAX) return picture
    }
    throw new TooLarge(TOO_LARGE)
  }
  const picture = await smallest('image/webp') ?? await smallest('image/jpeg')
  if (!picture) throw new Error('No image was produced')
  return picture
}

// ─── What was sent ──────────────────────────────────────────

/** The card written out with its keys in order: their order moves between loads. */
function written(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(written).join()}]`
  if (typeof value !== 'object' || value === null) return JSON.stringify(value) ?? ''
  return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${written(v)}`).join()}}`
}

/** A plain 53-bit string hash (cyrb53). Not crypto.subtle, which a plain-HTTP address doesn't have. */
export function cardHash(card: Card): string {
  let a = 0xdeadbeef, b = 0x41c6ce57
  const s = written(card)
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 2654435761)
    b = Math.imul(b ^ c, 1597334677)
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909)
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909)
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36)
}

export type Sent = {
  /** When, ms since epoch. */
  at: number
  name: string
  /** The DM wrote the name, so it no longer follows the card's title. */
  typed: boolean
  sees: Choices
  /** The server's ids for the pictures: the front's, then the back's. */
  pictures: string[]
  hash: string
}
/** Kept beside the cards, never inside one, so Save file doesn't carry it. */
export type Memory = {
  /** The last choices per card. */
  sees: Record<string, Choices>
  /** Per campaign, then per card. */
  sent: Record<string, Record<string, Sent>>
}
export const NOTHING: Memory = { sees: {}, sent: {} }

export const choicesFor = (m: Memory, card: string): Choices => m.sees[card] ?? FIRST_CHOICES
export const sentTo = (m: Memory, campaign: string | undefined, card: string): Sent | undefined => (campaign === undefined ? undefined : m.sent[campaign]?.[card])

export const withChoices = (m: Memory, card: string, sees: Choices): Memory => ({ ...m, sees: { ...m.sees, [card]: sees } })
export const withSent = (m: Memory, campaign: string, card: string, sent: Sent): Memory =>
  ({ ...m, sent: { ...m.sent, [campaign]: { ...m.sent[campaign], [card]: sent } } })
/** Forgets the cards `gone` picks out. */
const without = (m: Memory, campaign: string, gone: (card: string, sent: Sent) => boolean): Memory =>
  ({ ...m, sent: { ...m.sent, [campaign]: Object.fromEntries(Object.entries(m.sent[campaign] ?? {}).filter(([card, sent]) => !gone(card, sent))) } })
export const withoutSent = (m: Memory, campaign: string, card: string) => without(m, campaign, (c) => c === card)
/** Forgets what the table no longer holds. One sent since the table was asked is not in its answer yet, and stays. */
export const onlyHeld = (m: Memory, campaign: string, held: string[], asked: number) =>
  without(m, campaign, (card, sent) => sent.at < asked && !held.includes(handoutId(card)))

/** The name in the box: what the DM is writing now, else what they wrote before, else the card's title. */
export const nameShown = (card: Card, sent: Sent | undefined, draft: string | undefined) => draft ?? (sent?.typed ? sent.name : titleOnTable(card))
/** The name to send, never empty, and whether the DM wrote it. */
export function nameToSend(card: Card, sent: Sent | undefined, draft: string | undefined): { name: string; typed: boolean } {
  const name = nameShown(card, sent, draft).trim()
  return name ? { name, typed: draft !== undefined || !!sent?.typed } : { name: titleOnTable(card), typed: false }
}

/** Whether the table holds something other than what would be sent now. */
export const isChanged = (card: Card, sent: Sent, sees: Choices, draft: string | undefined) =>
  sent.name !== nameToSend(card, sent, draft).name || sent.sees[0] !== sees[0] || (card.twoSided && sent.sees[1] !== sees[1]) || sent.hash !== cardHash(card)

/** Puts a card in the table's Story. Sides are drawn and uploaded only when the card itself has changed. */
export async function sendCard({ api, link, card, sent, sees, draft, draw, now = Date.now }: {
  api: Pick<TableApi, 'upload' | 'story'>
  link: Entry
  card: Card
  sent: Sent | undefined
  sees: Choices
  draft: string | undefined
  /** One picture a side, front first. */
  draw: () => Promise<Blob[]>
  now?: () => number
}): Promise<Sent> {
  const hash = cardHash(card)
  const { name, typed } = nameToSend(card, sent, draft)
  const pictures = sent?.hash === hash ? sent.pictures : await Promise.all((await draw()).map((p) => api.upload(link, p)))
  await api.story(link, 'handout-upsert', handoutFor(card, name, sees, pictures))
  return { at: now(), name, typed, sees, pictures, hash }
}

/** What went wrong with a send, in a sentence. */
export function whyNot(err: unknown): string {
  if (err instanceof TooLarge) return err.message
  if (err instanceof TableError) return err.status === 0 ? 'Couldn’t reach the table. Try again in a moment.' : 'The table didn’t take the card. Try again.'
  return 'The picture of this card couldn’t be made. Print or PDF still works.'
}

export const time = (d: Date) => d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

/** The time alone today, the date with it before that, the year too when it was another one. */
export function when(at: number, now = new Date()): string {
  const d = new Date(at)
  if (d.toDateString() === now.toDateString()) return time(d)
  const year = d.getFullYear() === now.getFullYear() ? undefined : 'numeric'
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short', year })}, ${time(d)}`
}
