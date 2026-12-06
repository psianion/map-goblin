// Where a door hangs and which door kits the installed packs ship: what the door card reads.

import { useStore } from '@/store/store';
import { selectChildById, selectLayerForChild } from '@/store/selectors';
import type { Command, DoorChild, DoorStyle, DungeonLayer, MapBuilderStore } from '@/store/types';
import { doorStyleLabel, nextAuthoredName } from '@dnd/core/src/engine/tools/DoorTool';
import { doorOpeningLimit, doorOpeningLimitOn, resolveDoors, resolveWalls } from '@dnd/core/src/shared/wallResolve';
import { doorwayRoom, findDoorway, isOwnPiece } from '@dnd/core/src/shared/doorwaySeal';
import { isOpening } from '@dnd/core/src/shared/doorSpan';
import { doorwayEditCommand } from '@dnd/core/src/store/doorwayCommands';
import { doorWallLook } from '@dnd/core/src/engine/doorRenderer';
import { doorKitIds, doorKitKey, doorKitById, doorKitOf, isKitStyle, type DoorKit, type DoorKitId } from '@dnd/core/src/assets/doorKits';
import { getCatalogEntry } from '@dnd/core/src/assets/packCatalog';
import { edgeStyles, ringStyles } from '@dnd/core/src/shared/wallLook';
import { layerDrawStyle, layerLevelLook } from '@dnd/core/src/engine/levelLook';
import { doorMaterialOptions, doorStyleChange } from '@/editor/models/selectionModel';
import type { Swatch } from '@/editor/SwatchPicker';
import { editChildren } from './cardWrites';

export const state = () => useStore.getState() as MapBuilderStore;

/**
 * What a Style control offers: the door styles, "Opening", which is stored as an archway
 * flagged bare (`DoorChild.bare`): a gap in the wall or the cave's rock with nothing drawn in it;
 * and, in the Door tool only, "Stairs", a flight laid on a plateau's or pit's edge (`PlateauChild.stairs`).
 */
export type DoorStyleChoice = DoorStyle | 'opening' | 'stairs';

export const doorStyleChoice = (style: DoorStyle, bare: boolean | undefined, stairs = false): DoorStyleChoice =>
  stairs ? 'stairs' : isOpening({ style, bare }) ? 'opening' : style;

/** The style a choice is stored as; Stairs is no door's. */
export const choiceStyle = (choice: DoorStyleChoice): DoorStyle => (choice === 'opening' || choice === 'stairs' ? 'archway' : choice);

export const doorStyleChoiceLabel = (choice: DoorStyleChoice): string =>
  choice === 'opening' ? 'Opening' : choice === 'stairs' ? 'Stairs' : doorStyleLabel(choice);

/**
 * The one style change the card and the canvas menu both make: door `doorId` on `layer` to
 * `choice` as one undo step, null when it is that style already. Style, `bare` (an Opening's,
 * cleared by any other choice) and width go together: the width follows the style
 * (`doorStyleChange`) and the walls around a doorway follow the width, but a door on its own
 * piece in no doorway keeps its width and its piece its length. A name that is still the old style's
 * automatic one ("Double 1") becomes the new style's next; a typed name is left alone.
 */
export function doorStyleCommand(layer: DungeonLayer, doorId: string, choice: DoorStyleChoice): Command | null {
  const door = layer.children.find((c): c is DoorChild => c.id === doorId && c.childType === 'door');
  const was = door && doorStyleChoice(door.style, door.bare);
  if (!door || !was || was === choice) return null;
  const next = choiceStyle(choice);
  const bare = choice === 'opening' ? true : undefined;
  const named = new RegExp(`^${doorStyleChoiceLabel(was)} \\d+$`).test(door.name);
  // In a doorway the width follows the style and the walls follow the width (`sealDoorway`).
  const own = !findDoorway(layer, doorId) && isOwnPiece(layer, doorId) !== null;
  const room = doorwayRoom(layer, doorId) ?? doorOpeningLimitOn(layer, doorId);
  const width = own ? undefined : (doorStyleChange(door, next, room, bare).after as Partial<DoorChild>).width;
  return doorwayEditCommand(
    'Door style',
    layer,
    doorId,
    { style: door.style, bare: door.bare, ...(named ? { name: door.name } : {}) },
    { style: next, bare, ...(named ? { name: nextAuthoredName(layer.children, doorStyleChoiceLabel(choice)) } : {}) },
    width === undefined ? {} : { width },
  );
}

export interface DoorHost {
  layer: DungeonLayer;
  door: DoorChild;
  /** The widest its opening may get; Infinity for a door on no wall. */
  room: number;
  /** The set its wall resolves to, which picks the kit Auto builds it from. */
  wallSetId: string | undefined;
}

/** Where a door hangs, resolved the way the renderer builds it. */
export function doorHost(s: MapBuilderStore, doorId: string): DoorHost | null {
  const layer = selectLayerForChild(s, doorId);
  const door = layer?.children.find((c): c is DoorChild => c.id === doorId && c.childType === 'door');
  if (!layer || !door) return null;
  const walls = resolveWalls(layer);
  const resolved = resolveDoors(layer, walls).find((r) => r.door.id === doorId);
  if (!resolved?.wall) return { layer, door, room: Infinity, wallSetId: undefined };
  const look = layerLevelLook(layer);
  return {
    layer,
    door,
    room: doorwayRoom(layer, doorId) ?? doorOpeningLimit(resolved, walls),
    wallSetId: doorWallLook(resolved, layerDrawStyle(layer), ringStyles(layer, look), edgeStyles(layer, look)).setId,
  };
}

/** The entry a kit's swatch pictures: a pack kit's whole leaf, else a slice of its leaf from the first installed pack that ships it. */
function kitArt(kit: DoorKit, packs: readonly { packId: string }[]): string | undefined {
  if (kit.whole) return getCatalogEntry(kit.whole.leaf) ? kit.whole.leaf : undefined;
  const key = doorKitKey(kit, 'tile-a');
  const pack = packs.find((p) => getCatalogEntry(`${p.packId}:${key}`) !== undefined);
  return pack ? `${pack.packId}:${key}` : undefined;
}

/** The door kits an installed pack ships the leaf art for. */
export function installedDoorKits(s: Pick<MapBuilderStore, 'packs'> = state()): DoorKitId[] {
  const packs = s.packs.installedPacks;
  return doorKitIds().filter((id) => {
    const kit = doorKitById(id);
    return kit !== null && kitArt(kit, packs) !== undefined;
  });
}

/** The kit the door is built from, when an installed pack ships it; null otherwise. */
export function liveKit(o: DoorChild): DoorKitId | null {
  const host = doorHost(state(), o.id);
  const kit = doorKitOf(o, host?.wallSetId);
  return kit && installedDoorKits().includes(kit.id) ? kit.id : null;
}

/** Radians to the 0 to 180 degrees a door reads as (a door is the same turned a half turn). */
export const doorDeg = (rad: number) => ((Math.round((rad * 180) / Math.PI) % 180) + 180) % 180;

/**
 * Kit names as their tiles show them: the words every one of them starts with dropped, so the
 * tiles tell the kits apart. A name that is nothing but those words, and a lone name, keep all of it.
 */
export function kitTileLabels(labels: readonly string[]): string[] {
  if (labels.length < 2) return [...labels];
  const words = labels.map((l) => l.split(/\s+/));
  let shared = 0;
  while (words.every((w) => w.length > shared + 1 && w[shared] === words[0][shared])) shared++;
  return words.map((w, i) => (shared > 0 ? w.slice(shared).join(' ') : labels[i]));
}

/**
 * The kit swatches: Auto (the wall's kit, a plain tile), then each kit an installed pack
 * ships, pictured by a slice of its leaf (a pack's kit by its whole leaf). The slices are grey
 * masters, so the kit's tint is laid over the picture: without it stone and wood look the same.
 * Each kit's tile is named as `kitTileLabels` shortens it, its full name in the tip.
 */
export function doorKitSwatches(s: Pick<MapBuilderStore, 'packs'>, wallSetId: string | undefined): Swatch[] {
  const kits = installedDoorKits(s);
  const options = doorMaterialOptions(wallSetId).filter((o) => o.value === 'auto' || kits.includes(o.value as DoorKitId));
  const short = kitTileLabels(options.filter((o) => o.value !== 'auto').map((o) => o.label));
  let k = 0;
  return options.map((o) => {
    const kit = doorKitById(o.value);
    if (!kit) return { value: o.value, label: o.label };
    return { value: o.value, label: short[k++], title: o.label, art: kitArt(kit, s.packs.installedPacks), tint: kit.tint };
  });
}

/** The picked doors a kit can build (single and double), as the Kit column writes them. */
export function pickedKitDoors(s: MapBuilderStore): DoorChild[] {
  return s.selection.selectedIds.flatMap((id) => {
    const c = selectChildById(s, id);
    return c?.childType === 'door' && isKitStyle(c.style) ? [c] : [];
  });
}

/**
 * A kit picked in the dock: with doors picked it is their kit, one undo step, as the card's
 * Material writes it; with none it is the kit the next doors are built from. Auto clears either.
 */
export function pickDoorKit(value: string): void {
  const s = useStore.getState() as MapBuilderStore;
  const kit = doorKitById(value)?.id;
  const doors = pickedKitDoors(s);
  if (doors.length === 0) {
    s.updateToolSettings({ doorKit: kit });
    return;
  }
  editChildren('Door material', doors.map((d) => d.id), (c) => (c.childType === 'door' ? { kit } : null));
}
