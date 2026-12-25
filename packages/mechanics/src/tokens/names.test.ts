import { describe, expect, it } from 'vitest'
import { highestNumber, numberedName } from './names'

describe('numbered names', () => {
  it('reads the highest number a name has: bare counts as 1, and other names do not count', () => {
    expect(highestNumber('Goblin', [])).toBe(0)
    expect(highestNumber('Goblin', ['Goblin'])).toBe(1)
    expect(highestNumber('Goblin', ['Goblin 4', 'Goblin', undefined])).toBe(4)
    expect(highestNumber('Goblin', ['Goblin Boss', 'Goblin Boss 7', 'Hobgoblin 9', 'Goblin 04', 'goblin 3'])).toBe(0)
  })

  it('keeps a long name inside the limit, and still counts it', () => {
    const long = 'x'.repeat(60)
    const second = numberedName(long, 2)
    expect(second).toHaveLength(60)
    expect(highestNumber(long, [long, second])).toBe(2)
  })
})
