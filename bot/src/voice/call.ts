// The voice call as the rest of this folder sees it. discord-voice.ts is the only file that
// knows the real one; the tests drive a fake.

export interface VoiceCall {
  /** Somebody began to talk. */
  onSpeaking: (listener: (userId: string) => void) => void
  /** Hands over one person's packets until they have been quiet for `silenceMs`. `end` fires
   * once, with the error when the sound broke off instead of stopping. */
  listen: (
    userId: string,
    silenceMs: number,
    on: { packet: (packet: Buffer) => void; end: (error?: Error) => void },
  ) => void
  /** The voice library's own debug lines. */
  onDebug: (listener: (line: string) => void) => void
  /** The connection is gone and will not come back by itself. Never fires after `leave`. */
  onLost: (listener: () => void) => void
  /** Rejects when the bot cannot see or connect to that channel. */
  move: (channelId: string) => Promise<void>
  leave: () => void
}

export interface Person {
  /** Their name in this Discord server. */
  name: string
  bot: boolean
}

/** Discord's voice side: who is where, and the way in. */
export interface VoiceDoor {
  /** The voice channel somebody is in, or null. */
  channelOf: (userId: string) => string | null
  /** Known for anyone in the bot's voice channel; undefined when Discord never said. */
  person: (userId: string) => Person | undefined
  /** Rejects when the bot cannot see or connect to that channel. */
  join: (channelId: string) => Promise<VoiceCall>
}
