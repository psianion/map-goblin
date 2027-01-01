// The real voice side, and the only file that names @discordjs/voice. Loaded only when
// transcripts are set up, so a bot without them never touches the library.

import type { Client, Guild, VoiceBasedChannel } from 'discord.js'
import {
  EndBehaviorType,
  entersState,
  joinVoiceChannel,
  VoiceConnectionDisconnectReason,
  VoiceConnectionStatus,
  type VoiceConnection,
} from '@discordjs/voice'
import type { VoiceCall, VoiceDoor } from './call'

const READY_MS = 30_000
/** A channel move or a region change looks like a disconnect at first, then reconnects by itself. */
const SECOND_THOUGHT_MS = 5_000
const MAX_REJOINS = 5
/** Discord's close code for "you were moved or put out", as opposed to a dropped line. */
const PUT_OUT = 4014

export function createDiscordVoice(client: Client, guildId: string): VoiceDoor {
  const guild = (): Guild | undefined => client.guilds.cache.get(guildId)

  /** The channel, once it is certain the bot may see it and connect to it, with everyone already
   * in it known: Discord sends who is in a call without saying who is a bot. */
  async function enterable(channelId: string): Promise<VoiceBasedChannel> {
    const channel = guild()?.channels.cache.get(channelId)
    if (!channel?.isVoiceBased() || !channel.joinable) throw new Error('no access to that voice channel')
    const present = [...channel.guild.voiceStates.cache.values()].filter((state) => state.channelId === channelId)
    const unknown = present.map((state) => state.id).filter((id) => !channel.guild.members.cache.has(id))
    if (unknown.length) await channel.guild.members.fetch({ user: unknown }).catch(() => undefined)
    return channel
  }

  return {
    channelOf: (userId) => guild()?.voiceStates.cache.get(userId)?.channelId ?? null,

    person: (userId) => {
      const member = guild()?.members.cache.get(userId)
      return member && { name: member.displayName, bot: member.user.bot }
    },

    join: async (channelId) => {
      const channel = await enterable(channelId)
      const connection = joinVoiceChannel({
        channelId,
        guildId,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: false, // a deafened bot is sent no sound
        selfMute: true,
        debug: true, // the failed-to-decrypt lines are only written with this on
      })
      // Without a listener an 'error' event takes the process down.
      connection.on('error', () => {})
      try {
        await entersState(connection, VoiceConnectionStatus.Ready, READY_MS)
      } catch (error) {
        if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy()
        throw error
      }
      return callOver(connection, enterable)
    },
  }
}

function callOver(connection: VoiceConnection, enterable: (channelId: string) => Promise<unknown>): VoiceCall {
  let left = false
  let lost: (() => void) | undefined

  const destroy = (): void => {
    if (connection.state.status !== VoiceConnectionStatus.Destroyed) connection.destroy()
  }
  const giveUp = (): void => {
    if (left) return
    left = true
    destroy()
    lost?.()
  }

  connection.on(VoiceConnectionStatus.Disconnected, (_before, now) => {
    void (async () => {
      if (now.reason === VoiceConnectionDisconnectReason.WebSocketClose && now.closeCode === PUT_OUT) {
        await Promise.race([
          entersState(connection, VoiceConnectionStatus.Signalling, SECOND_THOUGHT_MS),
          entersState(connection, VoiceConnectionStatus.Connecting, SECOND_THOUGHT_MS),
        ])
        return
      }
      if (connection.rejoinAttempts >= MAX_REJOINS) throw new Error('voice connection lost')
      await new Promise((resolve) => setTimeout(resolve, (connection.rejoinAttempts + 1) * SECOND_THOUGHT_MS))
      if (!left) connection.rejoin()
    })().catch(giveUp)
  })

  return {
    onSpeaking: (listener) => {
      connection.receiver.speaking.on('start', listener)
    },
    listen: (userId, silenceMs, on) => {
      const stream = connection.receiver.subscribe(userId, {
        end: { behavior: EndBehaviorType.AfterSilence, duration: silenceMs },
      })
      let broke: Error | undefined
      stream.on('data', on.packet)
      stream.once('error', (error: Error) => {
        broke = error
      })
      // 'close' and not 'error': until it, the library still answers with this same dead stream.
      stream.once('close', () => on.end(broke))
    },
    onDebug: (listener) => {
      connection.on('debug', listener)
    },
    onLost: (listener) => {
      lost = listener
    },
    move: async (channelId) => {
      await enterable(channelId)
      connection.rejoin({ ...connection.joinConfig, channelId })
      await entersState(connection, VoiceConnectionStatus.Ready, READY_MS)
    },
    leave: () => {
      left = true
      destroy()
    },
  }
}
