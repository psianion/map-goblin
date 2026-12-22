// Makes src/srd/srd-5.1.json and src/srd/srd-5.2.json, the monsters the Stat block picker offers.
// Run by hand: node handouts/tools/make-srd.mjs
//
// The source is the 5e-srd-api project's database (MIT), which holds the monsters of the
// System Reference Document 5.1 and 5.2.1 by Wizards of the Coast LLC (CC BY 4.0).
// The commit is pinned so a rerun gives the same files.

import { mkdir, writeFile } from 'node:fs/promises'

const COMMIT = '4a936a9047ac73354d57c36c0e0d2dbfc47c8d25'
const SOURCE = `https://raw.githubusercontent.com/5e-bits/5e-srd-api/${COMMIT}/packages/5e-database/src`
const VERSIONS = [
  { version: '5.1', path: '2014/en/5e-SRD-Monsters.json' },
  { version: '5.2', path: '2024/en/5e-SRD-Monsters.json', spells: '2024/en/5e-SRD-Spells.json' },
]
const OUT = new URL('../src/srd/', import.meta.url)

const FRACTIONS = { 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' }
const rating = (cr) => FRACTIONS[cr] ?? String(cr)
const signed = (n) => (n < 0 ? String(n) : `+${n}`)
const cap = (s) => s[0].toUpperCase() + s.slice(1).toLowerCase()
const lower = (s) => s.toLowerCase()
/** "19d12+133" as the books print it: "19d12 + 133". */
const dice = (s) => s.replace(/\s*([+-])\s*/g, ' $1 ')

/** The armour note after the AC. 5.1 has kinds of armour class; 5.2 only names worn armour. */
function armour(list) {
  const note = (a) => {
    if (a.type === 'natural') return 'natural armor'
    if (a.type === 'spell') return `with ${lower(a.spell.name)}`
    if (a.type === 'condition') return `while ${lower(a.condition.name)}`
    if (a.desc) return a.desc
    return (a.armor ?? []).map((x) => lower(typeof x === 'string' ? x : x.name)).join(', ')
  }
  const [first, ...more] = list
  const rest = more.map((a) => `${a.value} ${a.type === 'armor' ? `with ${note(a)}` : note(a)}`)
  return { ac: String(first.value), acNote: [note(first), ...rest].filter(Boolean).join(', ') }
}

function speed(s) {
  const parts = Object.entries(s).filter(([k, v]) => k !== 'hover' && typeof v === 'string')
  parts.sort(([a], [b]) => (a === 'walk' ? -1 : b === 'walk' ? 1 : 0))
  return parts.map(([k, v]) => `${k === 'walk' ? '' : `${k} `}${v}${k === 'fly' && s.hover ? ' (hover)' : ''}`).join(', ')
}

/** A list of damage types. Entries that hold commas go after a semicolon, as the books print them. */
const damage = (list) => [list.filter((d) => !d.includes(',')).join(', '), ...list.filter((d) => d.includes(','))].filter(Boolean).join('; ')

function usage(u) {
  if (!u) return ''
  if (u.type === 'per day') return `${u.times}/Day${u.times_in_lair ? `, or ${u.times_in_lair}/Day in Lair` : ''}`
  if (u.type === 'recharge on roll') return u.min_value === 6 ? 'Recharge 6' : `Recharge ${u.min_value}–6`
  if (u.type === 'recharge after rest') return `Recharges after a ${u.rest_types.map(cap).join(' or ')} Rest`
  throw new Error(`Unknown usage ${JSON.stringify(u)}`)
}

/**
 * 5.2 spellcasting ends its text with a colon and keeps the spells apart. The list is put back
 * under the text, grouped by how often each spell can be cast. A spell cast above its own level
 * gets "(level N version)", as the books print it; `levels` holds each spell's own level.
 */
function spells(a, levels) {
  const list = a.spellcasting?.spells
  if (!list?.length || !a.desc.trim().endsWith(':')) return a.desc
  const groups = new Map()
  for (const s of list) {
    const when = s.usage?.type === 'per day' ? `${s.usage.times}/Day` : 'At Will'
    const notes = [s.level > levels.get(s.index) && `level ${s.level} version`, s.notes].filter(Boolean).join(', ')
    groups.set(when, [...(groups.get(when) ?? []), `${s.name}${notes ? ` (${notes})` : ''}`])
  }
  return `${a.desc}\n\n${[...groups].map(([when, names]) => `- ${when}${names.length > 1 && when !== 'At Will' ? ' Each' : ''}: ${names.join(', ')}`).join('\n')}`
}

const ABILITIES = 'Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma'
/** The rules' labels in entry text, which the books print in italics. Longer ones first, so "Hit or Miss" wins over "Hit". */
const LABELS = {
  '5.1': ['Melee or Ranged Weapon Attack', 'Melee Weapon Attack', 'Ranged Weapon Attack', 'Melee Spell Attack', 'Ranged Spell Attack', 'Hit'],
  '5.2': [
    'Melee or Ranged Attack Roll', 'Melee Attack Roll', 'Ranged Attack Roll', `(?:Response—)?(?:${ABILITIES}) Saving Throw`,
    'Hit or Miss', 'Hit', 'Miss', 'Failure or Success', 'Failure by 5 or More', 'First Failure', 'Second Failure', 'Subsequent Failures',
    'Failure', 'Success', 'Trigger', 'Response',
  ],
}
const labels = (text, version) => text.replace(new RegExp(`(?<![\\w—])(${LABELS[version].join('|')}):`, 'g'), '*$1:*')

const rows = (list, version, levels) => list.map((a) => ({ name: a.usage ? `${a.name} (${usage(a.usage)})` : a.name, text: labels(spells(a, levels), version) }))

/** What the legendary actions call the creature: "dragon", "mummy lord". */
function shortName(m) {
  const name = m.name.toLowerCase()
  const counts = {}
  for (const a of m.legendary_actions) {
    for (const [, one, two] of a.desc.matchAll(/(?:^|[.!?] )The ([a-z]+)(?: ([a-z]+))?/g)) {
      const s = two && name.endsWith(`${one} ${two}`) ? `${one} ${two}` : one
      if (name.includes(s)) counts[s] = (counts[s] ?? 0) + 1
    }
  }
  const [best, next] = Object.entries(counts).sort((a, b) => b[1] - a[1])
  if (!best || best[1] === next?.[1]) throw new Error(`${m.name}: no clear short name in its legendary actions`)
  return best[0]
}

/** The rules' opening line of legendary actions, which the data leaves out. */
function legendaryIntro(m, version) {
  const s = shortName(m)
  if (version === '5.1') {
    return `The ${s} can take 3 legendary actions, choosing from the options below. Only one legendary action option can be used at a time and only at the end of another creature’s turn. The ${s} regains spent legendary actions at the start of its turn.`
  }
  // A lair adds a use. Legendary Resistance says so; without it, a lair XP value does.
  const resistance = m.special_abilities?.find((a) => a.name.startsWith('Legendary Resistance'))
  const lair = resistance ? Boolean(resistance.usage?.times_in_lair) : Boolean(m.xp_in_lair)
  return `*Legendary Action Uses:* 3${lair ? ' (4 in Lair)' : ''}. Immediately after another creature’s turn, the ${s} can expend a use to take one of the following actions. The ${s} regains all expended uses at the start of each of its turns.`
}

function monster(m, version, levels) {
  const prof = (kind) => m.proficiencies.filter((p) => p.proficiency.name.startsWith(`${kind}: `)).map((p) => {
    const what = p.proficiency.name.slice(kind.length + 2)
    return `${kind === 'Saving Throw' ? cap(what) : what} ${signed(p.value)}`
  })
  const conditions = m.condition_immunities.map((c) => `${version === '5.1' ? lower(c.name) : c.name}${c.note ? ` (${c.note})` : ''}`)
  const { passive_perception: passive, ...senses } = m.senses
  const details = [
    ['Saving throws', prof('Saving Throw').join(', ')],
    ['Skills', prof('Skill').join(', ')],
    ['Vulnerable to', damage(m.damage_vulnerabilities)],
    ['Resists', damage(m.damage_resistances)],
    ['Immune to', damage(m.damage_immunities)],
    ['Condition immunities', conditions.join(', ')],
    ['Senses', [...Object.entries(senses).map(([k, v]) => `${k} ${v}`), `passive Perception ${passive}`].join(', ')],
    ['Languages', m.languages.trim()],
    ['Challenge', rating(m.challenge_rating)],
  ].filter(([, text]) => text).map(([name, text]) => ({ name, text }))
  const entries = [
    ['', m.special_abilities], ['Actions', m.actions], ['Bonus actions', m.bonus_actions],
    ['Reactions', m.reactions], ['Legendary actions', m.legendary_actions],
  ].filter(([, list]) => list?.length).map(([title, list]) => ({
    title, rows: [...(title === 'Legendary actions' ? [{ name: '', text: legendaryIntro(m, version) }] : []), ...rows(list, version, levels)],
  }))
  const type = `${m.size} ${m.type}`
  return {
    name: m.name,
    cr: rating(m.challenge_rating),
    type,
    sub: `${type}${m.subtype ? ` (${m.subtype})` : ''}, ${m.alignment}`,
    ...armour(m.armor_class),
    hp: String(m.hit_points),
    hpNote: dice(m.hit_points_roll),
    speed: speed(m.speed),
    scores: [m.strength, m.dexterity, m.constitution, m.intelligence, m.wisdom, m.charisma].map(String),
    details,
    entries,
  }
}

async function load(path) {
  const res = await fetch(`${SOURCE}/${path}`)
  if (!res.ok) throw new Error(`${path}: ${res.status} ${res.statusText}`)
  return res.json()
}

await mkdir(OUT, { recursive: true })
for (const { version, path, spells: spellsPath } of VERSIONS) {
  const levels = new Map(spellsPath ? (await load(spellsPath)).map((s) => [s.index, s.level]) : [])
  const list = (await load(path)).map((m) => monster(m, version, levels)).sort((a, b) => a.name.localeCompare(b.name, 'en'))
  // One monster per line, so a rerun's changes read well in a diff.
  const file = new URL(`srd-${version}.json`, OUT)
  await writeFile(file, `[\n${list.map((m) => JSON.stringify(m)).join(',\n')}\n]\n`)
  console.log(`${file.pathname}: ${list.length} monsters`)
}
