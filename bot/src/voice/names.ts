// The name fix: the speech model has never heard of this campaign, so it writes "Strad" and
// "Fenwik". A word close enough to one of the campaign's names becomes that name.

/** How alike a word has to be, by spelling or by sound. Lower starts eating ordinary words: at
 * 0.7 "stress" turned into "Strahd". */
const ALIKE = 0.8

/** Shorter words are alike too easily — "will", "wall" and "well" are one letter apart. */
const MIN_LETTERS = 4

const WORD = /[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*/gu

const letters = (text: string): string => text.toLowerCase().replace(/[^\p{L}]/gu, '')

/** The words of a person's name that can stand for them alone: "Strahd von Zarovich" is called
 * Strahd, never von. */
export function nameWords(name: string): string[] {
  return (name.match(WORD) ?? []).filter((word) => /^\p{Lu}/u.test(word) && letters(word).length >= MIN_LETTERS)
}

/** Spellings that are said the same come out the same: "phalaki" and "Vallaki". */
function sound(word: string): string {
  return word
    .replace(/ph/g, 'f')
    .replace(/[vw]/g, 'f')
    .replace(/ck|[cq]/g, 'k')
    .replace(/z/g, 's')
    .replace(/y/g, 'i')
    .replace(/(?<=[^aeiou])h/g, '')
    .replace(/(.)\1+/g, '$1')
}

/** 1 for the same word, 0 for nothing in common: edit distance over the longer length. */
function alike(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++)
      next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)))
    row = next
  }
  return 1 - row[b.length] / Math.max(a.length, b.length)
}

/**
 * Writes the campaign's names into one line of transcript. A one-word name answers to one word;
 * a longer one ("Death House") only to that many words together, so a place name's ordinary
 * words are not hunted for on their own.
 */
export function fixNames(text: string, names: readonly string[]): string {
  const known = names
    .map((name) => ({ name, size: name.split(/\s+/).length, key: letters(name) }))
    .filter((entry) => entry.key.length >= MIN_LETTERS)
  const words = [...text.matchAll(WORD)].map((m) => ({ text: m[0], at: m.index, end: m.index + m[0].length }))

  let out = ''
  let from = 0
  for (let i = 0; i < words.length; ) {
    let best: { name: string; size: number; score: number; tail: string } | undefined
    for (const { name, size, key } of known) {
      const run = words.slice(i, i + size)
      if (run.length < size) continue
      // Words with a full stop between them are not one name.
      if (run.some((word, k) => k > 0 && !/^\s+$/.test(text.slice(run[k - 1].end, word.at)))) continue
      const said = text.slice(run[0].at, run[size - 1].end)
      // "Strahd's" and "Vistanas" are the name with an ending, and keep it.
      const tail = said.match(/['’]s$/i)?.[0] ?? (letters(said) === `${key}s` ? 's' : '')
      const heard = letters(said.slice(0, said.length - tail.length))
      if (heard.length < MIN_LETTERS) continue
      // A different first sound is a different word however alike the rest: "settle" and
      // "kettle" are one letter from "Nettle".
      if (sound(heard)[0] !== sound(key)[0]) continue
      const score = heard === key ? 1 : Math.max(alike(heard, key), alike(sound(heard), sound(key)))
      // An exact match beats one that only sounds the same; then the longer name wins.
      const rank = score + (heard === key ? 1 : 0) + size / 1000
      if (score >= ALIKE && rank > (best?.score ?? 0)) best = { name, size, score: rank, tail }
    }
    if (!best) {
      i += 1
      continue
    }
    out += text.slice(from, words[i].at) + best.name + best.tail
    from = words[i + best.size - 1].end
    i += best.size
  }
  return out + text.slice(from)
}
