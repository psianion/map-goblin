// Which level a thing in a dock list is on. A scene with one level names none: there is nothing
// to tell apart.

import { useMemo } from 'react';
import { shownLevelId } from '@dnd/core/src/store/selectors';
import { useStore } from '@dnd/core/src/store/store';
import { levelOf } from '@dnd/core/src/shared/lookScope';
import type { Level } from '@dnd/core/src/shared/types';
import { frameWorldPoint } from '../../renderer/camera';
import { useSessionStore } from '../../session/store';
import { serverLayers } from '../fog/fog';

const NONE: ReadonlyMap<string, Level> = new Map();

/**
 * The level of every room and door of the scene, by id; empty on a one-level scene. Read off the
 * document the server sent, which no token move or light change replaces.
 */
export function useLevelsById(): ReadonlyMap<string, Level> {
  const mapData = useSessionStore((s) => s.mapData);
  const levels = useStore((s) => s.levels);
  return useMemo(() => {
    if (levels.length < 2) return NONE;
    const byId = new Map<string, Level>();
    for (const layer of serverLayers(mapData)) {
      if (layer.type !== 'dungeon') continue;
      const level = levelOf(levels, layer);
      for (const room of layer.rooms ?? []) byId.set(room.id, level);
      for (const child of layer.children ?? []) if (child.childType === 'door') byId.set(child.id, level);
    }
    return byId;
  }, [mapData, levels]);
}

/** Bring a spot into view, moving the DM's own view to its level first when that is another one. */
export function showOnLevel(levelId: string | undefined, x: number, y: number): void {
  if (levelId && levelId !== shownLevelId(useStore.getState())) useSessionStore.getState().sendCommand('triggers', 'set-dm-level', { levelId });
  frameWorldPoint(x, y);
}
