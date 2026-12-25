// Telling same-named tokens apart: `Goblin`, `Goblin 2`, `Goblin 3`. Placing from the library
// (`place`) and an encounter's spawn (the triggers module) count with the same rule.

import { NAME_MAX } from './validate'

/** `name` with its number, the name cut where the two together would pass the longest a name may be. */
export function numberedName(name: string, n: number): string {
  const suffix = ` ${n}`
  return `${name.slice(0, NAME_MAX - suffix.length).trimEnd()}${suffix}`
}

/** The highest number `names` hold for `name`: `Goblin` itself counts as 1, `Goblin 4` as 4; 0 for none. */
export function highestNumber(name: string, names: Iterable<string | undefined>): number {
  let highest = 0
  for (const other of names) {
    if (other === undefined) continue
    if (other === name) highest = Math.max(highest, 1)
    const n = Number(/ (\d{1,9})$/.exec(other)?.[1])
    if (n > highest && numberedName(name, n) === other) highest = n
  }
  return highest
}
