// Linking a stairway to another level: its twin made there (or taken away), one undo step. The
// twins are kept in step by the store's child writes (stairTwins.ts); these commands only make,
// move or drop the link.

import type { Command, Layer, Level, StairwayChild } from './types';
import { AddChildCommand, CompositeCommand, RemoveChildCommand, UpdateChildCommand } from './commands';
import { stairTargetLayer } from './levelLayers';
import { twinOf } from './stairTwins';
import { useStore } from './store';
import { levelOf } from '../shared/lookScope';
import { stairwayLine } from '../shared/flights';

type State = { layers: readonly Layer[]; levels: readonly Level[] };

/**
 * The level above or below `levelId` in the level list (top first): the next one up, or the next
 * one down. Null where there is none. The heights decide only which end of a flight is high.
 */
export function levelToward(state: Pick<State, 'levels'>, levelId: string, way: 'above' | 'below'): Level | null {
  const at = state.levels.findIndex((l) => l.id === levelId);
  if (at < 0) return null;
  return state.levels[way === 'above' ? at - 1 : at + 1] ?? null;
}

/** Where a stairway on `layerId` leads in the level list: 'above', 'below' or null (its own level). */
export function stairwayLeadsTo(state: State, layerId: string, child: StairwayChild): 'above' | 'below' | null {
  const layer = state.layers.find((l) => l.id === layerId);
  if (!layer || !child.toLevelId) return null;
  const from = state.levels.findIndex((l) => l.id === levelOf(state.levels, layer).id);
  const to = state.levels.findIndex((l) => l.id === child.toLevelId);
  if (from < 0 || to < 0 || from === to) return null;
  return to < from ? 'above' : 'below';
}

/**
 * The commands that lead the stairway `childId` on `layerId` to `toLevelId` (null: its own level):
 * the old twin taken away, a new one made on the target level, on its topmost layer with floor
 * under the flight (else the layer a copy there would land on). Null when nothing changes or the
 * target level has no layer to take it.
 */
export function stairwayLevelCommand(state: State, layerId: string, childId: string, toLevelId: string | null): Command | null {
  const layer = state.layers.find((l) => l.id === layerId);
  const child = layer?.type === 'dungeon' ? layer.children.find((c) => c.id === childId) : undefined;
  if (!layer || child?.childType !== 'stairway') return null;
  if ((child.toLevelId ?? null) === toLevelId) return null;
  const steps: Command[] = [];
  const old = twinOf(state.layers, child);
  if (child.toLevelId || child.twinId) {
    steps.push(new UpdateChildCommand('Stairs lead to', layerId, childId, { toLevelId: child.toLevelId, twinId: child.twinId }, { toLevelId: undefined, twinId: undefined }));
  }
  if (old) steps.push(new RemoveChildCommand('Stairs lead to', old.layer.id, old.twin.id));
  if (toLevelId) {
    const target = stairTargetLayer(state, layerId, toLevelId, stairwayLine(child));
    if (!target) return null;
    const twinId = crypto.randomUUID();
    const twin: StairwayChild = { ...structuredClone(child), id: twinId, twinId: childId, toLevelId: levelOf(state.levels, layer).id };
    // How much shows is each end's own.
    delete twin.shown;
    steps.push(new AddChildCommand('Stairs lead to', target.id, twin));
    steps.push(new UpdateChildCommand('Stairs lead to', layerId, childId, { toLevelId: undefined, twinId: undefined }, { toLevelId, twinId }));
  }
  return steps.length > 0 ? new CompositeCommand('Stairs lead to', steps) : null;
}

/**
 * The next flight up a stairwell from the stairway `childId` on `layerId`, either end of its flight
 * (from the lower end, the one leading above, its upper end is the one continued): made on the
 * upper end's layer with its width, kit, dials, railings and steps set by hand, on the same line,
 * so the stairwell keeps one footprint on every floor and the two flights cut each other there,
 * leading to the level above, its twin there made as `stairwayLevelCommand` makes one. One undo
 * step, with the new flight's id and layer. Null with no level above, or none there to take the twin.
 */
export function continueUpCommand(state: State, layerId: string, childId: string): { command: Command; id: string; layerId: string } | null {
  const at = state.layers.find((l) => l.id === layerId);
  const picked = at?.type === 'dungeon' ? at.children.find((c) => c.id === childId) : undefined;
  if (!at || at.type !== 'dungeon' || picked?.childType !== 'stairway') return null;
  const upper = stairwayLeadsTo(state, at.id, picked) === 'above' ? twinOf(state.layers, picked) : { layer: at, twin: picked };
  if (!upper) return null;
  const { layer, twin: child } = upper;
  const above = levelToward(state, levelOf(state.levels, layer).id, 'above');
  if (!above) return null;
  const id = crypto.randomUUID();
  const n = layer.children.filter((c) => c.childType === 'stairway').length;
  const next: StairwayChild = { ...structuredClone(child), id, name: `Stairs ${n + 1}` };
  for (const key of ['toLevelId', 'twinId', 'shown', 'locked', 'groupId'] as const) delete next[key];
  // Its link to the level above, made against the layer with it on.
  const withNext: State = { layers: state.layers.map((l) => (l.id === layer.id && l.type === 'dungeon' ? { ...l, children: [...l.children, next] } : l)), levels: state.levels };
  const link = stairwayLevelCommand(withNext, layer.id, id, above.id);
  if (!link) return null;
  return { command: new CompositeCommand('Continue stairs up', [new AddChildCommand('Continue stairs up', layer.id, next), link]), id, layerId: layer.id };
}

/**
 * The steps that unlink every pair of stairs with an end on `levelId`, for a level about to go:
 * both ends lose their link, so the one left stays where it is as stairs on its own level.
 */
export function unlinkLevelStairs(levelId: string): Command[] {
  const state = useStore.getState();
  const out: Command[] = [];
  for (const layer of state.layers) {
    if (layer.type !== 'dungeon') continue;
    const onLevel = levelOf(state.levels, layer).id === levelId;
    for (const c of layer.children) {
      if (c.childType !== 'stairway' || !(c.toLevelId || c.twinId)) continue;
      if (!onLevel && c.toLevelId !== levelId) continue;
      out.push(new UpdateChildCommand('Delete level', layer.id, c.id, { toLevelId: c.toLevelId, twinId: c.twinId }, { toLevelId: undefined, twinId: undefined }));
    }
  }
  return out;
}
