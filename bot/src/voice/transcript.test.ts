import { describe, expect, it } from 'vitest'
import type { Sitting, TranscriptLine } from '../db/stores'
import { cleanSegment, cutLoops, lossNotes, transcriptFileName, transcriptMarkdown } from './transcript'

const said = (text: string, seconds = 10) => cleanSegment({ start: 0, end: seconds, text }, ['Strahd'])

describe('the guards', () => {
  it('cuts a phrase of one to four words said four or more times, and keeps the rest', () => {
    expect(cutLoops('go on. Haan, haan haan haan. haan then left')).toEqual({ text: 'go on. Haan, then left', cut: true })
    expect(cutLoops('I am here now I am here now I am here now I am here now')).toEqual({ text: 'I am here now', cut: true })
    expect(cutLoops('no no no')).toEqual({ text: 'no no no', cut: false })
  })

  it('drops nan, punctuation and nothing', () => {
    for (const text of ['nan', ' NaN. ', 'nan nan', '...', '- -', '']) expect(said(text)).toBeNull()
  })

  it('marks text too fast to have been spoken, and other scripts', () => {
    expect(said('thirty characters of any text.', 1)?.marks).toEqual(['may be wrong'])
    expect(said('thirty characters of any text.', 2)?.marks).toEqual([])
    expect(said('चलो चलें')?.marks).toEqual(['not in Roman letters'])
    expect(said('چلو')?.marks).toEqual(['not in Roman letters'])
  })

  it('fixes names', () => {
    expect(said('strad is here')).toEqual({ text: 'Strahd is here', marks: [] })
  })
})

describe('transcriptMarkdown', () => {
  // Local time throughout, as the bot prints it.
  const at = (h: number, m: number, s: number): number => new Date(2026, 11, 30, h, m, s).getTime()
  const sitting: Sitting = {
    id: 1,
    goblinSessionId: 'sess-1',
    startedAt: at(20, 14, 0),
    endedAt: at(22, 55, 0),
    status: 'pending',
    speakers: { '1': { name: 'Sai', as: 'DM', stretches: 1, packets: 9, errors: 1 } },
    names: [],
    undecoded: 150,
  }
  const line = (over: Partial<TranscriptLine>): TranscriptLine => ({
    startedAt: 0,
    endedAt: 0,
    discordId: '1',
    name: 'Sai',
    as: 'DM',
    text: '',
    marks: [],
    ...over,
  })

  it('writes the header, the notes and the lines in the order they were said', () => {
    const text = transcriptMarkdown({
      campaignName: 'Testing 02',
      sitting,
      notes: lossNotes(sitting),
      lines: [
        line({ startedAt: at(20, 14, 11), discordId: '2', name: 'Aino', as: 'Nettle', text: 'I check it for traps first.' }),
        line({ startedAt: at(20, 14, 5), text: 'The door is ajar.' }),
        line({ startedAt: at(20, 14, 13), discordId: '3', name: 'Visitor', as: null, text: 'Hm', marks: ['may be wrong'] }),
      ],
    })
    expect(text).toBe(
      [
        'Testing 02 · 30 December 2026 · 2h 41m · 3 speakers',
        '',
        'Note: About 3 seconds of sound could not be decoded, so some words may be missing.',
        'Note: The sound broke off at times for DM (Sai).',
        '',
        '[20:14:05] DM (Sai): The door is ajar.',
        '[20:14:11] Nettle (Aino): I check it for traps first.',
        '[20:14:13] Visitor: Hm (may be wrong)',
        '',
      ].join('\n'),
    )
    expect(transcriptFileName(sitting.startedAt)).toBe('transcript-2026-12-30-2014.md')
  })

  it('ends a call the bot went down in at the last word', () => {
    const text = transcriptMarkdown({
      campaignName: 'Testing 02',
      sitting: { ...sitting, endedAt: null },
      notes: [],
      lines: [line({ startedAt: at(20, 20, 0), endedAt: at(20, 24, 0), text: 'Hello.' })],
    })
    expect(text.split('\n')[0]).toBe('Testing 02 · 30 December 2026 · 10m · 1 speaker')
  })
})
