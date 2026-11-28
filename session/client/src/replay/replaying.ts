// Whether a replay is running (session-replay plan §5.3). The one switch the live table's
// seams read; the player (`player.ts`) sets it. Its own tiny store, so live code that asks
// does not load the player.

import { create } from 'zustand';

const useReplayFlag = create<{ on: boolean }>()(() => ({ on: false }));

/** True while this tab plays a recorded session. */
export const useReplaying = (): boolean => useReplayFlag((s) => s.on);

/** The same, for non-React readers (the map layers, read once as they mount). */
export const isReplaying = (): boolean => useReplayFlag.getState().on;

export const setReplaying = (on: boolean): void => useReplayFlag.setState({ on });
