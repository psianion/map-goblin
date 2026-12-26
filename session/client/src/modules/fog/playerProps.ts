// "As players see it" on the DM's seat: the props a player's copy of the map does not hold are not
// drawn. The DM's copy has every prop, so one in an unseen room showed through the soft edge of
// the cloud. The server says which ones a player holds (`keptChildIds`), so there is one rule.

import { setOnlyDrawnAssets } from '@dnd/core/src/engine/subscribeToAssets';
import { getPlayerChildren } from '../../session/auth';
import { useSessionStore } from '../../session/store';
import { isReplaying } from '../../replay/replaying';
import { useAsPlayers } from './asPlayers';

/** A party walking clears fog on every step; the list is asked for at most this often. */
const ASK_FLOOR_MS = 150;

/** Keeps the props drawn in step with the view, the fog and the doors. A replay has no live list to ask for. */
export function syncPlayerProps(): () => void {
  let last: unknown[] = [];
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shownFor: string | null = null;

  const showAll = (): void => {
    asked++;
    clearTimeout(timer);
    timer = undefined;
    shownFor = null;
    setOnlyDrawnAssets(null);
  };

  const ask = (): void => {
    timer = undefined;
    const { token, loadedScene } = useSessionStore.getState();
    const sceneId = loadedScene?.sceneId;
    if (!token || !sceneId || isReplaying()) return;
    const mine = ++asked;
    getPlayerChildren(sceneId, token)
      .then(({ ids }) => {
        if (mine !== asked) return;
        shownFor = sceneId;
        setOnlyDrawnAssets(ids && new Set(ids));
      })
      .catch((err: unknown) => console.error('[fog] could not read what players see', err));
  };

  const check = (): void => {
    const { you, session, loadedScene, mapData } = useSessionStore.getState();
    const sceneId = loadedScene?.sceneId ?? null;
    const on = you?.role === 'dm' && useAsPlayers.getState().on && !isReplaying() && sceneId !== null;
    const next = on ? [sceneId, mapData, session?.modules?.fog, session?.modules?.doors] : [];
    if (next.length === last.length && next.every((v, i) => v === last[i])) return;
    last = next;
    if (!on) return showAll();
    // Another scene's list names none of this one's props.
    if (shownFor !== null && shownFor !== sceneId) showAll();
    timer ??= setTimeout(ask, ASK_FLOOR_MS);
  };

  const unsubs = [useSessionStore.subscribe(check), useAsPlayers.subscribe(check)];
  check();
  return () => {
    for (const unsub of unsubs) unsub();
    showAll();
  };
}
