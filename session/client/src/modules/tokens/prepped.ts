// The current scene's room keys that carry an encounter (board 15's Prepped chip, board 16's
// Prepped encounters), read from the scene's prep. Spawn is `triggers.spawn-encounter`.

import { useMemo } from 'react';
import { roomSpawnKey, type TriggersState } from '@dnd/mechanics/triggers';
import { useSessionStore } from '../../session/store';
import { useScenePrep } from '../triggers/scenePrep';

/** One of the current scene's room keys that carry an encounter. */
export interface PreppedEncounter {
  roomId: string;
  label: string;
  roster: string;
  /** Why the server would not run it, in the server's words. */
  inert?: string;
}

/** The scene's prepared encounters. `list` is empty while `loading` and on `error` too. */
export function usePreppedEncounters(): { list: PreppedEncounter[]; loading: boolean; error: string | null; retry: () => void } {
  const { prep, roomVerdicts, loading, error, retry } = useScenePrep();
  const list = useMemo(
    () =>
      (prep?.rooms ?? []).flatMap((key) => {
        const monsters = key.encounter?.monsters ?? [];
        if (monsters.length === 0) return [];
        const verdict = roomVerdicts[key.roomId];
        const inert = verdict?.inert ?? verdict?.encounterInert;
        return [
          {
            roomId: key.roomId,
            label: key.encounter?.name || verdict?.label || 'Encounter',
            roster: monsters.map((m) => (m.count > 1 ? `${m.count} × ${m.name}` : m.name)).join(', '),
            ...(inert ? { inert } : {}),
          },
        ];
      }),
    [prep, roomVerdicts],
  );
  return { list, loading, error, retry };
}

/** When the room's encounter was last spawned on the live scene; undefined for never. */
export const useSpawnedAt = (roomId: string): number | undefined =>
  useSessionStore((s) => (s.session?.modules.triggers as TriggersState | undefined)?.byScene?.[s.session?.activeSceneId ?? '']?.fired?.[roomSpawnKey(roomId)]);

/** Run a room key's encounter on the live scene. */
export function spawnEncounter(roomId: string): void {
  const { session, sendCommand } = useSessionStore.getState();
  sendCommand('triggers', 'spawn-encounter', { sceneId: session?.activeSceneId, roomId });
}
