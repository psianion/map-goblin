// A stairway as it stands on its layer: the one resolved flight the renderer draws, the outline
// shows, the hit test picks and node mode edits, read against the layer's ground, the levels and
// its kit's own step.

import type { DungeonLayer, StairwayChild } from '../../store/types';
import { useStore } from '../../store/store';
import { stairwayFlight, type Flight } from '../../shared/flights';
import { groundAt } from '../../shared/plateaus';
import { kitStep, stairKitFor } from '../../assets/stairKits';

/** `c` on `layer`, resolved; `fresh` works it out without keeping it (a preview). */
export function stairwayFlightOn(layer: Pick<DungeonLayer, 'children' | 'mergedFloor' | 'levelId'>, c: StairwayChild, fresh = false): Flight | null {
  const kit = stairKitFor(c.kit, undefined);
  return stairwayFlight(c, { ground: (x, y) => groundAt(layer, x, y), levels: useStore.getState().levels, levelId: layer.levelId, fresh }, kitStep(kit));
}
