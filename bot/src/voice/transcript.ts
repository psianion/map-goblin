// From what the speech model returned to what the DM reads. Pure: segments in, lines and one
// Markdown file out.

import type { Sitting, Speaker, TranscriptLine } from '../db/stores'
import { durationLabel } from '../features/session'
import { fixNames } from './names'

/** One piece of speech as the model wrote it, in seconds from the start of its sound file. */
export interface Segment {
  start: number
  end: number
  text: string
}

/** Nobody talks faster than this; text that dense was made up, not heard. */
const MAX_CHARS_PER_SECOND = 25
const MAX_LOOP_WORDS = 4
const LOOP_TIMES = 4
const OTHER_SCRIPT = /[\p{Script=Devanagari}\p{Script=Arabic}]/u

const bare = (word: string): string => word.toLowerCase().replace(/[\p{P}\p{S}]/gu, '')

/** A phrase of one to four words said four or more times in a row is the model stuck, and is
 * written once. What comes after it stays. */
export function cutLoops(text: string): { text: string; cut: boolean } {
  const words = text.split(/\s+/).filter(Boolean)
  const keys = words.map(bare)
  let cut = false
  for (let i = 0; i < words.length; i++) {
    for (let size = 1; size <= MAX_LOOP_WORDS; size++) {
      let times = 1
      while (
        i + (times + 1) * size <= words.length &&
        keys.slice(i, i + size).every((key, k) => key === keys[i + times * size + k])
      )
        times += 1
      if (times < LOOP_TIMES) continue
      words.splice(i + size, (times - 1) * size)
      keys.splice(i + size, (times - 1) * size)
      cut = true
    }
  }
  return { text: words.join(' '), cut }
}

/** The guards against invented text, then the name fix. Null when nothing was said. */
export function cleanSegment(segment: Segment, names: readonly string[]): { text: string; marks: string[] } | null {
  const { text, cut } = cutLoops(segment.text)
  // "nan" is what the model writes for noise.
  if (text.split(' ').every((word) => ['', 'nan'].includes(bare(word)))) return null
  const marks: string[] = []
  if (cut) marks.push('repeats cut')
  if (text.length / Math.max(segment.end - segment.start, 0.1) > MAX_CHARS_PER_SECOND) marks.push('may be wrong')
  if (OTHER_SCRIPT.test(text)) marks.push('not in Roman letters')
  return { text: fixNames(text, names), marks }
}

/** "Nettle (Aino)", "DM (Sai)", or the Discord name alone for somebody with no seat. */
export const speakerLabel = (speaker: Pick<Speaker, 'name' | 'as'>): string =>
  speaker.as ? `${speaker.as} (${speaker.name})` : speaker.name

const two = (n: number): string => String(n).padStart(2, '0')

/** Wall clock in the bot's own time zone, like every other time it prints. */
function clock(ms: number): string {
  const at = new Date(ms)
  return `${two(at.getHours())}:${two(at.getMinutes())}:${two(at.getSeconds())}`
}

export const callDate = (ms: number): string =>
  new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

export function transcriptFileName(startedAt: number): string {
  const at = new Date(startedAt)
  return `transcript-${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}.md`
}

/** What went missing, in plain words: lost sound is never passed over in silence. */
export function lossNotes(sitting: Pick<Sitting, 'undecoded' | 'speakers'>, unreadable = 0): string[] {
  const broken = Object.values(sitting.speakers).filter((speaker) => speaker.errors > 0)
  // Each piece is 20 ms of one person's voice.
  const seconds = Math.max(1, Math.round(sitting.undecoded / 50))
  return [
    ...(sitting.undecoded
      ? [`About ${seconds} ${seconds === 1 ? 'second' : 'seconds'} of sound could not be decoded, so some words may be missing.`]
      : []),
    ...(broken.length ? [`The sound broke off at times for ${broken.map(speakerLabel).join(', ')}.`] : []),
    ...(unreadable ? [`${unreadable} sound ${unreadable === 1 ? 'file' : 'files'} could not be read.`] : []),
  ]
}

export function transcriptMarkdown(input: {
  campaignName: string
  sitting: Sitting
  lines: TranscriptLine[]
  notes: string[]
}): string {
  const { sitting } = input
  const lines = [...input.lines].sort((a, b) => a.startedAt - b.startedAt)
  const speakers = new Set(lines.map((line) => line.discordId)).size
  // No end time means the bot went down mid-call; the last word is then the best end there is.
  const endedAt = sitting.endedAt ?? lines.at(-1)?.endedAt ?? sitting.startedAt
  return [
    [
      input.campaignName,
      callDate(sitting.startedAt),
      durationLabel(endedAt - sitting.startedAt),
      `${speakers} ${speakers === 1 ? 'speaker' : 'speakers'}`,
    ].join(' · '),
    '',
    ...(input.notes.length ? [...input.notes.map((note) => `Note: ${note}`), ''] : []),
    ...lines.map((line) => {
      const marks = line.marks.length ? ` (${line.marks.join(', ')})` : ''
      return `[${clock(line.startedAt)}] ${speakerLabel(line)}: ${line.text}${marks}`
    }),
    '',
  ].join('\n')
}
