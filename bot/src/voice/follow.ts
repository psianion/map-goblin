// Which voice call the bot is in. One rule: while a table is live and its campaign's Transcript
// switch is on, the bot is in the DM's voice channel, and nowhere otherwise. Everything that
// could change the answer calls `check`, which works out where the bot belongs and goes there.

import type { BotSession, Campaign, Heard, Sittings } from '../db/stores'
import type { GoblinEvent } from '../goblin/observer'
import type { ContainerSpec } from '../lib/card'
import type { log as defaultLog } from '../lib/log'
import type { VoiceCall, VoiceDoor } from './call'
import { createCast, type Cast } from './cast'
import { sittingDir } from './job'
import { createRecorder, type Recorder } from './recorder'

export interface FollowDeps {
  door: VoiceDoor
  botData: string
  sittings: Sittings
  campaignById: (campaignId: string) => Campaign | undefined
  announce: (channelId: string, spec: ContainerSpec) => Promise<{ messageId: string } | undefined>
  /** A sitting is over and its transcript is owed. */
  onSittingOver: (sittingId: number) => void
  logger: Pick<typeof defaultLog, 'warn' | 'info'>
}

export interface Follow {
  /** Every frame of a table being watched. The first one is what makes the table live here. */
  event: (row: BotSession, event: GoblinEvent) => void
  ended: (goblinSessionId: string) => void
  /** Somebody changed voice channel, or a switch was flipped. Resolves once the bot has settled. */
  check: () => Promise<void>
  dmInVoice: (campaign: Campaign) => boolean
}

interface Table {
  row: BotSession
  cast: Cast
  /** The channel the bot could not get into or was cut off from: left alone until the DM leaves it. */
  avoid: string | null
  /** The DM has been told this session that the bot cannot get in. */
  told: boolean
}

interface Seated {
  table: Table
  sittingId: number
  channelId: string
  call: VoiceCall
  recorder: Recorder
  heard: Heard
}

interface Wanted {
  table: Table
  campaign: Campaign
  channelId: string
}

export function createFollow(deps: FollowDeps): Follow {
  const tables = new Map<string, Table>()
  let seated: Seated | undefined
  let settling: Promise<void> | undefined
  let again = false

  /** Where the bot belongs. It can be in one call at a time, so with several live tables the
   * one it is in keeps it — unless the same DM has since opened a newer table. */
  function wanted(): Wanted | undefined {
    const all = [...tables.values()]
      .sort((a, b) => b.row.startedAt - a.row.startedAt)
      .flatMap((table): Wanted[] => {
        const campaign = deps.campaignById(table.row.campaignId)
        if (!campaign?.transcript) return []
        const channelId = deps.door.channelOf(campaign.dmDiscordId)
        if (channelId !== table.avoid) table.avoid = null
        return channelId && !table.avoid ? [{ table, campaign, channelId }] : []
      })
    const current = all.find((want) => want.table === seated?.table)
    return current ? all.find((want) => want.campaign.dmDiscordId === current.campaign.dmDiscordId) : all[0]
  }

  const tellDm = (campaign: Campaign, text: string): Promise<unknown> =>
    deps
      .announce(campaign.dmChannelId, { eyebrow: 'Transcript', blocks: [text] })
      .catch((error: unknown) => deps.logger.warn('transcript word to the DM failed', { error: String(error) }))

  async function cannotJoin({ table, campaign, channelId }: Wanted, error: unknown): Promise<void> {
    deps.logger.warn('voice channel not joined', { channelId, error: String(error) })
    table.avoid = channelId
    if (table.told) return
    table.told = true
    await tellDm(
      campaign,
      `I can't get into <#${channelId}>, so there is no transcript for now. Allow me to view that channel and connect to it, then leave it and join again.`,
    )
  }

  /** The label is taken as people speak: seats and tokens change, and are gone once the table closes. */
  function hear(now: Seated, userId: string): void {
    const campaign = deps.campaignById(now.table.row.campaignId)
    const before = now.heard.speakers[userId]
    now.heard.speakers[userId] = {
      name: deps.door.person(userId)?.name ?? before?.name ?? 'Someone',
      as: userId === campaign?.dmDiscordId ? 'DM' : (now.table.cast.characterOf(userId) ?? before?.as ?? null),
      ...now.recorder.tally(userId),
    }
    save(now)
  }

  function save(now: Seated): void {
    const campaign = deps.campaignById(now.table.row.campaignId)
    now.heard.names = [...now.table.cast.names(), ...(campaign ? [campaign.name] : [])]
    now.heard.undecoded = now.recorder.undecoded()
    deps.sittings.saveHeard(now.sittingId, now.heard)
  }

  function leave(): void {
    const now = seated
    if (!now) return
    now.recorder.stop()
    seated = undefined
    now.call.leave()
    save(now)
    deps.sittings.finish(now.sittingId, Date.now())
    deps.logger.info('left voice', { sitting: now.sittingId })
    deps.onSittingOver(now.sittingId)
  }

  async function join(want: Wanted): Promise<void> {
    const { table, campaign, channelId } = want
    let call: VoiceCall
    try {
      call = await deps.door.join(channelId)
    } catch (error) {
      return cannotJoin(want, error)
    }
    // The players are told before anything is kept; without the notice nothing is.
    const notice = await deps
      .announce(campaign.channelId, {
        eyebrow: `Session · ${campaign.name}`,
        blocks: ["This session is being transcribed for the DM. The sound stays on the DM's machine."],
      })
      .catch(() => undefined)
    if (!notice) {
      call.leave()
      table.avoid = channelId
      await tellDm(
        campaign,
        `I couldn't tell the players in <#${campaign.channelId}> that the call is being transcribed, so I'm not transcribing it. Leave the voice channel and join again to retry.`,
      )
      return
    }

    const sitting = deps.sittings.start(table.row.goblinSessionId, Date.now())
    const recorder = createRecorder({
      call,
      dir: sittingDir(deps.botData, sitting),
      person: deps.door.person,
      onStretch: (userId) => hear(now, userId),
      logger: deps.logger,
    })
    const now: Seated = {
      table,
      sittingId: sitting.id,
      channelId,
      call,
      recorder,
      heard: { speakers: {}, names: [], undecoded: 0 },
    }
    seated = now
    deps.logger.info('joined voice', { sitting: sitting.id, session: sitting.goblinSessionId })
    call.onLost(() => {
      if (seated !== now) return
      const lost = now.channelId
      leave()
      // Put out by hand or cut off for good: either way it does not push its way back in.
      table.avoid = lost
      void tellDm(
        campaign,
        `I'm no longer in <#${lost}>, so the transcript stops here. Leave the channel and join again to start a new one.`,
      )
    })
  }

  async function settle(): Promise<void> {
    const want = wanted()
    if (seated && seated.table !== want?.table) leave()
    if (!want) return
    if (!seated) return join(want)
    const now = seated
    if (now.channelId === want.channelId) return
    try {
      await now.call.move(want.channelId)
      now.channelId = want.channelId
    } catch (error) {
      if (seated !== now) return // cut off meanwhile, and the DM knows
      leave()
      await cannotJoin(want, error)
    }
  }

  function check(): Promise<void> {
    again = true
    settling ??= (async () => {
      // Joining takes a while and the answer can change meanwhile: whatever asked during a pass
      // gets a pass of its own after it.
      while (again) {
        again = false
        await settle().catch((error: unknown) => deps.logger.warn('voice follow failed', { error: String(error) }))
      }
      settling = undefined
    })()
    return settling
  }

  return {
    event: (row, event) => {
      let table = tables.get(row.goblinSessionId)
      if (!table) {
        table = { row, cast: createCast(), avoid: null, told: false }
        tables.set(row.goblinSessionId, table)
        void check()
      }
      table.cast.apply(event)
    },
    ended: (goblinSessionId) => {
      if (tables.delete(goblinSessionId)) void check()
    },
    check,
    dmInVoice: (campaign) => deps.door.channelOf(campaign.dmDiscordId) !== null,
  }
}
