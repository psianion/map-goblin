import { describe, expect, it } from 'vitest'
import { fixNames, nameWords } from './names'

const NAMES = ['Strahd', 'Barovia', 'Nettle', 'Fenwick', 'Vallaki', 'Ireena', 'Death House']

describe('fixNames', () => {
  it('corrects a word close to a name by spelling or by sound', () => {
    expect(fixNames('Fenwik rolls to persuade the guard at phalaki.', NAMES)).toBe(
      'Fenwick rolls to persuade the guard at Vallaki.',
    )
    expect(fixNames('Strad has ruled Barovia, Irina says.', NAMES)).toBe('Strahd has ruled Barovia, Ireena says.')
  })

  it("gives an exact match the name's capitals, and keeps an ending", () => {
    expect(fixNames("give it to nettle, it is strad's", NAMES)).toBe("give it to Nettle, it is Strahd's")
    expect(fixNames('two nettles', NAMES)).toBe('two Nettles')
  })

  it('leaves ordinary words alone, Hindi in Roman letters included', () => {
    const line = 'The police are under stress, main paani le aaya. We test the barrier, will we?'
    expect(fixNames(line, NAMES)).toBe(line)
  })

  it('leaves a word that starts with a different sound, however alike the rest', () => {
    const line = 'Settle down and put the kettle on.'
    expect(fixNames(line, NAMES)).toBe(line)
  })

  it('matches a name of several words only as those words together', () => {
    expect(fixNames('the horse is by the house', NAMES)).toBe('the horse is by the house')
    expect(fixNames('we enter the deth house now', NAMES)).toBe('we enter the Death House now')
    expect(fixNames('It meant death. House rules apply.', NAMES)).toBe('It meant death. House rules apply.')
  })

  it('ignores names and words under four letters', () => {
    expect(fixNames('bola it is', ['Ulf', 'Bo'])).toBe('bola it is')
  })
})

describe('nameWords', () => {
  it('keeps the words a person is called by', () => {
    expect(nameWords('Strahd von Zarovich')).toEqual(['Strahd', 'Zarovich'])
    expect(nameWords('Guard 3')).toEqual(['Guard'])
  })
})
