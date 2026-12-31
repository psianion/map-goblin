import { useStore } from '@/store/store';
import { CompositeCommand, LayerStyleChangeCommand, LayerWallLookCommand, UpdateChildCommand } from '@/store/commands';
import { undoManager } from '@/store/undoManager';
import { selectActiveLayer } from '@/store/selectors';
import type { Command, DungeonLayer, DungeonStyle, Layer, MapBuilderStore, ShapeChild, ToolType } from '@/store/types';
import {
  type CatalogEntry,
  getBandSet,
  getBandSetIds,
  familyOfKey,
  getCatalogEntry,
  getEntriesByType,
  getWallPieces,
  getWallSetDefaults,
  getWallSetIds,
  hasLiveTexture,
  isBandSet,
  WALL_SET_DEFAULTS,
} from '@dnd/core/src/assets/packCatalog';
import { isFaceTile, isWaterMaterial } from '@dnd/core/src/assets/materialKit';
import { newWaterLook, startingWaterFor } from '@dnd/core/src/engine/tools/newFloor';
import { blockedLayerReason } from '@dnd/core/src/engine/tools/layerGuard';
import { pickAsset } from '@dnd/core/src/store/pickAsset';
import { notify } from '@dnd/ui/toast';
import { DEFAULT_TERRAIN_PALETTE } from '@/store/slices/mapSettings';
import { selectedLookTarget, setLook, targetName } from './roomLook';
import { drawingNextWall, lookFloors, lookWalls, setNextWallSet, setWallsSet } from '@/editor/families/design/wallLook';
import { parseStyleName, type StyleName } from './styleGroups';

/**
 * The dock's asset strips: what each one offers, in what order, and what a pick does.
 * One recents list (assets.recentlyUsed) feeds every strip; each keeps the kinds it
 * draws with, then fills up from the catalogue.
 */

/** Tools that lay down floor, so a floor texture picked while one is in hand goes on the floors. */
const FLOOR_TOOLS: ToolType[] = ['rectangle', 'polygon', 'regularPolygon', 'roomRect', 'roomPolygon'];

/** Tiles in a strip before "More" takes over. */
export const STRIP_CAP = 7;

/** Recents first, then suggestions, each id once and blanks skipped, at most `cap`. */
export function orderStripCandidates(
  recent: readonly (string | null | undefined)[],
  suggested: readonly (string | null | undefined)[],
  cap = STRIP_CAP,
): string[] {
  const out: string[] = [];
  for (const id of [...recent, ...suggested]) {
    if (out.length >= cap) break;
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** The layer as the store holds it now, not as the strip last rendered it. */
function liveLayer(layer: DungeonLayer): DungeonLayer {
  const live = useStore.getState().layers.find((l) => l.id === layer.id);
  return live && live.type === 'dungeon' ? (live as DungeonLayer) : layer;
}

/** The pack whose textures lead the suggestions, when it has any of the kind asked for. */
export const PREFERRED_PACK = 'gg-forge';

/** Catalogue ids with the preferred pack's first, each pack keeping its own order. */
function preferredFirst(entries: readonly CatalogEntry[]): string[] {
  const preferred = entries.filter((e) => e.packId === PREFERRED_PACK);
  const rest = entries.filter((e) => e.packId !== PREFERRED_PACK);
  return [...preferred, ...rest].map((e) => e.id);
}

const ofType =
  (...types: string[]) =>
  (id: string | null | undefined): id is string => {
    const type = id ? getCatalogEntry(id)?.type : undefined;
    return type !== undefined && types.includes(type);
  };

/* ── Floors ─────────────────────────────────────────────── */

/** The shapes selected on `layer`. */
export function selectedShapes(layer: DungeonLayer, selectedIds: readonly string[]): ShapeChild[] {
  return layer.children.filter((c): c is ShapeChild => c.childType === 'shape' && selectedIds.includes(c.id));
}

function layerShapes(layer: DungeonLayer): ShapeChild[] {
  return layer.children.filter((c): c is ShapeChild => c.childType === 'shape');
}

const isDungeon = (l: Layer): l is DungeonLayer => l.type === 'dungeon';

/**
 * Which floors a floor pick (texture or colour) changes: the selected ones; else every
 * floor on the active layer; else, when the active layer has none (a fresh, empty layer
 * over the drawn map), every floor on every visible, unlocked layer.
 */
export type FloorScope = 'selected' | 'layer' | 'map';

export interface FloorTargets {
  scope: FloorScope;
  parts: { layer: DungeonLayer; shapes: ShapeChild[] }[];
  /** The active map layer: the one whose next floors take the pick. */
  active: DungeonLayer | undefined;
}

export function floorTargetsOf(
  layers: readonly Layer[],
  activeLayerId: string | null | undefined,
  selectedIds: readonly string[],
): FloorTargets {
  const dungeons = layers.filter(isDungeon);
  const active = dungeons.find((l) => l.id === activeLayerId);
  const picked = dungeons
    .map((layer) => ({ layer, shapes: selectedShapes(layer, selectedIds) }))
    .filter((p) => p.shapes.length > 0);
  if (picked.length > 0) return { scope: 'selected', parts: picked, active };
  if (active && layerShapes(active).length > 0) {
    return { scope: 'layer', parts: [{ layer: active, shapes: layerShapes(active) }], active };
  }
  const map = dungeons
    .filter((layer) => !blockedLayerReason(layer))
    .map((layer) => ({ layer, shapes: layerShapes(layer) }))
    .filter((p) => p.shapes.length > 0);
  if (map.length > 0) return { scope: 'map', parts: map, active };
  return { scope: 'layer', parts: [], active };
}

/** The floor targets as the store holds them now. */
export function floorTargets(store: MapBuilderStore = useStore.getState()): FloorTargets {
  return floorTargetsOf(store.layers, store.ui.activeLayerId, store.selection.selectedIds);
}

/** What the target floors are called, for tips, hints and toasts. */
export function floorScopeLabel(t: FloorTargets): string {
  if (t.scope === 'selected') return 'the selected floors';
  if (t.parts.length === 0) return 'new floors on this layer';
  return t.scope === 'map' ? 'every floor on the map' : 'every floor on this layer';
}

/**
 * The texture the strip marks: the one the target floors share, or the active layer's
 * default while there are no floors to change.
 */
export function pickedFloorTexture(t: FloorTargets): string | undefined {
  const shapes = t.parts.flatMap((p) => p.shapes);
  if (shapes.length === 0) return t.active?.style.defaultTextureId;
  const first = shapes[0].textureId;
  return shapes.every((s) => s.textureId === first) ? first : undefined;
}

/**
 * Recent floor textures, then the one in use, the layer's default, and the catalogue
 * (the preferred pack's floors before the rest; never a slope's face tile).
 */
export function floorCandidates(recent: readonly string[], picked: string | undefined, layerDefault: string | undefined): string[] {
  const isFloor = ofType('floor');
  // No old water tile: water is clear water, the strip's own tile.
  const offered = (id: string | undefined): id is string => isFloor(id) && !isWaterMaterial(id);
  const catalogue = preferredFirst(getEntriesByType('floor').filter((e) => !isFaceTile(e) && !e.tags.includes('water')));
  return orderStripCandidates(recent.filter(offered), [picked, layerDefault, ...catalogue].filter(offered));
}

/** The warning for a target that may not be written, if any. */
function blockedTarget(t: FloorTargets): string | null {
  for (const p of t.parts) {
    const reason = blockedLayerReason(p.layer);
    if (reason) return reason;
  }
  return null;
}

/**
 * Retexture the target floors (see floorTargetsOf). Each keeps its tint, scale and the
 * rest. The texture also becomes the one the active layer's next floors take. One undo
 * step for all of it.
 */
export function pickFloorTexture(textureId: string): void {
  const store = useStore.getState();
  // A selected room, area or level takes the texture as its own pin, not its floors'.
  const target = selectedLookTarget(store);
  if (target) {
    setLook(target, { floorTextureId: textureId });
    notify.subtle(`${targetName(store, target)}: ${getCatalogEntry(textureId)?.label ?? 'texture'}`, { icon: 'palette' });
    store.trackRecentUse(textureId);
    return;
  }
  const t = floorTargets(store);
  // A texture picked ends Clear water in hand: the next floor is a floor of it again.
  if (store.tools.settings.floorClearWater) {
    useStore.setState((s) => {
      s.tools.settings.floorClearWater = undefined;
    });
  }
  const cmds: Command[] = t.parts.flatMap(({ layer, shapes }) =>
    shapes
      // Clear water picked turns back into a floor of the texture; on the whole layer it is left as it is.
      .filter((s) => (s.clearWater ? t.scope === 'selected' : s.textureId !== textureId))
      .map((s) =>
        s.clearWater
          ? new UpdateChildCommand('Set Texture', layer.id, s.id, { textureId: s.textureId, clearWater: s.clearWater }, { textureId, clearWater: undefined })
          : new UpdateChildCommand('Set Texture', layer.id, s.id, { textureId: s.textureId }, { textureId }),
      ),
  );
  if (cmds.length > 0) {
    const reason = blockedTarget(t);
    if (reason) {
      notify.warning(reason);
      return;
    }
  }
  const active = t.active;
  if (active && active.style.defaultTextureId !== textureId) {
    cmds.push(
      new LayerStyleChangeCommand('Set Texture', active.id, 'defaultTextureId', active.style.defaultTextureId, textureId),
    );
  }
  if (cmds.length > 0) {
    undoManager.execute(cmds.length === 1 ? cmds[0] : new CompositeCommand('Set Texture', cmds));
    const label = floorScopeLabel(t);
    notify.subtle(`${label[0].toUpperCase()}${label.slice(1)}: ${getCatalogEntry(textureId)?.label ?? 'texture'}`, {
      icon: 'palette',
    });
  }
  store.trackRecentUse(textureId);
}

/* ── Clear water: the Floor strip's one fill that is no texture ─ */

/** Whether the strip's Clear water tile is the one picked: the picked floors are all clear water, else it is in hand for the next floor. */
export function clearWaterPicked(t: FloorTargets, inHand: boolean | undefined): boolean {
  if (t.scope === 'selected') {
    const shapes = t.parts.flatMap((p) => p.shapes);
    return shapes.length > 0 && shapes.every((s) => !!s.clearWater);
  }
  return inHand === true;
}

/**
 * Clear water picked in the Floor strip: the next floor drawn is a clear water ground piece
 * (Walls read None, as it has none), and picked floors turn into clear water, one undo step,
 * each taking the look new water does (`newWaterLook`: the preset and shore in hand, else as the
 * ground under it gives).
 * Only the picked ones: with nothing picked no floor already placed changes.
 */
export function pickClearWater(): void {
  const store = useStore.getState();
  useStore.setState((s) => {
    s.tools.settings.floorClearWater = true;
    s.tools.settings.floorWalls = undefined;
  });
  const t = floorTargets(store);
  if (t.scope !== 'selected') return;
  const cmds: Command[] = t.parts.flatMap(({ layer, shapes }) =>
    shapes
      .filter((s) => !s.clearWater)
      .map((s) => {
        const look = newWaterLook(store.tools.settings.material, () => startingWaterFor(layer, s));
        return new UpdateChildCommand(
          'Clear water',
          layer.id,
          s.id,
          { clearWater: s.clearWater, ground: s.ground, textureId: s.textureId, shore: s.shore, shoreWidth: s.shoreWidth, shallowLine: s.shallowLine },
          { clearWater: look.clearWater, ground: true, textureId: undefined, shore: look.shore, shoreWidth: look.shoreWidth, shallowLine: look.shallowLine },
        );
      }),
  );
  if (cmds.length === 0) return;
  const reason = blockedTarget(t);
  if (reason) {
    notify.warning(reason);
    return;
  }
  undoManager.execute(cmds.length === 1 ? cmds[0] : new CompositeCommand('Clear water', cmds));
}

/* ── Floor colour: what a floor looks like, textured or not ─ */

type IsLive = (textureId: string | undefined) => boolean;

/**
 * The colour a floor shows: a textured floor its tint (multiplied over the art), a plain
 * one its fill colour (its own, else the layer's).
 */
export function floorSeenColour(shape: ShapeChild, style: DungeonStyle, isLive: IsLive = hasLiveTexture): string {
  if (isLive(shape.textureId)) return shape.textureTint || '#ffffff';
  const own = (shape.styleOverrides as { floorColor?: string } | undefined)?.floorColor;
  return own ?? style.floorColor;
}

/** The colour the dock's Floor control shows for its target, and whether the floors disagree. */
export function floorColourValue(t: FloorTargets, isLive: IsLive = hasLiveTexture): { colour: string; mixed: boolean } {
  const all = t.parts.flatMap(({ layer, shapes }) => shapes.map((s) => floorSeenColour(s, layer.style, isLive).toLowerCase()));
  if (all.length === 0) {
    const style = t.active?.style;
    return { colour: style?.defaultTextureTint ?? style?.floorColor ?? '#ffffff', mixed: false };
  }
  return { colour: all[0], mixed: all.some((c) => c !== all[0]) };
}

export type FloorLookPatch = Pick<ShapeChild, 'textureTint' | 'styleOverrides'>;
type FloorDefaults = Pick<DungeonStyle, 'floorColor' | 'defaultTextureTint'>;

/** `overrides` with its floor colour set to `colour`, or taken off when `colour` is undefined. */
function withFloorColour(
  overrides: Record<string, unknown> | undefined,
  colour: string | undefined,
): Record<string, unknown> | undefined {
  const next: Record<string, unknown> = { ...(overrides ?? {}) };
  if (colour === undefined) delete next.floorColor;
  else next.floorColor = colour;
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * What a Floor colour pick writes on one layer's target floors. A textured floor takes it
 * as its tint, a plain one as its colour. `viaLayer` (every floor of the active layer):
 * the colour goes on the layer, which its plain floors then follow, and the floors' own
 * colours come off. Otherwise (a selection, or floors on other layers) a plain floor gets
 * its own colour, as does a textured one that already had one under its texture.
 */
export function floorColourPatches(
  shapes: readonly ShapeChild[],
  viaLayer: boolean,
  colour: string,
  isLive: IsLive = hasLiveTexture,
): Map<string, FloorLookPatch> {
  const out = new Map<string, FloorLookPatch>();
  for (const s of shapes) {
    const own = (s.styleOverrides as { floorColor?: string } | undefined)?.floorColor;
    const textured = isLive(s.textureId);
    const pin = !viaLayer && (own !== undefined || !textured) ? colour : undefined;
    out.set(s.id, {
      textureTint: textured ? colour : s.textureTint,
      styleOverrides: withFloorColour(s.styleOverrides, pin),
    });
  }
  return out;
}

/**
 * The active layer's defaults a Floor colour pick sets: the tint its next textured floors
 * start with, and (unless only some floors are selected, when the layer colour would
 * repaint the rest) the colour its plain floors take.
 */
export function floorColourDefaults(scope: FloorScope, colour: string): Partial<FloorDefaults> {
  return scope === 'selected' ? { defaultTextureTint: colour } : { defaultTextureTint: colour, floorColor: colour };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

interface FloorColourSnap {
  scope: FloorScope;
  /** Each target floor's look before the gesture, by layer then shape. */
  layers: Map<string, Map<string, FloorLookPatch>>;
  activeId: string | undefined;
  style: FloorDefaults;
}

/**
 * A Floor colour gesture: every tick of a drag in the picker repaints the target floors
 * off the undo stack, and the end lands as one undo step. The target is read at the first
 * tick, so a drag keeps it throughout and undo hands each floor back its own look.
 */
export function floorColourGesture() {
  let snap: FloorColourSnap | null = null;

  const begin = (): FloorColourSnap | null => {
    const t = floorTargets();
    const reason = blockedTarget(t);
    if (reason) {
      notify.warning(reason);
      return null;
    }
    if (t.parts.length === 0 && !t.active) return null;
    return {
      scope: t.scope,
      layers: new Map(
        t.parts.map(({ layer, shapes }) => [
          layer.id,
          new Map(
            shapes.map((s): [string, FloorLookPatch] => [
              s.id,
              structuredClone({ textureTint: s.textureTint, styleOverrides: s.styleOverrides }),
            ]),
          ),
        ]),
      ),
      activeId: t.active?.id,
      style: { floorColor: t.active?.style.floorColor ?? '', defaultTextureTint: t.active?.style.defaultTextureTint },
    };
  };

  return {
    /** Repaint the target floors in `colour`, off the undo stack. */
    preview(colour: string): void {
      snap ??= begin();
      const s = snap;
      if (!s) return;
      useStore.setState((st) => {
        for (const l of st.layers) {
          if (!isDungeon(l)) continue;
          const before = s.layers.get(l.id);
          if (before) {
            const shapes = l.children.filter((c): c is ShapeChild => c.childType === 'shape' && before.has(c.id));
            const viaLayer = s.scope === 'layer' && l.id === s.activeId;
            const next = floorColourPatches(
              shapes.map((c) => ({ ...c, ...before.get(c.id) })),
              viaLayer,
              colour,
            );
            for (const c of shapes) Object.assign(c, structuredClone(next.get(c.id)));
          }
          if (l.id === s.activeId) Object.assign(l.style, floorColourDefaults(s.scope, colour));
        }
      });
    },

    /** Land the gesture as one undo step; nothing when it changed nothing. */
    commit(): void {
      const s = snap;
      snap = null;
      if (!s) return;
      const label = 'Floor colour';
      const cmds: Command[] = [];
      const layers = useStore.getState().layers.filter(isDungeon);
      for (const [layerId, shapes] of s.layers) {
        const layer = layers.find((l) => l.id === layerId);
        if (!layer) continue;
        for (const [id, before] of shapes) {
          const c = layer.children.find((x) => x.id === id) as ShapeChild | undefined;
          if (!c) continue;
          const after: FloorLookPatch = { textureTint: c.textureTint, styleOverrides: c.styleOverrides };
          if (!sameJson(before, after)) cmds.push(new UpdateChildCommand(label, layerId, id, { ...before }, { ...after }));
        }
      }
      const active = layers.find((l) => l.id === s.activeId);
      if (active) {
        for (const key of ['floorColor', 'defaultTextureTint'] as const) {
          if (active.style[key] !== s.style[key]) {
            cmds.push(new LayerStyleChangeCommand(label, active.id, key, s.style[key], active.style[key]));
          }
        }
      }
      if (cmds.length > 0) undoManager.execute(new CompositeCommand(label, cmds));
    },
  };
}

/* ── Walls ──────────────────────────────────────────────── */

/**
 * The piece that stands for a wall set: its first straight run, or for a cave kit (a band
 * set, rock the walk lays along the floor edge) its short straight piece.
 */
export function wallSetThumb(setId: string): string | undefined {
  if (isBandSet(setId)) {
    // A kit measured from a pack has no `wall_short`: its first plain straight stands for it (a
    // stretch of rock that fills a picture), else its first piece, as the Ground strip's does.
    const pieces = getBandSet(setId);
    const straight = (e: (typeof pieces)[number]) => {
      const b = e.band;
      return !!b && b.turnDeg === 0 && !b.end && !b.connector && !b.step && !b.entrance && !b.transition;
    };
    return (pieces.find((e) => e.material === 'wall_short') ?? pieces.find(straight) ?? pieces[0])?.id;
  }
  return getWallPieces(setId, 'straight')[0]?.id;
}

/**
 * A set's name as the layer panel, a tile's tip and the menus show it: GG_Fieldstone reads
 * Fieldstone, a pack set named by material, colour and style the way its tile does (Wood B, Light).
 */
export function wallSetLabel(setId: string): string {
  return packWallSetName(setId) ?? setId.replace(/^GG_/, '').replace(/_/g, ' ');
}

/** A pack wall set's friendly name (see `wallSetTileLabel`), or null for a set named any other way. */
export function packWallSetName(setId: string): string | null {
  const parts = packWallSetParts(setId);
  return parts ? `${parts.material} ${parts.style}, ${parts.colour}` : null;
}

/** `PlasterWood` as words: Plaster and wood. */
function camelWords(s: string): string {
  const words = s.split(/(?<=[a-z])(?=[A-Z])/).map((w) => w.toLowerCase());
  const text = words.join(' and ');
  return text[0].toUpperCase() + text.slice(1);
}

/**
 * A pack wall set named `<pack>_Wall_<Material>_<Colour>_<Style>` (FA_Wall_Wood_Light_B), as
 * plain words: its material, style and colour. Null for a set named any other way.
 */
function packWallSetParts(setId: string): { material: string; style: string; colour: string } | null {
  const m = /^[A-Z]+_Wall_([A-Za-z]+)_([A-Za-z]+)_([A-Z]\d?)$/.exec(setId);
  return m ? { material: camelWords(m[1]), colour: camelWords(m[2]), style: m[3] } : null;
}

/**
 * A set's name as a picture tile carries it. A pack set named by material, colour and style reads
 * style first, then colour: FA_Wall_Wood_Light_B reads Wood B, Light, FA_Wall_PlasterWood_Dark_A1
 * Plaster and wood A1, Dark. Any other: the words every set of a pack shares at its start
 * (GG, FA, Wall) and a lone variant letter at its end left off, so what tells two sets apart
 * fits under the tile. GG_Fieldstone reads Fieldstone; the tile's tip carries the full name.
 */
export function wallSetTileLabel(setId: string): string {
  const friendly = packWallSetName(setId);
  if (friendly) return friendly;
  const short = setId
    .replace(/^(GG|FA)_/, '')
    .replace(/^Wall_/, '')
    .replace(/_[A-Z]$/, '');
  return short.replace(/_/g, ' ') || wallSetLabel(setId);
}

/** The headings a wall picker groups its sets under, by their straights' `group-*` tag, in the order they show. */
const WALL_GROUPS: readonly (readonly [tag: string, heading: string])[] = [
  ['group-stone', 'Stone'],
  ['group-wood', 'Wood'],
  ['group-plaster', 'Plaster and wood'],
];

/** The shelves the library groups its prop sets on, by their entries' `group-*` tag, in the order they show. */
const PROP_SHELVES: readonly (readonly [tag: string, heading: string])[] = [
  ['group-furniture', 'Furniture'],
  ['group-light', 'Light and fire'],
  ['group-ways', 'Doors and stairs'],
  ['group-cave', 'Cave and pillars'],
  ['group-outdoors', 'Outdoors'],
  ['group-grim', 'Grim'],
];

/** The shelf of the prop sets their pack tags no group, after every other. */
export const OTHER_SHELF = 'Other';

/** Every shelf's heading, in the order the library shows them. */
export const SHELF_ORDER: readonly string[] = [...PROP_SHELVES.map(([, heading]) => heading), OTHER_SHELF];

/** The shelf an entry's tags put it on, or undefined for one with no shelf tag. */
export function propShelf(tags: readonly string[]): string | undefined {
  return PROP_SHELVES.find(([tag]) => tags.includes(tag))?.[1];
}

/** The heading the cave and cliff kits (band sets) stand under, after every wall group. */
export const BAND_GROUP = 'Cave and cliff';

/** The heading a wall set's swatch stands under in a picker: Cave and cliff for a band kit; none for a set its pack tags no group. */
export function wallSetGroup(setId: string): string | undefined {
  if (isBandSet(setId)) return BAND_GROUP;
  const tags = getWallPieces(setId, 'straight').flatMap((e) => e.tags);
  return WALL_GROUPS.find(([tag]) => tags.includes(tag))?.[1];
}

/** A wall set's or a cliff kit's id read as a style in one colour (FA_Wall_Wood_Light_B: Wood B, Light), or null. */
export function setStyle(setId: string): StyleName | null {
  return parseStyleName(setId);
}

/** A floor texture's material read as a style in one colour (FA_Wooden_Flooring_A_Ashen: Wooden flooring A, Ashen), or null. */
export function textureStyle(textureId: string): StyleName | null {
  const material = getCatalogEntry(textureId)?.material;
  return material ? parseStyleName(material) : null;
}

/**
 * Wall sets in picker order: the sets with no group in their own order, then Stone, Wood, Plaster
 * and wood, each by style then colour (a set named some other way keeps its place after those),
 * then the cave and cliff kits in their own order.
 */
export function groupedWallSets(ids: readonly string[]): string[] {
  const rank = (id: string): number => {
    const group = wallSetGroup(id);
    return group === BAND_GROUP ? WALL_GROUPS.length : WALL_GROUPS.findIndex(([, heading]) => heading === group);
  };
  const byName = (a: string, b: string): number => {
    const [p, q] = [packWallSetParts(a), packWallSetParts(b)];
    if (!p || !q) return p ? -1 : q ? 1 : 0;
    return (
      `${p.material} ${p.style}`.localeCompare(`${q.material} ${q.style}`, 'en', { numeric: true }) ||
      p.colour.localeCompare(q.colour, 'en')
    );
  };
  return ids
    .map((id, k) => ({ id, k, r: rank(id) }))
    .sort((a, b) => a.r - b.r || (a.r >= 0 ? byName(a.id, b.id) : 0) || a.k - b.k)
    .map((x) => x.id);
}

/** A set's name in plain words, as a picker heading: FA_Wooden_Floors reads Wooden floors, door-props Door props. */
export function setHeading(setId: string): string {
  const words = setId.replace(/^(GG|FA)_/, '').replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : setId;
}

/** The heading a floor texture's swatch stands under in a picker: its set's name. */
export function floorSetGroup(textureId: string): string | undefined {
  const set = getCatalogEntry(textureId)?.set;
  return set ? setHeading(set) : undefined;
}

/** The set a recent wall piece belongs to: a composed set's piece, or a cave kit's. */
export function wallSetForAsset(id: string): string | undefined {
  const entry = getCatalogEntry(id);
  if (entry?.type === 'wall') return entry.set;
  return entry?.set && isBandSet(entry.set) ? entry.set : undefined;
}

/** The wall sets among the recent picks, newest first; a path's unit is a path picked, not its wall set. */
export function recentWallSets(recent: readonly string[]): string[] {
  return recent
    .filter((id) => getCatalogEntry(id)?.pieceType !== 'path')
    .map(wallSetForAsset)
    .filter((set): set is string => !!set);
}

/** Every set a layer's walls can take: the composed stone sets, then the cave kits. */
export function installedWallSets(): string[] {
  return [...getWallSetIds(), ...getBandSetIds()];
}

/**
 * The smallest width walls of this set take. A cave kit's rock is scaled whole by its
 * width and stops shrinking at the set's minimum (bandScale); stone goes down to a line.
 */
export function wallWidthMin(setId: string | undefined): number {
  return isBandSet(setId) ? WALL_SET_DEFAULTS.minWidth : 0.05;
}

/** Sets picked lately, then the layer's own, then every installed set. */
export function wallSetCandidates(recent: readonly string[], current: string | undefined): string[] {
  const installed = installedWallSets();
  const usable = (s: string | undefined): s is string => !!s && installed.includes(s) && !!wallSetThumb(s);
  return orderStripCandidates(recentWallSets(recent).filter(usable), [current, ...installed].filter(usable));
}

/**
 * The layer's wall set and the width it reads right at, which the walls already on the layer
 * without a look of their own follow (see LayerWallLookCommand).
 */
export function pickWallSet(picked: DungeonLayer, setId: string): void {
  const layer = liveLayer(picked);
  const thumb = wallSetThumb(setId);
  if (thumb) useStore.getState().trackRecentUse(thumb);
  if (layer.style.wallTextureSetId === setId) return;
  undoManager.execute(
    new LayerWallLookCommand('Layer wall texture', layer.id, {
      wallTextureSetId: setId,
      wallWidth: getWallSetDefaults(setId).defaultWidth,
    }),
  );
}

/* ── Terrain ────────────────────────────────────────────── */

/** Brush slots on the map's terrain palette. */
export const TERRAIN_SLOT_COUNT = 6;

/**
 * Put a texture in a terrain palette slot, or empty it with null. The palette is map
 * data, written the same way the v1 terrain options write it.
 */
export function pickTerrainSlotTexture(slot: number, textureId: string | null): void {
  if (!Number.isInteger(slot) || slot < 0 || slot >= TERRAIN_SLOT_COUNT) return;
  const store = useStore.getState();
  const palette = store.mapSettings.terrain?.palette ?? DEFAULT_TERRAIN_PALETTE;
  const next = Array.from({ length: TERRAIN_SLOT_COUNT }, (_, i) => palette[i] ?? null);
  if (next[slot] === textureId) return;
  next[slot] = textureId;
  store.setTerrainData({ palette: next });
  if (textureId) {
    store.trackRecentUse(textureId);
    notify.subtle(`Slot ${slot + 1}: ${getCatalogEntry(textureId)?.label ?? 'texture'}`, { icon: 'palette' });
  }
}

/* ── Props ──────────────────────────────────────────────── */

/** Tiles in the Props strip: favourites, recents and the catalogue share them. */
export const PROP_STRIP_CAP = 8;

/**
 * Starred props, then recent props and scatter, then what the brush holds, then the catalogue's
 * objects. A starred family (its key) stands in as its first member.
 */
export function propCandidates(
  recent: readonly string[],
  picked: readonly string[],
  favourites: readonly string[] = [],
): string[] {
  // A cave kit's rock pieces are objects in the pack, but they are walls, never props.
  const isObject = ofType('object', 'scatter');
  const isProp = (id: string | null | undefined): id is string => isObject(id) && !wallSetForAsset(id);
  const catalogue = getEntriesByType('object').map((e) => e.id);
  const starred = favourites.map((f) => (getCatalogEntry(f) ? f : familyOfKey(f)[0]?.id));
  return orderStripCandidates(
    [...starred, ...recent].filter(isProp),
    [...picked, ...catalogue].filter(isProp),
    PROP_STRIP_CAP,
  );
}

/* ── Picks from the asset browser ───────────────────────── */

/** The active map layer, when it is one floors can go on. */
function activeDungeon(store: MapBuilderStore): DungeonLayer | undefined {
  const active = selectActiveLayer(store);
  return active && active.type === 'dungeon' ? (active as DungeonLayer) : undefined;
}

/** The brush's three rail entries: with one in hand a floor texture picked is what it paints next. */
const BRUSH_ENTRIES: readonly string[] = ['material', 'terrain', 'water'];
const BRUSH_PICK_HINT = 'Click a texture to paint with it';

/** "Click a texture to apply it to …", naming the floors a pick changes right now. */
function applyHint(t: FloorTargets): string {
  if (t.parts.length === 0) return 'Click a texture to use it for new floors on this layer';
  return `Click a texture to apply it to ${floorScopeLabel(t)}`;
}

/**
 * What a click on a floor texture does, for the asset browser's Floor tab. Follows
 * pickAssetForTool's order: selected floors, the terrain slot, then the floors
 * floorTargetsOf names.
 */
export function floorBrowserHint(store: MapBuilderStore): string {
  const target = selectedLookTarget(store);
  if (target) return `Click a texture to pin it on ${targetName(store, target)}`;
  const t = floorTargets(store);
  if (t.scope !== 'selected' && BRUSH_ENTRIES.includes(store.tools.activeTool)) return BRUSH_PICK_HINT;
  if (t.parts.length === 0 && !t.active) return 'Pick a map layer to texture its floors';
  return applyHint(t);
}

/**
 * What the asset browser's other tabs say a click will do, when it is not just stamping a
 * prop: those tabs hold floor textures too (All), which go where the Floor tab's go.
 */
export function assetBrowserHint(store: MapBuilderStore): string | undefined {
  const target = selectedLookTarget(store);
  if (target) return `Click a texture to pin it on ${targetName(store, target)}`;
  const t = floorTargets(store);
  if (t.scope === 'selected') return applyHint(t);
  if (BRUSH_ENTRIES.includes(store.tools.activeTool)) return BRUSH_PICK_HINT;
  if (FLOOR_TOOLS.includes(store.tools.activeTool) && t.active) return `${applyHint(t)}, or a prop to stamp it`;
  return undefined;
}

/**
 * A pick read against the selection and the tool in hand, the same from the asset browser
 * and the dock. A floor texture goes on the selected floors whatever the tool; with none
 * selected it fills the brush's slot while painting terrain, and otherwise goes on the
 * floors floorTargetsOf names (and the active layer's next ones). A wall piece goes on the
 * wall or floor edge in node mode or the picked walls and floors, else on the picked room,
 * area or level, else while drawing walls is the next wall's set, and anything else is a
 * prop for the brush.
 */
export function pickAssetForTool(assetId: string): void {
  const store = useStore.getState();
  const entry = getCatalogEntry(assetId);
  const tool = store.tools.activeTool;
  if (entry?.type === 'floor') {
    const t = floorTargets(store);
    if (!selectedLookTarget(store) && t.scope !== 'selected' && BRUSH_ENTRIES.includes(tool)) {
      // With the brush in hand a floor texture is what its next stroke paints. The Water entry
      // paints clear water only: a texture leaves it as it is.
      useStore.setState((s) => {
        if (tool === 'terrain') s.tools.settings.material.groundMaterial = assetId;
        else if (tool !== 'water') s.tools.settings.material.material = assetId;
      });
    } else if (t.parts.length === 0 && !t.active && !selectedLookTarget(store)) {
      notify.warning('Pick a map layer first');
    } else {
      pickFloorTexture(assetId);
    }
    return;
  }
  // A path unit while drawing paths is the piece the next path is laid with.
  if (entry?.pieceType === 'path' && tool === 'path') {
    useStore.setState((s) => {
      s.tools.settings.path.pieceId = assetId;
    });
    store.trackRecentUse(assetId);
    return;
  }
  const target = selectedLookTarget(store);
  const walls = lookWalls(store);
  const floors = lookFloors(store);
  const picked = walls.length > 0 || floors.length > 0;
  const wallSet = tool === 'wall' || target || picked ? wallSetForAsset(assetId) : undefined;
  // The wall or floor edge in node mode, else the picked walls and floors, take it as their own; the layer stays.
  if (wallSet && picked) {
    setWallsSet(walls, wallSet, floors);
    return;
  }
  if (wallSet && target) {
    setLook(target, { wallTextureSetId: wallSet });
    return;
  }
  // Nothing picked under the Wall tool: the next wall is drawn with it; nothing placed changes.
  if (wallSet && drawingNextWall(store)) {
    setNextWallSet(wallSet);
    return;
  }
  if (!wallSet) {
    pickAsset(store, assetId);
    return;
  }
  const layer = activeDungeon(store);
  if (!layer) {
    notify.warning('Pick a map layer first');
    return;
  }
  pickWallSet(layer, wallSet);
}
