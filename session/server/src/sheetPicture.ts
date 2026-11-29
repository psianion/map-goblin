// The sheet link's portrait copy: the server fetches a picture from an address a player hands
// it, so this is the one place the server reaches out to a host a player names. Everything here
// narrows that: D&D Beyond's own hosts over https only (`dndBeyondAddress`, the same rule the
// shown cards use), redirects followed by hand and each hop judged again, one time limit over
// the whole exchange, and the size cap counted while reading. The fetch is passed in, so tests
// stand a fake in its place and never reach the network.

import { dndBeyondAddress } from '@dnd/mechanics/tokens'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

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
  limit: number,
  timeoutMs = SHEET_PICTURE_TIMEOUT_MS,
): Promise<SheetPicture> {
  let url = dndBeyondAddress(raw, ADDRESS_MAX)
  if (!url) return REFUSED
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    for (let hop = 0; ; hop++) {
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
      return await readCapped(response, limit)
    }
  } catch {
    if (controller.signal.aborted) return { ok: false, status: 504, error: 'D&D Beyond took too long to send the picture' }
    return { ok: false, status: 502, error: 'could not reach D&D Beyond' }
  } finally {
    clearTimeout(timer)
  }
}

/** The body, refused by its declared length and again by the running count, as `readBody` does. */
async function readCapped(response: Response, limit: number): Promise<SheetPicture> {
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
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel()
      return tooBig
    }
    chunks.push(value)
  }
  return { ok: true, bytes: Buffer.concat(chunks) }
}
