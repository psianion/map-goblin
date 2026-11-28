// How the brush's material tiles stand in the dock: in runs by set (MaterialsColumn.tsx).

import { floorSetGroup, setHeading } from '@/editor/models/assetStrip';
import { isTextureMaterial } from '@dnd/core/src/assets/materialKit';

/**
 * The brush's materials in runs by set, under the set's name in plain words (FA_Wooden_Floors
 * reads Wooden floors; a band set is a set of its own). The materials with no set come first,
 * with no heading: after a headed run they would read as part of it. Then each set's run where
 * its first tile falls, so the entry's own kind still leads (the Water entry's water, the
 * Ground entry's ground). Order within a run is kept.
 */
export function materialRuns(ids: readonly string[]): { group: string; ids: string[] }[] {
  const byGroup = new Map<string, string[]>([['', []]]);
  for (const id of ids) {
    const group = (isTextureMaterial(id) ? floorSetGroup(id) : setHeading(id)) ?? '';
    const run = byGroup.get(group);
    if (run) run.push(id);
    else byGroup.set(group, [id]);
  }
  return [...byGroup].filter(([, run]) => run.length > 0).map(([group, run]) => ({ group, ids: run }));
}
