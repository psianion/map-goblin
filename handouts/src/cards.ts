// A handout is a stack of sections on one or two sides. Types are only starting templates.

export type Kind = 'title' | 'text' | 'details' | 'entries' | 'vitals' | 'scores' | 'image' | 'divider' | 'signoff'
export type Align = 'left' | 'center' | 'right'
export type Row = { name: string; text: string }
export type Section = {
  id: string
  kind: Kind
  align?: Align
  /** The kind's text fields. */
  text: Record<string, string>
  /** What an empty field asks for, per field. */
  hints: Record<string, string>
  /** Only details and entries have rows. */
  rows: Row[]
}
export type CardType = 'item' | 'location' | 'person' | 'personStat' | 'creature' | 'monster' | 'spell' | 'letter' | 'notice' | 'blank'
export type Lettering = 'book' | 'brush' | 'typewriter'
export type Card = {
  id: string
  type: CardType
  twoSided: boolean
  /** '' for untinted vellum. */
  tint: string
  /** 0 to 100. */
  tintStrength: number
  head: string
  body: string
  lettering: Lettering
  /** Text size in percent, 70 to 140 in steps of 5. 0 is automatic: the sheet shrinks long text to fit. */
  textSize: number
  /** Front and back. The back is kept while it's switched off. */
  sides: [Section[], Section[]]
}

export const SCORES = ['str', 'dex', 'con', 'int', 'wis', 'cha']

/** Text fields per kind, and for fields with a fixed set of values, the values (first is the default). */
export const FIELDS: Record<Kind, Record<string, string[] | null>> = {
  title: { text: null, sub: null },
  text: { title: null, body: null, style: ['paragraph', 'list', 'quote', 'small'] },
  details: { title: null },
  entries: { title: null },
  vitals: { ac: null, acNote: null, hp: null, hpNote: null, speed: null },
  scores: Object.fromEntries(SCORES.map((k) => [k, null])),
  // Size in percent, 30 to 150 in steps of 5, and the point kept in view, 0 to 100 each way. '' for the frame's own.
  image: { src: null, shape: ['arch', 'wide', 'round', 'plain', 'none', 'full'], size: null, focusX: null, focusY: null },
  divider: {},
  signoff: { closing: null, signature: null, wax: ['red', 'green', 'blue', 'black', 'none'], sigil: null },
}
const HAS_ROWS: Kind[] = ['details', 'entries']

export const SECTION_LABELS: Record<Kind, string> = {
  title: 'Title', text: 'Text', details: 'Details', entries: 'Entries', vitals: 'Vitals', scores: 'Ability scores',
  image: 'Image', divider: 'Divider', signoff: 'Sign-off',
}
export const LETTERING: Record<Lettering, string> = { book: 'Book', brush: 'Brush', typewriter: 'Typewriter' }

export const TYPES: Record<CardType, { label: string; size: string }> = {
  item: { label: 'Item card', size: '2.5 × 3.5 in' },
  location: { label: 'Location', size: '4 × 6 in' },
  person: { label: 'Person', size: '4 × 6 in' },
  personStat: { label: 'Person with stat block', size: '4 × 6 in' },
  creature: { label: 'Creature card', size: '2.75 × 4.75 in' },
  monster: { label: 'Monster', size: '5.5 or 8.5 in wide' },
  spell: { label: 'Spell', size: '3.5 × 5 in' },
  letter: { label: 'Letter', size: '5.5 × 8.5 in' },
  notice: { label: 'Notice', size: '5.5 × 8.5 in' },
  blank: { label: 'Blank', size: '4 × 6 in' },
}

export const INK = { head: '#7d1f2a', body: '#2a1d14' }
export const TINTS: Record<string, string> = { Bone: '#e9d9b8', Ash: '#d9d2c7', Moss: '#cfd6b8', Rose: '#e8c9c0', Tide: '#c5cfd8', Smoke: '#b8a58a' }

type SectionInit = Partial<Pick<Section, 'align' | 'text' | 'hints' | 'rows'>>
export function newSection(kind: Kind, init: SectionInit = {}): Section {
  const text = Object.fromEntries(Object.entries(FIELDS[kind]).map(([k, values]) => [k, init.text?.[k] ?? values?.[0] ?? (kind === 'scores' ? '10' : '')]))
  return {
    id: crypto.randomUUID(), kind, ...(init.align && { align: init.align }), text, hints: init.hints ?? {},
    rows: HAS_ROWS.includes(kind) ? (init.rows ?? []) : [],
  }
}

// Template shorthands.
const S = newSection
const title = (sub = '', align: Align = 'center', text = '') => S('title', { align, text: { text }, hints: { text: 'Name', ...(sub && { sub }) } })
const para = (body: string, more: SectionInit & { title?: string; style?: string } = {}) =>
  S('text', { ...more, text: { title: more.title ?? '', body: '', style: more.style ?? 'paragraph' }, hints: { body, ...more.hints } })
const heading = (t: string, body = 'Write here', style?: string) => para(body, { title: t, style })
const rows = (...names: string[]) => names.map((name) => ({ name, text: '' }))
const statBlock = (withTitle: boolean): Section[] => [
  ...(withTitle ? [title('Size, type and alignment', 'left')] : []),
  S('divider'), S('vitals'), S('scores'),
  S('details', { rows: rows('Senses', 'Languages', 'Challenge') }),
  S('divider'), S('entries', { hints: { title: 'Traits' } }), S('entries', { text: { title: 'Actions' }, rows: rows('') }),
]
const personFront = () => [
  S('image', { text: { shape: 'arch' } }), title('Who they are'), para('Where to find them', { align: 'center', style: 'small' }),
  S('divider', { align: 'center' }), para('What players notice first', { align: 'center' }), para('Something they say', { align: 'center', style: 'quote' }),
]

const TEMPLATES: Record<CardType, () => [Section[], Section[]]> = {
  item: () => [[S('image', { text: { shape: 'wide' } }), title('Rarity and type'), S('divider', { align: 'center' }), para('What it does', { align: 'center' }), para('Value, weight or attunement', { align: 'center', style: 'small' })], []],
  location: () => [
    [S('image', { text: { shape: 'wide' } }), title('Where it is'), S('divider', { align: 'center' }), para('What players see first'), heading('What you notice', 'One thing per line', 'list')],
    [title('', 'left'), S('divider'), heading('Secret'), heading('Who’s here', 'One per line', 'list'), heading('Treasure')],
  ],
  person: () => [personFront(), [title('', 'left'), S('divider'), heading('Voice and manner', 'How to play them'), heading('Wants', 'What they’re after'), heading('Secret', 'What players shouldn’t know yet'), heading('Ways to use them', 'Jobs, rumours, trouble', 'list')]],
  personStat: () => [personFront(), statBlock(true)],
  creature: () => [
    [S('image', { text: { shape: 'arch' } }), title('Monster or NPC'), S('divider', { align: 'center' }), para('What players see', { align: 'center' })],
    statBlock(true),
  ],
  monster: () => [statBlock(true), []],
  spell: () => [[title('Level and school', 'left'), S('divider'), S('details', { rows: rows('Casting time', 'Range', 'Components', 'Duration') }), para('What it does'), heading('At higher levels', 'What changes with a higher slot')], []],
  letter: () => [[para('Place and date', { align: 'right' }), para('Greeting'), para('Write the letter'), S('signoff')], []],
  notice: () => [[title('Who or what', 'center', 'Wanted'), S('image', { text: { shape: 'wide' } }), para('What they did, and where they were last seen', { align: 'center' }), S('divider', { align: 'center' }), para('What it pays', { title: 'Reward', align: 'center' })], []],
  blank: () => [[title('', 'left'), para('Write here')], []],
}

export function newCard(type: CardType): Card {
  return {
    id: crypto.randomUUID(), type, twoSided: type === 'personStat' || type === 'creature', tint: '', tintStrength: 40, ...INK,
    lettering: type === 'letter' ? 'brush' : 'book', textSize: 0, sides: TEMPLATES[type](),
  }
}

// Checking untrusted data: storage from older versions, or someone else's file.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
const has = <T extends string>(set: Record<T, unknown>, v: unknown): v is T => typeof v === 'string' && Object.hasOwn(set, v)
const colour = (v: unknown, fallback: string) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback)
const IMAGE = /^data:image\/(png|jpeg|webp);base64,/
/** A whole number of steps between `min` and `max`, or '' if it isn't a number. */
const within = (v: string, min: number, max: number, step = 1) => {
  const n = v.trim() ? Number(v) : NaN
  return Number.isFinite(n) ? String(Math.min(max, Math.max(min, Math.round(n / step) * step))) : ''
}
const toRows = (v: unknown): Row[] => (Array.isArray(v) ? v : []).filter(isObject).map((e) => ({ name: str(e.name), text: str(e.text) }))

function toSection(raw: unknown): Section | null {
  if (!isObject(raw) || !has(FIELDS, raw.kind)) return null
  const kind = raw.kind
  const text = isObject(raw.text) ? raw.text : {}
  const hints = isObject(raw.hints) ? raw.hints : {}
  const s = newSection(kind, {
    align: has({ left: 1, center: 1, right: 1 }, raw.align) ? raw.align : undefined,
    rows: toRows(raw.rows),
    hints: Object.fromEntries(Object.keys(FIELDS[kind]).filter((k) => typeof hints[k] === 'string').map((k) => [k, hints[k] as string])),
    text: Object.fromEntries(Object.entries(FIELDS[kind]).map(([k, values]) => {
      const v = str(text[k])
      if (values) return [k, values.includes(v) ? v : values[0]]
      if (k === 'src') return [k, IMAGE.test(v) ? v : '']
      if (k === 'size') return [k, within(v, 30, 150, 5)]
      if (k === 'focusX' || k === 'focusY') return [k, within(v, 0, 100)]
      return [k, v || (kind === 'scores' ? '10' : '')]
    })),
  })
  return { ...s, id: str(raw.id) || s.id }
}

/** Turns untrusted data into a complete card, or null if it isn't one. */
export function toCard(raw: unknown): Card | null {
  if (!isObject(raw)) return null
  if (has(OLD, raw.type) && isObject(raw.text)) return fromOld(raw.type, raw.text, isObject(raw.lists) ? raw.lists : {}, str(raw.id))
  if (!has(TYPES, raw.type)) return null
  const sides = Array.isArray(raw.sides) ? raw.sides : []
  const side = (i: number) => (Array.isArray(sides[i]) ? sides[i] : []).map(toSection).filter((s: Section | null) => s !== null)
  const strength = Number(raw.tintStrength)
  const size = Number(raw.textSize)
  return {
    id: str(raw.id) || crypto.randomUUID(),
    type: raw.type,
    twoSided: raw.twoSided === true,
    tint: colour(raw.tint, ''),
    tintStrength: Number.isFinite(strength) ? Math.min(100, Math.max(0, Math.round(strength))) : 40,
    head: colour(raw.head, INK.head),
    body: colour(raw.body, INK.body),
    lettering: has(LETTERING, raw.lettering) ? raw.lettering : raw.type === 'letter' ? 'brush' : 'book',
    textSize: size > 0 ? Math.min(140, Math.max(70, Math.round(size / 5) * 5)) : 0,
    sides: [side(0), side(1)],
  }
}

// Cards from the first version: stat block, NPC and letter, with fixed fields.
const OLD = { statblock: 1, npc: 1, letter: 1 }
const OLD_DETAILS: Record<string, string> = {
  saves: 'Saving throws', skills: 'Skills', vulnerable: 'Vulnerable to', resist: 'Resists', immune: 'Immune to',
  conditions: 'Condition immunities', senses: 'Senses', languages: 'Languages', cr: 'Challenge',
}

function fromOld(type: keyof typeof OLD, rawText: Record<string, unknown>, lists: Record<string, unknown>, id: string): Card {
  const t = (k: string) => str(rawText[k])
  const text = (body: string, more: SectionInit & { title?: string; style?: string } = {}) => {
    const s = para('', more)
    s.text.body = body
    return s
  }
  const pick = (keys: string[]) => Object.fromEntries(keys.map((k) => [k, t(k)]))
  const card = newCard(type === 'statblock' ? 'monster' : type === 'npc' ? 'person' : 'letter')
  if (type === 'statblock') {
    const entries = (key: string, heading: string) => {
      const list = toRows(lists[key])
      return list.length || key === 'actions' ? [S('entries', { text: { title: heading }, rows: list })] : []
    }
    card.sides[0] = [
      S('title', { align: 'left', text: { text: t('name'), sub: t('meta') } }), S('divider'),
      S('vitals', { text: pick(['ac', 'acNote', 'hp', 'hpNote', 'speed']) }),
      S('scores', { text: Object.fromEntries(SCORES.map((k) => [k, t(k) || '10'])) }),
      S('details', { rows: Object.entries(OLD_DETAILS).filter(([k]) => t(k)).map(([k, name]) => ({ name, text: t(k) })) }),
      S('divider'), ...entries('traits', ''), ...entries('actions', 'Actions'), ...entries('reactions', 'Reactions'), ...entries('legendary', 'Legendary actions'),
      ...(t('credit') ? [text(t('credit'), { style: 'small' })] : []),
    ]
  } else if (type === 'npc') {
    card.twoSided = true
    card.sides = [
      [S('image', { text: { src: IMAGE.test(t('portrait')) ? t('portrait') : '', shape: 'arch' } }), S('title', { align: 'center', text: { text: t('name'), sub: t('role') } }),
        text(t('place'), { align: 'center', style: 'small' }), S('divider', { align: 'center' }), text(t('looks'), { align: 'center' }), text(t('quote'), { align: 'center', style: 'quote' })],
      [S('title', { align: 'left', text: { text: t('name') } }), S('divider'),
        text(t('voice'), { title: 'Voice and manner' }), text(t('wants'), { title: 'Wants' }), text(t('secret'), { title: 'Secret' }), text(t('hooks'), { title: 'Ways to use them' })],
    ]
  } else {
    card.lettering = t('hand') === 'typewriter' ? 'typewriter' : 'brush'
    card.sides[0] = [text(t('dateline'), { align: 'right' }), text(t('greeting')), text(t('body')),
      S('signoff', { text: { closing: t('closing'), signature: t('signature'), wax: FIELDS.signoff.wax!.includes(t('wax')) ? t('wax') : 'red', sigil: t('sigil') } })]
  }
  if (id) card.id = id
  return card
}

// Changing sections. Each returns a new card.

export function findSection(c: Card, id: string): { side: 0 | 1; i: number } | null {
  for (const side of [0, 1] as const) {
    const i = c.sides[side].findIndex((s) => s.id === id)
    if (i >= 0) return { side, i }
  }
  return null
}
const withSides = (c: Card, f: (side: Section[], n: 0 | 1) => Section[]): Card => ({ ...c, sides: [f(c.sides[0], 0), f(c.sides[1], 1)] })
export const changeSection = (c: Card, id: string, f: (s: Section) => Section) => withSides(c, (side) => side.map((s) => (s.id === id ? f(s) : s)))
export const removeSection = (c: Card, id: string) => withSides(c, (side) => side.filter((s) => s.id !== id))
export const removeSections = (c: Card, ids: string[]) => withSides(c, (side) => side.filter((s) => !ids.includes(s.id)))

/** Moves a section to position `i` of a side, counted after it has been taken out. */
export function moveSection(c: Card, id: string, side: 0 | 1, i: number): Card {
  const at = findSection(c, id)
  if (!at) return c
  const s = c.sides[at.side][at.i]
  return withSides(removeSection(c, id), (list, n) => (n === side ? list.toSpliced(Math.max(0, Math.min(i, list.length)), 0, s) : list))
}

/**
 * Moves sections as one block, in card order (front before back, top to bottom), to position `at` of a side,
 * counted in that side as it is now. Unknown ids are skipped.
 */
export function moveSections(c: Card, ids: string[], side: 0 | 1, at: number): Card {
  const moving = [...c.sides[0], ...c.sides[1]].filter((s) => ids.includes(s.id))
  if (!moving.length) return c
  const i = c.sides[side].slice(0, Math.max(0, at)).filter((s) => !ids.includes(s.id)).length
  return withSides(removeSections(c, ids), (list, n) => (n === side ? list.toSpliced(i, 0, ...moving) : list))
}

/**
 * The focus, in percent, once a picture has been slid `px` along one axis of its frame. `spare` is how much of the
 * picture the frame cuts off along that axis; with nothing cut off there is nothing to slide.
 */
export const slideFocus = (from: number, px: number, spare: number) =>
  spare >= 1 ? Math.min(100, Math.max(0, Math.round(from - (px / spare) * 100))) : from

/** Adds after the section `after`, or at the end of `side`. */
export function insertSection(c: Card, s: Section, after?: string, side: 0 | 1 = 0): Card {
  const at = after ? findSection(c, after) : null
  return withSides(c, (list, n) => (at ? (n === at.side ? list.toSpliced(at.i + 1, 0, s) : list) : n === side ? [...list, s] : list))
}

// What the stat block template puts in by itself, per kind, so it doesn't count as filled in.
const TEMPLATE_TEXT = new Map<Kind, Set<string>>()
for (const s of statBlock(true)) {
  const seen = TEMPLATE_TEXT.get(s.kind) ?? new Set<string>()
  for (const [k, v] of Object.entries(s.text)) seen.add(`${k}=${v}`)
  for (const r of s.rows) seen.add(`row=${r.name}`)
  TEMPLATE_TEXT.set(s.kind, seen)
}

/** A side holding the stat block template with nothing filled in: blank text, scores all 10, blank rows. */
export function isUntouchedStatBlock(side: Section[]): boolean {
  return side.some((s) => s.kind === 'vitals') && side.every((s) => {
    const seen = TEMPLATE_TEXT.get(s.kind)
    const blank = (key: string, v: string) => !v.trim() || !!seen?.has(`${key}=${v.trim()}`)
    return Object.entries(s.text).every(([k, v]) => FIELDS[s.kind][k] || blank(k, v)) && s.rows.every((r) => !r.text.trim() && blank('row', r.name))
  })
}

/**
 * Puts a picked stat block on the card. With a section selected, it replaces a side that is an untouched
 * stat block template (the selected section's side first), else goes after the selected section.
 * With none, it replaces `to` if that side is an untouched template, else goes at the end of `to`.
 * An empty title on the other side gets the monster's name.
 */
export function placeStatBlock(c: Card, sections: Section[], selected?: string, to: 0 | 1 = 0): Card {
  const at = selected ? findSection(c, selected) : null
  const shown: (0 | 1)[] = c.twoSided ? [0, 1] : [0]
  const untouched = at ? shown.filter((n) => isUntouchedStatBlock(c.sides[n])) : []
  const sides: [Section[], Section[]] = [c.sides[0], c.sides[1]]
  let side = to
  if (untouched.length) {
    side = at && untouched.includes(at.side) ? at.side : untouched[0]
    sides[side] = sections
  } else if (at) {
    side = at.side
    sides[side] = sides[side].toSpliced(at.i + 1, 0, ...sections)
  } else {
    sides[side] = isUntouchedStatBlock(sides[side]) ? sections : [...sides[side], ...sections]
  }
  const other = side ? 0 : 1
  const name = sections.find((s) => s.kind === 'title')?.text.text ?? ''
  const title = sides[other].find((s) => s.kind === 'title')
  if (name && title && !title.text.text.trim()) {
    sides[other] = sides[other].map((s) => (s === title ? { ...s, text: { ...s.text, text: name } } : s))
  }
  return { ...c, sides }
}

export function cardTitle(c: Card): string {
  const named = [...c.sides[0], ...c.sides[1]].find((s) => s.kind === 'title' && s.text.text.trim())
  if (named) return named.text.text.trim()
  const signature = c.sides[0].find((s) => s.kind === 'signoff')?.text.signature.trim()
  if (c.type === 'letter' && signature) return `Letter from ${signature}`
  return `Untitled ${TYPES[c.type].label.toLowerCase()}`
}

export function modifier(score: string): string {
  const n = parseInt(score, 10)
  if (Number.isNaN(n)) return '–'
  const m = Math.floor((n - 10) / 2)
  return m < 0 ? `−${-m}` : `+${m}`
}

const XP: Record<string, number> = {
  '0': 10, '1/8': 25, '1/4': 50, '1/2': 100, '1': 200, '2': 450, '3': 700, '4': 1100, '5': 1800, '6': 2300, '7': 2900,
  '8': 3900, '9': 5000, '10': 5900, '11': 7200, '12': 8400, '13': 10000, '14': 11500, '15': 13000, '16': 15000,
  '17': 18000, '18': 20000, '19': 22000, '20': 25000, '21': 33000, '22': 41000, '23': 50000, '24': 62000,
  '25': 75000, '26': 90000, '27': 105000, '28': 120000, '29': 135000, '30': 155000,
}

/** Null when the rating isn't one the rules list, so homebrew ratings just print as typed. */
export function challenge(cr: string): { xp: string; bonus: string } | null {
  const key = cr.trim()
  if (!Object.hasOwn(XP, key)) return null
  const n = key.includes('/') ? 0 : Number(key)
  return { xp: XP[key].toLocaleString('en-US'), bonus: `+${2 + Math.max(0, Math.floor((n - 1) / 4))}` }
}
