import { expect, test, vi } from 'vitest'
import { newCard, type Card } from './cards.ts'
import {
  cardHash, choicesFor, handoutFor, handoutId, isChanged, nameShown, nameToSend, NOTHING, onlyHeld, pictureFor, sendCard, sentTo, TOO_LARGE,
  when, withChoices, withoutSent, withSent, type Choices, type Sent,
} from './send.ts'
import { checkLinks, linksIn, readArrival, refusal, safeStore, tableApi, TableError, takeArrival, type Entry, type Store } from './table.ts'

const NOW = Date.UTC(2026, 11, 22, 12)
const DAY = 24 * 60 * 60 * 1000
const token = (exp: number, more = '') => `${btoa(JSON.stringify({ exp, more }))}.sig`

const memoryStore = (): Store & { all: Map<string, string> } => {
  const all = new Map<string, string>()
  return { all, getItem: (k) => all.get(k) ?? null, setItem: (k, v) => { all.set(k, v) }, removeItem: (k) => { all.delete(k) } }
}
const entry = (campaignId: string, ends = NOW + 30 * DAY): Entry => ({ campaignId, name: `Campaign ${campaignId}`, token: token(ends, campaignId) })

const named = (text: string, twoSided = true): Card => {
  const card = { ...newCard('person'), id: '1', twoSided }
  for (const s of [...card.sides[0], ...card.sides[1]]) if (s.kind === 'title') s.text.text = text
  return card
}
const mill = named('The mill')
const sentCard = (card = mill, more: Partial<Sent> = {}): Sent => ({ at: NOW, name: 'The mill', typed: false, sees: ['players', 'gm'], pictures: ['f', 'b'], hash: cardHash(card), ...more })

// ─── What is sent ───

test('the sides and who sees them make the handout', () => {
  const made = (sees: Choices, twoSided = true) => {
    const { id, caption, card, ...rest } = handoutFor({ ...mill, twoSided }, 'Mill', sees, ['F', 'B'])
    expect([id, caption, card]).toEqual(['card-1', 'Mill', '1'])
    return rest
  }
  expect(made(['players', 'gm'], false)).toEqual({ assetId: 'F' })
  expect(made(['gm', 'gm'], false)).toEqual({ assetId: 'F', gmOnly: true })
  expect(made(['players', 'players'])).toEqual({ assetId: 'F', back: { assetId: 'B' } })
  expect(made(['players', 'gm'])).toEqual({ assetId: 'F', back: { assetId: 'B', gmOnly: true } })
  expect(made(['gm', 'players'])).toEqual({ assetId: 'B', back: { assetId: 'F', gmOnly: true } })
  expect(made(['gm', 'gm'])).toEqual({ assetId: 'F', back: { assetId: 'B' }, gmOnly: true })
})

test('a long card id goes as it is', () => {
  expect(handoutId('x'.repeat(59))).toHaveLength(64)
  expect(handoutId('x'.repeat(60))).toBe('x'.repeat(60))
})

// ─── The picture ───

/** An encoder whose picture is `size(scale, quality)` bytes, and what it was asked for. */
const encoder = (size: (scale: number, quality: number) => number, writes = ['image/webp', 'image/jpeg']) => {
  const asked: string[] = []
  return {
    asked,
    encode: async (type: string, scale: number, quality: number) => {
      asked.push(`${type.slice(6)} ${scale} ${quality}`)
      return { size: size(scale, quality), type: writes.includes(type) ? type : 'image/png' } as Blob
    },
  }
}
const LIMIT = 2 * 1024 * 1024

test('a picture over the limit is made smaller step by step', async () => {
  const fine = encoder(() => LIMIT)
  expect((await pictureFor(fine.encode)).type).toBe('image/webp')
  expect(fine.asked).toEqual(['webp 3 0.9'])
  const big = encoder((scale, quality) => (scale === 2 && quality === 0.8 ? 10 : LIMIT + 1))
  expect((await pictureFor(big.encode)).size).toBe(10)
  expect(big.asked).toEqual(['webp 3 0.9', 'webp 3 0.8', 'webp 2 0.9', 'webp 2 0.8'])
  await expect(pictureFor(encoder(() => LIMIT + 1).encode)).rejects.toThrow(TOO_LARGE)
})

test('a browser that can’t write WebP sends JPEG, through the same steps', async () => {
  const old = encoder((scale) => (scale === 2 ? 10 : LIMIT + 1), ['image/jpeg'])
  expect((await pictureFor(old.encode)).type).toBe('image/jpeg')
  expect(old.asked).toEqual(['webp 3 0.9', 'jpeg 3 0.9', 'jpeg 3 0.8', 'jpeg 2 0.9'])
})

// ─── What was sent ───

test('the hash knows the card by what it holds, not by the order of its keys', () => {
  const turned = (v: unknown): unknown => (Array.isArray(v) ? v.map(turned)
    : typeof v === 'object' && v ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, turned(x)])) : v)
  expect(cardHash(turned(mill) as Card)).toBe(cardHash(mill))
  expect(cardHash({ ...mill, tintStrength: mill.tintStrength + 1 })).not.toBe(cardHash(mill))
  expect(cardHash({ ...mill, sides: [mill.sides[1], mill.sides[0]] })).not.toBe(cardHash(mill))
})

test('changed means the card, a side’s choice or the name', () => {
  const sent = sentCard()
  expect(isChanged(mill, sent, ['players', 'gm'], undefined)).toBe(false)
  expect(isChanged({ ...mill, tint: '#e9d9b8' }, sent, ['players', 'gm'], undefined)).toBe(true)
  expect(isChanged(mill, sent, ['players', 'players'], undefined)).toBe(true)
  expect(isChanged(mill, sent, ['players', 'gm'], 'The old mill')).toBe(true)
  // A back that is switched off has no choice to change.
  const single = named('The mill', false)
  expect(isChanged(single, sentCard(single), ['players', 'players'], undefined)).toBe(false)
})

test('the name follows the title until the DM writes one, and is never empty', () => {
  const renamed = named('The burnt mill')
  expect(nameShown(renamed, sentCard(), undefined)).toBe('The burnt mill')
  expect(nameShown(renamed, sentCard(mill, { name: 'Old place', typed: true }), undefined)).toBe('Old place')
  expect(nameToSend(mill, undefined, ' Old place ')).toEqual({ name: 'Old place', typed: true })
  expect(nameToSend(mill, sentCard(mill, { name: 'Old place', typed: true }), '  ')).toEqual({ name: 'The mill', typed: false })
  expect(nameShown(named('x'.repeat(200)), undefined, undefined)).toHaveLength(80)
})

test('choices last from the moment they are made; what the table no longer holds is forgotten', () => {
  let m = withChoices(NOTHING, '1', ['gm', 'gm'])
  expect(choicesFor(m, '1')).toEqual(['gm', 'gm'])
  expect(choicesFor(m, '2')).toEqual(['players', 'gm'])
  for (const card of ['1', '2', '3']) m = withSent(m, 'c', card, sentCard(mill, { at: card === '3' ? NOW + 5 : NOW }))
  m = withSent(m, 'other', '2', sentCard())
  // Asked just after the first two were sent, and just before the third.
  m = onlyHeld(m, 'c', ['card-1'], NOW + 1)
  expect([sentTo(m, 'c', '1'), sentTo(m, 'c', '2'), sentTo(m, 'c', '3'), sentTo(m, 'other', '2')].map(Boolean)).toEqual([true, false, true, true])
  expect(sentTo(withoutSent(m, 'c', '1'), 'c', '1')).toBeUndefined()
  expect(choicesFor(m, '1')).toEqual(['gm', 'gm'])
})

test('sending draws and uploads each side; an update of a choice alone does neither', async () => {
  const calls: unknown[] = []
  let n = 0
  const api = { upload: async () => `p${++n}`, story: async (_: Entry, action: string, payload: unknown) => { calls.push([action, payload]) } }
  const draw = vi.fn(async () => [new Blob(), new Blob()])
  const give = { api, link: entry('c'), card: mill, draft: undefined, draw, now: () => NOW }
  const sent = await sendCard({ ...give, sent: undefined, sees: ['players', 'gm'] })
  expect(sent).toEqual(sentCard(mill, { pictures: ['p1', 'p2'] }))
  const again = await sendCard({ ...give, sent, sees: ['players', 'players'] })
  expect(draw).toHaveBeenCalledTimes(1)
  expect(again.pictures).toEqual(['p1', 'p2'])
  expect(calls[1]).toEqual(['handout-upsert', { id: 'card-1', caption: 'The mill', card: '1', assetId: 'p1', back: { assetId: 'p2' } }])
  await sendCard({ ...give, card: { ...mill, tint: '#e9d9b8' }, sent: again, sees: ['players', 'players'] })
  expect(draw).toHaveBeenCalledTimes(2)
})

test('a time today stands alone; an older one has its date, and its year when that differs', () => {
  const now = new Date(2026, 11, 22, 18, 0)
  const at = (...d: [number, number, number]) => when(new Date(...d, 14, 2).getTime(), now)
  const today = at(2026, 11, 22)
  expect(at(2026, 11, 12)).toMatch(/12/)
  expect(at(2026, 11, 12).endsWith(`, ${today}`)).toBe(true)
  expect(at(2026, 11, 12)).not.toContain('2026')
  expect(at(2025, 11, 22)).toContain('2025')
})

// ─── Links ───

test('links are kept per campaign, and one is current', () => {
  const store = memoryStore()
  const links = linksIn(store)
  links.keep(entry('a'))
  links.keep(entry('b'))
  expect(links.current()).toBe(null)
  links.choose('a')
  expect(links.current()).toEqual({ campaignId: 'a', name: 'Campaign a' })
  expect([...store.all.keys()].every((k) => k.startsWith('gg.handouts.'))).toBe(true)
  links.drop('a')
  expect(links.current()).toBe(null)
  expect(links.list().map((l) => l.campaignId)).toEqual(['b'])
  expect(links.token('a')).toBe(null)
})

test('a browser with no storage keeps links for the tab', () => {
  const links = linksIn(safeStore(() => { throw new Error('blocked') }))
  links.keep(entry('a'))
  expect(links.list()).toHaveLength(1)
  links.drop('a')
  expect(links.token('a')).toBe(null)
})

test('on load a spent or refused token goes, one near its end is renewed, and a server that is down costs nothing', async () => {
  const links = linksIn(memoryStore())
  for (const l of [entry('spent', NOW - 1), entry('fresh'), entry('soon', NOW + DAY), entry('refused', NOW + DAY), entry('down', NOW + DAY)]) links.keep(l)
  links.keep({ campaignId: 'junk', name: 'Junk', token: 'junk' })
  expect(links.entries(NOW).map((l) => l.campaignId)).not.toContain('spent')
  const asked: string[] = []
  await checkLinks(links, {
    renew: async (l) => {
      asked.push(l.campaignId)
      if (l.campaignId === 'refused') throw new TableError(401, 'no')
      if (l.campaignId === 'down') throw new TableError(0, 'down')
      return token(NOW + 30 * DAY, 'new')
    },
  }, NOW)
  expect(asked.sort()).toEqual(['down', 'refused', 'soon'])
  expect(links.list().map((l) => l.campaignId).sort()).toEqual(['down', 'fresh', 'soon'])
  expect(links.token('soon')).toBe(token(NOW + 30 * DAY, 'new'))
})

test('who is at the table is asked for twenty campaigns at a time', async () => {
  const sizes: number[] = []
  const api = tableApi((async (_: string, init: RequestInit) => {
    const { dm } = JSON.parse(init.body as string) as { dm: { campaignId: string }[] }
    sizes.push(dm.length)
    return Response.json({ dm: dm.map(({ campaignId }) => (campaignId === '0' ? { campaignId, state: 'expired' }
      : campaignId === '1' ? { campaignId, campaignName: 'One', state: 'live', mapId: 'm', atTable: ['Ann', 'Bo'] }
        : { campaignId, campaignName: 'Idle', coverAssetId: 'pic', state: 'idle' })), seats: [] })
  }) as typeof fetch)
  const homes = await api.home(Array.from({ length: 21 }, (_, i) => entry(String(i))))
  expect(sizes).toEqual([20, 1])
  expect(homes['0']).toBe(null)
  expect(homes['1']).toEqual({ name: 'One', players: 2, picture: '/api/maps/m/thumbnail' })
  expect(homes['20']).toEqual({ name: 'Idle', players: null, picture: '/api/assets/pic' })
})

test('a refusal carries its status, and no answer is status 0', async () => {
  const failing = (f: () => Promise<Response>) => tableApi(f as typeof fetch).tableUrl(entry('c')).catch((err: TableError) => err.status)
  expect(await failing(async () => Response.json({ error: 'no' }, { status: 503 }))).toBe(503)
  expect(await failing(async () => { throw new TypeError('offline') })).toBe(0)
  expect(await failing(async () => new Response('<!doctype html>'))).toBe(0)
})

// ─── Arriving ───

test('a link or a sign-in is read from the address and cleared from it', () => {
  const at = (rest: string) => readArrival(`https://handouts.example.com/${rest}`)
  expect(at('#link=abc')).toEqual({ arrival: { kind: 'link', code: 'abc', card: null }, clean: '/' })
  expect(at('#link=abc&card=a%26b').arrival).toEqual({ kind: 'link', code: 'abc', card: 'a&b' })
  expect(at('?signin=xyz&keep=1')).toEqual({ arrival: { kind: 'signin', code: 'xyz' }, clean: '/?keep=1' })
  expect(at('?signin_error=denied&who=Morgan')).toEqual({ arrival: { kind: 'refused', reason: 'denied', who: 'Morgan' }, clean: '/' })
  expect(at('#section')).toEqual({ arrival: null, clean: '/#section' })
})

test('a code is taken once', () => {
  const location = { href: 'https://handouts.example.com/#link=abc' }
  const replaceState = vi.fn((_: unknown, __: string, url?: string | URL | null) => { location.href = new URL(String(url), location.href).href })
  expect(takeArrival(location, { replaceState })).toMatchObject({ code: 'abc' })
  expect(takeArrival(location, { replaceState })).toBe(null)
  expect(replaceState).toHaveBeenCalledTimes(1)
})

test('every reason a sign-in is refused for has its own sentence', () => {
  const reasons = ['not-member', 'not-the-dm', 'banned', 'expired', 'denied', 'unavailable']
  expect(new Set(reasons.map((r) => refusal(r, 'Morgan'))).size).toBe(reasons.length)
  expect(refusal('not-the-dm', 'Morgan')).toContain('Morgan')
})
