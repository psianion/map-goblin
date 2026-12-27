// The DM's edits laid over a sitting's beats: what each one does, and what is kept when its beat
// is gone.
import { describe, expect, it } from 'vitest'
import type { Beat, BeatKind } from './beats'
import { NO_EDITS, applyEdits, countEdits, editedLines, editsBetween, parseEdits, type SittingEdits } from './edits'

const beat = (id: string, kind: BeatKind, seq: [number, number], weight: 1 | 2 | 3, text = ''): Beat =>
  ({ id, kind, seq, at: [seq[0] * 1000, seq[1] * 1000], sceneId: 's', tokens: [], weight, text, facts: {} }) as unknown as Beat

const NIGHT = [
  beat('0', 'sitting', [0, 0], 3),
  beat('2', 'title', [2, 2], 3, 'The house on the hill'),
  beat('4', 'door', [4, 4], 2, 'Fenwick opened a door.'),
  beat('5', 'walk', [5, 9], 1),
  beat('6', 'ping', [6, 6], 1),
  beat('10', 'fight-start', [10, 10], 3, 'A fight broke out.'),
  beat('10.2', 'turn', [10, 10], 1, "Orla's turn."),
]
const told = (edits: Partial<SittingEdits>) => applyEdits(NIGHT, { ...NO_EDITS, ...edits }).beats
const ids = (beats: readonly Beat[]) => beats.map((b) => b.id)

describe('the edits on a sitting', () => {
  it('leaves the beats alone when there are none', () => {
    expect(told({})).toEqual(NIGHT)
  })

  it('rewrites a caption, names a chapter and hides a beat', () => {
    const beats = told({ beats: { '4': { text: 'Fenwick shoulders the doors open.', chapter: 'The great hall' }, '5': { hidden: true } } })
    expect(ids(beats)).toEqual(['0', '2', '4', '6', '10', '10.2'])
    expect(beats[2]).toMatchObject({ weight: 3, text: 'Fenwick shoulders the doors open.', chapter: 'The great hall', written: true })
    expect(NIGHT[2]).toMatchObject({ weight: 2, text: 'Fenwick opened a door.' })
  })

  it('puts a card under the beat it was added to, among several on one row, and after a walk it follows', () => {
    const beats = told({
      cards: [
        { id: 'card-a', afterSeq: 10, after: '10', text: 'Nobody has lived here for years.' },
        { id: 'card-b', afterSeq: 10, after: 'card-a', text: 'The fire is still warm.', chapter: 'Warm ashes' },
        { id: 'card-c', afterSeq: 9, after: '5', text: 'They stop.' },
      ],
    })
    expect(ids(beats)).toEqual(['0', '2', '4', '5', '6', 'card-c', '10', 'card-a', 'card-b', '10.2'])
    expect(beats[7]).toMatchObject({ kind: 'card', weight: 2, seq: [10, 10], at: [10_000, 10_000], sceneId: 's', tokens: [] })
    expect(beats[8]).toMatchObject({ weight: 3, chapter: 'Warm ashes' })
  })

  it('cuts the ends off, and opens the sitting where it now starts', () => {
    const edits = { ...NO_EDITS, trim: { firstSeq: 4, lastSeq: 9 }, beats: { '0': { text: 'Later that night' } } }
    const { lines } = editedLines(NIGHT, edits)
    expect(lines.map((l) => [l.beat.id, l.cut])).toEqual([['2', true], ['0', false], ['4', false], ['5', false], ['6', false], ['10', true], ['10.2', true]])
    const beats = applyEdits(NIGHT, edits).beats
    expect(ids(beats)).toEqual(['0', '4', '5', '6'])
    expect(beats[0]).toMatchObject({ kind: 'sitting', seq: [4, 4], at: [4_000, 4_000], text: 'Later that night' })
  })

  it('reports the edits whose beat is gone, and tells the rest', () => {
    const { beats, orphans } = applyEdits(NIGHT, { ...NO_EDITS, beats: { '7': { text: 'Orla listens.' }, '6': { hidden: true } } })
    expect(orphans).toEqual([{ id: '7', edit: { text: 'Orla listens.' } }])
    expect(ids(beats)).not.toContain('6')
  })

  it('counts every edit on its own', () => {
    expect(countEdits(NO_EDITS)).toBe(0)
    expect(
      countEdits({ title: 'Into the Durst house', trim: { firstSeq: 2 }, beats: { '4': { text: 'a', chapter: 'b' }, '5': { hidden: true } }, cards: [{ id: 'card-a', afterSeq: 1, text: 'c' }] }),
    ).toBe(6)
  })
})

it('counts what changed between two sets of edits: made, changed and taken back', () => {
  const card = { id: 'card-a', afterSeq: 1, text: 'c' }
  const was: SittingEdits = { title: 'One', beats: { '4': { text: 'a' }, '5': { hidden: true } }, cards: [card] }
  expect(editsBetween(was, structuredClone(was))).toBe(0)
  expect(editsBetween(was, { trim: { lastSeq: 9 }, title: 'Two', beats: { '4': { text: 'a', chapter: 'b' } }, cards: [{ ...card, text: 'd' }] })).toBe(5)
})

describe('edits off the wire', () => {
  it('keep what an edit may hold and drop the rest, empty words and empty cards included', () => {
    const body = {
      title: '  Into the Durst house ',
      trim: { firstSeq: 4, lastSeq: 'x' },
      beats: { '4': { text: 'Open.', hidden: false, extra: 1 }, '5': { hidden: true }, '6': { text: ' ' } },
      cards: [{ id: 'card-a', afterSeq: 4, after: '4', text: 'Dust.', x: 1 }, { id: 'card-b', afterSeq: 4, text: '' }],
      more: true,
    }
    expect(parseEdits(body)).toEqual({
      title: 'Into the Durst house',
      trim: { firstSeq: 4 },
      beats: { '4': { text: 'Open.' }, '5': { hidden: true } },
      cards: [{ id: 'card-a', afterSeq: 4, after: '4', text: 'Dust.' }],
    })
  })

  it('refuse what is no set of edits', () => {
    for (const body of [null, [], {}, { beats: {}, cards: {} }, { beats: { __proto: { text: 'a' } }, cards: [] }, { beats: {}, cards: [{ id: '4', afterSeq: 1, text: 'a' }] }, { beats: {}, cards: [{ id: 'card-a', afterSeq: -1, text: 'a' }] }]) {
      expect(parseEdits(body)).toBeNull()
    }
  })
})
