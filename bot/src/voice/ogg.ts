// A minimal Ogg Opus file writer: Opus packets in, one playable .ogg out, no dependency and no
// decoding — so keeping a call's speech costs a file write per packet and nothing else.

import { closeSync, openSync, readFileSync, writeSync } from 'node:fs'

const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let r = i << 24
  for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
  CRC_TABLE[i] = r >>> 0
}

function crc32(buf: Buffer): number {
  let c = 0
  for (const byte of buf) c = ((c << 8) ^ CRC_TABLE[((c >>> 24) ^ byte) & 0xff]) >>> 0
  return c
}

/** Opus always counts time at 48 kHz, whatever the sound inside was sampled at. */
export const SAMPLES_PER_MS = 48

/** 20 ms of silence as Opus writes it — also the frame Discord sends when somebody stops talking. */
export const SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe])

/** How many samples one Opus packet holds, read off its first byte or two. */
export function opusSamples(packet: Buffer): number {
  if (!packet.length) return 0
  const config = packet[0] >> 3
  const ms =
    config < 12
      ? [10, 20, 40, 60][config & 3]
      : config < 16
        ? [10, 20][config & 1]
        : [2.5, 5, 10, 20][config & 3]
  const code = packet[0] & 3
  const frames = code === 0 ? 1 : code === 3 ? (packet.length > 1 ? packet[1] & 0x3f : 0) : 2
  return Math.round(frames * ms * SAMPLES_PER_MS)
}

const FIRST_PAGE = 0x02
const LAST_PAGE = 0x04

function page(type: number, granule: number, serial: number, seq: number, packet: Buffer): Buffer {
  const full = Math.floor(packet.length / 255)
  const segments = full + 1
  if (segments > 255) throw new Error('packet too large for one page')
  const head = Buffer.alloc(27 + segments)
  head.write('OggS', 0, 'latin1')
  head[5] = type
  head.writeBigInt64LE(BigInt(granule), 6)
  head.writeUInt32LE(serial, 14)
  head.writeUInt32LE(seq, 18)
  head[26] = segments
  head.fill(255, 27, 27 + full)
  head[27 + full] = packet.length % 255
  const out = Buffer.concat([head, packet])
  out.writeUInt32LE(crc32(out), 22) // over the page with this field still zero
  return out
}

const VENDOR = Buffer.from('map-goblin')

export class OggOpusWriter {
  private fd: number | null
  private readonly serial = (Math.random() * 0xffffffff) >>> 0
  private seq = 0
  private granule = 0
  private held: Buffer | null = null

  constructor(file: string, channels = 2) {
    this.fd = openSync(file, 'w')
    const head = Buffer.alloc(19)
    head.write('OpusHead', 0, 'latin1')
    head[8] = 1
    head[9] = channels
    head.writeUInt32LE(48_000, 12)
    this.put(FIRST_PAGE, head)
    const tags = Buffer.alloc(8 + 4 + VENDOR.length + 4)
    tags.write('OpusTags', 0, 'latin1')
    tags.writeUInt32LE(VENDOR.length, 8)
    VENDOR.copy(tags, 12)
    this.put(0, tags)
  }

  /** Samples written so far, the packet still held back included. */
  get samples(): number {
    return this.granule + (this.held ? opusSamples(this.held) : 0)
  }

  /** One packet is always held back, so the last page can carry the end mark. */
  write(packet: Buffer): void {
    this.flush(0)
    this.held = Buffer.from(packet)
  }

  end(): void {
    if (this.fd === null) return
    this.flush(LAST_PAGE)
    closeSync(this.fd)
    this.fd = null
  }

  private flush(type: number): void {
    if (!this.held) return
    this.granule += opusSamples(this.held)
    this.put(type, this.held)
    this.held = null
  }

  private put(type: number, packet: Buffer): void {
    if (this.fd !== null) writeSync(this.fd, page(type, this.granule, this.serial, this.seq++, packet))
  }
}

/** Every packet of an Ogg file, the two header ones first — how the tests read a recording back. */
export function readOggPackets(file: string): Buffer[] {
  const buf = readFileSync(file)
  const packets: Buffer[] = []
  let pos = 0
  let part: Buffer[] = []
  while (pos + 27 <= buf.length && buf.toString('latin1', pos, pos + 4) === 'OggS') {
    const segments = buf[pos + 26]
    let at = pos + 27 + segments
    for (const length of buf.subarray(pos + 27, pos + 27 + segments)) {
      part.push(buf.subarray(at, at + length))
      at += length
      if (length < 255) {
        packets.push(Buffer.concat(part))
        part = []
      }
    }
    pos = at
  }
  return packets
}
