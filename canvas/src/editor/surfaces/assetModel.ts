// What the asset panel lists, from the pack catalogue the old browsers read: one chip per
// kind of art, entries under headings (floors and props by set, walls by kind), prop sets on
// shelves, a style's colours or a prop design's members on one tile, and the views over them
// (Favourites, Recent, Used).
// Pure, so it is tested without a renderer.

import {
  familyOfKey,
  getBandSet,
  getBandSetIds,
  getCatalogEntry,
  getWallSet,
  getWallSetIds,
  lightPropOf,
  propEntries,
  type CatalogEntry,
} from '@dnd/core/src/assets/packCatalog';
import { floorTextureEntries } from '@dnd/core/src/assets/materialKit';
import { pathPieceLabel, pathPieces } from '@dnd/core/src/assets/pathKit';
import type { Layer } from '@/store/types';
import type { AssetTypeFilter } from '@/editor/assetTypeFilter';
import { categoryLabel, searchProps, usedOnMap } from '@/editor/models/propLibrary';
import {
  groupedWallSets,
  OTHER_SHELF,
  packWallSetName,
  propShelf,
  recentWallSets,
  setHeading,
  setStyle,
  SHELF_ORDER,
  textureStyle,
  wallSetGroup,
} from '@/editor/models/assetStrip';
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

/** One piece of art a click can pick: the name under its tile, the pack it comes from. */
export interface AssetTile {
  key: string;
  id: string;
  name: string;
  packId: string;
  /** Its full name, where the one under the tile leaves words off: a prop's. */
  title?: string;
}

/** The kinds whose art is props: they stand on shelves and can be starred. */
export const isPropChip = (chip: AssetChip): boolean => chip === 'props' || chip === 'lights';

/* ── Props: one place per design ─ */

/** The place a prop shares with the rest of its design: its pack, its set and the design, else its family, else itself. */
function placeKey(e: CatalogEntry): string {
  const design = e.design ?? e.family;
  return design ? `${e.packId}:${e.set ?? ''}:${design}` : e.id;
}

const capital = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A name's word as it reads: a letter that tells two alike apart in capitals (a, b36), any other as it is. */
const spoken = (word: string): string => (/^[a-z]\d{0,2}$/.test(word) ? word.toUpperCase() : word);

/** A design in plain words, sentence case, its letter kept and a size left off: fir_log_a reads Fir log A. */
function designWords(name: string): string {
  const words = name.split(/[_\s]+/).filter((w) => w && !/^\d+x\d+$/.test(w));
  return capital(words.map(spoken).join(' '));
}

/**
 * What each member of a design is called among the others: its colour, then the words of its name
 * the others in that colour do not share (Ashen A1, Rusty open); its own label when it has no
 * colour. Two that would still read alike are told apart by size, then by number.
 */
function memberNames(members: readonly CatalogEntry[]): string[] {
  const wordsOf = (e: CatalogEntry) => e.material.toLowerCase().split('_').filter(Boolean);
  const byColour = new Map<string, Set<string>[]>();
  for (const e of members) if (e.colour) byColour.set(e.colour, [...(byColour.get(e.colour) ?? []), new Set(wordsOf(e))]);
  const names = members.map((e) => {
    if (!e.colour) return capital(e.label);
    const alike = byColour.get(e.colour)!;
    const own = alike.length > 1 ? wordsOf(e).filter((w) => !alike.every((words) => words.has(w))) : [];
    return [e.colour, ...own.map(spoken)].join(' ');
  });
  const sized = names.map((n, i) => (names.indexOf(n) === names.lastIndexOf(n) ? n : `${n}, ${members[i].gridSize.replace('x', ' × ')}`));
  const seen = new Map<string, number>();
  return sized.map((n) => {
    const nth = (seen.get(n) ?? 0) + 1;
    seen.set(n, nth);
    return nth > 1 ? `${n} (${nth})` : n;
  });
}

/** Each prop's place and its name there, worked out once per catalogue (`propEntries` keeps its list until a pack changes). */
const placed = new WeakMap<readonly CatalogEntry[], Map<string, StyleName>>();

function propStyles(): Map<string, StyleName> {
  const entries = propEntries();
  let styles = placed.get(entries);
  if (!styles) {
    const places = new Map<string, CatalogEntry[]>();
    for (const e of entries) {
      const key = placeKey(e);
      const members = places.get(key);
      if (members) members.push(e);
      else places.set(key, [e]);
    }
    styles = new Map();
    for (const [key, members] of places) {
      const style = designWords(members[0].design ?? members[0].family ?? members[0].label);
      const names = memberNames(members);
      for (const [i, e] of members.entries()) styles.set(e.id, { key: `prop:${key}`, style, colour: names[i] });
    }
    placed.set(entries, styles);
  }
  return styles;
}

/** A prop as the library lists it: its design under the tile, its full name as the tip. */
function propTile(e: CatalogEntry): AssetTile {
  const s = propStyles().get(e.id)!;
  return { key: e.id, id: e.id, name: s.style, packId: e.packId, title: e.colour ? `${s.style}, ${s.colour}` : s.colour };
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

/** The art of a chip, searched: every prop, floor and path unit, and each wall set by one piece. */
export function assetTiles(chip: AssetChip, query: string): AssetTile[] {
  switch (chip) {
    case 'textures':
      return searchProps(floorTextureEntries(), query).map((e) => ({ key: e.id, id: e.id, name: e.label, packId: e.packId }));
    case 'paths':
      return searchProps(pathPieces(), query).map((e) => ({ key: e.id, id: e.id, name: pathPieceLabel(e), packId: e.packId }));
    case 'props':
      return searchProps(propEntries(), query).map(propTile);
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
      return searchProps(propEntries().filter((e) => e.light), query).map(propTile);
  }
}

/**
 * A light prop's lit and unlit tiles side by side, lit first: an unlit tile whose lit partner
 * is in the list moves to just after it. Everything else keeps its place. A design's tile
 * (`ids`, its members) is unlit when any member's lit picture is on another tile.
 */
export function litBeforeUnlit<T extends { id: string; ids?: readonly string[] }>(tiles: readonly T[]): T[] {
  const idsOf = (t: T) => t.ids ?? [t.id];
  const tileOf = new Map(tiles.flatMap((t) => idsOf(t).map((id) => [id, t] as const)));
  const litOf = new Map<T, T>();
  for (const t of tiles) {
    for (const id of idsOf(t)) {
      const states = lightPropOf(id)?.states;
      const lit = states?.on && states.off === id ? tileOf.get(states.on) : undefined;
      if (lit && lit !== t) {
        litOf.set(t, lit);
        break;
      }
    }
  }
  const unlitOf = new Map<T, T[]>();
  // A tile whose lit one moves itself stays where it is, so none is lost.
  for (const [t, lit] of litOf) if (!litOf.has(lit)) unlitOf.set(lit, [...(unlitOf.get(lit) ?? []), t]);
  const moved = new Set([...unlitOf.values()].flat());
  return tiles.flatMap((t) => (moved.has(t) ? [] : [t, ...(unlitOf.get(t) ?? [])]));
}

/* ── Views ─ */

export type AssetView = 'all' | 'favourites' | 'recent' | 'used';

const VIEWS: readonly { id: AssetView; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'favourites', label: 'Favourites' },
  { id: 'recent', label: 'Recent' },
  { id: 'used', label: 'Used' },
];

/**
 * The views a chip offers. Stars are for props: they lead the props strip in the dock. Used is
 * read off placed props and floor textures (`usedIds`), so walls and paths go without it.
 */
export function assetViews(chip: AssetChip): readonly { id: AssetView; label: string }[] {
  if (isPropChip(chip)) return VIEWS;
  return VIEWS.filter((v) => v.id !== 'favourites' && (v.id !== 'used' || chip === 'textures'));
}

/** The props a star stands for: the one it names, or every member of a family starred as a whole. */
export function starredIds(star: string): string[] {
  return getCatalogEntry(star) ? [star] : familyOfKey(star).map((e) => e.id);
}

/** The tiles a view keeps, in the library's own order. `ids` is what the view lists: stars, recent picks, or what the map uses. */
export function viewTiles(chip: AssetChip, view: AssetView, tiles: readonly AssetTile[], ids: Iterable<string>): readonly AssetTile[] {
  if (view === 'all') return tiles;
  if (view === 'recent' && chip === 'walls') {
    const sets = new Set(recentWallSets([...ids]));
    return tiles.filter((t) => sets.has(tileSet(t)));
  }
  const kept = new Set(view === 'favourites' ? [...ids].flatMap(starredIds) : ids);
  return tiles.filter((t) => kept.has(t.id));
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

/** The style a tile's name reads as: a wall or cliff set's id, a floor's material; a prop's design. */
export function tileStyle(chip: AssetChip, t: AssetTile): StyleName | null {
  if (chip === 'walls') return setStyle(tileSet(t));
  if (chip === 'textures') return textureStyle(t.id);
  if (isPropChip(chip)) return propStyles().get(t.id) ?? null;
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
  return isPropChip(chip) ? setHeading(set.replace(/^demo-/i, '')) : setHeading(set);
}

/** A run of the library under one heading: its title (a pack's id until named), and its places. */
export interface AssetSection {
  key: string;
  /** The heading, or none for tiles shown under their pack. */
  heading: string | undefined;
  /** The shelf a prop set stands on; none for a kind with no shelves. */
  shelf?: string;
  packId: string;
  cells: StyleCell<AssetTile>[];
}

/** The heading a shelf's small sets share. */
const SMALL_SETS = 'Other';
/** A set with this many places or fewer shares that heading, when its shelf has another such set. */
const SMALL_SET = 2;

/** The members of a place, one for a tile of its own. */
export const cellMembers = (c: StyleCell<AssetTile>): AssetTile[] => (c.kind === 'one' ? [c.item] : c.members.map((m) => m.item));

/**
 * Prop sections on their shelves: in shelf order, then A to Z, a shelf's small sets together last
 * under Other. Which sets are small is read off `all`, so a search never moves a set. `ranked`
 * (a search) keeps the sections in the order they come, best match first.
 */
function shelve(sections: readonly AssetSection[], all: readonly AssetSection[], ranked: boolean): AssetSection[] {
  const small = new Map<string, Set<string>>();
  for (const s of all) {
    if (!s.heading || s.cells.length > SMALL_SET) continue;
    small.set(s.shelf!, (small.get(s.shelf!) ?? new Set()).add(s.key));
  }
  const out: AssetSection[] = [];
  const shared = new Map<string, AssetSection>();
  for (const s of sections) {
    const sets = small.get(s.shelf!);
    if (!sets || sets.size < 2 || !sets.has(s.key)) {
      out.push({ ...s, cells: [...s.cells] });
      continue;
    }
    const other = shared.get(s.shelf!);
    if (other) other.cells.push(...s.cells);
    else {
      const first: AssetSection = { ...s, key: `${s.shelf}/`, heading: SMALL_SETS, cells: [...s.cells] };
      shared.set(s.shelf!, first);
      out.push(first);
    }
  }
  for (const s of out) {
    const lit = litBeforeUnlit(s.cells.map((cell) => ({ id: cellMembers(cell)[0].id, ids: cellMembers(cell).map((t) => t.id), cell })));
    s.cells = lit.map((t) => t.cell);
  }
  if (ranked) return out;
  const last = (s: AssetSection) => (shared.get(s.shelf!) === s ? 1 : 0);
  const name = (s: AssetSection) => s.heading ?? s.packId;
  return out.sort((a, b) => SHELF_ORDER.indexOf(a.shelf!) - SHELF_ORDER.indexOf(b.shelf!) || last(a) - last(b) || name(a).localeCompare(name(b), 'en'));
}

/** Each prop set's shelf, by pack and set: the one its entries are tagged with. */
function setShelves(all: readonly AssetTile[]): (t: AssetTile) => string {
  const setOf = (t: AssetTile) => `${t.packId}:${getCatalogEntry(t.id)?.set ?? ''}`;
  const shelves = new Map<string, string>();
  for (const t of all) {
    const shelf = propShelf(getCatalogEntry(t.id)?.tags ?? []);
    if (shelf && !shelves.has(setOf(t))) shelves.set(setOf(t), shelf);
  }
  return (t) => shelves.get(setOf(t)) ?? OTHER_SHELF;
}

/**
 * The library's places under their headings. `shown` is what the search and the view leave, in
 * their order; `all` is every tile of the chip, so a style found by one colour still offers all of
 * its colours. A style stands where its first shown colour does; a tile in no style, or a style's
 * only colour, stands alone. Headings come in the order their first place does; prop sets by shelf,
 * unless `shown` is `ranked` by a search.
 */
export function assetSections(chip: AssetChip, shown: readonly AssetTile[], all: readonly AssetTile[], ranked = false): AssetSection[] {
  const styleOf = (t: AssetTile) => tileStyle(chip, t);
  const styles = new Map<string, StyleCell<AssetTile> & { kind: 'style' }>();
  for (const c of groupStyles(all, styleOf)) if (c.kind === 'style') styles.set(c.key, c);
  const shelfOf = isPropChip(chip) ? setShelves(all) : null;
  const under = (tiles: readonly AssetTile[]): AssetSection[] => {
    const seen = new Set<string>();
    const sections = new Map<string, AssetSection>();
    for (const t of tiles) {
      const key = styleOf(t)?.key;
      const style = key ? styles.get(key) : undefined;
      if (style && seen.has(style.key)) continue;
      if (style) seen.add(style.key);
      const heading = assetHeading(chip, t);
      const shelf = shelfOf?.(t);
      const sectionKey = `${shelf ? `${shelf}/` : ''}${heading ?? `pack:${t.packId}`}`;
      let section = sections.get(sectionKey);
      if (!section) {
        section = { key: sectionKey, heading, ...(shelf && { shelf }), packId: t.packId, cells: [] };
        sections.set(sectionKey, section);
      }
      section.cells.push(style ?? { kind: 'one', item: t });
    }
    return [...sections.values()];
  };
  const sections = under(shown);
  return shelfOf ? shelve(sections, shown === all ? sections : under(all), ranked) : sections;
}
