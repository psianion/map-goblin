import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openDb } from '../db/db'
import { createCampaigns, createSessions, createSittings, type Speaker } from '../db/stores'
import { cardText } from '../lib/card'
import { createTranscriptJob, sittingDir } from './job'
import type { Speech } from './speech'

const START = new Date(2026, 11, 30, 20, 14, 0).getTime()
const speaker = (name: string, as: string | null): Speaker => ({ name, as, stretches: 1, packets: 50, errors: 0 })

function harness() {
  const db = openDb(':memory:')
  const campaigns = createCampaigns(db)
  campaigns.upsert({
    goblinCampaignId: 'camp-1',
    name: 'Testing 02',
    channelId: 'players',
    dmChannelId: 'dm-chan',
    dmDiscordId: '1',
    roleId: 'role',
  })
  const sessions = createSessions(db)
  sessions.start('sess-1', 'camp-1', 'CODE')
  const sittings = createSittings(db)
  const botData = mkdtempSync(join(tmpdir(), 'voice-'))
  const posted: { channelId: string; text: string; file?: string }[] = []
  /** What the service hears in each file, by the file's own bytes. */
  const heard: Record<string, Awaited<ReturnType<Speech['transcribe']>>> = {}
  const state = { up: true, canPost: true }
  const asked: string[] = []
  const job = () =>
    createTranscriptJob({
      botData,
      sittings,
      sessions,
      campaignById: campaigns.byId,
      speech: {
        ready: async () => state.up,
        transcribe: async (ogg) => {
          if (!state.up) throw new TypeError('fetch failed')
          asked.push(ogg.toString())
          return heard[ogg.toString()] ?? []
        },
      },
      announce: async (channelId, spec, files) => {
        if (!state.canPost) return undefined
        posted.push({ channelId, text: cardText(spec), ...(files ? { file: files[0].data.toString('utf8') } : {}) })
        return { messageId: 'm' }
      },
      wait: async () => {},
      logger: { warn: vi.fn(), info: vi.fn() },
    })
  /** A finished call: each file as [account, ms after the call began, its bytes]. */
  const sitting = (files: [string, number, string][], startedAt = START): number => {
    const made = sittings.start('sess-1', startedAt)
    const dir = sittingDir(botData, made)
    mkdirSync(dir, { recursive: true })
    for (const [user, after, bytes] of files) writeFileSync(join(dir, `${user}-${startedAt + after}.ogg`), bytes)
    sittings.saveHeard(made.id, {
      speakers: files.length ? { '1': speaker('Sai', 'DM'), '2': speaker('Aino', 'Nettle'), '3': speaker('Visitor', null) } : {},
      names: ['Strahd', 'Testing 02'],
      undecoded: 0,
    })
    sittings.finish(made.id, startedAt + 60_000)
    return made.id
  }
  return { sittings, heard, state, asked, posted, job, sitting, botData }
}

describe('the transcript job', () => {
  it('writes every line in spoken order, labelled and cleaned, into the DM channel', async () => {
    const t = harness()
    const id = t.sitting([
      ['2', 6_000, 'b'],
      ['1', 5_000, 'a'],
      ['3', 9_000, 'c'],
      ['3', 20_000, 'noise'],
    ])
    t.heard.a = [
      { start: 0, end: 2, text: ' Strad opens the door.' },
      { start: 3, end: 4, text: 'What now?' },
    ]
    t.heard.b = [{ start: 0.2, end: 2, text: 'Main dekhta hoon.' }]
    t.heard.c = [{ start: 0, end: 1, text: 'nan' }]
    await t.job().run(id)

    expect(t.asked).toEqual(['a', 'b', 'c', 'noise'])
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0].channelId).toBe('dm-chan')
    expect(t.posted[0].text).toContain('What was said in the call on 30 December 2026.')
    expect(t.posted[0].text).toContain('attachment://transcript-2026-12-30-2014.md')
    expect(t.posted[0].file).toBe(
      [
        'Testing 02 · 30 December 2026 · 1m · 2 speakers',
        '',
        '[20:14:05] DM (Sai): Strahd opens the door.',
        '[20:14:06] Nettle (Aino): Main dekhta hoon.',
        '[20:14:08] DM (Sai): What now?',
        '',
      ].join('\n'),
    )
    expect(t.sittings.byId(id)?.status).toBe('done')
    expect(t.sittings.lines(id)[0]).toMatchObject({ startedAt: START + 5_000, endedAt: START + 7_000, discordId: '1' })
    // Kept, until it is decided otherwise.
    expect(existsSync(sittingDir(t.botData, t.sittings.byId(id)!))).toBe(true)
  })

  it('never runs twice for a sitting that is done', async () => {
    const t = harness()
    const id = t.sitting([['1', 0, 'a']])
    t.heard.a = [{ start: 0, end: 1, text: 'Hello.' }]
    const job = t.job()
    await Promise.all([job.run(id), job.run(id)])
    await t.job().resume()
    expect(t.asked).toEqual(['a'])
    expect(t.posted).toHaveLength(1)
    expect(t.sittings.lines(id)).toHaveLength(1)
  })

  it('waits when the service is away, says so once, and catches up on a later start', async () => {
    const t = harness()
    const id = t.sitting([['1', 0, 'a']])
    t.heard.a = [{ start: 0, end: 1, text: 'Hello.' }]
    t.state.up = false
    await t.job().run(id)
    await t.job().resume()
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0].channelId).toBe('dm-chan')
    expect(t.posted[0].text).toContain('is waiting')
    expect(t.posted[0].text).not.toMatch(/http|fetch|\d{4,5}\b(?<!2026)/)

    t.state.up = true
    await t.job().resume()
    expect(t.posted).toHaveLength(2)
    expect(t.posted[1].file).toContain('DM (Sai): Hello.')
    expect(t.sittings.byId(id)?.status).toBe('done')
  })

  it('posts from the saved lines when only the post had failed', async () => {
    const t = harness()
    const id = t.sitting([['1', 0, 'a']])
    t.heard.a = [{ start: 0, end: 1, text: 'Hello.' }]
    t.state.canPost = false
    await t.job().run(id)
    expect(t.sittings.byId(id)?.status).toBe('written')
    t.state.canPost = true
    await t.job().resume()
    expect(t.asked).toEqual(['a'])
    expect(t.posted[0].file).toContain('Hello.')
  })

  it('picks up a call the last run of the bot was cut off in', async () => {
    const t = harness()
    const made = t.sittings.start('sess-1', START)
    const dir = sittingDir(t.botData, made)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `1-${START}.ogg`), 'a')
    t.heard.a = [{ start: 0, end: 1, text: 'Hello.' }]
    await t.job().resume()
    expect(t.posted[0].file).toContain('Someone: Hello.')
  })

  it('skips a file that cannot be read and says so', async () => {
    const t = harness()
    const id = t.sitting([['1', 0, 'bad'], ['1', 5_000, 'a']])
    t.heard.bad = 'unreadable'
    t.heard.a = [{ start: 0, end: 1, text: 'Hello.' }]
    await t.job().run(id)
    expect(t.posted[0].file).toContain('Note: 1 sound file could not be read.')
    expect(t.posted[0].file).toContain('Hello.')
  })

  it('says nothing of a call nobody spoke in, and one line when no words came of the sound', async () => {
    const t = harness()
    await t.job().run(t.sitting([]))
    expect(t.posted).toEqual([])
    await t.job().run(t.sitting([['1', 0, 'noise']], START + 100_000))
    expect(t.posted).toHaveLength(1)
    expect(t.posted[0]).not.toHaveProperty('file')
    expect(t.posted[0].text).toContain('I heard no words')
  })
})
