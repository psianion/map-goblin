// Which layer on another level something lands on: a copy (copyToLevel.ts) or the other end of a
// flight of stairs leading there (stairTwins.ts). Pure: it reads the layers and levels only.

import type { DungeonLayer, Layer, Level } from './types';
import { levelOf } from '../shared/lookScope';

type State = { layers: readonly Layer[]; levels: readonly Level[] };

function dungeonLayersOn(state: State, levelId: string): DungeonLayer[] {
  return state.layers.filter((l): l is DungeonLayer => l.type === 'dungeon' && levelOf(state.levels, l).id === levelId);
}

/**
 * The layer on `targetLevelId` a copy from `sourceLayerId` lands on: the one at the same place
 * among its level's dungeon layers (stack order), or the target level's last when it has fewer;
 * when that one is locked, the nearest unlocked one (the lower one first on a tie). Null when
 * the target level has no unlocked dungeon layer.
 */
export function copyTargetLayer(state: State, sourceLayerId: string, targetLevelId: string): DungeonLayer | null {
  const source = state.layers.find((l) => l.id === sourceLayerId);
  if (!source || source.type !== 'dungeon') return null;
  const n = dungeonLayersOn(state, levelOf(state.levels, source).id).findIndex((l) => l.id === sourceLayerId);
  const on = dungeonLayersOn(state, targetLevelId);
  if (on.length === 0) return null;
  const at = Math.min(Math.max(n, 0), on.length - 1);
  for (let d = 0; d < on.length; d++) {
    for (const i of d === 0 ? [at] : [at - d, at + d]) {
      if (i >= 0 && i < on.length && !on[i].locked) return on[i];
    }
  }
  return null;
}

/** Whether a copy can land on `levelId`: it has an unlocked dungeon layer. */
export function levelTakesCopy(state: State, levelId: string): boolean {
  return dungeonLayersOn(state, levelId).some((l) => !l.locked);
}
