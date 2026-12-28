// Repeated rolls on screen: the first one is its own line, and the same player's next rolls of
// the same thing fold into one line under it. Only how the Log and the replay's Chapters list
// draw them; nothing stored changes. Pure.

/** The longest pause between two neighbours of one run. */
export const REPEAT_MS = 30_000;

/** What folding needs to know of a roll. */
export interface Repeat {
  /** Whose roll. */
  by: string;
  /** What was rolled; null for a roll that never folds, which still ends its roller's run. */
  what: string | null;
  at: number;
  /** Keeps its own line inside a run, without ending it. */
  alone?: boolean;
}

export interface Row<T> {
  item: T;
  /** The rolls folded under it, oldest first: none, or at least two (a single repeat stays a line). */
  repeats: T[];
}

/** `items` oldest first; `read` says null for whatever is not a roll. */
export function foldRepeats<T>(items: readonly T[], read: (item: T) => Repeat | null): Row<T>[] {
  const rows: Row<T>[] = [];
  const open = new Map<string, { what: string; at: number; first: Row<T>; more: Row<T>[] }>();
  const folded = new Set<Row<T>>();
  const close = (by: string): void => {
    const run = open.get(by);
    open.delete(by);
    if (!run || run.more.length < 2) return;
    run.first.repeats = run.more.map((r) => r.item);
    for (const r of run.more) folded.add(r);
  };
  for (const item of items) {
    const row: Row<T> = { item, repeats: [] };
    rows.push(row);
    const roll = read(item);
    if (!roll) continue;
    const run = open.get(roll.by);
    if (run && run.what === roll.what && roll.at - run.at <= REPEAT_MS) {
      run.at = roll.at;
      if (!roll.alone) run.more.push(row);
      continue;
    }
    close(roll.by);
    if (roll.what !== null) open.set(roll.by, { what: roll.what, at: roll.at, first: row, more: [] });
  }
  for (const by of [...open.keys()]) close(by);
  return rows.filter((r) => !folded.has(r));
}

/** Whether a roll's dice hold a d20, the only die with a natural 20 or 1. A roll that names no dice is taken at its word. */
export const rollsD20 = (formula: string | undefined): boolean => formula === undefined || /d20(?!\d)/i.test(formula);
