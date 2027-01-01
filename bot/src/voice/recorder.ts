// One sitting's sound: a small Ogg file per stretch of speech per person, written as the packets
// arrive and never decoded here.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { log as defaultLog } from '../lib/log'
import type { Person, VoiceCall } from './call'
import { OggOpusWriter, opusSamples, SAMPLES_PER_MS, SILENCE_FRAME } from './ogg'

/** A pause this long ends a stretch of speech, and its file. */
export const SILENCE_MS = 1_000

/** Packets come every 20 ms; anything under this is the network's jitter, not a pause. */
const GAP_MS = 100

/** What was heard of one person. A gap in the sound shows here, so it can be said out loud. */
export interface Tally {
  /** Sound files written. */
  stretches: number
  packets: number
  /** Streams that broke off with an error instead of ending in silence. */
  errors: number
}

export interface Recorder {
  tally: (userId: string) => Tally
  /** Packets the voice library could not decrypt, whoever they came from. */
  undecoded: () => number
  /** Closes every open file. Nothing is written after it. */
  stop: () => void
}

export interface RecorderDeps {
  call: VoiceCall
  /** Created with the first file, so a silent sitting leaves nothing behind. */
  dir: string
  person: (userId: string) => Person | undefined
  /** A stretch of this person's speech is over and counted. */
  onStretch: (userId: string) => void
  logger: Pick<typeof defaultLog, 'warn'>
}

export const soundFileName = (userId: string, startedAt: number): string => `${userId}-${startedAt}.ogg`

export function createRecorder(deps: RecorderDeps): Recorder {
  const tallies = new Map<string, Tally>()
  /** How to end each stretch still being listened to. */
  const open = new Map<string, () => void>()
  let undecoded = 0
  let stopped = false

  const tally = (userId: string): Tally => {
    const found = tallies.get(userId) ?? { stretches: 0, packets: 0, errors: 0 }
    tallies.set(userId, found)
    return found
  }

  function listen(userId: string): void {
    // Somebody already listened to is in the same stretch still: a pause under a second.
    if (stopped || open.has(userId) || deps.person(userId)?.bot) return
    let ogg: OggOpusWriter | null = null
    let startedAt = 0
    let closed = false

    const close = (broke: boolean): void => {
      if (closed) return
      closed = true
      open.delete(userId)
      const counts = tally(userId)
      if (broke) counts.errors += 1
      if (ogg) counts.stretches += 1
      try {
        ogg?.end()
      } catch (error) {
        deps.logger.warn('voice file close failed', { error: String(error) })
      }
      if (broke || ogg) deps.onStretch(userId)
    }
    open.set(userId, () => close(false))

    deps.call.listen(userId, SILENCE_MS, {
      packet: (packet) => {
        // Discord's silence frame: three bytes, sent when somebody stops talking.
        if (closed || packet.length <= SILENCE_FRAME.length) return
        try {
          const now = Date.now()
          if (!ogg) {
            mkdirSync(deps.dir, { recursive: true })
            // Named by the first sound, not by when listening began: a stream listened to again
            // after an error can wait a long while for its next word.
            startedAt = now
            ogg = new OggOpusWriter(join(deps.dir, soundFileName(userId, startedAt)))
          }
          // Nothing is sent during a short pause, so the pause is written as silence: a line's
          // clock time is its place in the file, and people's lines are ordered by it.
          const gap = now - startedAt - ogg.samples / SAMPLES_PER_MS
          if (gap > GAP_MS)
            for (let ms = 20; ms <= gap; ms += opusSamples(SILENCE_FRAME) / SAMPLES_PER_MS) ogg.write(SILENCE_FRAME)
          ogg.write(packet)
          tally(userId).packets += 1
        } catch (error) {
          // A full disk must not take the bot down with it.
          deps.logger.warn('voice file write failed', { error: String(error) })
          close(true)
        }
      },
      end: (error) => {
        if (closed) return
        close(error !== undefined)
        // The first packets after joining can break a stream while the person is still talking,
        // and nobody announces them a second time.
        if (error) listen(userId)
      },
    })
  }

  deps.call.onSpeaking(listen)
  deps.call.onDebug((line) => {
    if (!stopped && line.includes('Failed to decrypt')) undecoded += 1
  })

  return {
    tally,
    undecoded: () => undecoded,
    stop: () => {
      stopped = true
      for (const end of [...open.values()]) end()
    },
  }
}
