// Rolls that could not go out because the link was down: kept for a minute and sent once it is
// back. Only rolls wait here; every other command that does not go is said and dropped (the store's
// `trySendCommand`), because by the time the link is back the table may have moved on from it.

import { create } from 'zustand';
import { onReconnected, useSessionStore } from '../../session/store';
import { showToast } from '../../session/toasts';

export const KEEP_MAX = 10;
export const KEEP_MS = 60_000;
/** What a roller is told of a roll that was given up on. */
export const LOST = 'A roll was not sent. Roll it again.';

interface Roll {
  /** What it is called while it waits: "Stealth". */
  label: string;
  /** Sends it as the table stands then; false when it did not go. */
  send: () => boolean;
  /** One thing that is answered once (a request): only its newest roll is kept. */
  key?: string;
}

interface Kept extends Roll {
  at: number;
  /** The table it is for. */
  client: unknown;
}

/** The rolls waiting for the link, oldest first. */
export const useUnsent = create<{ kept: readonly Kept[] }>()(() => ({ kept: [] }));

const setKept = (kept: readonly Kept[]): void => useUnsent.setState({ kept });

/** Rolls for this table; one from a table this tab has left goes nowhere. */
const current = (): Kept[] => {
  const { client } = useSessionStore.getState();
  return useUnsent.getState().kept.filter((k) => k.client === client);
};

function giveUp(rolls: readonly Kept[]): void {
  if (rolls.length > 0) showToast({ message: LOST });
}

function dropOld(): void {
  const kept = current();
  const old = kept.filter((k) => Date.now() - k.at >= KEEP_MS);
  setKept(kept.filter((k) => !old.includes(k)));
  giveUp(old);
}

/** Sends a roll, or keeps it while the link is down. True when it went. */
export function sendOrKeep(roll: Roll): boolean {
  const went = roll.send();
  const { client, connection } = useSessionStore.getState();
  let kept = current().filter((k) => roll.key === undefined || k.key !== roll.key);
  // With no link being tried nothing would ever send it: the connection notice says why.
  if (!went && client && connection !== 'closed') {
    kept.push({ ...roll, at: Date.now(), client });
    giveUp(kept.slice(0, -KEEP_MAX));
    kept = kept.slice(-KEEP_MAX);
    setTimeout(dropOld, KEEP_MS);
  }
  if (kept.length > 0 || useUnsent.getState().kept.length > 0) setKept(kept);
  return went;
}

onReconnected(() => {
  dropOld();
  const waiting = current();
  if (waiting.length === 0) return;
  setKept([]);
  setKept(waiting.filter((k) => !k.send()));
});
