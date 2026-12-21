// The two ends of a flight of stairs between levels: a stairway on each level, each naming the
// other (`twinId`) and the level it leads to (`toLevelId`). They hold the same line, width and
// dials, and the store's child writes keep them so in this one place: a change to one is made
// to the other in the same write, so it is undone as one step; deleting one deletes the other;
// one put back (an undone delete) puts its twin back too. Works on the store's draft.

import type { AnyChild, DungeonLayer, Layer, Level, StairwayChild } from './types';
import { stairTargetLayer } from './levelLayers';
import { levelOf } from '../shared/lookScope';
import { stairwayLine } from '../shared/flights';

/** The fields both ends hold the same: where the flight runs and how it is drawn. */
export const TWIN_FIELDS = ['contours', 'tangents', 'transform', 'width', 'curve', 'kit', 'step', 'shade', 'shadeLength', 'stepShadow', 'spiral', 'stepEdges', 'stepWidths', 'rails', 'blend'] as const;

type Draft = { layers: Layer[]; levels: Level[] };

const isStairway = (c: AnyChild | undefined): c is StairwayChild => c?.childType === 'stairway';

/** A stairway's other end, where it names this one back. */
export function twinOf(layers: readonly Layer[], child: AnyChild): { layer: DungeonLayer; twin: StairwayChild } | null {
  if (!isStairway(child) || !child.twinId) return null;
  for (const layer of layers) {
    if (layer.type !== 'dungeon') continue;
    const twin = layer.children.find((c) => c.id === child.twinId);
    if (isStairway(twin) && twin.twinId === child.id) return { layer, twin };
  }
  return null;
}

/** The patch's shared fields written to `child`'s twin, as they were written to it. */
export function mirrorToTwin(state: Draft, child: AnyChild, patch: Partial<AnyChild>): void {
  const hit = twinOf(state.layers, child);
  if (!hit) return;
  const twin = hit.twin as unknown as Record<string, unknown>;
  for (const key of TWIN_FIELDS) {
    if (!(key in patch)) continue;
    const value = (patch as Record<string, unknown>)[key];
    twin[key] = value === undefined ? undefined : structuredClone(value);
  }
}

/** `child`'s twin taken off its layer, where it has one. */
export function removeTwin(state: Draft, child: AnyChild): void {
  const hit = twinOf(state.layers, child);
  if (!hit) return;
  const i = hit.layer.children.findIndex((c) => c.id === hit.twin.id);
  if (i >= 0) hit.layer.children.splice(i, 1);
}

/**
 * `child`, just added to `layerId`, names a twin that is not there (an undone delete): the twin is
 * put back on the level it leads to, on the layer a new twin there would land on, holding the
 * same line and dials. With no such layer the link is dropped.
 */
export function restoreTwin(state: Draft, layerId: string, child: AnyChild): void {
  if (!isStairway(child) || !child.twinId || !child.toLevelId) return;
  const present = state.layers.some((l) => l.type === 'dungeon' && l.children.some((c) => c.id === child.twinId));
  if (present) return;
  const home = state.layers.find((l) => l.id === layerId);
  const target = home && state.levels.some((l) => l.id === child.toLevelId) ? stairTargetLayer(state, layerId, child.toLevelId, stairwayLine(child)) : null;
  if (!home || !target) {
    delete child.toLevelId;
    delete child.twinId;
    return;
  }
  const twin: StairwayChild = { ...structuredClone(child), id: child.twinId, twinId: child.id, toLevelId: levelOf(state.levels, home).id };
  // How much shows is each end's own.
  delete twin.shown;
  target.children.push(twin);
}
