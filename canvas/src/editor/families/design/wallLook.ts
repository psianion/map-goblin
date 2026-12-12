// The wall look the Wall tool's dock edits: the picked room's, area's or level's when one
// is picked, else the active layer's. Pure reads plus one-step writes, shared by the Width
// setting and the Look column's tint.

import { LayerWallLookCommand } from '@/store/commands';
import { undoManager } from '@/store/undoManager';
import { selectWallById } from '@/store/selectors';
import type { CornerStyle, MapBuilderStore, RoomLook, WallSegment } from '@/store/types';
import type { CoreStore, EditorState } from '@/editor/registry/types';
import { standaloneWallLook, type WallLook } from '@dnd/core/src/shared/wallLook';
import { layerDrawStyle } from '@dnd/core/src/engine/levelLook';
import { resolvedLookOf, selectedLookTarget, setLook } from '@/editor/models/roomLook';
import { wallWidthMin } from '@/editor/models/assetStrip';
import { activeDungeonLayer, setActiveStyle } from './layerStyle';
import { editKey, editWalls } from './cardWrites';

type WallKey = 'wallWidth' | 'wallTextureTint' | 'wallTextureSetId';

/** The widths a wall can be set to, cells: the dock's Width and the floor and wall cards'. */
export const WALL_WIDTH_RANGE = { min: 0.05, max: 1, step: 0.05 } as const;

/** The width a card writes: kept to the step (0.05 drifts in floating point), no thinner than the set's smallest. */
export function cardWallWidth(width: number, setId: string | undefined): number {
  return Math.round(Math.max(width, wallWidthMin(setId)) * 100) / 100;
}

/** What the dock shows for a wall key: the picked scope's resolved look, else the layer's style. */
export function wallLookValue<K extends WallKey>(state: EditorState, key: K): RoomLook[K] | undefined {
  const store = state as MapBuilderStore;
  const target = selectedLookTarget(store);
  if (target) return resolvedLookOf(store, target)?.[key];
  return activeDungeonLayer(state)?.style[key] as RoomLook[K] | undefined;
}

/** Writes a wall key on the picked scope, else on the layer and the walls already drawn on it. One undo step. */
export function setWallLook(state: EditorState, patch: Partial<Pick<RoomLook, WallKey>>, label: string): void {
  const target = selectedLookTarget(state as MapBuilderStore);
  if (target) {
    setLook(target, patch);
    return;
  }
  const layer = activeDungeonLayer(state);
  if (!layer) return;
  const changed = (Object.keys(patch) as WallKey[]).some((k) => layer.style[k] !== patch[k]);
  if (changed) undoManager.execute(new LayerWallLookCommand(label, layer.id, patch));
}

export const CORNER_STYLE_CHOICES: ReadonlyArray<{ value: CornerStyle; label: string }> = [
  { value: 'rounded', label: 'Rounded' },
  { value: 'sharp', label: 'Sharp' },
];

/** A drawn wall's corner style: its own, else its layer's, else sharp. */
export function wallCornerStyleOf(state: EditorState, wall: WallSegment): CornerStyle {
  return wall.cornerStyle ?? selectWallById(state as MapBuilderStore, wall.id)?.layer.style.wallCornerStyle ?? 'sharp';
}

/** The drawn walls among the picked objects. */
function pickedWalls(state: EditorState): WallSegment[] {
  const out: WallSegment[] = [];
  for (const id of state.selection.selectedIds) {
    const found = selectWallById(state as MapBuilderStore, id);
    if (found) out.push(found.wall);
  }
  return out;
}

/** What the dock's Corner style shows: the first picked wall's, else the active layer's. */
export function cornerStyleValue(state: EditorState): CornerStyle {
  const [wall] = pickedWalls(state);
  if (wall) return wallCornerStyleOf(state, wall);
  return activeDungeonLayer(state)?.style.wallCornerStyle ?? 'sharp';
}

/**
 * Writes the corner style on the picked walls, else on the active layer, whose floor
 * outlines and unpinned walls follow it. A wall's own style still wins for that wall.
 */
export function setCornerStyle(state: EditorState, style: CornerStyle): void {
  const walls = pickedWalls(state);
  if (walls.length > 0) {
    editWalls('Corner style', walls.map((w) => w.id), (w) => (wallCornerStyleOf(state, w) === style ? null : { cornerStyle: style }));
    return;
  }
  if ((activeDungeonLayer(state)?.style.wallCornerStyle ?? 'sharp') === style) return;
  setActiveStyle(state, 'wallCornerStyle', style, 'Corner style');
}

/** A drawn wall's look: each of its pins, else its layer's. */
export function drawnWallLook(state: EditorState, wall: WallSegment): WallLook | null {
  const found = selectWallById(state as MapBuilderStore, wall.id);
  return found ? standaloneWallLook(wall, layerDrawStyle(found.layer)) : null;
}

/** The Wall tool with nothing picked: Width is then the width of the next wall drawn. */
function drawingWidth(state: EditorState): boolean {
  return !selectedLookTarget(state as MapBuilderStore) && state.tools.activeTool === 'wall';
}

/**
 * What the dock's Width shows: the first picked wall's, else the picked room's, area's or
 * level's, else under the Wall tool the next wall's, else the active layer's.
 */
export function wallWidthValue(state: EditorState): number {
  const [wall] = pickedWalls(state);
  if (wall) return drawnWallLook(state, wall)?.width ?? 0.5;
  if (drawingWidth(state)) return state.tools.settings.wallWidth ?? activeDungeonLayer(state)?.style.wallWidth ?? 0.5;
  return wallLookValue(state, 'wallWidth') ?? 0.5;
}

/**
 * Writes Width on the picked walls (one undo step), else on the picked room, area or level,
 * else under the Wall tool as the next wall's width (nothing on the map changes), else on
 * the active layer and the walls already drawn on it.
 */
export function setWallWidth(store: CoreStore, width: number): void {
  const state = store.getState();
  const walls = pickedWalls(state);
  if (walls.length > 0) {
    const ids = walls.map((w) => w.id);
    editWalls('Wall width', ids, (w) => ({ width: cardWallWidth(width, drawnWallLook(state, w)?.setId) }), editKey('wall.width', ids));
    return;
  }
  if (drawingWidth(state)) {
    state.updateToolSettings({ wallWidth: width });
    return;
  }
  setWallLook(state, { wallWidth: width }, 'Wall width');
}

/** The set value that means "the layer's": the wall pins nothing of its own. */
export const LAYER_SET = 'layer';

/** The set value that means a plain line, no set at all (stored as ''). */
export const NO_SET = 'none';
