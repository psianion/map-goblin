// What the asset panel lists, from the pack catalogue the old browsers read: one chip per
// kind of art, entries grouped by pack (floors by set), a Used filter over what the map already holds.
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
import { packWallSetName } from '@/editor/models/assetStrip';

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
      const q = query.trim().toLowerCase();
      const sets = [
        ...getWallSetIds().map((id) => setTile(id, getWallSet(id))),
        ...getBandSetIds().map((id) => setTile(id, getBandSet(id))),
      ].filter((t): t is AssetTile => t !== null);
      return q ? sets.filter((t) => setSearchText(t).includes(q)) : sets;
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

/** Floor tiles under their set, sets in the order they first appear; a floor in no set goes under its pack's id. */
export function bySet(tiles: readonly AssetTile[]): { set: string | undefined; packId: string; tiles: AssetTile[] }[] {
  const out = new Map<string, { set: string | undefined; packId: string; tiles: AssetTile[] }>();
  for (const t of tiles) {
    const set = getCatalogEntry(t.id)?.set || undefined;
    const key = set ?? `pack:${t.packId}`;
    const group = out.get(key);
    if (group) group.tiles.push(t);
    else out.set(key, { set, packId: t.packId, tiles: [t] });
  }
  return [...out.values()];
}

/** Tiles under their pack, packs in the order they first appear. */
export function byPack(tiles: readonly AssetTile[]): { packId: string; tiles: AssetTile[] }[] {
  const out = new Map<string, AssetTile[]>();
  for (const t of tiles) {
    const list = out.get(t.packId);
    if (list) list.push(t);
    else out.set(t.packId, [t]);
  }
  return [...out].map(([packId, list]) => ({ packId, tiles: list }));
}
