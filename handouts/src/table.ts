// This browser's links to tables: the kept tokens, the calls to the game server, and what a
// link or a sign-in leaves in the address. Everything is handed its storage and its fetch.

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
export type Link = { campaignId: string; name: string }
export type Entry = Link & { token: string }

const tokenKey = (campaignId: string) => `gg.handouts.dm.${campaignId}`
const LINKS = 'gg.handouts.dm.campaigns'
const CURRENT = 'gg.handouts.campaign'

/** A token is renewed once it has less than this left. */
const RENEW_WITHIN = 7 * 24 * 60 * 60 * 1000

/** The browser's storage, or this tab's memory where there is none (private mode). */
export function safeStore(get: () => Store): Store {
  const memory = new Map<string, string>()
  const attempt = <T,>(f: (s: Store) => T, otherwise: () => T): T => { try { return f(get()) } catch { return otherwise() } }
  return {
    getItem: (k) => memory.get(k) ?? attempt((s) => s.getItem(k), () => null),
    setItem: (k, v) => attempt((s) => { s.setItem(k, v); memory.delete(k) }, () => { memory.set(k, v) }),
    removeItem: (k) => { memory.delete(k); attempt((s) => s.removeItem(k), () => {}) },
  }
}

/** When a token runs out, ms since epoch, read off its JSON half. Null if it doesn't read as one. */
export function tokenEnds(token: string): number | null {
  try {
    const { exp } = JSON.parse(atob(token.split('.')[0].replace(/-/g, '+').replace(/_/g, '/')))
    return typeof exp === 'number' ? exp : null
  } catch { return null }
}

/** A DM token for each campaign, and which campaign is current. */
export function linksIn(store: Store) {
  const list = (): Link[] => {
    try {
      const raw = JSON.parse(store.getItem(LINKS) ?? '[]')
      return Array.isArray(raw) ? raw.filter((l) => typeof l?.campaignId === 'string' && typeof l.name === 'string') : []
    } catch { return [] }
  }
  const save = (links: Link[]) => store.setItem(LINKS, JSON.stringify(links))
  const token = (campaignId: string) => store.getItem(tokenKey(campaignId))
  return {
    list,
    token,
    /** The links whose tokens still hold. A spent one is never sent: the server counts each against a limit. */
    entries: (now = Date.now()): Entry[] => list().flatMap((l) => {
      const held = token(l.campaignId)
      return held && (tokenEnds(held) ?? 0) > now ? [{ ...l, token: held }] : []
    }),
    keep: ({ campaignId, name, token }: Entry) => {
      store.setItem(tokenKey(campaignId), token)
      save([{ campaignId, name }, ...list().filter((l) => l.campaignId !== campaignId)])
    },
    drop: (campaignId: string) => {
      store.removeItem(tokenKey(campaignId))
      save(list().filter((l) => l.campaignId !== campaignId))
    },
    current: (): Link | null => list().find((l) => l.campaignId === store.getItem(CURRENT)) ?? null,
    choose: (campaignId: string) => store.setItem(CURRENT, campaignId),
  }
}
export type Links = ReturnType<typeof linksIn>

/** A call that didn't work. `status` is 0 when the server couldn't be reached. */
export class TableError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
/** The server no longer takes this token. */
export const isRefused = (err: unknown) => err instanceof TableError && (err.status === 401 || err.status === 403)
const statusOf = (err: unknown) => (err instanceof TableError ? err.status : null)
export const isStatus = (err: unknown, status: number) => statusOf(err) === status

/** How a campaign's table is doing, and its picture's address, if it has one. */
export type Home = { name: string; players: number | null; picture: string | null }

const HOME_AT_ONCE = 20

export function tableApi(fetcher: typeof fetch) {
  async function ask(method: string, path: string, token?: string, body?: unknown): Promise<Response> {
    const raw = body instanceof Blob
    let res: Response
    try {
      res = await fetcher(path, {
        method,
        headers: {
          ...(token && { Authorization: `Bearer ${token}` }),
          ...(body !== undefined && { 'Content-Type': raw ? body.type : 'application/json' }),
        },
        body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
      })
    } catch { throw new TableError(0, 'The table couldn’t be reached.') }
    if (!res.ok) throw new TableError(res.status, String((await res.json().catch(() => ({}))).error ?? res.status))
    return res
  }
  const json = async (...args: Parameters<typeof ask>) => {
    const res = await ask(...args)
    // A page where an answer should be is not the game server talking.
    return res.json().catch(() => { throw new TableError(0, 'The table couldn’t be reached.') })
  }
  const campaign = (id: string) => `/api/campaigns/${encodeURIComponent(id)}`
  const toEntry = (c: { campaignId: string; campaignName: string; token: string }): Entry => ({ campaignId: c.campaignId, name: c.campaignName, token: c.token })

  return {
    renew: async (l: Entry): Promise<string> => (await json('POST', `${campaign(l.campaignId)}/dm-token/refresh`, l.token)).token,
    redeemLink: async (code: string) => toEntry(await json('POST', '/api/handoff/redeem', undefined, { code })),
    redeemSignIn: async (code: string): Promise<Entry[]> => (await json('POST', '/api/auth/discord/redeem', undefined, { code })).campaigns.map(toEntry),
    discordOn: async (): Promise<boolean> => (await json('GET', '/api/auth/discord?for=handouts')).enabled === true,
    /** Every campaign on the server, each with a token. The pass goes no further than this call. */
    withPass: async (pass: string): Promise<Entry[]> => {
      const { campaigns } = await json('GET', '/api/campaigns', pass) as { campaigns: { id: string; name: string }[] }
      return Promise.all(campaigns.map(async ({ id, name }) => ({ campaignId: id, name, token: (await json('POST', `${campaign(id)}/dm-token`, pass)).token })))
    },
    /** Who is at each table. A campaign whose token was refused is left as null. */
    home: async (entries: Entry[]): Promise<Record<string, Home | null>> => {
      const out: Record<string, Home | null> = {}
      for (let i = 0; i < entries.length; i += HOME_AT_ONCE) {
        const dm = entries.slice(i, i + HOME_AT_ONCE).map(({ campaignId, token }) => ({ campaignId, token }))
        const answer = await json('POST', '/api/home', undefined, { dm, seats: [] })
        for (const c of answer.dm) {
          out[c.campaignId] = c.state === 'expired' ? null : {
            name: c.campaignName,
            players: c.state === 'live' ? c.atTable.length : null,
            // The cover when there is one, else the live scene's picture.
            picture: c.coverAssetId ? `/api/assets/${encodeURIComponent(c.coverAssetId)}` : c.mapId ? `/api/maps/${encodeURIComponent(c.mapId)}/thumbnail` : null,
          }
        }
      }
      return out
    },
    held: async (l: Entry): Promise<string[]> => (await json('GET', `${campaign(l.campaignId)}/story/handouts`, l.token)).handouts.map((h: { id: string }) => h.id),
    upload: async (l: Entry, picture: Blob): Promise<string> => (await json('POST', `${campaign(l.campaignId)}/assets`, l.token, picture)).id,
    story: async (l: Entry, action: string, payload: unknown): Promise<void> => { await json('POST', `${campaign(l.campaignId)}/story`, l.token, { action, payload }) },
    tableUrl: async (l: Entry): Promise<string> => (await json('POST', `${campaign(l.campaignId)}/handoff`, l.token, {})).tableUrl,
    picture: async (path: string, token: string): Promise<Blob> => (await ask('GET', path, token)).blob(),
  }
}
export type TableApi = ReturnType<typeof tableApi>

/** On load: spent and refused tokens go, and one near its end is renewed. A server that is down costs nothing. */
export async function checkLinks(links: Links, api: Pick<TableApi, 'renew'>, now = Date.now()): Promise<void> {
  const good = links.entries(now)
  for (const l of links.list()) if (!good.some((g) => g.campaignId === l.campaignId)) links.drop(l.campaignId)
  await Promise.all(good.filter((l) => tokenEnds(l.token)! - now < RENEW_WITHIN).map(async (l) => {
    try { links.keep({ ...l, token: await api.renew(l) }) }
    catch (err) { if (isRefused(err)) links.drop(l.campaignId) }
  }))
}

// ─── Arriving ───────────────────────────────────────────────

export type Arrival =
  | { kind: 'link'; code: string; card: string | null }
  | { kind: 'signin'; code: string }
  | { kind: 'refused'; reason: string; who: string | null }

/** What the address carries, and the address without it. */
export function readArrival(address: string): { arrival: Arrival | null; clean: string } {
  const url = new URL(address)
  const hash = new URLSearchParams(url.hash.slice(1))
  const link = hash.get('link')
  const signin = url.searchParams.get('signin')
  const reason = url.searchParams.get('signin_error')
  const arrival: Arrival | null = link ? { kind: 'link', code: link, card: hash.get('card') }
    : signin ? { kind: 'signin', code: signin }
      : reason ? { kind: 'refused', reason, who: url.searchParams.get('who') } : null
  if (link) url.hash = ''
  for (const k of ['signin', 'signin_error', 'who']) url.searchParams.delete(k)
  return { arrival, clean: url.pathname + url.search + url.hash }
}

/** Reads the address once: it is clean again before anything is asked, so a code is never sent twice. */
export function takeArrival(location: { href: string }, history: Pick<History, 'replaceState'>): Arrival | null {
  const { arrival, clean } = readArrival(location.href)
  if (arrival) history.replaceState(null, '', clean)
  return arrival
}

/** Why a Discord sign-in was refused, in a sentence. */
export function refusal(reason: string, who: string | null): string {
  const account = who ?? 'That Discord account'
  switch (reason) {
    case 'not-the-dm': return `${account} doesn’t run a campaign here. Sign in with the account you run your campaign from.`
    case 'not-member': return `${account} isn’t in the campaign’s Discord server. Sign in with the account you run your campaign from.`
    case 'banned': return `${account} can’t run this campaign.`
    case 'expired': return 'The sign-in ran out of time. Try again.'
    case 'denied': return 'You chose Cancel on Discord, so nothing was linked.'
    default: return 'Discord didn’t answer. Wait a moment, then try again.'
  }
}
