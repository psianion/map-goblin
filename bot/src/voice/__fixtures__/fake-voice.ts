import type { Person, VoiceCall, VoiceDoor } from '../call'

/** One 20 ms packet of speech: a config-31 header byte and some sound. */
export const PACKET = Buffer.from([0xf8, 1, 2, 3, 4, 5])

export interface FakeCall extends VoiceCall {
  channelId: string
  left: boolean
  speak: (userId: string) => void
  packet: (userId: string, packet?: Buffer) => void
  end: (userId: string, error?: Error) => void
  listening: (userId: string) => boolean
  debug: (line: string) => void
  lose: () => void
}

export function fakeCall(channelId = 'voice-1', refused: ReadonlySet<string> = new Set()): FakeCall {
  type Handlers = Parameters<VoiceCall['listen']>[2]
  const streams = new Map<string, Handlers>()
  let speaking: (userId: string) => void = () => {}
  let debug: (line: string) => void = () => {}
  let lost: () => void = () => {}
  const call: FakeCall = {
    channelId,
    left: false,
    onSpeaking: (listener) => void (speaking = listener),
    listen: (userId, _silenceMs, on) => void streams.set(userId, on),
    onDebug: (listener) => void (debug = listener),
    onLost: (listener) => void (lost = listener),
    move: async (to) => {
      if (refused.has(to)) throw new Error('no access')
      call.channelId = to
    },
    leave: () => void (call.left = true),
    speak: (userId) => speaking(userId),
    packet: (userId, packet = PACKET) => streams.get(userId)?.packet(packet),
    end: (userId, error) => {
      const on = streams.get(userId)
      streams.delete(userId)
      on?.end(error)
    },
    listening: (userId) => streams.has(userId),
    debug: (line) => debug(line),
    lose: () => lost(),
  }
  return call
}

/** Discord's voice side with everyone where the test puts them. */
export function fakeDoor(people: Record<string, Person> = {}) {
  const where = new Map<string, string>()
  const refused = new Set<string>()
  const calls: FakeCall[] = []
  const door: VoiceDoor = {
    channelOf: (userId) => where.get(userId) ?? null,
    person: (userId) => people[userId],
    join: async (channelId) => {
      if (refused.has(channelId)) throw new Error('no access')
      const call = fakeCall(channelId, refused)
      calls.push(call)
      return call
    },
  }
  return { door, where, refused, calls }
}
