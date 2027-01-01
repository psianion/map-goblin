import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSpeech } from './speech'

afterEach(() => vi.unstubAllGlobals())

const answering = (status: number, body: unknown) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status })))

describe('createSpeech', () => {
  const speech = createSpeech('http://speech.test/')

  it('is ready only when the service says so', async () => {
    answering(200, { ready: true, model: true })
    expect(await speech.ready()).toBe(true)
    expect(fetch).toHaveBeenCalledWith('http://speech.test/health', expect.anything())
    answering(200, { ready: false, model: false })
    expect(await speech.ready()).toBe(false)
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))))
    expect(await speech.ready()).toBe(false)
  })

  it('returns the segments, tells a bad file from a service in trouble', async () => {
    const segments = [{ start: 0, end: 1, text: 'Hello.' }]
    answering(200, { duration: 1, segments })
    expect(await speech.transcribe(Buffer.from('a'))).toEqual(segments)
    answering(422, {})
    expect(await speech.transcribe(Buffer.from('a'))).toBe('unreadable')
    answering(503, {})
    await expect(speech.transcribe(Buffer.from('a'))).rejects.toThrow('503')
  })
})
