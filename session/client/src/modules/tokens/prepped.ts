// The current scene's room keys that carry an encounter (board 15's Prepped chip, board 16's
// Prepped encounters), read from the scene's prep. Spawn is `triggers.spawn-encounter`.

import { useMemo } from 'react';
import { roomLabel } from '@dnd/core/src/shared/prep';
import { levelIdOf } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import { roomSpawnKey, type TriggersState } from '@dnd/mechanics/triggers';
import { useSessionStore } from '../../session/store';
import { useScenePrep } from '../triggers/scenePrep';
import { activeLevel } from '../world/worldSync';

/** One of the current scene's room keys that carry an encounter. */
export interface PreppedEncounter {
  roomId: string;
  label: string;
  roster: string;
  /** The room as the map names it, unless `label` already is it, then its floor on a map of several. */
  place: string;
  /** Why the server would not run it, in the server's words. */
  inert?: string;
}

/**
 * The scene's prepared encounters, the ones on the floor the DM is looking at first. `list` is
 * empty while `loading` and on `error` too.
 */
export function usePreppedEncounters(): { list: PreppedEncounter[]; loading: boolean; error: string | null; retry: () => void } {
  const { prep, roomVerdicts, loading, error, retry } = useScenePrep();
  const layers = useStore((s) => s.layers);
  const levels = useStore((s) => s.levels);
  const viewed = useSessionStore(() => activeLevel());
  const list = useMemo(() => {
    const rooms = new Map<string, { name: string; levelId: string }>();
    for (const layer of layers) {
      if (layer.type !== 'dungeon') continue;
      for (const room of layer.rooms ?? []) rooms.set(room.id, { name: roomLabel(room), levelId: levelIdOf({ levels }, layer) });
    }
    const found = (prep?.rooms ?? []).flatMap((key) => {
      const monsters = key.encounter?.monsters ?? [];
      if (monsters.length === 0) return [];
      const verdict = roomVerdicts[key.roomId];
      const inert = verdict?.inert ?? verdict?.encounterInert;
      const room = rooms.get(key.roomId);
      const label = key.encounter?.name || verdict?.label || 'Encounter';
      const floor = levels.length > 1 ? levels.find((l) => l.id === room?.levelId)?.name : undefined;
      return [
        {
          roomId: key.roomId,
          label,
          roster: monsters.map((m) => (m.count > 1 ? `${m.count} × ${m.name}` : m.name)).join(', '),
          place: [room?.name === label ? '' : room?.name, floor].filter(Boolean).join(' · '),
          ...(inert ? { inert } : {}),
        },
      ];
    });
    const here = (p: PreppedEncounter) => viewed !== null && rooms.get(p.roomId)?.levelId === viewed;
    return [...found.filter(here), ...found.filter((p) => !here(p))];
  }, [prep, roomVerdicts, layers, levels, viewed]);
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
