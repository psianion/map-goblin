// src/assets/packCatalog.ts
//
// Runtime asset catalog derived from the installed pack manifests. This is the
// only query surface for "what assets exist" — the old hardcoded
// textureManifest.ts is gone; every id is pack-scoped ('<packId>:<entryId>').
// Views are memoized against AssetPackManager.catalogVersion, which bumps on
// every install/uninstall/texture load, so the catalog is always current and
// cheap to query from render paths.

import { getAssetPackManager } from '../engine/assetPackInstance';
import { setBandSetTest } from '../shared/wallLook';
import type { EntryRect } from '../engine/assetPackManager';
import type { BandMeasure, DoorMeasure, Footprint, StairsMeasure } from '../engine/packManifest';
import type { LightPresetId } from '../store/lightPresets';
import type { LightStates } from '../shared/propLights';

/** Grid cell size in pixels (200px per cell at the pack-standard 200ppi). */
export const GRID_CELL_PX = 200;

export type WallPiece = 'straight' | 'corner' | 'joint' | 'connector' | 'ending' | 'path';

export interface CatalogEntry {
  /** Full pack-scoped id: '<packId>:<entryId>'. */
  id: string;
  packId: string;
  type: string;
  /** Asset-set name ('GG_Fieldstone', ...) — doubles as the wall-set id. */
  set?: string;
  pieceType?: string;
  /** Family slug the entry belongs to ('wall_short', 'inside_bend', ...). Grid-free
   *  by design, so `material` + `gridSize` identifies one authored piece. */
  material: string;
  gridSize: string;
  naturalWidth: number;
  naturalHeight: number;
  /** Opaque-content bounds within the entry's cell (walls ship padded). */
  contentRect?: EntryRect;
  label: string;
  tags: string[];
  /** Variant family within `set` (written by the pack build); absent = a family of one. */
  family?: string;
  /**
   * The design the entry is within `set`: a slug shared by all its colours and variants. Absent =
   * its `family`, else the entry itself.
   */
  design?: string;
  /** Its colour in words ('Earthy'), when its design comes in several. */
  colour?: string;
  /** A band kit piece's own measurements, when its set carries its kit (see `isMeasuredBandSet`). */
  band?: BandMeasure;
  /** A prop that blocks on a round footprint or its painted outline rather than its square frame. */
  footprint?: Footprint;
  /** A piece of a door kit the pack declares. */
  door?: DoorMeasure;
  /** A straight piece of a stair kit the pack declares. */
  stairs?: StairsMeasure;
  /**
   * A light prop (written by the pack build): the preset its light takes and, when its picture
   * follows the light, its pictures by state as full asset ids. Absent = no light.
   */
  light?: { preset: LightPresetId; states?: LightStates };
}

/** A manifest's state keys as full asset ids in `packId`. */
function qualifyStates(packId: string, states: LightStates): LightStates {
  const out: LightStates = {};
  for (const s of ['off', 'embers', 'on'] as const) if (states[s]) out[s] = `${packId}:${states[s]}`;
  return out;
}

interface CatalogState {
  version: number;
  /** The manager the views were built from — a reset/replaced singleton must rebuild. */
  manager: unknown;
  byId: Map<string, CatalogEntry>;
  /** Bare entry id -> full id, for ids saved before they carried a pack prefix. */
  byLocalId: Map<string, string>;
  byType: Map<string, CatalogEntry[]>;
  wallSets: Map<string, CatalogEntry[]>;
  /** Cave band kits by set id — rock pieces the cave walk lays along a floor ring. */
  bandSets: Map<string, CatalogEntry[]>;
  /** Band sets whose entries carry their own measurements (`band`), rather than the built-in kit's. */
  measuredBandSets: Set<string>;
  /** Set ids a pack has renamed, old to new (a manifest's `setAliases`): looked up as the new set. */
  aliases: Map<string, string>;
  /** Variant families by `familyKeyOf`, each in cycle order (see `familyCycle`). */
  families: Map<string, CatalogEntry[]>;
  /** Lazily built `propEntries()` answer. */
  props: CatalogEntry[] | null;
  /** Every door kit piece the packs declare, in pack order. */
  doorEntries: CatalogEntry[];
  /** Every stair kit piece the packs declare, in pack order. */
  stairEntries: CatalogEntry[];
}

let state: CatalogState | null = null;

function parseGridSize(gs: string): { w: number; h: number } {
  const [w, h] = gs.split('x').map((n) => parseInt(n, 10));
  return { w: w || 1, h: h || 1 };
}

function build(): CatalogState {
  const manager = getAssetPackManager();
  const byId = new Map<string, CatalogEntry>();
  const byLocalId = new Map<string, string>();
  const byType = new Map<string, CatalogEntry[]>();
  const wallSets = new Map<string, CatalogEntry[]>();
  const bandSets = new Map<string, CatalogEntry[]>();
  const measured = new Map<string, CatalogEntry[]>();
  const aliases = new Map<string, string>();
  const doorEntries: CatalogEntry[] = [];
  const stairEntries: CatalogEntry[] = [];

  for (const { packId, manifest } of manager.getPackManifests()) {
    for (const [from, to] of Object.entries(manifest.setAliases ?? {})) if (!aliases.has(from)) aliases.set(from, to);
    for (const [entryId, e] of Object.entries(manifest.entries)) {
      const { w, h } = parseGridSize(e.gridSize);
      const entry: CatalogEntry = {
        id: `${packId}:${entryId}`,
        packId,
        type: e.type,
        set: e.set,
        pieceType: e.pieceType,
        material: e.material,
        gridSize: e.gridSize,
        // Atlas frames are untrimmed cells, so frame w/h IS the natural size;
        // loose entries are authored on the same cell grid.
        naturalWidth: e.frame?.w ?? w * GRID_CELL_PX,
        naturalHeight: e.frame?.h ?? h * GRID_CELL_PX,
        contentRect: e.contentRect,
        label: e.material.replace(/_/g, ' '),
        tags: e.tags,
        family: e.family,
        ...(e.design && { design: e.design }),
        ...(e.colour && { colour: e.colour }),
        band: e.band,
        ...(e.footprint && { footprint: e.footprint }),
        ...(e.door && { door: e.door }),
        ...(e.stairs?.kit && { stairs: e.stairs }),
        ...(e.light ? { light: { preset: e.light.preset, ...(e.light.states ? { states: qualifyStates(packId, e.light.states) } : {}) } } : {}),
      };
      if (entry.door) doorEntries.push(entry);
      if (entry.stairs) stairEntries.push(entry);
      byId.set(entry.id, entry);
      if (!byLocalId.has(entryId)) byLocalId.set(entryId, entry.id);
      const list = byType.get(entry.type);
      if (list) list.push(entry);
      else byType.set(entry.type, [entry]);
      if (entry.type === 'wall' && entry.set) {
        const setList = wallSets.get(entry.set);
        if (setList) setList.push(entry);
        else wallSets.set(entry.set, [entry]);
      }
      // A cave band kit ships as `object` entries tagged `cave`, which is what
      // tells the forge's kit apart from gg-demo's structures that share the
      // family names. Its props (rubble, pits, stairs: also tagged `prop`) ship in the
      // same set but are stamped, not walked.
      if (entry.type === 'object' && entry.set && entry.tags.includes('cave') && !entry.tags.includes('prop')) {
        const setList = bandSets.get(entry.set);
        if (setList) setList.push(entry);
        else bandSets.set(entry.set, [entry]);
      }
      if (entry.set && entry.band) {
        const setList = measured.get(entry.set);
        if (setList) setList.push(entry);
        else measured.set(entry.set, [entry]);
      }
    }
  }

  // A kit the walk can lay needs every family: straights alone fence a ring
  // and bends alone cannot run.
  for (const [setId, entries] of [...bandSets]) {
    const families = new Set(entries.map((e) => e.material));
    if (!['wall_short', 'inside_bend', 'outside_bend'].every((f) => families.has(f))) {
      bandSets.delete(setId);
    }
  }

  // A kit that carries its own measurements is a band set by those alone: no naming
  // rule, no `cave` tag. A straight to run on is all it needs, and only its measured
  // entries are its band (props shipped beside them are not).
  const measuredBandSets = new Set<string>();
  for (const [setId, entries] of measured) {
    if (!entries.some((e) => e.band!.turnDeg === 0 && isRunPiece(e.band!))) continue;
    bandSets.set(setId, entries);
    measuredBandSets.add(setId);
  }

  // A renamed set is looked up as the set it became, so a map saved with the old id draws as before.
  // Not where the old id is a set of its own, nor where the new one is not installed.
  for (const [from, to] of [...aliases]) {
    if (from === to || bandSets.has(from) || wallSets.has(from)) {
      aliases.delete(from);
      continue;
    }
    if (bandSets.has(to)) bandSets.set(from, bandSets.get(to)!);
    if (measuredBandSets.has(to)) measuredBandSets.add(from);
    if (wallSets.has(to)) wallSets.set(from, wallSets.get(to)!);
  }

  const families = new Map<string, CatalogEntry[]>();
  for (const entry of byId.values()) {
    if (!entry.family) continue;
    const key = keyOf(entry);
    const list = families.get(key);
    if (list) list.push(entry);
    else families.set(key, [entry]);
  }
  for (const list of families.values()) list.sort(cycleOrder);

  return {
    version: manager.catalogVersion,
    manager,
    byId,
    byLocalId,
    byType,
    wallSets,
    bandSets,
    measuredBandSets,
    aliases,
    families,
    props: null,
    doorEntries,
    stairEntries,
  };
}

/**
 * True for a measured piece the walk may lay inside a run: not an end, connector, step, entrance
 * or transition, each of which is laid only where its own place is found.
 */
export function isRunPiece(band: BandMeasure): boolean {
  return !band.end && !band.connector && !band.step && !band.entrance && !band.transition;
}

/** The set `setId` names now: the set a pack renamed it to (`setAliases`), else itself. */
export function canonicalSetId(setId: string): string;
export function canonicalSetId(setId: string | undefined): string | undefined;
export function canonicalSetId(setId: string | undefined): string | undefined {
  return setId === undefined ? undefined : (current().aliases.get(setId) ?? setId);
}

function keyOf(entry: CatalogEntry): string {
  return entry.family ? `${entry.packId}:${entry.set ?? ''}:${entry.family}` : entry.id;
}

function gridArea(entry: CatalogEntry): number {
  const { w, h } = parseGridSize(entry.gridSize);
  return w * h;
}

/** The numbers inside a material name, in order: `cat_10_d` → [10]. */
function numericTokens(material: string): number[] {
  return material
    .split('_')
    .filter((t) => /^\d+$/.test(t))
    .map(Number);
}

function compareTokens(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

/**
 * A family's cycle order: smaller grid first, one grid size kept together, then the
 * numbers in the material name. Grid sizes stay contiguous so stepping through a
 * family visits every same-size sibling before it reaches another size.
 */
function cycleOrder(a: CatalogEntry, b: CatalogEntry): number {
  return (
    gridArea(a) - gridArea(b) ||
    a.gridSize.localeCompare(b.gridSize) ||
    compareTokens(numericTokens(a.material), numericTokens(b.material)) ||
    a.material.localeCompare(b.material) ||
    a.id.localeCompare(b.id)
  );
}

function current(): CatalogState {
  const manager = getAssetPackManager();
  if (!state || state.manager !== manager || state.version !== manager.catalogVersion) {
    state = build();
  }
  return state;
}

export function getCatalogEntry(id: string): CatalogEntry | undefined {
  return current().byId.get(id);
}

/** Every door kit piece the installed packs declare (`CatalogEntry.door`), and the catalog they were read from. */
export function getDoorKitEntries(): { entries: readonly CatalogEntry[]; stamp: object } {
  const c = current();
  return { entries: c.doorEntries, stamp: c };
}

/** Every stair kit piece the installed packs declare (`CatalogEntry.stairs`), and the catalog they were read from. */
export function getStairsEntries(): { entries: readonly CatalogEntry[]; stamp: object } {
  const c = current();
  return { entries: c.stairEntries, stamp: c };
}

/**
 * `id`'s variants: its family, except that a light prop whose picture follows its light counts
 * models, not pictures. The members that are one prop's states (a brazier's Off, Embers and On)
 * fold into one, in the state `id` shows: `light_brazier_1_c` gives braziers 1, 2 and 3, lit.
 */
export function familyVariants(id: string): CatalogEntry[] {
  const members = familyMembers(id);
  const states = current().byId.get(id)?.light?.states;
  if (!states) return members;
  const state = (['off', 'embers', 'on'] as const).find((s) => states[s] === id) ?? 'on';
  const out: CatalogEntry[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    const own = m.light?.states;
    if (!own) {
      out.push(m);
      continue;
    }
    const key = own.on ?? own.off ?? m.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(current().byId.get(own[state] ?? own.on ?? m.id) ?? m);
  }
  return out;
}

/** The light a prop brings (its pack entry's `light`), or undefined for a prop that brings none. */
export function lightPropOf(assetId: string): CatalogEntry['light'] {
  return current().byId.get(assetId)?.light;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Display name for a newly placed (or migrated) asset child: the catalog
 * label, suffixed past the highest "label N" already among `siblingNames`
 * ("rubble small", "rubble small 2", ...). Same max-suffix rule as the layer
 * panel's nextLayerName, so deleting one never recycles a name still in use.
 * A label that already ends in a number counts on from it: the crate placed
 * after "crate 4" is "crate 5", not "crate 4 2".
 */
export function nextAssetName(assetId: string, siblingNames: readonly string[]): string {
  const label = getCatalogEntry(assetId)?.label ?? 'Asset';
  const base = label.replace(/ \d+$/, '') || label;
  const re = new RegExp(`^${escapeRegExp(base)}(?: (\\d+))?$`);
  let max = 0;
  for (const name of siblingNames) {
    const m = re.exec(name);
    if (m) max = Math.max(max, m[1] ? Number(m[1]) : 1);
  }
  return max === 0 ? label : `${base} ${max + 1}`;
}

/**
 * The pack-scoped form of a texture id. A bare id that names an installed pack
 * entry (the water tool saved `water-still-a-01` before its art shipped in a
 * pack) comes back as `<packId>:<entryId>`; every other id comes back as given.
 */
export function qualifyTextureId(id: string): string {
  if (!id || id.includes(':')) return id;
  return current().byLocalId.get(id) ?? id;
}

/**
 * True for a pack-scoped texture id that no installed pack lists: art from a
 * retired or uninstalled pack, which will never load. The floor renderer and the
 * selection card treat a shape carrying one as untextured, so it paints (and
 * edits) its floor colour instead of a texture fallback.
 *
 * Imported images, data and blob urls are never missing here: they are not
 * catalogue entries at all. Nor is anything while the catalogue is still empty,
 * since that only means the packs have not been read yet.
 */
export function isMissingTexture(rawId: string | undefined): boolean {
  if (!rawId) return false;
  const id = qualifyTextureId(rawId);
  if (!id.includes(':') || id.startsWith('data:') || id.startsWith('blob:')) return false;
  const { byId } = current();
  return byId.size > 0 && !byId.has(id);
}

/** True when a shape's texture id names art that can be drawn. */
export function hasLiveTexture(textureId: string | undefined): boolean {
  return !!textureId && !isMissingTexture(textureId);
}

export function getEntriesByType(type: string): CatalogEntry[] {
  return current().byType.get(type) ?? [];
}

/** Wall-set ids that have at least one wall entry installed. */
export function getWallSetIds(): string[] {
  const { wallSets, aliases } = current();
  return [...wallSets.keys()].filter((id) => !aliases.has(id)).sort();
}

export function getWallSet(setId: string): CatalogEntry[] {
  return current().wallSets.get(setId) ?? [];
}

export function getWallPieces(setId: string, piece: WallPiece): CatalogEntry[] {
  return getWallSet(setId).filter((e) => e.pieceType === piece);
}

/**
 * Cave band kits installed, by set id ('GG_Cave_Ink', ...). A layer names one
 * as its `wallTextureSetId` exactly like a wall set; the renderer then walks
 * each floor ring with the cave walk instead of composing stones along it.
 */
export function getBandSetIds(): string[] {
  const { bandSets, aliases } = current();
  return [...bandSets.keys()].filter((id) => !aliases.has(id)).sort();
}

export function getBandSet(setId: string): CatalogEntry[] {
  return current().bandSets.get(setId) ?? [];
}

export function isBandSet(setId: string | undefined): boolean {
  return !!setId && current().bandSets.has(setId);
}

/** True for a band set whose entries carry their own kit measurements (`band`). */
export function isMeasuredBandSet(setId: string | undefined): boolean {
  return !!setId && current().measuredBandSets.has(setId);
}

/**
 * True when a set's art carries its own colour (any entry of the wall set or band
 * set is tagged `colored`): such art is drawn untinted, since a tint multiplies it.
 */
export function isColoredSet(setId: string | undefined): boolean {
  if (!setId) return false;
  return [...getWallSet(setId), ...getBandSet(setId)].some((e) => e.tags.includes('colored'));
}

// A floor's edge band set to None takes off only a band (shared/wallLook.ts).
setBandSetTest(isBandSet);

/**
 * The art a band set offers per kit piece, keyed the way the kit joins
 * everywhere: `material` + `gridSize` is a piece's identity.
 */
export function bandSetArt(setId: string): Map<string, CatalogEntry> {
  const art = new Map<string, CatalogEntry>();
  for (const e of getBandSet(setId)) art.set(`${e.material}_${e.gridSize}`, e);
  return art;
}

// ─── Variant families ─────────────────────────────────────

/**
 * The family an asset id belongs to: `packId:set:family`, or the id itself for an
 * entry without a family (older packs, third-party packs, imported images). The
 * family is read from the manifest, never derived here.
 */
export function familyKeyOf(id: string): string {
  const entry = getCatalogEntry(id);
  return entry ? keyOf(entry) : id;
}

/** The family in cycle order; an entry without one is a family of itself, an unknown id none. */
function familyCycle(id: string): CatalogEntry[] {
  const entry = getCatalogEntry(id);
  if (!entry) return [];
  return (entry.family && current().families.get(keyOf(entry))) || [entry];
}

/**
 * Every member of `id`'s family, `id` included: the ones sharing its grid size first
 * (swapping to those keeps the footprint), then the rest by grid area, then by the
 * numbers in the material name.
 */
export function familyMembers(id: string): CatalogEntry[] {
  const cycle = familyCycle(id);
  const gridSize = getCatalogEntry(id)?.gridSize;
  return [...cycle.filter((e) => e.gridSize === gridSize), ...cycle.filter((e) => e.gridSize !== gridSize)];
}

/**
 * The next (`1`) or previous (`-1`) member of `id`'s family, wrapping. Same-size
 * siblings are adjacent in the cycle, so stepping visits them before another size.
 * `id` itself when it has no siblings or is unknown.
 */
export function siblingOf(id: string, step: 1 | -1): string {
  const cycle = familyCycle(id);
  const at = cycle.findIndex((e) => e.id === id);
  if (at < 0 || cycle.length < 2) return id;
  return cycle[(at + step + cycle.length) % cycle.length].id;
}

/** The members of the family keyed `key` (as `familyKeyOf` gives it), in cycle order; none for an unknown key. */
export function familyOfKey(key: string): CatalogEntry[] {
  return current().families.get(key) ?? [];
}

/** Where `id` sits in the cycle `siblingOf` steps through, 1-based: the dock's "2 / 9". */
export function familyPosition(id: string): { index: number; count: number } {
  const cycle = familyCycle(id);
  return { index: cycle.findIndex((e) => e.id === id) + 1, count: cycle.length };
}

/**
 * Every placeable prop: `object` entries that are neither cave band kit rock nor a
 * piece of a wall set. The cave band kit is walked along floor rings, never stamped; a
 * band set's own props (tagged `prop`) are.
 */
export function propEntries(): CatalogEntry[] {
  const state = current();
  // A measured kit's band is its measured entries alone: anything else it ships is a prop.
  const inBand = (e: CatalogEntry, set: string): boolean =>
    state.bandSets.has(set) && !e.tags.includes('prop') && (!state.measuredBandSets.has(set) || !!e.band);
  state.props ??= (state.byType.get('object') ?? []).filter(
    (e) => !(e.set && (inBand(e, e.set) || state.wallSets.has(e.set))),
  );
  return state.props;
}

// One tuning for every set: all shipped bands are authored so 0.5 grid cells of
// visible content at the default width reads right. Per-set overrides can come
// back as manifest data if a future set needs them.
export interface WallSetDefaults {
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
}

export const WALL_SET_DEFAULTS: WallSetDefaults = {
  defaultWidth: 0.5,
  minWidth: 0.15,
  maxWidth: 1.5,
};

export function getWallSetDefaults(_setId: string): WallSetDefaults {
  return WALL_SET_DEFAULTS;
}

/**
 * How thick a band set's rock is as drawn, in cells: the opaque rock across the Cave Ink
 * straights averages 1.14 to 1.3 cells, and the door kit's jamb closes a wall 1.2 deep.
 */
export const BAND_DRAWN_WIDTH = 1.2;

/**
 * The size a band set's rock is laid at so it covers `width` cells across, as a stone
 * wall of that width does. The rock is scaled whole (a piece half as thick is half as
 * long), so the smallest widths stop at `minWidth`: below it the rock is grit and a
 * ring takes many times the pieces.
 */
export function bandScale(width: number): number {
  return Math.max(width, WALL_SET_DEFAULTS.minWidth) / BAND_DRAWN_WIDTH;
}

/** The wall width a measured kit is laid at its drawn size for: the default width. */
export const MEASURED_KIT_WIDTH = 0.5;

/**
 * The size `setId`'s band is laid at for a wall `width` cells wide. A measured kit
 * is drawn to span whole cells at the default width, so it is laid at 1 there and
 * grows with the width from that; any other set takes `bandScale`.
 */
export function bandSize(setId: string | undefined, width: number): number {
  if (!isMeasuredBandSet(setId)) return bandScale(width);
  return Math.max(width, WALL_SET_DEFAULTS.minWidth) / MEASURED_KIT_WIDTH;
}
