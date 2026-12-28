// The DM's pass over a sitting's replay (replay-editor plan §3): the night's name, captions,
// chapter names, hidden moments, cards of their own words and where the night starts and ends. Kept
// beside the record, which never changes, and laid over its beats here. Pure.

import type { Beat, BeatOf } from './beats'

/** What was done to one beat. */
export interface BeatEdit {
  text?: string
  chapter?: string
  hidden?: true
}

export interface CardEdit {
  /** Starts with `card-`, so it is never a beat's. */
  id: string
  /** The row it comes up on. */
  afterSeq: number
  /** The beat or card it was put under, which says where it goes among several on one row. */
  after?: string
  text: string
  chapter?: string
}

export interface SittingEdits {
  title?: string
  /** The first and the last row played. */
  trim?: { firstSeq?: number; lastSeq?: number }
  /** By beat id. */
  beats: Record<string, BeatEdit>
  cards: CardEdit[]
}

export const NO_EDITS: SittingEdits = { beats: {}, cards: [] }

export const TITLE_MAX = 120
export const CHAPTER_MAX = 80
export const WORDS_MAX = 500
const CARDS_MAX = 500

/** A moment as the editor lists it: every one of the sitting, with what was done to it. */
export interface EditedLine {
  /** With the DM's words in it. */
  beat: Beat
  hidden: boolean
  /** Before the new start or after the new end. */
  cut: boolean
}

/** Edits of a beat the record no longer has. */
export interface Orphan {
  id: string
  edit: BeatEdit
}

const cardBeat = (card: CardEdit, near: Beat | undefined): BeatOf<'card'> => ({
  id: card.id,
  kind: 'card',
  seq: [card.afterSeq, card.afterSeq],
  at: near ? [near.at[1], near.at[1]] : [0, 0],
  sceneId: near?.sceneId ?? null,
  ...(near?.levelId !== undefined ? { levelId: near.levelId } : {}),
  tokens: [],
  weight: card.chapter ? 3 : 2,
  text: card.text,
  ...(card.chapter ? { chapter: card.chapter } : {}),
  facts: {},
})

const edited = (beat: Beat, edit: BeatEdit | undefined): Beat =>
  !edit || (edit.text === undefined && !edit.chapter)
    ? beat
    : {
        ...beat,
        ...(edit.text !== undefined ? { text: edit.text, written: true as const } : {}),
        ...(edit.chapter ? { chapter: edit.chapter, weight: 3 as const } : {}),
      }

/** Every moment of one sitting, in order, with the edits on it. `beats` are the sitting's own. */
export function editedLines(beats: readonly Beat[], edits: SittingEdits): { lines: EditedLine[]; orphans: Orphan[] } {
  const { firstSeq = -Infinity, lastSeq = Infinity } = edits.trim ?? {}
  const known = new Set(beats.map((b) => b.id))
  const lines: EditedLine[] = []
  const cut = (seq: number): boolean => seq < firstSeq || seq > lastSeq
  const push = (raw: Beat): void => {
    const edit = edits.beats[raw.id]
    lines.push({ beat: edited(raw, edit), hidden: edit?.hidden === true, cut: cut(raw.seq[0]) })
  }
  // With the start cut off, the sitting opens where it now begins.
  let opening = beats.find((b) => b.kind === 'sitting' && b.seq[0] < firstSeq)
  for (const beat of beats) {
    if (beat === opening) continue
    if (opening && beat.seq[0] >= firstSeq) {
      push({ ...opening, seq: [firstSeq, firstSeq], at: [beat.at[0], beat.at[0]], sceneId: beat.sceneId })
      opening = undefined
    }
    push(beat)
  }
  for (const card of edits.cards) {
    let at = lines.findIndex(({ beat }) => beat.id === card.after && beat.seq[0] === card.afterSeq)
    if (at < 0) lines.forEach(({ beat }, i) => void (beat.seq[0] <= card.afterSeq && (at = i)))
    lines.splice(at + 1, 0, { beat: cardBeat(card, lines[at]?.beat), hidden: false, cut: cut(card.afterSeq) })
  }
  const orphans = Object.entries(edits.beats).flatMap(([id, edit]) => (known.has(id) ? [] : [{ id, edit }]))
  return { lines, orphans }
}

/** The moments to tell: the sitting's beats with the edits on them, the hidden and the cut ones gone. */
export function applyEdits(beats: readonly Beat[], edits: SittingEdits): { beats: Beat[]; orphans: Orphan[] } {
  const { lines, orphans } = editedLines(beats, edits)
  return { beats: lines.flatMap(({ beat, hidden, cut }) => (hidden || cut ? [] : [beat])), orphans }
}

/** How many edits there are, as the editor counts them. */
export const countEdits = ({ title, trim, beats, cards }: SittingEdits): number =>
  [title, trim?.firstSeq, trim?.lastSeq].filter((v) => v !== undefined).length +
  cards.length +
  Object.values(beats).reduce((n, b) => n + Object.keys(b).length, 0)

/** How many edits one set has made, changed or taken back since the other. */
export function editsBetween(was: SittingEdits, now: SittingEdits): number {
  const flat = ({ title, trim, beats, cards }: SittingEdits): Map<string, string> =>
    new Map(
      [
        ['title', title] as const,
        ['start', trim?.firstSeq] as const,
        ['end', trim?.lastSeq] as const,
        ...Object.entries(beats).flatMap(([id, edit]) => Object.entries(edit).map(([field, value]) => [`${id} ${field}`, value] as const)),
        ...cards.map((c) => [c.id, `${c.afterSeq} ${c.after} ${c.chapter} ${c.text}`] as const),
      ].flatMap(([key, value]) => (value === undefined ? [] : [[key, String(value)]])),
    )
  const [a, b] = [flat(was), flat(now)]
  return [...new Set([...a.keys(), ...b.keys()])].filter((key) => a.get(key) !== b.get(key)).length
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const words = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : undefined)
const seq = (v: unknown): number | undefined => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : undefined)
/** The fields that have a value. */
const some = <T extends object>(fields: T): T => Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as T

/** Edits off the wire, with only what an edit may hold; null when it is no such thing. */
export function parseEdits(body: unknown): SittingEdits | null {
  if (!isObject(body) || !isObject(body.beats) || !Array.isArray(body.cards) || body.cards.length > CARDS_MAX) return null
  const beats: Record<string, BeatEdit> = {}
  for (const [id, edit] of Object.entries(body.beats)) {
    if (!/^\d+(\.\d+)?$/.test(id) || !isObject(edit)) return null
    const kept = some<BeatEdit>({ text: words(edit.text, WORDS_MAX), chapter: words(edit.chapter, CHAPTER_MAX), hidden: edit.hidden === true ? true : undefined })
    if (Object.keys(kept).length > 0) beats[id] = kept
  }
  const cards: CardEdit[] = []
  for (const card of body.cards as unknown[]) {
    if (!isObject(card) || typeof card.id !== 'string' || !/^card-[\w-]{1,40}$/.test(card.id)) return null
    const afterSeq = seq(card.afterSeq)
    if (afterSeq === undefined) return null
    const [text, chapter] = [words(card.text, WORDS_MAX), words(card.chapter, CHAPTER_MAX)]
    // A card nobody has written on yet is no card.
    if (text === undefined && chapter === undefined) continue
    cards.push(some<CardEdit>({ id: card.id, afterSeq, after: words(card.after, 50), text: text ?? '', chapter }))
  }
  const trim = isObject(body.trim) ? some({ firstSeq: seq(body.trim.firstSeq), lastSeq: seq(body.trim.lastSeq) }) : {}
  return { ...some({ title: words(body.title, TITLE_MAX) }), ...(Object.keys(trim).length > 0 ? { trim } : {}), beats, cards }
}
