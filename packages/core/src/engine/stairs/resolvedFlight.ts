// A stairway as it stands on its layer: the one resolved flight the renderer draws, the outline
// shows, the hit test picks and node mode edits, read against the layer's ground, the levels and
// its kit's own step. A flight leading to another level carries the part its level shows
// (`Flight.shown`): its Shown dial's, else its level's cut (shared/stairCuts.ts).

import type { DungeonLayer, Level, StairwayChild } from '../../store/types';
import { useStore } from '../../store/store';
import { levelDirection, stairwayFlight, withShown, type Flight } from '../../shared/flights';
import { groundAt } from '../../shared/plateaus';
import { dialSpan, levelCuts, type Span } from '../../shared/stairCuts';
import { kitStep, packStairKits, stairKitFor } from '../../assets/stairKits';

/** `c` on `layer` as drawn whole, its line, heights and shade resolved. */
function wholeFlightOn(layer: Pick<DungeonLayer, 'children' | 'mergedFloor' | 'levelId'>, c: StairwayChild, fresh = false): Flight | null {
  const kit = stairKitFor(c.kit, undefined);
  return stairwayFlight(c, { ground: (x, y) => groundAt(layer, x, y), levels: useStore.getState().levels, levelId: layer.levelId, fresh }, kitStep(kit));
}

/**
 * Each level's cuts, with what they were read from: the store's layers, levels and kits as last
 * looked at, and by identity the level list, the kits and each visible stairway leading to another
 * level on its visible layers.
 */
const keptCuts = new Map<string, { seen: readonly unknown[]; from: readonly unknown[]; cuts: ReadonlyMap<string, Span> }>();

const NO_CUTS: ReadonlyMap<string, Span> = new Map();

/** The cuts on `levelId`, worked out again only when its stairways leading to other levels, the levels or the kits change. */
function levelCutsOn(levelId: string): ReadonlyMap<string, Span> {
  const { layers, levels } = useStore.getState();
  const kits = packStairKits();
  const kept = keptCuts.get(levelId);
  if (kept && kept.seen[0] === layers && kept.seen[1] === levels && kept.seen[2] === kits) return kept.cuts;
  const from: unknown[] = [levels, kits];
  const ways: { layer: DungeonLayer; c: StairwayChild }[] = [];
  for (const l of layers) {
    if (l.type !== 'dungeon' || l.levelId !== levelId || !l.visible) continue;
    for (const c of l.children) {
      if (c.childType !== 'stairway' || !c.toLevelId || !c.visible) continue;
      from.push(c);
      ways.push({ layer: l, c });
    }
  }
  const same = kept && kept.from.length === from.length && kept.from.every((v, i) => v === from[i]);
  const cuts = same ? kept.cuts : searchCuts(levels, levelId, ways);
  keptCuts.set(levelId, { seen: [layers, levels, kits], from, cuts });
  return cuts;
}

/** The level's cuts from its stairways leading to other levels; a level without one leading each way works out no flight. */
function searchCuts(levels: readonly Level[], levelId: string, ways: readonly { layer: DungeonLayer; c: StairwayChild }[]): ReadonlyMap<string, Span> {
  const way = (c: StairwayChild) => levelDirection(levels, levelId, c.toLevelId!);
  if (!ways.some((w) => way(w.c) === 'above') || !ways.some((w) => way(w.c) === 'below')) return NO_CUTS;
  return levelCuts(
    ways.flatMap(({ layer, c }) => {
      const flight = wholeFlightOn(layer, c);
      return flight ? [{ id: c.id, flight }] : [];
    }),
  );
}

/** `c` on `layer`, resolved; `fresh` works it out without keeping it (a preview). */
export function stairwayFlightOn(layer: Pick<DungeonLayer, 'children' | 'mergedFloor' | 'levelId'>, c: StairwayChild, fresh = false): Flight | null {
  const flight = wholeFlightOn(layer, c, fresh);
  if (!flight?.toLevel) return flight;
  const span = c.shown !== undefined ? dialSpan(flight, c.shown) : levelCutsOn(layer.levelId).get(c.id);
  return span ? withShown(flight, span.from, span.to) : flight;
}

/** The level's automatic cut of each of the layer's stairways, for its redraw key: a partner changing on another layer of the level redraws it. */
export function stairCutsKey(layer: Pick<DungeonLayer, 'children' | 'levelId'>): string {
  if (!layer.children.some((c) => c.childType === 'stairway' && c.toLevelId)) return '';
  const cuts = levelCutsOn(layer.levelId);
  let key = '';
  for (const c of layer.children) {
    const span = c.childType === 'stairway' ? cuts.get(c.id) : undefined;
    if (span) key += `${c.id}:${span.from}:${span.to},`;
  }
  return key;
}
