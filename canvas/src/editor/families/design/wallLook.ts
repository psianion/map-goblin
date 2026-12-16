// The wall look the Wall tool's dock edits: the picked walls' and floors' when any are
// picked, else the picked room's, area's or level's, else under the Wall tool the next wall's,
// else the active layer's. Pure reads plus one-step writes, shared by the Width setting and
// the Look column's set and tint.

import { LayerWallLookCommand } from '@/store/commands';
import { undoManager } from '@/store/undoManager';
import { useStore } from '@/store/store';
import { selectWallById } from '@/store/selectors';
import { selectLayerForChild } from '@/store/selectors';
import type { CornerStyle, DungeonLayer, MapBuilderStore, RoomLook, ShapeChild, WallSegment } from '@/store/types';
import type { CoreStore, EditorState } from '@/editor/registry/types';
import { floorWallSet, ringOwner, standaloneWallLook, type WallLook } from '@dnd/core/src/shared/wallLook';
import { wallWidthPin } from '@dnd/core/src/shared/caveFloor';
import { layerDrawStyle } from '@dnd/core/src/engine/levelLook';
import { FLOOR_WALL_PREFIX, drawnWallEditId, floorRingIndex, spineWallId } from '@dnd/core/src/engine/wallNodeOverlay';
import { resolvedLookOf, selectedLookTarget, setLook } from '@/editor/models/roomLook';
import { wallSetThumb, wallWidthMin } from '@/editor/models/assetStrip';
import { activeDungeonLayer, setActiveStyle } from './layerStyle';
import { editKey, editWalls, editWallsAndChildren } from './cardWrites';
import { roomPinsOver, wallSetOf } from './floorModel';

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

/** Writes a wall key on the picked scope, else on the layer, which the walls without a look of their own follow. One undo step. */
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

/** What the dock's Corner style shows: the wall in node mode's, else the first picked wall's, else the active layer's. */
export function cornerStyleValue(state: EditorState): CornerStyle {
  const [wall] = lookWalls(state);
  if (wall) return wallCornerStyleOf(state, wall);
  return activeDungeonLayer(state)?.style.wallCornerStyle ?? 'sharp';
}

/**
 * Writes the corner style on the wall in node mode, else the picked walls, else on the active
 * layer, whose floor outlines and unpinned walls follow it. A wall's own style still wins for that wall.
 */
export function setCornerStyle(state: EditorState, style: CornerStyle): void {
  const walls = lookWalls(state);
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

/**
 * The drawn walls a wall set or tint picked in the dock or the asset browser goes to: the
 * wall in node mode (a `spine:` id names it as its line; a floor's edge is no drawn wall),
 * else the picked walls. Empty, with no floor either (`lookFloors`), the pick goes where it always has.
 */
export function lookWalls(state: EditorState): WallSegment[] {
  const id = state.tools.nodeEditWallId;
  if (id && !id.startsWith(FLOOR_WALL_PREFIX)) {
    const found = selectWallById(state as MapBuilderStore, spineWallId(id) ?? id);
    if (found) return [found.wall];
  }
  return pickedWalls(state);
}

/**
 * The floors a wall set, tint or width picked in the dock or the asset browser goes to, as
 * their own: the floor whose edge is in node mode (the one that ring of the outline is drawn
 * for), else the picked floors. Empty with a drawn wall in node mode.
 */
export function lookFloors(state: EditorState): ShapeChild[] {
  const id = state.tools.nodeEditWallId;
  const ring = id ? floorRingIndex(id) : null;
  if (ring !== null) {
    const layer = activeDungeonLayer(state);
    const outline = layer?.mergedFloor?.[ring];
    const walled = (layer?.children ?? []).filter((c): c is ShapeChild => c.childType === 'shape' && c.visible !== false && !c.ground);
    const owner = outline ? ringOwner(outline, walled) : null;
    return owner ? [owner] : [];
  }
  if (id) return [];
  const out: ShapeChild[] = [];
  for (const sid of state.selection.selectedIds) {
    const child = selectLayerForChild(state as MapBuilderStore, sid)?.children.find((c) => c.id === sid);
    if (child?.childType === 'shape') out.push(child);
  }
  return out;
}

/** A floor's wall look as its outline draws: its own pins, else its layer's. */
export function floorWallLook(state: EditorState, floor: ShapeChild): Pick<WallLook, 'setId' | 'tint' | 'width'> | null {
  const layer = selectLayerForChild(state as MapBuilderStore, floor.id);
  if (layer?.type !== 'dungeon') return null;
  const style = layerDrawStyle(layer as DungeonLayer);
  const tint = floor.styleOverrides?.wallTextureTint;
  return { setId: floorWallSet(floor, style), tint: typeof tint === 'string' ? tint : style.wallTextureTint, width: wallWidthPin(floor) ?? style.wallWidth };
}

/** The look the dock shows for the picked walls and floors: the first wall's, else the first floor's; null with neither. */
export function lookPickLook(state: EditorState): Pick<WallLook, 'setId' | 'tint' | 'width'> | null {
  const [wall] = lookWalls(state);
  if (wall) return drawnWallLook(state, wall);
  const [floor] = lookFloors(state);
  return floor ? floorWallLook(state, floor) : null;
}

/** A floor's own pins with `patch` on them: what the floor card writes for its walls. */
const floorPins = (c: ShapeChild, patch: Record<string, unknown>) => ({ styleOverrides: { ...(c.styleOverrides ?? {}), ...patch } });

/**
 * Pins `setId` on these walls and floors alone, one undo step: each wall as the wall card's Set
 * does, keeping its width, raised only where the set's smallest is wider; each floor as the
 * floor card's Walls does. The layer and every other wall stay.
 */
export function setWallsSet(walls: readonly WallSegment[], setId: string, floors: readonly ShapeChild[] = []): void {
  const thumb = wallSetThumb(setId);
  if (thumb) useStore.getState().trackRecentUse(thumb);
  const state = useStore.getState();
  const floorIds = floors.map((f) => f.id);
  editWallsAndChildren(
    'Wall set',
    walls.map((w) => w.id),
    (w) => {
      const width = drawnWallLook(state, w)?.width ?? 0;
      const raised = cardWallWidth(width, setId);
      return raised > width ? { textureSetId: setId, width: raised } : { textureSetId: setId };
    },
    floorIds,
    (c) => {
      if (c.childType !== 'shape') return null;
      if (!c.ground && c.edgeBand === undefined && c.styleOverrides?.wallTextureSetId === setId) return null;
      // As the card: an edge band of the floor's own would stand over the set, so it goes.
      return { ground: undefined, ...floorPins(c, { wallTextureSetId: setId }), ...(c.edgeBand !== undefined ? { edgeBand: undefined } : {}) };
    },
    undefined,
    roomPinsOver(floorIds, 'wallTextureSetId'),
  );
  // A stone set and a line-edited one (cave kit, continuous) are edited differently: point
  // node mode at the wall's new kind, so its handles are right without a second double-click.
  const editing = useStore.getState().tools.nodeEditWallId;
  const wallId = editing ? (spineWallId(editing) ?? editing) : null;
  const found = wallId && walls.some((w) => w.id === wallId) ? selectWallById(useStore.getState(), wallId) : undefined;
  if (found) {
    const next = drawnWallEditId(found.layer, found.wall.id);
    if (next !== editing) useStore.getState().setNodeEditWall(next);
  }
}

/**
 * The Tint tile on these walls and floors: each one's own tint, patched live while the picker
 * moves and landed as one undo step when it closes.
 */
export function wallTintGesture(ids: readonly string[], floorIds: readonly string[] = []): { preview: (colour: string) => void; commit: () => void } {
  let start: Map<string, string | undefined> | null = null;
  let floorStart: Map<string, Record<string, unknown> | undefined> | null = null;
  let last: string | null = null;
  const write = (id: string, textureTint: string | undefined) => {
    const found = selectWallById(useStore.getState(), id);
    if (found) useStore.getState().updateWall(found.layer.id, id, { textureTint });
  };
  const floorOf = (id: string) => selectLayerForChild(useStore.getState(), id)?.children.find((c) => c.id === id);
  const writeFloor = (id: string, styleOverrides: Record<string, unknown> | undefined) => {
    const layer = selectLayerForChild(useStore.getState(), id);
    if (layer) useStore.getState().updateChild(layer.id, id, { styleOverrides });
  };
  return {
    preview(colour) {
      start ??= new Map(ids.map((id) => [id, selectWallById(useStore.getState(), id)?.wall.textureTint]));
      floorStart ??= new Map(floorIds.map((id) => [id, floorOf(id)?.styleOverrides]));
      last = colour;
      for (const id of start.keys()) write(id, colour);
      for (const [id, own] of floorStart) writeFloor(id, { ...(own ?? {}), wallTextureTint: colour });
    },
    commit() {
      if (!start || !floorStart || last === null) return;
      const from = start;
      const fromFloors = floorStart;
      const to = last;
      start = null;
      floorStart = null;
      last = null;
      // Back to where the drag began, so the step's before is each one's own tint.
      for (const [id, tint] of from) write(id, tint);
      for (const [id, own] of fromFloors) writeFloor(id, own);
      editWallsAndChildren('Wall tint', [...from.keys()], () => ({ textureTint: to }), [...fromFloors.keys()], (c) =>
        c.childType === 'shape' ? floorPins(c, { wallTextureTint: to }) : null,
      );
    },
  };
}

/**
 * The Wall tool with nothing picked: the dock's Look and Width are then the next wall drawn's
 * (`tools.settings`), and nothing on the map changes.
 */
export function drawingNextWall(state: EditorState): boolean {
  return (
    state.tools.activeTool === 'wall' &&
    !selectedLookTarget(state as MapBuilderStore) &&
    lookWalls(state).length === 0 &&
    lookFloors(state).length === 0
  );
}

/** The set and tint the next wall is drawn with: the ones picked under the Wall tool, else the active layer's. */
export function nextWallLook(state: EditorState): { setId: string | undefined; tint: string | undefined } {
  const style = activeDungeonLayer(state)?.style;
  const { wallSet, wallTint } = state.tools.settings;
  return { setId: wallSet ?? style?.wallTextureSetId, tint: wallTint ?? style?.wallTextureTint };
}

/** Under the Wall tool with nothing picked: `setId` is the set the next wall is drawn with. */
export function setNextWallSet(setId: string): void {
  const thumb = wallSetThumb(setId);
  if (thumb) useStore.getState().trackRecentUse(thumb);
  useStore.getState().updateToolSettings({ wallSet: setId });
}

/** The Tint tile under the Wall tool with nothing picked: the next wall's tint, a tool setting, so nothing to undo. */
export function nextWallTintGesture(): { preview: (colour: string) => void; commit: () => void } {
  return { preview: (colour) => useStore.getState().updateToolSettings({ wallTint: colour }), commit: () => {} };
}

/**
 * What the dock's Width shows: the wall in node mode's, else the first picked wall's, else the
 * floor in node mode's or the first picked floor's, else the picked room's, area's or level's,
 * else under the Wall tool the next wall's, else the active layer's.
 */
export function wallWidthValue(state: EditorState): number {
  const look = lookPickLook(state);
  if (look) return look.width ?? 0.5;
  if (drawingNextWall(state)) return state.tools.settings.wallWidth ?? activeDungeonLayer(state)?.style.wallWidth ?? 0.5;
  return wallLookValue(state, 'wallWidth') ?? 0.5;
}

/**
 * Writes Width on the wall in node mode, else the picked walls and floors (one undo step),
 * else on the picked room, area or level, else under the Wall tool as the next wall's width
 * (nothing on the map changes), else on the active layer, which the walls without a width of
 * their own follow.
 */
export function setWallWidth(store: CoreStore, width: number): void {
  const state = store.getState();
  const walls = lookWalls(state);
  const floors = lookFloors(state);
  if (walls.length > 0 || floors.length > 0) {
    const wallIds = walls.map((w) => w.id);
    const floorIds = floors.map((f) => f.id);
    editWallsAndChildren(
      'Wall width',
      wallIds,
      (w) => ({ width: cardWallWidth(width, drawnWallLook(state, w)?.setId) }),
      floorIds,
      (c) => (c.childType === 'shape' ? floorPins(c, { wallWidth: cardWallWidth(width, wallSetOf(c)) }) : null),
      editKey('wall.width', [...wallIds, ...floorIds]),
      // As the floor card: a room's own wall width on the floor's edges goes with it.
      roomPinsOver(floorIds, 'wallWidth'),
    );
    return;
  }
  if (drawingNextWall(state)) {
    state.updateToolSettings({ wallWidth: width });
    return;
  }
  setWallLook(state, { wallWidth: width }, 'Wall width');
}

/** The set value that means "the layer's": the wall pins nothing of its own. */
export const LAYER_SET = 'layer';

/** The set value that means a plain line, no set at all (stored as ''). */
export const NO_SET = 'none';
