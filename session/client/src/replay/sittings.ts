// The evenings of one record, and how the host page and the replay name them.

/** One evening of a record, as the server splits it. */
export interface Sitting {
  /** Counted from 1; what the address names. */
  n: number;
  firstSeq: number;
  lastSeq: number;
  firstAt: number;
  lastAt: number;
  /** How long the table was in play: not the setup, the lobby or a pause. */
  playedMs: number;
}

/** "Wed 23 Dec, 13:04", as the reader's own language writes it. */
export const sittingDate = (at: number): string =>
  new Date(at).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** How long a sitting was played, in the words a person says it. */
export function ran(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const rest = min % 60;
  return rest === 0 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ${rest} min`;
}

export const replayPath = (sessionId: string, sitting?: number): string =>
  `/replay/${encodeURIComponent(sessionId)}${sitting === undefined ? '' : `?sitting=${sitting}`}`;
