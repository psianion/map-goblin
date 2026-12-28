// Which table tab of this browser takes a roll that belongs to no seat in particular. Beyond20
// hands a roll to every open table tab; the one used last takes it. Each tab holds a browser lock
// whose name says when it was last used, so a closed tab drops out by itself and every tab reads
// the same answer without a word between them.

import { useSessionStore } from '../../session/store';

const PREFIX = 'gg-table-used:';
const TAB = Math.random().toString(36).slice(2);

/** Lets go of this tab's lock; null while it has none. */
let release: (() => void) | null = null;

const atTable = (): boolean => {
  const { client, session, connection } = useSessionStore.getState();
  return !!client && !!session && connection !== 'closed';
};

/** This tab is the one in use from now on. */
function use(): void {
  if (!navigator.locks || !atTable()) return;
  release?.();
  const held = new Promise<void>((done) => (release = done));
  // Padded, so the newest name is the last one in order.
  const name = `${PREFIX}${String(Date.now()).padStart(15, '0')}:${TAB}`;
  void navigator.locks.request(name, () => held).catch(() => undefined);
}

function leave(): void {
  release?.();
  release = null;
}

window.addEventListener('focus', use);
useSessionStore.subscribe(() => {
  if (!atTable()) leave();
  else if (!release) use();
});

/** Runs `take` in one table tab of this browser only: the one used last. */
export function inOneTab(take: () => void): void {
  // Without locks (a page not served over https) every tab takes it.
  if (!navigator.locks) return take();
  void navigator.locks.query().then(({ held }) => {
    const last = (held ?? []).flatMap((l) => (l.name?.startsWith(PREFIX) ? [l.name] : [])).sort().at(-1);
    if (last === undefined || last.endsWith(`:${TAB}`)) take();
  });
}
