// Whether a replay is running (session-replay plan §5.3). The one switch the live table's
// seams read; the player (`player.ts`) sets it. Its own tiny store, so live code that asks
// does not load the player.

import { create } from 'zustand';

/**
 * `since`: the `at` of the first row played. Module state carries what the table did before
 * it (an old title card, old log lines); the replay's views leave those out. `jump` plays from
 * the first row at or after a time, for a click on a Log line.
 */
interface ReplayFlag {
  on: boolean;
  since: number | null;
  jump: ((at: number) => void) | null;
  /** Handouts and title cards the DM's edits changed, by `shownAt`: the title's new words, or null for one that is hidden. */
  cards: ReadonlyMap<number, string | null>;
  /** The replay stands still: its sound is out. */
  paused: boolean;
  /** One-off sounds may play: rows are being played forward at 1× or 2×. */
  cues: boolean;
  /** Bumped after every jump, once the table is where the jump landed. */
  seeks: number;
}
const LIVE: ReplayFlag = { on: false, since: null, jump: null, cards: new Map(), paused: true, cues: false, seeks: 0 };
const useReplayFlag = create<ReplayFlag>()(() => LIVE);

/** True while this tab plays a recorded session. */
export const useReplaying = (): boolean => useReplayFlag((s) => s.on);

/** When the evening being played began, or null when no replay runs. */
export const useReplaySince = (): number | null => useReplayFlag((s) => (s.on ? s.since : null));

/** The same, for non-React readers (the map layers, read once as they mount). */
export const isReplaying = (): boolean => useReplayFlag.getState().on;

export const setReplaying = (on: boolean, since: number | null = null, jump: ((at: number) => void) | null = null): void =>
  useReplayFlag.setState(on ? { ...LIVE, on, since, jump } : LIVE);

/** What the DM's edits did to the cards the table showed; empty at a live table. */
export const useReplayCards = (): ReadonlyMap<number, string | null> => useReplayFlag((s) => s.cards);

/** The player's word on the evening as it is now edited: where it starts, and its cards. */
export const setReplayEdits = (edits: Pick<ReplayFlag, 'since' | 'cards'>): void => useReplayFlag.setState(edits);

/** What the sound director needs of a replay; the player says it, always before the rows it is about. */
export const replaySound = (): Pick<ReplayFlag, 'on' | 'paused' | 'cues' | 'seeks'> => useReplayFlag.getState();
export const setReplaySound = (patch: Partial<Pick<ReplayFlag, 'paused' | 'cues' | 'seeks'>>): void => useReplayFlag.setState(patch);
export const subscribeReplay = (listener: () => void): (() => void) => useReplayFlag.subscribe(listener);

/** Where a Log line's click goes in a replay; null at a live table, whose lines are not links. */
export const useReplayJump = (): ((at: number) => void) | null => useReplayFlag((s) => s.jump);
