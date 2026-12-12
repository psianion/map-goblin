// What the asset panel lists, from the pack catalogue the old browsers read: one chip per
// kind of art, entries under headings (floors and props by set, walls by kind), a style's colours
// on one tile, a Used filter over what the map already holds.
// Pure, so it is tested without a renderer.

import {
  getBandSet,
  getBandSetIds,
  getCatalogEntry,
  getEntriesByType,
  getWallSet,
  getWallSetIds,
  lightPropOf,
  propEntries,
  type CatalogEntry,
} from '@dnd/core/src/assets/packCatalog';
import { isFaceTile } from '@dnd/core/src/assets/materialKit';
import { pathPieceLabel, pathPieces } from '@dnd/core/src/assets/pathKit';
import type { Layer } from '@/store/types';
import type { AssetTypeFilter } from '@/editor/assetTypeFilter';
import { categoryLabel, familyTiles, searchProps, usedOnMap } from '@/editor/models/propLibrary';
import { groupedWallSets, packWallSetName, setHeading, setStyle, textureStyle, wallSetGroup } from '@/editor/models/assetStrip';
import { groupStyles, type StyleCell, type StyleName } from '@/editor/models/styleGroups';

export type AssetChip = 'textures' | 'props' | 'walls' | 'paths' | 'lights';

export const ASSET_CHIPS: readonly { id: AssetChip; label: string }[] = [
  { id: 'textures', label: 'Textures' },
  { id: 'props', label: 'Props' },
  { id: 'walls', label: 'Walls' },
  { id: 'paths', label: 'Paths' },
  { id: 'lights', label: 'Lights' },
];

/** The chip a trigger's type opens on: a card's Change asks for floors, the Objects tools for props. */
export function chipFor(type: AssetTypeFilter | undefined): AssetChip {
  switch (type) {
    case 'object':
    case 'scatter':
      return 'props';
    case 'wall':
      return 'walls';
    case 'path':
      return 'paths';
    default:
      return 'textures';
  }
}

/** One tile: what a click picks, the name under it, the pack it comes from. */
export interface AssetTile {
  key: string;
  id: string;
  name: string;
  packId: string;
}

/** A wall set as one tile, picked by its first piece; a pack set named by material, colour and style as its pickers name it. */
function setTile(setId: string, pieces: readonly CatalogEntry[]): AssetTile | null {
  const rep = pieces[0];
  return rep ? { key: `set:${setId}`, id: rep.id, name: packWallSetName(setId) ?? categoryLabel(setId), packId: rep.packId } : null;
}

/** What a wall set is found by: the name its tile shows, and its id in words (Wall Wood Light B). */
function setSearchText(t: AssetTile): string {
  return `${t.name} ${t.key.slice('set:'.length).replace(/_/g, ' ')}`.toLowerCase();
}

/** The tiles for a chip, searched. Props and walls show one tile per family or set. */
export function assetTiles(chip: AssetChip, query: string): AssetTile[] {
  switch (chip) {
    case 'textures':
      return searchProps(getEntriesByType('floor').filter((e) => !isFaceTile(e)), query).map((e) => ({ key: e.id, id: e.id, name: e.label, packId: e.packId }));
    case 'paths':
      return searchProps(pathPieces(), query).map((e) => ({ key: e.id, id: e.id, name: pathPieceLabel(e), packId: e.packId }));
    case 'props':
      return litBeforeUnlit(familyTiles(searchProps(propEntries(), query)).map((t) => ({ key: t.key, id: t.rep.id, name: t.rep.label, packId: t.rep.packId })));
    case 'walls': {
      // Every word searched for, in any order: "dark wood" finds Wood B, Dark.
      const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const bands = new Set(getBandSetIds());
      const sets = groupedWallSets([...getWallSetIds(), ...bands])
        .map((id) => setTile(id, bands.has(id) ? getBandSet(id) : getWallSet(id)))
        .filter((t): t is AssetTile => t !== null);
      return words.length ? sets.filter((t) => words.every((w) => setSearchText(t).includes(w))) : sets;
    }
    case 'lights':
      // No pack ships light art yet; the chip stays so the library reads the same when one does.
      return [];
  }
}

/**
 * A light prop's lit and unlit tiles side by side, lit first: an unlit tile whose lit partner
 * is in the list moves to just after it. Everything else keeps its place.
 */
export function litBeforeUnlit<T extends { id: string }>(tiles: readonly T[]): T[] {
  const ids = new Set(tiles.map((t) => t.id));
  const partnerOf = (t: T): string | undefined => {
    const states = lightPropOf(t.id)?.states;
    return states?.on && states.off === t.id && states.on !== t.id && ids.has(states.on) ? states.on : undefined;
  };
  const held = new Map<string, T>();
  for (const t of tiles) {
    const on = partnerOf(t);
    if (on) held.set(on, t);
  }
  const out: T[] = [];
  for (const t of tiles) {
    if (partnerOf(t)) continue;
    out.push(t);
    const unlit = held.get(t.id);
    if (unlit) out.push(unlit);
  }
  return out;
}

/** Every pack asset the map already uses: placed props and floor textures. */
export function usedIds(layers: readonly Layer[]): Set<string> {
  const out = new Set(usedOnMap(layers).keys());
  for (const layer of layers) {
    if (layer.type !== 'dungeon') continue;
    for (const c of layer.children) if (c.childType === 'shape' && c.textureId) out.add(c.textureId);
  }
  return out;
}

/** The wall set a Walls tile stands for. */
const tileSet = (t: AssetTile): string => t.key.slice('set:'.length);

/** The style a tile's name reads as: a wall or cliff set's id, a floor's material. A prop has none. */
export function tileStyle(chip: AssetChip, t: AssetTile): StyleName | null {
  if (chip === 'walls') return setStyle(tileSet(t));
  if (chip === 'textures') return textureStyle(t.id);
  return null;
}

/**
 * The heading a tile stands under: floors under their set, walls under Stone, Wood, Plaster and
 * wood or Cave and cliff, props under their set (FA_Doors reads Doors, demo-furniture Furniture).
 * None: it stands under its pack's name.
 */
export function assetHeading(chip: AssetChip, t: AssetTile): string | undefined {
  if (chip === 'walls') return wallSetGroup(tileSet(t));
  const set = getCatalogEntry(t.id)?.set;
  if (!set) return undefined;
  return chip === 'props' ? setHeading(set.replace(/^demo-/i, '')) : setHeading(set);
}

/** A run of the library under one heading: its title (a pack's id until named), and its places. */
export interface AssetSection {
  key: string;
  /** The heading, or none for tiles shown under their pack. */
  heading: string | undefined;
  packId: string;
  cells: StyleCell<AssetTile>[];
}

/**
 * The library's places under their headings. `shown` is what the search and Used leave, in their
 * order; `all` is every tile of the chip, so a style found by one colour still offers all of its
 * colours. A style stands where its first shown colour does; a tile in no style, or a style's only
 * colour, stands alone. Headings come in the order their first place does.
 */
export function assetSections(chip: AssetChip, shown: readonly AssetTile[], all: readonly AssetTile[]): AssetSection[] {
  const styleOf = (t: AssetTile) => tileStyle(chip, t);
  const styles = new Map<string, StyleCell<AssetTile> & { kind: 'style' }>();
  for (const c of groupStyles(all, styleOf)) if (c.kind === 'style') styles.set(c.key, c);
  const placed = new Set<string>();
  const sections = new Map<string, AssetSection>();
  for (const t of shown) {
    const key = styleOf(t)?.key;
    const style = key ? styles.get(key) : undefined;
    if (style && placed.has(style.key)) continue;
    if (style) placed.add(style.key);
    const heading = assetHeading(chip, t);
    const sectionKey = heading ?? `pack:${t.packId}`;
    let section = sections.get(sectionKey);
    if (!section) {
      section = { key: sectionKey, heading, packId: t.packId, cells: [] };
      sections.set(sectionKey, section);
    }
    section.cells.push(style ?? { kind: 'one', item: t });
  }
  return [...sections.values()];
}
