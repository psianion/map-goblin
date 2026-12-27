// Keeps the DM's edits of a sitting on the server: a moment after the last one, all of them in
// one go, and one save at a time so an older one never lands over a newer.

import { create } from 'zustand';
import type { SittingEdits } from '@dnd/mechanics/record/edits';
import { endpoints } from '../endpoints';
import { useSessionStore } from '../session/store';

/** How long after the last change they are saved. */
const PAUSE_MS = 700;
/** What a browser still sends for a page that is closing. */
const PARTING_BYTES = 60_000;

/** `saved` once anything was; `failed` until the next try. */
export const useSaved = create<{ state: 'none' | 'waiting' | 'saved' | 'failed' }>()(() => ({ state: 'none' }));

interface Save {
  url: string;
  token: string | null;
  body: string;
}
let waiting: Save | null = null;
let flying: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

async function send(): Promise<void> {
  while (waiting) {
    const save: Save = waiting;
    waiting = null;
    const ok = await fetch(save.url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${save.token}`, 'Content-Type': 'application/json' },
      body: save.body,
      keepalive: save.body.length < PARTING_BYTES,
    }).then(
      (res) => res.ok,
      () => false,
    );
    if (waiting) continue;
    useSaved.setState({ state: ok ? 'saved' : 'failed' });
    if (!ok) {
      // Kept for the next try.
      waiting = save;
      return;
    }
  }
}

/** Whatever waits is sent now; resolves when nothing is on its way. */
export function saveNow(): Promise<void> {
  clearTimeout(timer);
  flying ??= send().finally(() => (flying = null));
  return flying;
}

export function saveSoon(sessionId: string, sitting: number, edits: SittingEdits): void {
  waiting = {
    url: `${endpoints.httpBase}/api/sessions/${encodeURIComponent(sessionId)}/record/edits/${sitting}`,
    token: useSessionStore.getState().token,
    body: JSON.stringify(edits),
  };
  useSaved.setState({ state: 'waiting' });
  clearTimeout(timer);
  timer = setTimeout(() => void saveNow(), PAUSE_MS);
}

/** The page is done with this sitting: what waits goes out, and a failed save is let go. */
export async function leaveEdits(): Promise<void> {
  await saveNow();
  waiting = null;
  useSaved.setState({ state: 'none' });
}

window.addEventListener('pagehide', () => void saveNow());
