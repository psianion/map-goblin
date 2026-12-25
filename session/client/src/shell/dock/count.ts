/** "1 door", "3 doors": a count the dock shows, in the right number. */
export const countOf = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`;
