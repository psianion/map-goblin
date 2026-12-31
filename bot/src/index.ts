// Boot, and the only file in the package with import-time side effects. Everything it
// wires is a pure or DI-friendly export, which is why none of it needs Discord to be tested.

import { AttachmentBuilder, ChannelType, Events, MessageFlags } from 'discord.js'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { createClient } from './bot/client'
import { registry } from './bot/command-registry'
import { routeInteraction, type RouterDeps } from './bot/interaction-router'
import { deployedCommandIds } from './bot/sync-commands'
import { openDb } from './db/db'
import {
  createCalendar,
  createCampaigns,
  createCharacters,
  createFeedback,
  createLedger,
  createLfgApplications,
  createLfgPosts,
  createNotes,
  createQuests,
  createRolls,
  createSchedulePolls,
  createSessions,
  createSittings,
} from './db/stores'
import { parseEnv } from './env'
import { welcomeMessage } from './features/welcome'
import { campaignBanner } from './goblin/cover'
import { createSessionRunner } from './goblin/live-session'
import { createObserver } from './goblin/observer'
import { createGoblinRest } from './goblin/rest'
import { freshSeats } from './goblin/seat'
import { createChannelLog, installExitFlush } from './lib/channel-log'
import { log, subscribe } from './lib/log'
import { container, type AttachedFile, type ContainerSpec } from './lib/ui'
import { createTranscripts } from './voice/transcripts'

const env = parseEnv()
const db = openDb(join(env.BOT_DATA, 'bot.db'))
const client = createClient()

const channelLog = createChannelLog({
  send: async (text) => {
    const channel = await client.channels.fetch(env.LOG_CHANNEL_ID)
    if (channel?.isSendable()) await channel.send(text)
  },
})
subscribe(channelLog.mirror) // warn/error mirror; redaction already happened below the sink
installExitFlush(channelLog)

const campaigns = createCampaigns(db)
const sessions = createSessions(db)
const calendar = createCalendar(db)
const characters = createCharacters(db)
const goblin = createGoblinRest({ baseUrl: env.GOBLIN_SERVER_URL })

const isSnowflake = (id: string): boolean => /^\d{15,25}$/.test(id)

/** The only place `ws` is named: the observer takes a socket factory so its own tests can
 * drive a fake one, and the runner takes an observer factory for the same reason. */
const announce = async (
  channelId: string,
  spec: ContainerSpec,
  files?: AttachedFile[],
): Promise<{ messageId: string } | undefined> => {
  // A slot a takeover freed reads as a placeholder, not a channel: there is nothing to post to.
  if (!isSnowflake(channelId)) {
    log.warn('post skipped: not a channel', { channelId })
    return undefined
  }
  const channel = await client.channels.fetch(channelId)
  if (!channel?.isSendable()) return undefined
  const message = await channel.send({
    components: [container(spec)],
    // The container's media items reference these by `attachment://<name>` (plan §7), which
    // is how a thumbnail points at its picture.
    ...(files?.length ? { files: files.map((f) => new AttachmentBuilder(f.data, { name: f.name })) } : {}),
    flags: MessageFlags.IsComponentsV2,
    ...(spec.noPing ? { allowedMentions: { parse: [], ...(spec.pingRole ? { roles: [spec.pingRole] } : {}) } } : {}),
  })
  return { messageId: message.id }
}

const edit = async (
  channelId: string,
  messageId: string,
  spec: ContainerSpec,
  files?: AttachedFile[],
): Promise<void> => {
  if (!isSnowflake(channelId)) return
  const channel = await client.channels.fetch(channelId)
  if (!channel?.isTextBased()) return
  const message = await channel.messages.fetch(messageId)
  await message.edit({
    components: [container(spec)],
    flags: MessageFlags.IsComponentsV2,
    // Files given means these are the message's attachments from now on, not more of them.
    ...(files ? { files: files.map((f) => new AttachmentBuilder(f.data, { name: f.name })), attachments: [] } : {}),
  })
}

// The session's log thread (plan §4's stream, threaded). announce() itself needs no thread
// handling — channels.fetch resolves a thread id like any channel id.
const createThread = async (channelId: string, name: string): Promise<{ threadId: string } | undefined> => {
  const channel = await client.channels.fetch(channelId)
  if (channel?.type !== ChannelType.GuildText) return undefined
  const thread = await channel.threads.create({ name })
  return { threadId: thread.id }
}

const archiveThread = async (threadId: string): Promise<void> => {
  const channel = await client.channels.fetch(threadId)
  if (channel?.isThread()) await channel.setArchived(true)
}

const transcripts = await createTranscripts(env.TRANSCRIBER_URL, {
  botData: env.BOT_DATA,
  sittings: createSittings(db),
  sessions,
  campaignById: campaigns.byId,
  announce,
  openDoor: async () => (await import('./voice/discord-voice')).createDiscordVoice(client, env.DISCORD_GUILD_ID),
  logger: log,
})

const sessionRunner = createSessionRunner({
  publicTableUrl: env.PUBLIC_TABLE_URL,
  rest: goblin,
  sessions,
  calendar,
  characters,
  announce,
  edit,
  createThread,
  archiveThread,
  createObserver: (token) =>
    createObserver({
      baseUrl: env.GOBLIN_SERVER_URL,
      token,
      createSocket: (url) => new WebSocket(url),
    }),
  campaignById: campaigns.byId,
  campaignBanner: (campaign) => campaignBanner(campaign, { goblin, goblinAdminPass: env.GOBLIN_ADMIN_PASS, campaigns }),
  watcher: transcripts,
})

/** Filled once the gateway is up; until then a card prints its commands as code. */
const commandIds = new Map<string, string>()

const deps: RouterDeps = {
  ownerId: env.DISCORD_OWNER_ID,
  botData: env.BOT_DATA,
  campaigns,
  characters,
  quests: createQuests(db),
  notes: createNotes(db),
  rolls: createRolls(db),
  ledger: createLedger(db),
  calendar,
  schedulePolls: createSchedulePolls(db),
  lfgPosts: createLfgPosts(db),
  lfgApplications: createLfgApplications(db),
  feedback: createFeedback(db),
  sessions,
  lfgChannelId: env.LFG_CHANNEL_ID,
  publicTableUrl: env.PUBLIC_TABLE_URL,
  commandIds,
  goblin,
  goblinAdminPass: env.GOBLIN_ADMIN_PASS,
  sessionRunner,
  transcripts,
  db,
  registry,
  audit: channelLog.audit,
  announce,
  edit,
}

client.on(Events.InteractionCreate, (interaction) => void routeInteraction(interaction, deps))
client.on(Events.GuildMemberAdd, (member) => {
  if (!env.WELCOME_CHANNEL_ID) return
  void deps.announce(env.WELCOME_CHANNEL_ID, welcomeMessage(member.toString(), member.displayAvatarURL({ size: 256 })))
})
client.on(Events.VoiceStateUpdate, (before, after) => {
  if (before.channelId !== after.channelId) void transcripts?.check()
})
client.once(Events.ClientReady, (ready) => {
  log.info('bot ready', { user: ready.user.tag, guild: env.DISCORD_GUILD_ID })
  // One line in the log channel per boot, so a restart is visible from Discord itself.
  channelLog.audit(`🟢 Online as ${ready.user.tag}`)
  // The deployed command ids, once: cards name their next step as a chip to click.
  void deployedCommandIds(env)
    .then((ids) => ids.forEach((id, name) => commandIds.set(name, id)))
    .catch((error: unknown) => log.warn('command id lookup failed', { error: String(error) }))
  void transcripts?.resume()
  // A table the bot was watching when it went down is still running — or was closed while
  // it was away, which the runner discovers and finalizes. Either way it is picked back up
  // here, after the gateway is live, because resuming edits a message.
  //
  // Seats first, and through the DB rather than by handing them over: resume() reads each
  // campaign row itself, so refreshing the row is all it takes. A dead seat here is worse
  // than a failed command — the WS upgrade refuses it, and the runner reads three refused
  // connects as "the server closed the table" and files a recap for a session still running.
  void (async () => {
    for (const row of sessions.live()) {
      const campaign = campaigns.byId(row.campaignId)
      if (campaign)
        await freshSeats(campaign, { goblin, goblinAdminPass: env.GOBLIN_ADMIN_PASS, campaigns }).catch(
          (error: unknown) => log.warn('seat refresh before resume failed', { campaign: row.campaignId, error: String(error) }),
        )
    }
    sessionRunner.resume()
  })()
})

await client.login(env.DISCORD_BOT_TOKEN)
