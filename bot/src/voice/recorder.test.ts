import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeCall, PACKET } from './__fixtures__/fake-voice'
import { readOggPackets, SILENCE_FRAME } from './ogg'
import { createRecorder } from './recorder'

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }))
afterEach(() => vi.useRealTimers())

function harness() {
  const call = fakeCall()
  const dir = join(mkdtempSync(join(tmpdir(), 'voice-')), 'sitting')
  const stretches: string[] = []
  const recorder = createRecorder({
    call,
    dir,
    person: (id) => ({ name: id, bot: id === '99' }),
    onStretch: (id) => stretches.push(id),
    logger: { warn: vi.fn() },
  })
  /** Packets as they arrive in life: one every 20 ms. */
  const talk = (userId: string, packets: number): void => {
    for (let i = 0; i < packets; i++) {
      call.packet(userId)
      vi.advanceTimersByTime(20)
    }
  }
  const sound = (name: string): Buffer[] => readOggPackets(join(dir, name)).slice(2)
  return { call, dir, recorder, stretches, talk, sound }
}

describe('createRecorder', () => {
  it('writes one file per stretch of speech, named by account and first sound', () => {
    const { call, dir, recorder, stretches, talk, sound } = harness()
    call.speak('11')
    talk('11', 5)
    call.speak('11') // a pause under a second: the same stretch
    talk('11', 5)
    call.end('11')
    vi.advanceTimersByTime(3_000)
    call.speak('11')
    call.speak('22')
    talk('22', 2)
    talk('11', 1)
    recorder.stop()

    expect(readdirSync(dir).sort()).toEqual(['11-1000000.ogg', '11-1003240.ogg', '22-1003200.ogg'])
    expect(sound('11-1000000.ogg')).toEqual(Array(10).fill(PACKET))
    expect(stretches.sort()).toEqual(['11', '11', '22'])
    expect(recorder.tally('11')).toEqual({ stretches: 2, packets: 11, errors: 0 })
  })

  it("skips other bots and ignores Discord's silence frames", () => {
    const { call, dir, recorder } = harness()
    call.speak('99')
    expect(call.listening('99')).toBe(false)
    call.speak('11')
    call.packet('11', SILENCE_FRAME)
    recorder.stop()
    expect(existsSync(dir)).toBe(false) // nothing was said, so nothing was made
  })

  it('fills a short pause with silence, so the file keeps clock time', () => {
    const { call, recorder, talk, sound } = harness()
    call.speak('11')
    talk('11', 1)
    vi.advanceTimersByTime(400)
    talk('11', 1)
    recorder.stop()
    expect(sound('11-1000000.ogg')).toEqual([PACKET, ...Array(20).fill(SILENCE_FRAME), PACKET])
  })

  it('listens again when a stream breaks off, and counts it', () => {
    const { call, dir, recorder, talk } = harness()
    call.speak('11')
    talk('11', 2)
    call.end('11', new Error('decrypt'))
    expect(call.listening('11')).toBe(true) // nobody announced them again
    talk('11', 2)
    recorder.stop()
    expect(recorder.tally('11')).toEqual({ stretches: 2, packets: 4, errors: 1 })
    expect(readdirSync(dir)).toHaveLength(2)
  })

  it("counts the library's failed-to-decrypt lines", () => {
    const { call, recorder } = harness()
    call.debug('[NW] [DAVE] Failed to decrypt a packet (1 consecutive fails)')
    call.debug('[NW] something else')
    expect(recorder.undecoded()).toBe(1)
  })

  it('writes nothing after stop', () => {
    const { call, dir, recorder, talk } = harness()
    call.speak('11')
    talk('11', 1)
    recorder.stop()
    talk('11', 3)
    call.speak('22')
    expect(call.listening('22')).toBe(false)
    expect(readdirSync(dir)).toHaveLength(1)
    expect(recorder.tally('11').packets).toBe(1)
  })
})
