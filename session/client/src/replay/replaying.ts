// Whether a replay is running (session-replay plan §5.3). The one switch the live table's
// seams read; the player (`player.ts`) sets it. Its own tiny store, so live code that asks
// does not load the player.

import { create } from 'zustand';

/**
 * `since`: the `at` of the record's first row. Module state carries what the table did before
 * the recording began (an old title card, old log lines); the replay's views leave those out.
 */
const useReplayFlag = create<{ on: boolean; since: number | null }>()(() => ({ on: false, since: null }));

/** True while this tab plays a recorded session. */
export const useReplaying = (): boolean => useReplayFlag((s) => s.on);

/** When the record being played began, or null when no replay runs. */
export const useReplaySince = (): number | null => useReplayFlag((s) => (s.on ? s.since : null));

/** The same, for non-React readers (the map layers, read once as they mount). */
export const isReplaying = (): boolean => useReplayFlag.getState().on;

export const setReplaying = (on: boolean, since: number | null = null): void => useReplayFlag.setState({ on, since: on ? since : null });
