import { expect, test } from 'vitest'
import { challenge, type Card, type Section } from '../cards.ts'
import examples from '../examples.json'
import srd51 from './srd-5.1.json'
import srd52 from './srd-5.2.json'
import { statBlockSections, type Monster, type Version } from './srd.ts'

const LISTS: Record<Version, Monster[]> = { '5.1': srd51, '5.2': srd52 }
const get = (v: Version, name: string) => statBlockSections(LISTS[v].find((m) => m.name === name)!, v)
/** Kinds, fields and rows, without ids and hints. */
const plain = (sections: Section[]) => sections.map((s) => ({ kind: s.kind, align: s.align, text: s.text, rows: s.rows }))
const entries = (sections: Section[]) => Object.fromEntries(sections.filter((s) => s.kind === 'entries').map((s) => [s.text.title, s.rows.map((r) => r.name)]))
const row = (sections: Section[], name: string) => sections.flatMap((s) => s.rows).find((r) => r.name === name)?.text

const example = (name: string) => (examples as unknown as Card[]).find((c) => c.type === 'monster' && c.sides[0][0].text.text === name)!

test('SRD 5.1 Goblin and Adult Red Dragon match the example cards', () => {
  for (const name of ['Goblin', 'Adult Red Dragon']) {
    expect(plain(get('5.1', name)), name).toStrictEqual(plain(example(name).sides[0]))
  }
})

test('the rules’ labels are in italics', () => {
  expect(row(get('5.1', 'Goblin'), 'Shortbow')).toBe('*Ranged Weapon Attack:* +4 to hit, range 80/320 ft., one target. *Hit:* 5 (1d6 + 2) piercing damage.')
  expect(row(get('5.2', 'Goblin Minion'), 'Dagger')).toBe('*Melee or Ranged Attack Roll:* +4, reach 5 ft. or range 20/60 ft. *Hit:* 4 (1d4 + 2) Piercing damage.')
  expect(row(get('5.2', 'Adult Red Dragon'), 'Fire Breath (Recharge 5–6)')).toBe('*Dexterity Saving Throw:* DC 21, each creature in a 60-foot Cone. *Failure:* 59 (17d6) Fire damage. *Success:* Half damage.')
})

test('legendary actions open with the rules’ intro line', () => {
  const intro = (v: Version, name: string) => get(v, name).find((s) => s.text.title === 'Legendary actions')!.rows[0]
  expect(intro('5.1', 'Lich')).toStrictEqual({
    name: '', text: 'The lich can take 3 legendary actions, choosing from the options below. Only one legendary action option can be used at a time and only at the end of another creature’s turn. The lich regains spent legendary actions at the start of its turn.',
  })
  expect(intro('5.2', 'Adult Red Dragon')).toStrictEqual({
    name: '', text: '*Legendary Action Uses:* 3 (4 in Lair). Immediately after another creature’s turn, the dragon can expend a use to take one of the following actions. The dragon regains all expended uses at the start of each of its turns.',
  })
  expect(intro('5.2', 'Tarrasque').text).toMatch(/^\*Legendary Action Uses:\* 3\. Immediately after another creature’s turn, the tarrasque can /)
  expect(entries(get('5.2', 'Tarrasque'))['Legendary actions']).toStrictEqual(['', 'Onslaught', 'World-Shaking Movement'])
})

test('a spell cast above its own level says which version', () => {
  expect(row(get('5.2', 'Adult Black Dragon'), 'Spellcasting')).toContain('\n- At Will: Acid Arrow (level 3 version), Detect Magic, Fear\n')
})

test('the sections are the card’s own, with the credit last', () => {
  const s = get('5.1', 'Goblin')
  expect(s.map((x) => x.kind)).toStrictEqual(['title', 'divider', 'vitals', 'scores', 'details', 'divider', 'entries', 'entries', 'text'])
  expect(s[0].text).toStrictEqual({ text: 'Goblin', sub: 'Small humanoid (goblinoid), neutral evil' })
  expect(s.at(-1)!.text).toStrictEqual({ title: '', body: 'SRD 5.1, Wizards of the Coast LLC, CC BY 4.0', style: 'small' })
  expect(get('5.2', 'Goblin Minion').at(-1)!.text.body).toBe('SRD 5.2.1, Wizards of the Coast LLC, CC BY 4.0')
  expect(new Set(s.map((x) => x.id)).size).toBe(s.length)
  expect(get('5.1', 'Goblin')[0].id).not.toBe(s[0].id)
})

test('SRD 5.2 keeps bonus actions in their own section', () => {
  const s = get('5.2', 'Goblin Minion')
  expect(s[0].text.sub).toBe('Small fey, chaotic neutral')
  expect(entries(s)).toStrictEqual({ Actions: ['Dagger'], 'Bonus actions': ['Nimble Escape'] })
  expect(s.find((x) => x.kind === 'vitals')!.text).toStrictEqual({ ac: '12', acNote: '', hp: '7', hpNote: '2d6', speed: '30 ft.' })
  expect(LISTS['5.1'].some((m) => m.entries.some((e) => e.title === 'Bonus actions'))).toBe(false)
})

test('spellcasters list their spells in both versions', () => {
  expect(row(get('5.1', 'Mage'), 'Spellcasting')).toContain('\n- Cantrips (at will): fire bolt, light, mage hand, prestidigitation')
  const spells = row(get('5.2', 'Mage'), 'Spellcasting')!
  expect(spells).toMatch(/spell save DC 14\):\n\n- At Will: Detect Magic, Light, Mage Armor \(Included in AC\), Mage Hand, Prestidigitation\n/)
  expect(spells).toContain('\n- 2/Day Each: Fireball (level 4 version), Invisibility\n- 1/Day Each: Cone of Cold, Fly')
  expect(entries(get('5.2', 'Mage'))['Bonus actions']).toStrictEqual(['Misty Step (3/Day)'])
})

test('every rating is one the card can price', () => {
  for (const [v, list] of Object.entries(LISTS)) {
    for (const m of list) {
      expect(challenge(m.cr), `${v} ${m.name}`).not.toBe(null)
      expect(m.details.find((r) => r.name === 'Challenge')?.text).toBe(m.cr)
    }
  }
  expect(['Bandit', 'Goblin', 'Ape', 'Adult Red Dragon'].map((n) => LISTS['5.1'].find((m) => m.name === n)!.cr)).toStrictEqual(['1/8', '1/4', '1/2', '17'])
  expect(challenge('1/8')).toStrictEqual({ xp: '25', bonus: '+2' })
})

test('usage limits are written into the entry names', () => {
  expect(entries(get('5.1', 'Ankheg')).Actions).toContain('Acid Spray (Recharge 6)')
  expect(entries(get('5.1', 'Air Elemental')).Actions).toContain('Whirlwind (Recharge 4–6)')
  expect(entries(get('5.1', 'Boar'))['']).toContain('Relentless (Recharges after a Short or Long Rest)')
  expect(entries(get('5.2', 'Aboleth'))['']).toContain('Legendary Resistance (3/Day, or 4/Day in Lair)')
  expect(entries(get('5.2', 'Adult Red Dragon')).Actions).toContain('Fire Breath (Recharge 5–6)')
})

test('both files are complete and named once each', () => {
  expect(LISTS['5.1'].length).toBe(334)
  expect(LISTS['5.2'].length).toBe(341)
  for (const list of Object.values(LISTS)) {
    expect(new Set(list.map((m) => m.name)).size).toBe(list.length)
    expect(list.filter((m) => m.name.endsWith(' Form')).length).toBe(18)
  }
})
