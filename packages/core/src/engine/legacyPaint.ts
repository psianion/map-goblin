// An older map's brush paint, converted where the renderer can do it: the pack catalog is
// at hand here to name a band set's fill and to tell a water texture, and Clipper to trace the
// water mask. The load migration has already converted the patches that need neither
// (shared/legacyPaint.ts); this takes what it had to leave, the first time the layer is
// drawn with what it needs, and writes the layer back: its water mask and its pieces filled
// with a water texture become clear water. Not an undo step: the map reads the same before and
// after, like the other shims at the read boundary.

import type { AnyChild, DungeonLayer } from '../store/types';
import { useStore } from '../store/store';
import { isClipperReady } from '../geometry/Clipper2Engine';
import { isDeepWater, isWaterMaterial, materialFillId, pieceNameOf } from '../assets/materialKit';
import { patchesToPieces, textureWaterToClear, waterToPieces } from '../shared/legacyPaint';
import { wallPatchesToFloors } from '../shared/caveFloor';
import { assetsBooted, onAssetsBooted } from './boot';

/** Layers left with paint to convert before the catalog was in: each is baked again when the asset boot ends. */
const waitingForBoot = new Set<string>();

const WATER_LOOKUP = { isWater: isWaterMaterial, isDeep: isDeepWater };

/** Whether any piece is filled with a texture the catalog names water; kept per children array. */
const oldWater = new WeakMap<readonly AnyChild[], boolean>();
function hasTextureWater(children: readonly AnyChild[]): boolean {
  let hit = oldWater.get(children);
  if (hit === undefined) oldWater.set(children, (hit = children.some((c) => c.childType === 'shape' && !c.clearWater && !!c.textureId && isWaterMaterial(c.textureId))));
  return hit;
}

/** `layer` with its patches, water mask and texture water as pieces, written to the store; `layer` itself when it has none or none can convert yet. */
export function healLegacyPaint(layer: DungeonLayer): DungeonLayer {
  const booted = assetsBooted();
  if (!booted && !waitingForBoot.has(layer.id) && (layer.materials?.length || layer.water || layer.children.some((c) => c.childType === 'shape' && !!c.textureId))) {
    // Before the asset boot the catalog names nothing: the layer is looked at again once the
    // boot has it, and baked again if it holds paint or water to convert. Nothing else would,
    // since a layer no edit touches is never rebuilt.
    waitingForBoot.add(layer.id);
    onAssetsBooted(() => {
      waitingForBoot.delete(layer.id);
      const now = useStore.getState().layers.find((l): l is DungeonLayer => l.id === layer.id && l.type === 'dungeon');
      if (now && (now.materials?.length || now.water || hasTextureWater(now.children))) useStore.getState().bumpFloorTextureEpoch(layer.id);
    });
  }
  if (!layer.materials?.length && !layer.water && !(booted && hasTextureWater(layer.children))) return layer;
  // In the load's order: a 3.10 cave patch becomes floors first, then the other patches go
  // round them. Before the asset boot the catalog names nothing, so the layer's patches
  // wait together and land in one pass, in the order they were painted.
  let next = patchesToPieces(wallPatchesToFloors([layer], materialFillId), {
    fillOf: materialFillId,
    nameOf: pieceNameOf,
    whole: !booted,
  })[0];
  if (next.water && isClipperReady()) {
    const pieces = waterToPieces(next.water, next.children);
    // Over every floor and patch, as the mask was drawn.
    const last = next.children.reduce((at, c, i) => (c.childType === 'shape' ? i : at), -1);
    const children = [...next.children];
    children.splice(last + 1, 0, ...pieces);
    next = { ...next, children, water: undefined };
  }
  if (booted) {
    const children = textureWaterToClear(next.children, WATER_LOOKUP);
    if (children !== next.children) next = { ...next, children };
  }
  if (next === layer) return layer;
  const { children, materials, water } = next;
  useStore.setState((s) => {
    const l = s.layers.find((x) => x.id === layer.id);
    if (!l || l.type !== 'dungeon') return;
    l.children = children;
    if (materials) l.materials = materials;
    else delete l.materials;
    if (!water) delete l.water;
  });
  return next;
}
