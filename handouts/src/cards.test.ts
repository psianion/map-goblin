import { expect, test } from 'vitest'
import {
  challenge, findSection, insertSection, isUntouchedStatBlock, modifier, moveSection, moveSections, newCard, newSection, placeStatBlock, removeSection,
  removeSections, slideFocus, toCard, TYPES,
  type Card, type Section,
} from './cards.ts'

const all = (c: Card) => [...c.sides[0], ...c.sides[1]]
const find = (c: Card, kind: string) => all(c).find((s) => s.kind === kind)!

test('ability modifiers round down', () => {
  expect(['1', '8', '9', '10', '11', '27', ''].map(modifier)).toStrictEqual(['−5', '−1', '−1', '+0', '+0', '+8', '–'])
})

test('challenge rating gives XP and proficiency bonus', () => {
  expect(challenge('1/4')).toStrictEqual({ xp: '50', bonus: '+2' })
  expect(['0', '4', '5', '17', '30'].map((c) => challenge(c)!.bonus)).toStrictEqual(['+2', '+2', '+3', '+6', '+9'])
  expect(challenge('toString')).toBe(null)
})

test('junk is refused', () => {
  for (const bad of [null, 5, [], {}, { type: 'nope' }, { type: 'constructor' }, { type: 'monster', sides: 'x' }]) {
    const c = toCard(bad)
    if (c) expect(TYPES[c.type]).toBeTruthy() // a valid type with broken sides still becomes a usable card
    else expect(c).toBe(null)
  }
  expect(toCard({ type: 'nope' })).toBe(null)
})

test('every type starts from a template that survives a round trip', () => {
  for (const type of Object.keys(TYPES) as Card['type'][]) {
    const c = newCard(type)
    expect(toCard(JSON.parse(JSON.stringify(c))), type).toStrictEqual(c)
  }
  const ps = newCard('personStat')
  expect(ps.twoSided).toBe(true)
  expect(ps.sides[1].some((s) => s.kind === 'scores')).toBeTruthy()
  const cr = newCard('creature')
  expect(cr.twoSided && cr.sides[0].some((s) => s.kind === 'image') && cr.sides[1].some((s) => s.kind === 'scores')).toBeTruthy()
  expect(newCard('letter').lettering).toBe('brush')
  expect(newCard('monster').lettering).toBe('book')
})

test('untrusted sections are cleaned', () => {
  const c = toCard({
    type: 'blank', head: 'red', body: '#123456', tint: 'javascript:x', tintStrength: 900,
    sides: [[
      { kind: 'image', text: { src: 'https://tracker.example/x.png', shape: 'circle' } },
      { kind: 'script', text: { body: 'x' } },
      { kind: 'text', text: { body: 'Hi', style: 'blink', evil: 'x' }, align: 'diagonal' },
      { kind: 'entries', rows: [null, { name: 'A' }] },
    ]],
  })!
  expect(c.head).toBe('#7d1f2a')
  expect(c.body).toBe('#123456')
  expect(c.tint).toBe('')
  expect(c.tintStrength).toBe(100)
  expect(c.sides[0].map((s) => s.kind)).toStrictEqual(['image', 'text', 'entries'])
  expect(c.sides[0][0].text.src).toBe('')
  expect(c.sides[0][0].text.shape).toBe('arch')
  expect(c.sides[0][1].text.style).toBe('paragraph')
  expect(c.sides[0][1].text.evil).toBe(undefined)
  expect(c.sides[0][1].align).toBe(undefined)
  expect(c.sides[0][2].rows).toStrictEqual([{ name: 'A', text: '' }])
  expect(c.sides[1]).toStrictEqual([])
})

test('old stat blocks become monsters', () => {
  const c = toCard({ type: 'statblock', text: { name: 'Goblin', meta: 'Small humanoid', str: '8', senses: 'darkvision 60 ft.', credit: 'SRD' }, lists: { traits: [{ name: 'Nimble', text: 'x' }], actions: [{ name: 'Bite', text: 'y' }] } })!
  expect(c.type).toBe('monster')
  expect(find(c, 'title').text.text).toBe('Goblin')
  expect(find(c, 'title').text.sub).toBe('Small humanoid')
  expect(find(c, 'scores').text.str).toBe('8')
  expect(find(c, 'scores').text.dex).toBe('10')
  expect(find(c, 'details').rows).toStrictEqual([{ name: 'Senses', text: 'darkvision 60 ft.' }])
  const entries = all(c).filter((s) => s.kind === 'entries')
  expect(entries.map((s) => [s.text.title, s.rows[0].name])).toStrictEqual([['', 'Nimble'], ['Actions', 'Bite']])
  expect(all(c).some((s: Section) => s.kind === 'text' && s.text.body === 'SRD' && s.text.style === 'small')).toBeTruthy()
})

test('old NPCs become two-sided people and keep their portrait', () => {
  const portrait = 'data:image/webp;base64,AAAA'
  const c = toCard({ type: 'npc', text: { name: 'Marda', portrait, secret: 'Shh' } })!
  expect(c.type).toBe('person')
  expect(c.twoSided).toBe(true)
  expect(find(c, 'image').text.src).toBe(portrait)
  expect(c.sides[1].some((s) => s.text.title === 'Secret' && s.text.body === 'Shh')).toBeTruthy()
})

test('old letters keep their hand and seal', () => {
  const c = toCard({ type: 'letter', text: { body: 'Dear', hand: 'typewriter', wax: 'green', sigil: 'Q', signature: 'M.' } })!
  expect(c.type).toBe('letter')
  expect(c.lettering).toBe('typewriter')
  expect(find(c, 'signoff').text.wax).toBe('green')
  expect(find(c, 'signoff').text.sigil).toBe('Q')
  expect(toCard({ type: 'letter', text: { hand: 'courtly' } })!.lettering).toBe('brush')
})

const picked = (name = 'Goblin') => [newSection('title', { align: 'left', text: { text: name, sub: 'Small humanoid' } }), newSection('divider'), newSection('vitals', { text: { ac: '15' } })]
const ids = (list: Section[]) => list.map((s) => s.id)

test('an untouched stat block template is told apart from one with anything filled in', () => {
  expect(isUntouchedStatBlock(newCard('monster').sides[0])).toBe(true)
  expect(isUntouchedStatBlock(newCard('creature').sides[1])).toBe(true)
  expect(isUntouchedStatBlock(newCard('personStat').sides[1])).toBe(true)
  expect(isUntouchedStatBlock(newCard('creature').sides[0])).toBe(false) // no vitals
  expect(isUntouchedStatBlock([])).toBe(false)
  const fill = (f: (s: Section) => Section) => newCard('monster').sides[0].map(f)
  expect(isUntouchedStatBlock(fill((s) => (s.kind === 'title' ? { ...s, text: { ...s.text, text: 'Grik' } } : s)))).toBe(false)
  expect(isUntouchedStatBlock(fill((s) => (s.kind === 'scores' ? { ...s, text: { ...s.text, dex: '14' } } : s)))).toBe(false)
  expect(isUntouchedStatBlock(fill((s) => (s.kind === 'details' ? { ...s, rows: s.rows.with(0, { name: 'Senses', text: 'darkvision 60 ft.' }) } : s)))).toBe(false)
  expect(isUntouchedStatBlock(fill((s) => (s.kind === 'entries' && s.text.title === 'Actions' ? { ...s, rows: [{ name: 'Bite', text: '' }] } : s)))).toBe(false)
  // Choices such as alignment are not filling in.
  expect(isUntouchedStatBlock(fill((s) => (s.kind === 'title' ? { ...s, align: 'center' } : s)))).toBe(true)
})

test('a picked stat block replaces an untouched template side', () => {
  const s = picked()
  const monster = newCard('monster')
  expect(ids(placeStatBlock(monster, s).sides[0])).toStrictEqual(ids(s))

  // Creature card: the back is replaced and the empty name on the front is filled in.
  const creature = newCard('creature')
  const c = placeStatBlock(creature, s, creature.sides[0][1].id)
  expect(ids(c.sides[1])).toStrictEqual(ids(s))
  expect(c.sides[0].find((x) => x.kind === 'title')!.text.text).toBe('Goblin')
  expect(c.sides[0].filter((x) => x.kind !== 'title')).toStrictEqual(creature.sides[0].filter((x) => x.kind !== 'title'))

  const person = placeStatBlock(newCard('personStat'), s, undefined, 1)
  expect(ids(person.sides[1])).toStrictEqual(ids(s))
  expect(person.sides[0].find((x) => x.kind === 'title')!.text.text).toBe('Goblin')

  // A name already given stays.
  const named = { ...creature, sides: [creature.sides[0].map((x) => (x.kind === 'title' ? { ...x, text: { ...x.text, text: 'Snik' } } : x)), creature.sides[1]] as Card['sides'] }
  expect(placeStatBlock(named, s, undefined, 1).sides[0].find((x) => x.kind === 'title')!.text.text).toBe('Snik')
})

test('with nothing selected a stat block goes to the side being added to, and only that side', () => {
  const s = picked()
  const creature = newCard('creature')
  // The back is an untouched template, but the front was chosen: added at the end of the front.
  const front = placeStatBlock(creature, s, undefined, 0)
  expect(ids(front.sides[0])).toStrictEqual([...ids(creature.sides[0]), ...ids(s)])
  expect(ids(front.sides[1])).toStrictEqual(ids(creature.sides[1]))
  // The back chosen: its template is replaced, and the front's empty title gets the name.
  const back = placeStatBlock(creature, s, undefined, 1)
  expect(ids(back.sides[1])).toStrictEqual(ids(s))
  expect(back.sides[0].find((x) => x.kind === 'title')!.text.text).toBe('Goblin')
  // A filled back is added to at its end.
  const filled = placeStatBlock(back, picked('Orc'), undefined, 1)
  expect(filled.sides[1].length).toBe(6)
  expect(ids(filled.sides[1]).slice(0, 3)).toStrictEqual(ids(s))
  // An empty back.
  const empty: Card = { ...newCard('item'), twoSided: true }
  expect(ids(placeStatBlock(empty, s, undefined, 1).sides[1])).toStrictEqual(ids(s))
  // A selection still wins over the side: after it, on its side.
  const location = newCard('location')
  expect(ids(placeStatBlock(location, s, location.sides[0][0].id, 1).sides[0]).slice(1, 4)).toStrictEqual(ids(s))
})

test('the selected section’s side is replaced first when both are untouched', () => {
  const c = newCard('monster')
  const both: Card = { ...c, twoSided: true, sides: [c.sides[0], newCard('monster').sides[0]] }
  const s = picked()
  expect(ids(placeStatBlock(both, s, both.sides[1][2].id).sides[1])).toStrictEqual(ids(s))
  expect(ids(placeStatBlock(both, s).sides[0])).toStrictEqual(ids(s))
  // A hidden back is never replaced.
  expect(ids(placeStatBlock({ ...both, twoSided: false, sides: [[], both.sides[1]] }, s).sides[0])).toStrictEqual(ids(s))
})

test('otherwise a picked stat block goes after the selection, or at the end of the front', () => {
  const card = newCard('location')
  const s = picked()
  const after = placeStatBlock(card, s, card.sides[0][1].id)
  expect(ids(after.sides[0])).toStrictEqual([...ids(card.sides[0].slice(0, 2)), ...ids(s), ...ids(card.sides[0].slice(2))])
  expect(after.sides[1].find((x) => x.kind === 'title')!.text.text).toBe('Goblin') // the back's empty title
  const onBack = placeStatBlock(card, s, card.sides[1][2].id)
  expect(ids(onBack.sides[1]).slice(3, 6)).toStrictEqual(ids(s))
  expect(onBack.sides[0].filter((x) => x.kind !== 'title')).toStrictEqual(card.sides[0].filter((x) => x.kind !== 'title'))
  expect(onBack.sides[0].find((x) => x.kind === 'title')!.text.text).toBe('Goblin')
  const end = placeStatBlock(card, s)
  expect(ids(end.sides[0])).toStrictEqual([...ids(card.sides[0]), ...ids(s)])
  // A filled-in stat block is added to, not replaced.
  const goblin = placeStatBlock(newCard('monster'), picked())
  expect(placeStatBlock(goblin, s).sides[0].length).toBe(6)
})

test('sections move between sides and are added after the selected one', () => {
  let c = newCard('blank')
  const [t, p] = c.sides[0]
  c = moveSection(c, t.id, 1, 0)
  expect([c.sides[0].map((s) => s.id), c.sides[1].map((s) => s.id)]).toStrictEqual([[p.id], [t.id]])
  c = moveSection(c, t.id, 0, 99)
  expect(c.sides[0].map((s) => s.id)).toStrictEqual([p.id, t.id])
  const d = newSection('divider')
  expect(insertSection(c, d, p.id).sides[0].map((s) => s.id)).toStrictEqual([p.id, d.id, t.id])
  expect(insertSection(c, d).sides[0].at(-1)!.id).toBe(d.id)
  expect(removeSection(removeSection(c, t.id), p.id).sides[0]).toStrictEqual([])
})

test('a new section goes after the selected one, else at the end of the side being added to', () => {
  const c: Card = { ...newCard('blank'), twoSided: true }
  const [t, p] = c.sides[0]
  const d = newSection('divider')
  expect(ids(insertSection(c, d, undefined, 1).sides[1])).toStrictEqual([d.id]) // an empty back
  expect(ids(insertSection(c, d, undefined, 1).sides[0])).toStrictEqual([t.id, p.id])
  expect(ids(insertSection(c, d, t.id, 1).sides[0])).toStrictEqual([t.id, d.id, p.id])
  expect(insertSection(c, d, t.id, 1).sides[1]).toStrictEqual([])
  const e = newSection('text')
  const twice = insertSection(insertSection(c, d, undefined, 1), e, undefined, 1)
  expect(ids(twice.sides[1])).toStrictEqual([d.id, e.id])
})

const sides = (c: Card) => [ids(c.sides[0]), ids(c.sides[1])]
/** Front A B C D, back E F G, with ids that read as the letters. */
const lettered = (): Card => {
  const named = (l: string) => ({ ...newSection('divider'), id: l })
  return { ...newCard('blank'), twoSided: true, sides: [[...'ABCD'].map(named), [...'EFG'].map(named)] }
}

test('a group of sections moves as one block in card order', () => {
  const c = lettered()
  // Within a side, picked out of order: the card's order is kept.
  expect(sides(moveSections(c, ['C', 'A'], 0, 4))).toStrictEqual([['B', 'D', 'A', 'C'], ['E', 'F', 'G']])
  expect(sides(moveSections(c, ['D', 'B'], 0, 0))).toStrictEqual([['B', 'D', 'A', 'C'], ['E', 'F', 'G']])
  // Across sides.
  expect(sides(moveSections(c, ['B', 'C'], 1, 1))).toStrictEqual([['A', 'D'], ['E', 'B', 'C', 'F', 'G']])
  // Mixed sides in one group: front before back.
  expect(sides(moveSections(c, ['F', 'A'], 0, 2))).toStrictEqual([['B', 'A', 'F', 'C', 'D'], ['E', 'G']])
  expect(sides(moveSections(c, ['F', 'A'], 1, 3))).toStrictEqual([['B', 'C', 'D'], ['E', 'G', 'A', 'F']])
  // Dropped inside its own span, or at its own edges: nothing changes.
  for (const at of [1, 2, 3]) expect(sides(moveSections(c, ['B', 'C'], 0, at))).toStrictEqual(sides(c))
  // At the end of a side.
  expect(sides(moveSections(c, ['A', 'B'], 0, 4))).toStrictEqual([['C', 'D', 'A', 'B'], ['E', 'F', 'G']])
  expect(sides(moveSections(c, ['A'], 1, 99))).toStrictEqual([['B', 'C', 'D'], ['E', 'F', 'G', 'A']])
  // Unknown ids are skipped.
  expect(sides(moveSections(c, ['X', 'B'], 1, 0))).toStrictEqual([['A', 'C', 'D'], ['B', 'E', 'F', 'G']])
  expect(moveSections(c, ['X'], 1, 0)).toBe(c)
  expect(sides(removeSections(c, ['A', 'F', 'X']))).toStrictEqual([['B', 'C', 'D'], ['E', 'G']])
})

test('moving to the other side one after another keeps the order', () => {
  let c = lettered()
  const toOther = (id: string) => {
    const other = findSection(c, id)!.side ? 0 : 1
    c = moveSections(c, [id], other, c.sides[other].length)
  }
  toOther('A')
  toOther('B')
  expect(sides(c)).toStrictEqual([['C', 'D'], ['E', 'F', 'G', 'A', 'B']])
  toOther('E')
  toOther('F')
  expect(sides(c)).toStrictEqual([['C', 'D', 'E', 'F'], ['G', 'A', 'B']])
})

test('text size is automatic unless set, and kept to 70 to 140 in steps of 5', () => {
  const old = JSON.parse(JSON.stringify(newCard('blank')))
  delete old.textSize
  expect(toCard(old)!.textSize).toBe(0)
  const size = (textSize: unknown) => toCard({ type: 'blank', textSize })!.textSize
  expect([110, 112, 113, 300, 10, -20, 0, 'x', null].map(size)).toStrictEqual([110, 110, 115, 140, 70, 0, 0, 0, 0])
})

const image = (text: object) => toCard({ type: 'blank', sides: [[{ id: 'p', kind: 'image', text }]] })!.sides[0][0].text

test('every picture frame is kept, and an unknown one becomes an arch', () => {
  const frames = ['arch', 'wide', 'round', 'plain', 'none', 'full']
  expect(frames.map((shape) => image({ shape }).shape)).toStrictEqual(frames)
  expect([image({ shape: 'circle' }).shape, image({}).shape]).toStrictEqual(['arch', 'arch'])
})

test('picture size and focus are kept in range, and anything else leaves them unset', () => {
  const size = (v: unknown) => image({ size: v }).size
  expect(['60', 60, '62', '63', '5', '900', '-5'].map(size)).toStrictEqual(['60', '60', '60', '65', '30', '150', '30'])
  expect(['', ' ', 'big', '60%', 'Infinity', null, {}].map(size)).toStrictEqual(['', '', '', '', '', '', ''])
  const focus = (v: unknown) => [image({ focusX: v }).focusX, image({ focusY: v }).focusY]
  expect(['0', 40, '33.4', '101', '-1', 'left', ''].map(focus)).toStrictEqual([['0', '0'], ['40', '40'], ['33', '33'], ['100', '100'], ['0', '0'], ['', ''], ['', '']])
})

test('a picture saved before size and focus keeps its frame and gets neither', () => {
  const src = 'data:image/webp;base64,AAAA'
  expect(image({ src, shape: 'wide' })).toStrictEqual({ src, shape: 'wide', size: '', focusX: '', focusY: '' })
})

test('the creature template starts with an arch picture at its own size', () => {
  expect(find(newCard('creature'), 'image').text).toStrictEqual({ src: '', shape: 'arch', size: '', focusX: '', focusY: '' })
})

test('sliding a picture moves its focus the other way, only where some of it is cut off', () => {
  expect(slideFocus(50, 20, 100)).toBe(30)
  expect(slideFocus(50, -20, 100)).toBe(70)
  expect([slideFocus(50, 900, 100), slideFocus(50, -900, 100)]).toStrictEqual([0, 100])
  expect([slideFocus(30, 40, 0), slideFocus(30, 40, NaN)]).toStrictEqual([30, 30])
})
