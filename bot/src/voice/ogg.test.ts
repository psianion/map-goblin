import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { OggOpusWriter, opusSamples, readOggPackets, SILENCE_FRAME } from './ogg'

const file = (): string => join(mkdtempSync(join(tmpdir(), 'ogg-')), 'a.ogg')

describe('opusSamples', () => {
  it('reads the length off the packet header', () => {
    expect(opusSamples(SILENCE_FRAME)).toBe(960) // one 20 ms frame
    expect(opusSamples(Buffer.from([0x79]))).toBe(1920) // two 20 ms frames
    expect(opusSamples(Buffer.from([0x03, 3]))).toBe(1440) // three 10 ms frames
    expect(opusSamples(Buffer.alloc(0))).toBe(0)
  })
})

describe('OggOpusWriter', () => {
  it('reads back the same packets and the same sample count', () => {
    const path = file()
    // Lengths around 255, where a packet spills into another segment.
    const packets = [1, 80, 254, 255, 256, 510, 900].map((length, i) => {
      const packet = Buffer.alloc(length, i)
      packet[0] = 0xf8
      return packet
    })
    const ogg = new OggOpusWriter(path)
    packets.forEach((packet) => ogg.write(packet))
    expect(ogg.samples).toBe(packets.length * 960)
    ogg.end()
    ogg.end() // twice is harmless

    const [head, tags, ...rest] = readOggPackets(path)
    expect(head.toString('latin1', 0, 8)).toBe('OpusHead')
    expect(tags.toString('latin1', 0, 8)).toBe('OpusTags')
    expect(rest).toEqual(packets)

    const bytes = readFileSync(path)
    const last = bytes.lastIndexOf('OggS')
    expect(bytes[last + 5]).toBe(0x04) // the end mark
    expect(Number(bytes.readBigInt64LE(last + 6))).toBe(packets.length * 960)
  })
})
