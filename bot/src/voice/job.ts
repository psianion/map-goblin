// The transcript job: one finished sitting's sound files through the speech service, the lines
// into the database, one file to the DM channel. Sittings go one at a time, in order, and each
// says in the database how far it got, so a restart picks up where it stopped.

import { readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Campaign, Sessions, Sitting, Sittings, TranscriptLine } from '../db/stores'
import type { ContainerSpec } from '../lib/card'
import type { log as defaultLog } from '../lib/log'
import type { AttachedFile } from '../lib/ui'
import type { Speech } from './speech'
import { callDate, cleanSegment, lossNotes, transcriptFileName, transcriptMarkdown } from './transcript'

/** Whether a call's sound files stay on disk once its transcript is posted. */
const KEEP_SOUND: boolean = true

/** A service started together with the bot needs a moment before it answers. */
const READY_TRIES = 12
const READY_WAIT_MS = 10_000

/** Where one sitting's sound files are, under the bot's data folder. */
export const sittingDir = (botData: string, sitting: Pick<Sitting, 'goblinSessionId' | 'startedAt'>): string =>
  join(botData, 'voice', sitting.goblinSessionId, String(sitting.startedAt))

export interface TranscriptJobDeps {
  botData: string
  sittings: Sittings
  sessions: Pick<Sessions, 'byId'>
  campaignById: (campaignId: string) => Campaign | undefined
  speech: Speech
  announce: (
    channelId: string,
    spec: ContainerSpec,
    files?: AttachedFile[],
  ) => Promise<{ messageId: string } | undefined>
  wait?: (ms: number) => Promise<unknown>
  logger: Pick<typeof defaultLog, 'warn' | 'info'>
}

export interface TranscriptJob {
  /** Queues one sitting; resolves when its turn is over, however it went. */
  run: (sittingId: number) => Promise<void>
  /** Boot: everything still owed, calls cut short by the restart included. */
  resume: () => Promise<void>
}

export function createTranscriptJob(deps: TranscriptJobDeps): TranscriptJob {
  const wait = deps.wait ?? sleep
  let queue: Promise<void> = Promise.resolve()

  /** The sitting's files in the order they were spoken, each named `<account>-<start>.ogg`. */
  function soundFiles(sitting: Sitting): { path: string; userId: string; startedAt: number }[] {
    const dir = sittingDir(deps.botData, sitting)
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      return [] // nobody spoke, so the folder was never made
    }
    return names
      .flatMap((name) => {
        const match = /^(\d+)-(\d+)\.ogg$/.exec(name)
        return match ? [{ path: join(dir, name), userId: match[1], startedAt: Number(match[2]) }] : []
      })
      .sort((a, b) => a.startedAt - b.startedAt)
  }

  async function serviceReady(): Promise<boolean> {
    for (let tries = 1; ; tries++) {
      if (await deps.speech.ready()) return true
      if (tries === READY_TRIES) return false
      await wait(READY_WAIT_MS)
    }
  }

  /** Rejects when the service goes away part-way; nothing is saved then, and the files stay. */
  async function transcribe(sitting: Sitting): Promise<{ lines: TranscriptLine[]; unreadable: number }> {
    const files = soundFiles(sitting)
    const lines: TranscriptLine[] = []
    let unreadable = 0
    if (files.length && !(await serviceReady())) throw new Error('speech service not ready')
    for (const file of files) {
      const segments = await deps.speech.transcribe(readFileSync(file.path))
      if (segments === 'unreadable') {
        unreadable += 1
        continue
      }
      const speaker = sitting.speakers[file.userId]
      for (const segment of segments) {
        const clean = cleanSegment(segment, sitting.names)
        if (!clean) continue
        lines.push({
          startedAt: file.startedAt + Math.round(segment.start * 1000),
          endedAt: file.startedAt + Math.round(segment.end * 1000),
          discordId: file.userId,
          name: speaker?.name ?? 'Someone',
          as: speaker?.as ?? null,
          ...clean,
        })
      }
    }
    return { lines, unreadable }
  }

  async function work(sittingId: number): Promise<void> {
    const sitting = deps.sittings.byId(sittingId)
    if (!sitting || sitting.status === 'done' || sitting.status === 'recording') return
    const session = deps.sessions.byId(sitting.goblinSessionId)
    const campaign = session && deps.campaignById(session.campaignId)
    if (!campaign) return

    let unreadable = 0
    if (sitting.status !== 'written') {
      try {
        const written = await transcribe(sitting)
        unreadable = written.unreadable
        deps.sittings.saveLines(sittingId, written.lines)
      } catch (error) {
        deps.logger.warn('transcript waiting', { sitting: sittingId, error: String(error) })
        // Said once; the retries after it are quiet until there is something to show.
        if (sitting.status === 'waiting') return
        await deps.announce(campaign.dmChannelId, {
          eyebrow: 'Transcript',
          blocks: [
            `The transcript of the call on ${callDate(sitting.startedAt)} is waiting: speech-to-text isn't running right now. The sound is safe, and I'll try again the next time I start.`,
          ],
        })
        deps.sittings.setStatus(sittingId, 'waiting')
        return
      }
    }

    const lines = deps.sittings.lines(sittingId)
    const notes = lossNotes(sitting, unreadable)
    if (lines.length) {
      const name = transcriptFileName(sitting.startedAt)
      const text = transcriptMarkdown({ campaignName: campaign.name, sitting, lines, notes })
      const posted = await deps.announce(
        campaign.dmChannelId,
        {
          eyebrow: 'Transcript',
          blocks: [`What was said in the call on ${callDate(sitting.startedAt)}.`, { file: `attachment://${name}` }],
        },
        [{ name, data: Buffer.from(text, 'utf8') }],
      )
      // Still `written`: the next start posts it from the saved lines.
      if (!posted) return
    } else if (Object.keys(sitting.speakers).length || notes.length) {
      // Sound came in and no words came out. A call nobody spoke in passes without a word.
      const posted = await deps.announce(campaign.dmChannelId, {
        eyebrow: 'Transcript',
        blocks: [[`I heard no words in the call on ${callDate(sitting.startedAt)}, so there is no transcript.`, ...notes].join('\n')],
      })
      if (!posted) return
    }
    deps.sittings.setStatus(sittingId, 'done')
    deps.logger.info('transcript done', { sitting: sittingId, lines: lines.length })
    if (!KEEP_SOUND) rmSync(sittingDir(deps.botData, sitting), { recursive: true, force: true })
  }

  const run = (sittingId: number): Promise<void> => {
    queue = queue
      .then(() => work(sittingId))
      .catch((error: unknown) => deps.logger.warn('transcript failed', { sitting: sittingId, error: String(error) }))
    return queue
  }

  return {
    run,
    resume: async () => {
      deps.sittings.closeInterrupted()
      for (const sitting of deps.sittings.unfinished()) void run(sitting.id)
      await queue
    },
  }
}
