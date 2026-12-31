import { existsSync, mkdtempSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openDb } from '../db/db'
import { createCampaigns, createSessions, createSittings } from '../db/stores'
import { cardText } from '../lib/card'
import type { GoblinEvent } from '../goblin/observer'
import { fakeDoor } from './__fixtures__/fake-voice'
import { createFollow } from './follow'

const DM = '100'
const PLAYER = '11'

const snapshot: GoblinEvent = {
  type: 'session-state',
  state: {
    protocolVersion: 7,
    sessionId: 'sess-1',
    campaignId: 'camp-1',
    activeSceneId: 's1',
    scenes: [{ id: 's1', name: 'Mansion', mapId: null }],
    players: [{ identityId: 'seat-1', name: 'Aino', role: 'player', connected: true, discord: { id: PLAYER, name: 'aino' } }],
    modules: {
      tokens: { byScene: { s1: { t1: { id: 't1', name: 'Nettle', kind: 'pc', ownerId: 'seat-1' } } } },
    },
  },
}

function harness(over: { transcript?: boolean; mute?: string } = {}) {
  const db = openDb(':memory:')
  const campaigns = createCampaigns(db)
  const sessions = createSessions(db)
  const sittings = createSittings(db)
  const campaign = (id: string, dm = DM): void => {
    campaigns.upsert({
      goblinCampaignId: id,
      name: `Keep ${id}`,
      channelId: `players-${id}`,
      dmChannelId: `dm-${id}`,
      dmDiscordId: dm,
      roleId: 'role',
    })
    campaigns.setTranscript(id, over.transcript ?? true)
  }
  campaign('camp-1')
  const voice = fakeDoor({
    [DM]: { name: 'Sai', bot: false },
    [PLAYER]: { name: 'Aino', bot: false },
    '33': { name: 'Visitor', bot: false },
  })
  const botData = mkdtempSync(join(tmpdir(), 'voice-'))
  const posted: { channelId: string; text: string }[] = []
  const over_: number[] = []
  const follow = createFollow({
    door: voice.door,
    botData,
    sittings,
    campaignById: campaigns.byId,
    announce: async (channelId, spec) => {
      if (channelId === over.mute) return undefined
      posted.push({ channelId, text: cardText(spec) })
      return { messageId: 'm' }
    },
    onSittingOver: (id) => over_.push(id),
    logger: { warn: vi.fn(), info: vi.fn() },
  })
  /** The table goes live, or the DM changes channel — and the bot has settled. */
  const live = async (sessionId = 'sess-1', campaignId = 'camp-1', startedAt?: number): Promise<void> => {
    const row = sessions.start(sessionId, campaignId, 'CODE')
    follow.event(startedAt ? { ...row, startedAt } : row, snapshot)
    await follow.check()
  }
  const dmIn = async (channelId: string | null, dm = DM): Promise<void> => {
    if (channelId) voice.where.set(dm, channelId)
    else voice.where.delete(dm)
    await follow.check()
  }
  return { ...voice, campaign, campaigns, sittings, follow, posted, over: over_, live, dmIn, botData }
}

describe('following the DM', () => {
  it('joins when the DM joins, moves when they move, leaves when they leave', async () => {
    const t = harness()
    await t.live()
    expect(t.calls).toHaveLength(0)

    await t.dmIn('voice-1')
    expect(t.calls[0].channelId).toBe('voice-1')
    expect(t.posted).toEqual([
      {
        channelId: 'players-camp-1',
        text: "Session · Keep camp-1\nThis session is being transcribed for the DM. The sound stays on the DM's machine.",
      },
    ])

    await t.dmIn('voice-2')
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0].channelId).toBe('voice-2')
    expect(t.posted).toHaveLength(1) // the same sitting, so no second notice
    expect(t.over).toEqual([])

    await t.dmIn(null)
    expect(t.calls[0].left).toBe(true)
    expect(t.over).toEqual([1])
    expect(t.sittings.byId(1)).toMatchObject({ goblinSessionId: 'sess-1', status: 'pending' })
  })

  it('leaves when the session ends, and stays out after', async () => {
    const t = harness()
    await t.dmIn('voice-1')
    await t.live()
    t.follow.ended('sess-1')
    await t.follow.check()
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0].left).toBe(true)
    expect(t.over).toEqual([1])
  })

  it('goes nowhere with the switch off, and answers the switch mid-session', async () => {
    const t = harness({ transcript: false })
    await t.dmIn('voice-1')
    await t.live()
    expect(t.calls).toHaveLength(0)
    expect(t.posted).toEqual([])

    t.campaigns.setTranscript('camp-1', true)
    await t.follow.check()
    expect(t.calls).toHaveLength(1)
    t.campaigns.setTranscript('camp-1', false)
    await t.follow.check()
    expect(t.calls[0].left).toBe(true)
  })

  it('leaves at once when the DM left while it was still joining', async () => {
    const t = harness()
    await t.live()
    t.where.set(DM, 'voice-1')
    const settled = t.follow.check()
    t.where.delete(DM)
    void t.follow.check()
    await settled
    expect(t.calls[0].left).toBe(true)
  })

  it('says once that it cannot get in, and tries again when the DM comes back', async () => {
    const t = harness()
    t.refused.add('voice-1').add('voice-2')
    await t.live()
    await t.dmIn('voice-1')
    await t.follow.check()
    await t.dmIn('voice-2')
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0].channelId).toBe('dm-camp-1')
    expect(t.posted[0].text).toContain("I can't get into <#voice-1>")

    t.refused.clear()
    await t.follow.check()
    expect(t.calls).toHaveLength(0) // still the channel it was refused
    await t.dmIn(null)
    await t.dmIn('voice-2')
    expect(t.calls).toHaveLength(1)
  })

  it('ends the sitting when the DM moves somewhere it cannot follow', async () => {
    const t = harness()
    t.refused.add('voice-2')
    await t.live()
    await t.dmIn('voice-1')
    await t.dmIn('voice-2')
    expect(t.calls[0].left).toBe(true)
    expect(t.over).toEqual([1])
    expect(t.posted.at(-1)?.text).toContain("I can't get into <#voice-2>")
  })

  it('does not push back in after being put out of the call', async () => {
    const t = harness()
    await t.live()
    await t.dmIn('voice-1')
    t.calls[0].lose()
    expect(t.over).toEqual([1])
    await t.follow.check()
    expect(t.calls).toHaveLength(1)
    expect(t.posted.at(-1)).toMatchObject({ channelId: 'dm-camp-1' })
    expect(t.posted.at(-1)?.text).toContain("I'm no longer in <#voice-1>")
  })

  it('keeps nothing when the players could not be told', async () => {
    const t = harness({ mute: 'players-camp-1' })
    await t.live()
    await t.dmIn('voice-1')
    expect(t.calls[0].left).toBe(true)
    expect(t.sittings.byId(1)).toBeUndefined()
    expect(t.posted.map((p) => p.channelId)).toEqual(['dm-camp-1'])
  })

  it("is in one call at a time: another DM's table waits, the same DM's newer table takes over", async () => {
    const t = harness()
    t.campaign('camp-2', '200')
    t.campaign('camp-3')
    await t.dmIn('voice-1')
    await t.live('sess-1', 'camp-1', 1_000)
    await t.dmIn('voice-9', '200')
    await t.live('sess-2', 'camp-2', 2_000)
    expect(t.calls.map((c) => c.channelId)).toEqual(['voice-1'])

    await t.live('sess-3', 'camp-3', 3_000)
    expect(t.calls.map((c) => [c.channelId, c.left])).toEqual([['voice-1', true], ['voice-1', false]])
    expect(t.sittings.byId(2)?.goblinSessionId).toBe('sess-3')
  })

  it('knows whether the DM is in voice', async () => {
    const t = harness()
    const campaign = t.campaigns.byId('camp-1')!
    expect(t.follow.dmInVoice(campaign)).toBe(false)
    await t.dmIn('voice-1')
    expect(t.follow.dmInVoice(campaign)).toBe(true)
  })
})

describe('what a sitting keeps', () => {
  it('labels each voice as it is heard, and saves names and losses with the sitting', async () => {
    const t = harness()
    await t.live()
    await t.dmIn('voice-1')
    const [call] = t.calls
    for (const id of [DM, PLAYER, '33']) {
      call.speak(id)
      call.packet(id)
      call.end(id)
    }
    // Saved already, before the call is over: a crash now would lose none of it.
    expect(Object.keys(t.sittings.byId(1)!.speakers)).toEqual([PLAYER, '33', DM])

    // The token leaves the map; the label stays what it was when they spoke.
    t.follow.event({ goblinSessionId: 'sess-1' } as never, { type: 'tokens', state: { byScene: { s1: {} } } })
    call.speak(PLAYER)
    call.packet(PLAYER)
    call.debug('Failed to decrypt a packet (1 consecutive fails)')
    await t.dmIn(null)

    const sitting = t.sittings.byId(1)!
    expect(sitting.speakers).toEqual({
      [DM]: { name: 'Sai', as: 'DM', stretches: 1, packets: 1, errors: 0 },
      [PLAYER]: { name: 'Aino', as: 'Nettle', stretches: 2, packets: 2, errors: 0 },
      '33': { name: 'Visitor', as: null, stretches: 1, packets: 1, errors: 0 },
    })
    expect(sitting.undecoded).toBe(1)
    expect(sitting.names).toEqual(['Mansion', 'Keep camp-1'])
    const dir = join(t.botData, 'voice', 'sess-1', String(sitting.startedAt))
    expect(existsSync(dir)).toBe(true)
    expect(readdirSync(dir).every((name) => /^\d+-\d+\.ogg$/.test(name))).toBe(true)
  })
})
