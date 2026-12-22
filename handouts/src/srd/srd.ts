// Monsters from the System Reference Document, made by tools/make-srd.mjs.
// Each version's list is its own file, loaded the first time the picker shows it.

import { newSection, SCORES, type Row, type Section } from '../cards.ts'

export type Monster = {
  name: string
  /** As the rules print it: "1/4", "17". */
  cr: string
  /** Size and type, for the picker: "Small humanoid". */
  type: string
  /** The line under the name: "Small humanoid (goblinoid), neutral evil". */
  sub: string
  ac: string
  acNote: string
  hp: string
  hpNote: string
  speed: string
  /** Str to Cha. */
  scores: string[]
  details: Row[]
  /** Traits (no title), Actions, Bonus actions, Reactions, Legendary actions: those it has. */
  entries: { title: string; rows: Row[] }[]
}

export type Version = '5.1' | '5.2'
export const VERSIONS: Record<Version, { label: string; credit: string; load: () => Promise<Monster[]> }> = {
  '5.1': { label: '5.1 · 2014', credit: 'SRD 5.1, Wizards of the Coast LLC, CC BY 4.0', load: () => import('./srd-5.1.json').then((m) => m.default) },
  '5.2': { label: '5.2 · 2024', credit: 'SRD 5.2.1, Wizards of the Coast LLC, CC BY 4.0', load: () => import('./srd-5.2.json').then((m) => m.default) },
}

/** A monster's full stat block as ordinary sections, laid out like the example monsters. */
export function statBlockSections(m: Monster, version: Version): Section[] {
  const rows = (list: Row[]) => list.map((r) => ({ ...r }))
  return [
    newSection('title', { align: 'left', text: { text: m.name, sub: m.sub } }),
    newSection('divider'),
    newSection('vitals', { text: { ac: m.ac, acNote: m.acNote, hp: m.hp, hpNote: m.hpNote, speed: m.speed } }),
    newSection('scores', { text: Object.fromEntries(SCORES.map((k, i) => [k, m.scores[i]])) }),
    newSection('details', { rows: rows(m.details) }),
    newSection('divider'),
    ...m.entries.map((e) => newSection('entries', { text: { title: e.title }, rows: rows(e.rows) })),
    newSection('text', { text: { body: VERSIONS[version].credit, style: 'small' } }),
  ]
}
