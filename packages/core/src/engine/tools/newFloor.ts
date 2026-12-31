// What a newly drawn floor takes from the Floor panel's defaults: its opacity, and an edge
// band when one was picked there (unset, the floor follows its layer's band), the dock's
// height when it is not 0, and its walls. Walls are chosen, never automatic: with Walls on
// None (the default) the floor is a ground piece, with no wall, no room and no part in the
// floor union; with a wall set picked it is a walled floor with that set pinned on it.

import type { ClearWater, Command, DungeonLayer, MaterialToolSettings, ShapeChild } from '../../store/types';
import { useStore } from '../../store/store';
import { AddChildCommand, CompositeCommand } from '../../store/commands';
import { undoManager } from '../../store/undoManager';
import { defaultSoftOf, isOutdoorGround } from '../../assets/materialKit';
import { floorPieces } from '../../shared/floorPieces';
import { baseGroundOf, pieceCovers, pieceRings } from '../../shared/pieces';
import { cutToFrame } from '../mapFrame';
import { closingOpenings, pieceRegion } from './eraseShapes';
import { presetLook, SHORE_DEFAULT, type WaterPreset } from '../../shared/clearWater';

type FloorLook = Pick<ShapeChild, 'opacity' | 'edgeBand' | 'height' | 'ground' | 'soft' | 'styleOverrides' | 'clearWater' | 'steps' | 'shore'>;

/** A preset's water as new water takes it: its look, and the pond's dirt shore. */
export function presetWater(id: WaterPreset): { clearWater: ClearWater; shore?: string } {
  return id === 'pond' ? { clearWater: presetLook(id), shore: SHORE_DEFAULT } : { clearWater: presetLook(id) };
}

/**
 * What new clear water at (x, y) starts as, stored on the piece when it is made: over outdoor
 * ground a pond, over a dungeon or cave floor a pool (the clear water of old). The ground there
 * is the topmost visible floor piece under the point that is not water, else the base ground of
 * the layer's level; with neither, a pool.
 */
export function startingWater(layer: Pick<DungeonLayer, 'children' | 'levelId'>, x: number, y: number): { clearWater: ClearWater; shore?: string } {
  let top: ShapeChild | undefined;
  for (let i = layer.children.length - 1; i >= 0 && !top; i--) {
    const c = layer.children[i];
    if (c.childType === 'shape' && c.visible !== false && !c.clearWater && pieceCovers(c, x, y)) top = c;
  }
  const s = useStore.getState();
  const outdoor = top ? !!top.ground && !top.edgeMaterial && isOutdoorGround(top.textureId) : isOutdoorGround(baseGroundOf(s.mapSettings, s.levels?.find((l) => l.id === layer.levelId))?.textureId);
  return presetWater(outdoor ? 'pond' : 'pool');
}

/** What `piece` starts as when it becomes clear water: as the ground under its middle gives, itself left out. */
export function startingWaterFor(layer: Pick<DungeonLayer, 'children' | 'levelId'>, piece: ShapeChild): { clearWater: ClearWater; shore?: string } {
  const [outer = []] = pieceRings(piece);
  const xs = outer.map((p) => p[0]);
  const ys = outer.map((p) => p[1]);
  const under = { levelId: layer.levelId, children: layer.children.filter((c) => c.id !== piece.id) };
  return startingWater(under, (Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2);
}

/**
 * The look new clear water takes, painted or drawn as a floor: the dock's preset, else
 * `byGround` (as the ground under it starts it), the dock's shore over the one it starts with,
 * and the dock's shore width and shallow line. Fields are set only when they say something.
 */
export function newWaterLook(
  dock: Pick<MaterialToolSettings, 'waterPreset' | 'shore' | 'shoreWidth' | 'shallowLine'>,
  byGround: () => { clearWater: ClearWater; shore?: string },
): Pick<ShapeChild, 'clearWater' | 'shore' | 'shoreWidth' | 'shallowLine'> {
  const start = dock.waterPreset ? presetWater(dock.waterPreset) : byGround();
  const shore = dock.shore ?? start.shore;
  return {
    clearWater: start.clearWater,
    ...(shore !== undefined ? { shore } : {}),
    ...(dock.shoreWidth !== undefined ? { shoreWidth: dock.shoreWidth } : {}),
    ...(dock.shallowLine ? { shallowLine: true } : {}),
  };
}

/**
 * `textureId` is the floor's own: a ground piece of an outdoor texture takes that texture's soft
 * edge. With Clear water picked the floor is clear water, which is always ground: Walls are
 * None for it whatever the dock says; it starts as a pool here, and takes the dock's water look
 * once it is placed (`commitNewFloor`). The dock's Steps give it step rings.
 */
export function newFloorLook(textureId?: string): FloorLook {
  const s = useStore.getState().tools.settings;
  const out: FloorLook = {};
  if (s.floorOpacity !== undefined && s.floorOpacity < 1) out.opacity = s.floorOpacity;
  if (s.floorHeight) out.height = s.floorHeight;
  if (s.floorSteps && s.floorSteps > 0) out.steps = { count: s.floorSteps, ...(s.floorStepWidth !== undefined ? { width: s.floorStepWidth } : {}) };
  if (s.floorClearWater) {
    out.ground = true;
    out.clearWater = presetLook('pool');
  } else if (s.floorWalls) {
    // Walled, the set pinned on the floor's own outline. An edge band is a wall's dressing.
    out.styleOverrides = { wallTextureSetId: s.floorWalls };
    if (s.floorEdgeBand !== undefined) out.edgeBand = s.floorEdgeBand;
  } else {
    out.ground = true;
    const soft = defaultSoftOf(textureId);
    if (soft) out.soft = soft;
  }
  return out;
}

/**
 * A drawn floor as it lands on a sized map: itself when it lies on the map (or the map
 * grows), else the parts of it inside the frame, one floor per part, its curves flattened
 * by the cut. None when it was drawn wholly off the map.
 */
export function floorsOnMap(child: ShapeChild): ShapeChild[] {
  const rings = pieceRings(child);
  const cut = cutToFrame(rings);
  if (cut === rings) return [child];
  return floorPieces(cut).map((contours, i) => ({
    ...child,
    id: i === 0 ? child.id : crypto.randomUUID(),
    contours,
    tangents: undefined,
    transform: undefined,
  }));
}

/**
 * Adds a floor a tool drew, with the Floor panel's defaults, cut to a sized map's frame: one
 * undo step. A walled floor closes the openings it is drawn over (`closingOpenings`).
 */
export function commitNewFloor(label: string, layerId: string, child: ShapeChild): void {
  const look = newFloorLook(child.textureId);
  const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.id === layerId && l.type === 'dungeon');
  // Clear water has no texture of its own: the layer's default is not laid on it. With no preset picked it starts as the ground under its middle gives.
  const pieces = floorsOnMap(look.clearWater ? { ...child, textureId: undefined } : child);
  const dock = useStore.getState().tools.settings.material;
  const water = (piece: ShapeChild) => newWaterLook(dock, () => (layer ? startingWaterFor(layer, piece) : presetWater('pool')));
  let commands: Command[] = pieces.map((piece) => new AddChildCommand(label, layerId, { ...piece, ...look, ...(look.clearWater ? water(piece) : {}) }));
  if (layer && !look.ground) commands = closingOpenings(layer, layerId, label, pieces.flatMap(pieceRegion), commands);
  if (commands.length === 0) return;
  undoManager.execute(commands.length === 1 ? commands[0] : new CompositeCommand(label, commands));
}
