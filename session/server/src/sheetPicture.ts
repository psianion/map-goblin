// The sheet link's portrait copy: the server fetches a picture from an address a player hands
// it, so this is the one place the server reaches out to a host a player names. Everything here
// narrows that: D&D Beyond's own hosts over https only (`dndBeyondAddress`, the same rule the
// shown cards use), each host resolved first and refused when it points inside the network,
// redirects followed by hand and each hop judged again, one time limit over the whole exchange,
// and the size cap counted while reading. The fetch and the lookup are passed in, so tests stand
// fakes in their place and never reach the network or DNS.

import { lookup } from 'node:dns/promises'
import { isIPv4, isIPv6 } from 'node:net'
import { dndBeyondAddress } from '@dnd/mechanics/tokens'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>
/** Every address `host` resolves to. */
export type LookupLike = (host: string) => Promise<string[]>

/** The real lookup: every answer, in the order the resolver gave them. */
export const lookupHost: LookupLike = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((answer) => answer.address)

export const SHEET_PICTURE_TIMEOUT_MS = 5_000
export const SHEET_PICTURE_REDIRECTS = 3
const ADDRESS_MAX = 2048

export type SheetPicture =
  | { ok: true; bytes: Buffer }
  /** `refused`: the address (or a hop it redirected to) is not one this fetches. */
  | { ok: false; status: number; error: string; refused?: true }

const REFUSED: SheetPicture = { ok: false, status: 400, error: 'only a picture on dndbeyond.com can be copied', refused: true }

/** The picture at `raw`, read whole and no bigger than `limit`, or why not. Not sniffed here. */
export async function fetchSheetPicture(
  raw: unknown,
  fetchImpl: FetchLike,
  lookupImpl: LookupLike,
  limit: number,
  timeoutMs = SHEET_PICTURE_TIMEOUT_MS,
): Promise<SheetPicture> {
  let url = dndBeyondAddress(raw, ADDRESS_MAX)
  if (!url) return REFUSED
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    for (let hop = 0; ; hop++) {
      // A D&D Beyond name that answers with an address inside the network is refused unasked.
      const addresses = await untilAbort(lookupImpl(url.hostname), controller.signal)
      if (addresses.length === 0 || addresses.some(insideNetwork)) return REFUSED
      const response = await fetchImpl(url.href, {
        // By hand, so a hop off D&D Beyond is refused before it is ever requested.
        redirect: 'manual',
        signal: controller.signal,
        credentials: 'omit',
        headers: { accept: 'image/png, image/jpeg, image/webp' },
      })
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        const location = response.headers.get('location')
        if (!location || hop >= SHEET_PICTURE_REDIRECTS) {
          return { ok: false, status: 502, error: 'D&D Beyond sent too many redirects' }
        }
        let next: URL | null
        try {
          next = dndBeyondAddress(new URL(location, url).href, ADDRESS_MAX)
        } catch {
          next = null
        }
        if (!next) return REFUSED
        url = next
        continue
      }
      if (!response.ok) {
        await response.body?.cancel()
        return { ok: false, status: 502, error: 'D&D Beyond did not send the picture' }
      }
      return await readCapped(response, limit, controller.signal)
    }
  } catch {
    if (controller.signal.aborted) return { ok: false, status: 504, error: 'D&D Beyond took too long to send the picture' }
    return { ok: false, status: 502, error: 'could not reach D&D Beyond' }
  } finally {
    clearTimeout(timer)
  }
}

/** The body, refused by its declared length and again by the running count, as `readBody` does. */
async function readCapped(response: Response, limit: number, signal: AbortSignal): Promise<SheetPicture> {
  const tooBig: SheetPicture = { ok: false, status: 413, error: `the picture exceeds the ${limit} byte limit` }
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel()
    return tooBig
  }
  if (!response.body) return { ok: true, bytes: Buffer.alloc(0) }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      // Raced against the limit: a body that stalls without erroring must not hold the request.
      const { done, value } = await untilAbort(reader.read(), signal)
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        return tooBig
      }
      chunks.push(value)
    }
  } catch (err) {
    reader.cancel().catch(() => {})
    throw err
  }
  return { ok: true, bytes: Buffer.concat(chunks) }
}

/** `promise`, or a rejection the moment `signal` aborts, whether or not `promise` ever settles. */
function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new Error('aborted'))
    signal.addEventListener('abort', stop, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', stop)
        resolve(value)
      },
      (err: unknown) => {
        signal.removeEventListener('abort', stop)
        reject(err instanceof Error ? err : new Error(String(err)))
      },
    )
  })
}

/**
 * Whether `ip` is inside the network: loopback, private (10/8, 172.16/12, 192.168/16),
 * link-local (169.254/16), unspecified (0.0.0.0/8, ::), unique-local (fc00::/7), link-local
 * IPv6 (fe80::/10), or an IPv4-mapped form of any of those. An answer that is not an address
 * counts as inside: nothing is fetched on an answer this cannot read.
 */
function insideNetwork(ip: string): boolean {
  const bare = ip.split('%')[0]!
  if (isIPv4(bare)) return insideV4(bare.split('.').map(Number))
  if (!isIPv6(bare)) return true
  const groups = ipv6Groups(bare)
  if (!groups) return true
  const first = groups[0]!
  // :: and ::1.
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7]! <= 1) return true
  if ((first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80) return true
  // ::ffff:a.b.c.d
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return insideV4([groups[6]! >> 8, groups[6]! & 0xff, groups[7]! >> 8, groups[7]! & 0xff])
  }
  return false
}

function insideV4([a, b]: number[]): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168)
  )
}

/** An IPv6 address as its eight 16-bit groups, a dotted IPv4 tail included; null when malformed. */
function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase()
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(text)
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number) as [number, number, number, number]
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const part = (half: string) => (half ? half.split(':').map((g) => parseInt(g, 16)) : [])
  const head = part(halves[0]!)
  const rest = halves.length === 2 ? part(halves[1]!) : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  if (fill < 0) return null
  const groups = [...head, ...Array<number>(fill).fill(0), ...rest]
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null
}
