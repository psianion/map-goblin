import { describe, expect, it } from 'vitest'
import { SHEET_PICTURE_REDIRECTS, fetchSheetPicture, type FetchLike, type LookupLike } from './sheetPicture'

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')])
const AVATAR = 'https://www.dndbeyond.com/avatars/1/2/portrait.png'

/** Every host resolves to one public address (a documentation range), so nothing reaches DNS. */
const outside: LookupLike = async () => ['203.0.113.7']

/** Answers each address from the table; every request is kept, with what it was sent. */
function fake(answers: Record<string, () => Response>) {
  const asked: { url: string; init: RequestInit }[] = []
  const fetchImpl: FetchLike = async (url, init) => {
    asked.push({ url, init })
    return answers[url]?.() ?? new Response('missing', { status: 404 })
  }
  return { asked, fetchImpl }
}

const hop = (to: string) => () => new Response(null, { status: 302, headers: { location: to } })

describe('fetchSheetPicture', () => {
  it('reads the picture, asks once, by hand on redirects and without credentials', async () => {
    const { asked, fetchImpl } = fake({ [AVATAR]: () => new Response(PNG) })
    const got = await fetchSheetPicture(AVATAR, fetchImpl, outside, 1024)
    expect(got).toEqual({ ok: true, bytes: PNG })
    expect(asked).toHaveLength(1)
    expect(asked[0]!.init).toMatchObject({ redirect: 'manual', credentials: 'omit' })
  })

  it('takes dndbeyond.com itself and any host under it, and nothing else', async () => {
    const { asked, fetchImpl } = fake({})
    for (const url of [
      'https://dndbeyond.com.evil.test/a.png',
      'https://evildndbeyond.com/a.png',
      'https://dndbeyond.com./a.png',
      'http://www.dndbeyond.com/a.png',
      'ftp://www.dndbeyond.com/a.png',
      'https://user@www.dndbeyond.com/a.png',
      'https://www.dndbeyond.com:444/a.png',
      `https://www.dndbeyond.com/${'a'.repeat(2048)}`,
      '',
      null,
      { href: AVATAR },
    ]) {
      expect(await fetchSheetPicture(url, fetchImpl, outside, 1024), String(url)).toMatchObject({ ok: false, status: 400, refused: true })
    }
    expect(asked).toEqual([])
    for (const url of ['https://dndbeyond.com/a.png', 'https://media.dndbeyond.com/a.png', 'https://WWW.DNDBEYOND.COM/a.png']) {
      expect((await fetchSheetPicture(url, fetchImpl, outside, 1024)).ok, url).toBe(false)
    }
    // Those three were asked for (and answered 404), so they passed the address rule.
    expect(asked).toHaveLength(3)
  })

  it('follows up to three redirects on D&D Beyond, judging every hop, a relative one included', async () => {
    const { asked, fetchImpl } = fake({
      [AVATAR]: hop('https://media.dndbeyond.com/1.png'),
      'https://media.dndbeyond.com/1.png': hop('/2.png'),
      'https://media.dndbeyond.com/2.png': hop('https://dndbeyond.com/3.png'),
      'https://dndbeyond.com/3.png': () => new Response(PNG),
    })
    expect(await fetchSheetPicture(AVATAR, fetchImpl, outside, 1024)).toEqual({ ok: true, bytes: PNG })
    expect(asked.map((a) => a.url)).toHaveLength(SHEET_PICTURE_REDIRECTS + 1)
  })

  it('refuses a fourth redirect, a redirect off D&D Beyond, and one with no address', async () => {
    const loop = fake({
      [AVATAR]: hop('https://www.dndbeyond.com/1'),
      'https://www.dndbeyond.com/1': hop('https://www.dndbeyond.com/2'),
      'https://www.dndbeyond.com/2': hop('https://www.dndbeyond.com/3'),
      'https://www.dndbeyond.com/3': hop('https://www.dndbeyond.com/4'),
      'https://www.dndbeyond.com/4': () => new Response(PNG),
    })
    expect(await fetchSheetPicture(AVATAR, loop.fetchImpl, outside, 1024)).toMatchObject({ ok: false, status: 502 })
    expect(loop.asked.map((a) => a.url)).not.toContain('https://www.dndbeyond.com/4')

    const away = fake({ [AVATAR]: hop('https://dndbeyond.com.evil.test/a.png') })
    expect(await fetchSheetPicture(AVATAR, away.fetchImpl, outside, 1024)).toMatchObject({ ok: false, status: 400, refused: true })
    expect(away.asked).toHaveLength(1)
    const internal = fake({ [AVATAR]: hop('http://127.0.0.1:4000/admin') })
    expect(await fetchSheetPicture(AVATAR, internal.fetchImpl, outside, 1024)).toMatchObject({ refused: true })
    expect(internal.asked).toHaveLength(1)

    const bare = fake({ [AVATAR]: () => new Response(null, { status: 301 }) })
    expect(await fetchSheetPicture(AVATAR, bare.fetchImpl, outside, 1024)).toMatchObject({ ok: false, status: 502 })
  })

  it('stops at the size cap, by declared length and while reading', async () => {
    const declared = fake({ [AVATAR]: () => new Response(PNG, { headers: { 'content-length': '5000' } }) })
    expect(await fetchSheetPicture(AVATAR, declared.fetchImpl, outside, 1024)).toMatchObject({ ok: false, status: 413 })
    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++
        controller.enqueue(new Uint8Array(512))
      },
    })
    const streamed = fake({ [AVATAR]: () => new Response(endless) })
    expect(await fetchSheetPicture(AVATAR, streamed.fetchImpl, outside, 1024)).toMatchObject({ ok: false, status: 413 })
    expect(pulled).toBeLessThan(10)
  })

  it('gives up after the time limit, and answers an unreachable or failing host', async () => {
    const hang: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    expect(await fetchSheetPicture(AVATAR, hang, outside, 1024, 20)).toMatchObject({ ok: false, status: 504 })
    const down: FetchLike = async () => {
      throw new Error('ECONNREFUSED')
    }
    expect(await fetchSheetPicture(AVATAR, down, outside, 1024)).toMatchObject({ ok: false, status: 502 })
    expect(await fetchSheetPicture(AVATAR, fake({}).fetchImpl, outside, 1024)).toMatchObject({ ok: false, status: 502 })
  })

  it('gives up after the time limit when the headers arrive and the body then stalls', async () => {
    const stalled = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(PNG)
        // …and nothing more, ever, and no error either.
      },
    })
    const slow = fake({ [AVATAR]: () => new Response(stalled) })
    expect(await fetchSheetPicture(AVATAR, slow.fetchImpl, outside, 1024, 20)).toMatchObject({ ok: false, status: 504 })
    // A lookup that never answers is held to the same limit.
    const silent: LookupLike = () => new Promise(() => {})
    expect(await fetchSheetPicture(AVATAR, fake({}).fetchImpl, silent, 1024, 20)).toMatchObject({ ok: false, status: 504 })
  })

  it('refuses a host that resolves inside the network, on the first address and on every hop', async () => {
    const inside = [
      '127.0.0.1',
      '127.8.9.10',
      '10.1.2.3',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '0.0.0.0',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      'fe80::1%eth0',
      'febf::1',
      '::ffff:127.0.0.1',
      '::ffff:10.0.0.1',
      '::ffff:a9fe:a9fe',
      '0:0:0:0:0:ffff:c0a8:0101',
    ]
    for (const ip of inside) {
      const { asked, fetchImpl } = fake({ [AVATAR]: () => new Response(PNG) })
      // One bad answer among good ones is enough.
      const lookup: LookupLike = async () => ['203.0.113.7', ip]
      expect(await fetchSheetPicture(AVATAR, fetchImpl, lookup, 1024), ip).toMatchObject({ ok: false, status: 400, refused: true })
      expect(asked, ip).toEqual([])
    }
    for (const ip of ['172.32.0.1', '11.0.0.1', '192.169.0.1', '169.255.0.1', '2606:4700::1', 'fec0::1', '::ffff:203.0.113.7']) {
      const { fetchImpl } = fake({ [AVATAR]: () => new Response(PNG) })
      expect(await fetchSheetPicture(AVATAR, fetchImpl, async () => [ip], 1024), ip).toEqual({ ok: true, bytes: PNG })
    }
    // A hop to a D&D Beyond host that resolves inside is refused before it is asked for.
    const media = 'https://media.dndbeyond.com/1.png'
    const hopped = fake({ [AVATAR]: hop(media), [media]: () => new Response(PNG) })
    const split: LookupLike = async (host) => (host === 'media.dndbeyond.com' ? ['10.0.0.5'] : ['203.0.113.7'])
    expect(await fetchSheetPicture(AVATAR, hopped.fetchImpl, split, 1024)).toMatchObject({ ok: false, status: 400, refused: true })
    expect(hopped.asked.map((a) => a.url)).toEqual([AVATAR])
    // No answer at all is no address to trust.
    expect(await fetchSheetPicture(AVATAR, fake({}).fetchImpl, async () => [], 1024)).toMatchObject({ refused: true })
  })
})
