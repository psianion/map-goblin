// Clear water: a piece with no texture of its own that tints the ground under it wherever that
// ground lies below its level ("rule A"): the Elevation level there plus every covering piece's
// Height (`groundAt`), the water piece's own Height among them. Depth is the level less the
// ground, shown by the ground itself (pits, dips, slope faces) seen through the water: shallow
// water is pale and see-through, deeper water a stronger tint and, as Clarity drops, more of a
// body colour of its own. engine/clearWaterRenderer.ts draws it, over every floor piece and the
// Elevation tops and edges. Always ground: never walled, never a room.
//
// The stored look keeps only what was set; every reader takes it through `clearWaterLook`, so
// a value out of range (a hand-edited file) draws as its nearest good one.

import type { Polygon } from '../types/geometry';
import type { AnyChild, ClearWater, ShapeChild } from './types';
import { pieceCovers, pieceOutline } from './pieces';
import { GROUND_HEIGHT_MAX, GROUND_HEIGHT_MIN, groundAt, groundHeightOf, hasPlateaus, layerPlateaus, plateausOf, unionShapes, type GroundLayer } from './plateaus';
import { patchArea } from './materialPatch';
import { clipper2Engine } from '../geometry/Clipper2Engine';

/** The tint new clear water takes. */
export const CLEAR_WATER_TINT = '#4DBDFF';
export const CLEAR_WATER_DEPTH = 1;
export const CLEAR_WATER_RIM_SHADE = 0.5;
export const CLEAR_WATER_RIM_WIDTH = 0.75;
export const CLEAR_WATER_LINES = 0.2;
export const CLEAR_WATER_LINE_SIZE = 2;
export const CLEAR_WATER_LINE_SOFTNESS = 0.6;
export const CLEAR_WATER_CLARITY = 1;

/** How wide the rim may be set, cells. */
export const RIM_WIDTH_RANGE = { min: 0.25, max: 3 } as const;
/** How far apart the lines may be set, cells. */
export const LINE_SIZE_RANGE = { min: 0.5, max: 6 } as const;
/** The highest seed a "new pattern" picks; any whole number from 0 draws. */
export const LINE_SEED_MAX = 9999;

/** The waters a Preset tile sets: colour, Clarity, rim and lines. */
export type WaterPreset = 'pool' | 'pond' | 'river' | 'swamp' | 'sea';

/** Each preset's look, in the order the tiles stand. Pool is the plain clear water of old. */
export const WATER_PRESETS: readonly { id: WaterPreset; label: string; tip: string; look: ClearWater }[] = [
  { id: 'pool', label: 'Pool', tip: 'Pool: clear blue, dark rim', look: { tint: CLEAR_WATER_TINT } },
  { id: 'pond', label: 'Pond', tip: 'Pond: pale, a deeper colour where it is deep', look: { tint: '#A8F0FF', clarity: 0.6, rimShade: 0, lines: 0.12, lineSize: 1.2, lineSoftness: 0.45 } },
  { id: 'river', label: 'River', tip: 'River: green-blue, fine lines', look: { tint: '#8FE0E6', clarity: 0.5, rimShade: 0, lines: 0.16, lineSize: 1, lineSoftness: 0.4 } },
  { id: 'swamp', label: 'Swamp', tip: 'Swamp: murky green, hardly see-through', look: { tint: '#B5C98A', clarity: 0.15, rimShade: 0.2, lines: 0.05, lineSize: 2.5, lineSoftness: 0.8 } },
  { id: 'sea', label: 'Sea', tip: 'Sea: deep blue, wide soft lines', look: { tint: '#5BB4F0', clarity: 0.3, rimShade: 0, lines: 0.22, lineSize: 3, lineSoftness: 0.75 } },
];

/** A preset's look, as new water stores it. */
export function presetLook(id: WaterPreset): ClearWater {
  return { ...(WATER_PRESETS.find((p) => p.id === id) ?? WATER_PRESETS[0]).look };
}

/** The preset a water's look is, by what a preset sets (colour, Clarity, rim and lines); null for a look of its own. */
export function presetOf(cw: ClearWater): WaterPreset | null {
  const look = clearWaterLook(cw);
  const keys = ['tint', 'depth', 'clarity', 'rimShade', 'rimWidth', 'lines', 'lineSize', 'lineSoftness'] as const;
  const same = (p: ClearWaterLook) => keys.every((k) => (k === 'tint' ? p.tint.toLowerCase() === look.tint.toLowerCase() : p[k] === look[k]));
  return WATER_PRESETS.find((p) => same(clearWaterLook(p.look)))?.id ?? null;
}

/** The Clarity an older map's deep water texture converts at: a pond, but less see-through. */
export const DEEP_POND_CLARITY = 0.3;

/** Clear water's stored shore that means the pack's dirt shore. On clear water an absent shore means none. */
export const SHORE_DEFAULT = 'default';

const unit = (v: number | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
const within = (v: number | undefined, fallback: number, r: { min: number; max: number }): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : fallback;
const seedOf = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
/** A stored level kept to the ground's range; absent (or broken) is automatic. */
const levelOf = (v: number | undefined): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(GROUND_HEIGHT_MAX, Math.max(GROUND_HEIGHT_MIN, v)) : undefined;

/** A clear water look with every value present and in range; `level` stays absent while automatic. */
export type ClearWaterLook = Required<Omit<ClearWater, 'level'>> & Pick<ClearWater, 'level'>;

/** `cw` with its defaults filled in and every value kept to its range. */
export function clearWaterLook(cw: ClearWater): ClearWaterLook {
  const look: ClearWaterLook = {
    tint: isHex(cw.tint) ? cw.tint : CLEAR_WATER_TINT,
    depth: unit(cw.depth, CLEAR_WATER_DEPTH),
    rimShade: unit(cw.rimShade, CLEAR_WATER_RIM_SHADE),
    rimWidth: within(cw.rimWidth, CLEAR_WATER_RIM_WIDTH, RIM_WIDTH_RANGE),
    lines: unit(cw.lines, CLEAR_WATER_LINES),
    lineSize: within(cw.lineSize, CLEAR_WATER_LINE_SIZE, LINE_SIZE_RANGE),
    lineSoftness: unit(cw.lineSoftness, CLEAR_WATER_LINE_SOFTNESS),
    lineSeed: seedOf(cw.lineSeed),
    clarity: unit(cw.clarity, CLEAR_WATER_CLARITY),
  };
  const level = levelOf(cw.level);
  if (level !== undefined) look.level = level;
  return look;
}

/**
 * A stored look as a file may hold it, kept to the ranges: itself when it already is, else a
 * copy with each bad value at its nearest good one (a missing or broken tint takes the default,
 * a broken level goes back to automatic). Null for something that is no look at all.
 */
export function clampClearWater(cw: unknown): ClearWater | null {
  if (!cw || typeof cw !== 'object' || Array.isArray(cw)) return null;
  const raw = cw as ClearWater;
  const look = clearWaterLook(raw);
  const out: ClearWater = { ...raw, tint: look.tint };
  const keys = ['depth', 'rimShade', 'rimWidth', 'lines', 'lineSize', 'lineSoftness', 'lineSeed', 'clarity', 'level'] as const;
  for (const k of keys) {
    if (raw[k] === undefined) continue;
    if (look[k] === undefined) delete out[k];
    else out[k] = look[k];
  }
  return keys.every((k) => raw[k] === out[k]) && raw.tint === out.tint ? raw : out;
}

/** '#rrggbb' as three channels, 0 to 255. */
function channels(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1, 7), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (c: readonly number[]): string => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;

/**
 * What everything under the water is multiplied by: the tint moved toward white by what the
 * depth and the piece's opacity leave of it. As 0xrrggbb.
 */
export function waterMultiplyColor(look: Pick<ClearWaterLook, 'tint' | 'depth'>, opacity = 1): number {
  const k = look.depth * Math.min(1, Math.max(0, opacity));
  const [r, g, b] = channels(look.tint).map((c) => 255 - (255 - c) * k);
  return (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b);
}

/** The rim's colour: the tint darkened to a deep blue of its own hue, never black. As 0xrrggbb. */
export function rimColor(tint: string): number {
  const [r, g, b] = channels(tint).map((c) => Math.round(c * 0.22));
  return (r << 16) | (g << 8) | b;
}

/** The lines' colour: the tint washed most of the way to white, so they read pale. As 0xrrggbb. */
export function lineColor(tint: string): number {
  const [r, g, b] = channels(tint).map((c) => Math.round(c + (255 - c) * 0.65));
  return (r << 16) | (g << 8) | b;
}

// ─── Depth and colour ──────────────────────────────────────

/** Water this deep, squares, shows the plain tint: what the automatic level leaves over flat ground. */
export const PLAIN_DEPTH = 0.5;
/** Water this deep, squares, and deeper takes its full deep tint and body colour. */
export const FULL_DEPTH = 2;

/** How much of the deep look water `depth` squares deep takes, 0 to 1: none up to PLAIN_DEPTH, all from FULL_DEPTH. */
export function depthStrength(depth: number): number {
  const t = Math.min(1, Math.max(0, (depth - PLAIN_DEPTH) / (FULL_DEPTH - PLAIN_DEPTH)));
  return t * Math.sqrt(t);
}

/** How much of the deep tint's darkening Clarity 1 and Clarity 0 water reach. */
const DEEP_TINT = { clear: 0.8, murky: 1 } as const;
/** How much body colour the deepest water shows at Clarity 1 and at Clarity 0. */
const DEEP_BODY = { clear: 0.25, murky: 0.85 } as const;
/** The constant wash of the tint below Clarity 1, at Clarity 0: one blue over pale and dark ground alike. */
const WASH = 0.15;

/**
 * The water's colour at a depth, written into `out` as seven numbers 0 to 1: what the ground
 * is multiplied by (r, g, b), then the body colour laid over that (r, g, b) and its opacity.
 * Water PLAIN_DEPTH deep at Clarity 1 is the plain multiply of old and no body at all.
 */
export type WaterShader = (depth: number, out: Float32Array | number[]) => void;

/** The shader for a look: its colours worked out once, so a texel costs a few multiplies. */
export function waterShader(look: ClearWaterLook): WaterShader {
  const t = channels(look.tint).map((c) => c / 255);
  const base = t.map((c) => 1 - (1 - c) * look.depth);
  // Deep water's multiply goes on darkening by the tint, never to black.
  const deepen = t.map((c) => 1 - c * 0.8);
  const body = t.map((c) => 0.42 * c ** 4);
  const tintK = DEEP_TINT.clear + (DEEP_TINT.murky - DEEP_TINT.clear) * (1 - look.clarity);
  const share = DEEP_BODY.clear + (DEEP_BODY.murky - DEEP_BODY.clear) * (1 - look.clarity);
  const wash = WASH * (1 - look.clarity) * look.depth;
  return (depth, out) => {
    const s = depthStrength(depth);
    const bodyA = s * share * look.depth;
    // The wash under the body colour, as one layer: its opacity, and its colour unmultiplied.
    const a = 1 - (1 - wash) * (1 - bodyA);
    for (let c = 0; c < 3; c++) {
      out[c] = base[c] * (1 - s * tintK * deepen[c]);
      out[3 + c] = a > 0 ? (body[c] * bodyA + t[c] * wash * (1 - bodyA)) / a : 0;
    }
    out[6] = a;
  };
}

// ─── The ground under the water ────────────────────────────

/** A part of the ground under a water piece, at one height. */
export interface GroundPart {
  rings: Polygon[];
  ground: number;
}

/** What a clear water piece stands over, worked out once per piece and per ground under it. */
export interface WaterGround {
  /** The piece's own region (`pieceOutline`). */
  outline: Polygon[];
  /** The surface height: the stored level, else the lowest ground along its edge, half a square over that where nothing under it lies lower. */
  level: number;
  /** The ground under the outline in parts, each at one height. */
  parts: GroundPart[];
  /** Where the ground lies below the level: the outline itself when it is wet throughout. */
  wet: Polygon[];
  /** The one depth of every wet part, or null where the depth changes. */
  depth: number | null;
}

/** A part this small, square cells, is no part. */
const SLIVER = 1e-6;

type Box = [number, number, number, number];

const boxes = new WeakMap<ShapeChild, Box>();

function boxOf(shape: ShapeChild): Box {
  let b = boxes.get(shape);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const r of pieceOutline(shape)) {
      for (const [x, y] of r) {
        if (x < b[0]) b[0] = x;
        if (y < b[1]) b[1] = y;
        if (x > b[2]) b[2] = x;
        if (y > b[3]) b[3] = y;
      }
    }
    boxes.set(shape, b);
  }
  return b;
}

const meets = (a: Box, b: Box): boolean => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];

/** The other visible pieces with a height whose box meets the water's: what may raise or sink its ground. */
function reliefsUnder(layer: GroundLayer, water: ShapeChild): ShapeChild[] {
  const box = boxOf(water);
  return layer.children.filter(
    (c): c is ShapeChild => c !== water && c.childType === 'shape' && c.visible !== false && c.contours.length > 0 && groundHeightOf(c.height) !== 0 && meets(box, boxOf(c)),
  );
}

/** Each part split where `rings` covers it, the covered side raised by `height`. */
function splitBy(parts: GroundPart[], rings: Polygon[], height: number): GroundPart[] {
  const out: GroundPart[] = [];
  for (const p of parts) {
    const inside = clipper2Engine.intersection(p.rings, rings);
    if (patchArea(inside) <= SLIVER) {
      out.push(p);
      continue;
    }
    out.push({ rings: inside, ground: p.ground + height });
    const rest = clipper2Engine.difference(p.rings, rings);
    if (patchArea(rest) > SLIVER) out.push({ rings: rest, ground: p.ground });
  }
  return out;
}

/** The ground under `outline` in parts: the Elevation's levels, then every other piece with a height added where it covers. */
function groundParts(layer: GroundLayer, water: ShapeChild, outline: Polygon[], reliefs: readonly ShapeChild[]): GroundPart[] {
  let parts: GroundPart[] = [{ rings: outline, ground: 0 }];
  if (hasPlateaus(layer)) {
    parts = [];
    let rest = outline;
    for (const band of layerPlateaus(layer).bands) {
      if (band.surface.length === 0) continue;
      const at = clipper2Engine.intersection(outline, band.surface);
      if (patchArea(at) > SLIVER) parts.push({ rings: at, ground: band.height });
      rest = clipper2Engine.difference(rest, band.surface);
    }
    if (patchArea(rest) > SLIVER) parts.push({ rings: rest, ground: 0 });
  }
  for (const c of reliefs) {
    let rings = unionShapes([c]);
    // A patch kept to the floors stands only where the floor is.
    if (c.keptToFloors && layer.mergedFloor && layer.mergedFloor.length > 0) rings = clipper2Engine.intersection(rings, layer.mergedFloor);
    if (rings.length > 0) parts = splitBy(parts, rings, groundHeightOf(c.height));
  }
  // The water's own Height adds to the ground everywhere under it: a piece of -1 is its own sunk bed.
  const own = groundHeightOf(water.height);
  return own === 0 ? parts : parts.map((p) => ({ ...p, ground: p.ground + own }));
}

/** How far in from a water piece's outline its ground still counts as its edge, square cells. */
const BRIM_REACH = 0.05;

/** The lowest ground along the outline's own edge, where the water would spill: an island or a raised patch inside it is left out. */
function brimOf(outline: Polygon[], parts: readonly GroundPart[]): number {
  const edge = clipper2Engine.difference(outline, clipper2Engine.inflate(outline, -BRIM_REACH));
  let brim = Infinity;
  for (const p of parts) {
    if (p.ground < brim && patchArea(clipper2Engine.intersection(p.rings, edge)) > SLIVER) brim = p.ground;
  }
  return brim === Infinity ? Math.min(...parts.map((p) => p.ground)) : brim;
}

/** Kept per piece's contours (immer keeps them while the outline is the same). */
const grounds = new WeakMap<object, { deps: readonly unknown[]; value: WaterGround }>();

/**
 * The ground under a clear water piece, its level and where it is wet. Kept per piece and
 * worked out again only when its outline, Height or level, the Elevation or a piece with a
 * height near it changes: a change of its colour or lines keeps it.
 */
export function waterGround(layer: GroundLayer, water: ShapeChild): WaterGround {
  const reliefs = reliefsUnder(layer, water);
  const plateaus = hasPlateaus(layer) ? plateausOf(layer) : [];
  const stored = water.clearWater ? clearWaterLook(water.clearWater).level : undefined;
  const deps = [water.tangents, water.transform, water.height, stored, ...plateaus, ...reliefs, reliefs.some((c) => c.keptToFloors) ? layer.mergedFloor : null];
  const hit = grounds.get(water.contours);
  if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) return hit.value;

  const outline = pieceOutline(water);
  const parts = outline.length > 0 ? groundParts(layer, water, outline, reliefs) : [];
  // Without Clipper nothing splits: the ground under the piece's middle stands for all of it.
  if (parts.length === 0 && outline.length > 0) parts.push({ rings: outline, ground: groundHeightOf(water.height) });
  let lo = Infinity;
  for (const p of parts) lo = Math.min(lo, p.ground);
  // Fill to the brim: the lowest ground along its own edge, where it would spill, or half a square over that where nothing under it lies lower.
  const brim = parts.length > 1 && stored === undefined ? brimOf(outline, parts) : lo;
  const level = stored ?? (parts.length === 0 ? PLAIN_DEPTH : lo < brim ? brim : brim + PLAIN_DEPTH);
  const wetParts = parts.filter((p) => p.ground < level);
  const wet =
    wetParts.length === parts.length ? outline : wetParts.length === 0 ? [] : wetParts.length === 1 ? wetParts[0].rings : clipper2Engine.union(wetParts.flatMap((p) => p.rings), []);
  const depth = wetParts.length > 0 && wetParts.every((p) => p.ground === wetParts[0].ground) ? level - wetParts[0].ground : null;
  const value: WaterGround = { outline, level, parts, wet, depth };
  grounds.set(water.contours, { deps, value });
  return value;
}

/** A layer's clear water pieces that draw, topmost first; kept per children array (immer hands out a new one on any change). */
const watersByChildren = new WeakMap<readonly AnyChild[], ShapeChild[]>();
export function clearWatersOf(children: readonly AnyChild[]): ShapeChild[] {
  let hit = watersByChildren.get(children);
  if (!hit) {
    hit = children.filter((c): c is ShapeChild => c.childType === 'shape' && c.visible !== false && !!c.clearWater).reverse();
    watersByChildren.set(children, hit);
  }
  return hit;
}

/** Whether `water` is wet at a point: inside its outline, over ground below its level. */
export function clearWaterWetAt(layer: GroundLayer, water: ShapeChild, x: number, y: number): boolean {
  return !!water.clearWater && pieceCovers(water, x, y) && waterGround(layer, water).level > groundAt(layer, x, y);
}

/**
 * The tint a below-water prop draws with: its own tint multiplied by the colour of the topmost
 * clear water (`waters`, topmost first) that is wet under its centre, at the depth there, as
 * strongly as that water's opacity applies it. Null where no clear water is wet under it.
 */
export function clearWaterPropTint(tint: string, layer: GroundLayer, waters: readonly ShapeChild[], x: number, y: number): string | null {
  for (const water of waters) {
    if (!water.clearWater || !pieceCovers(water, x, y)) continue;
    const depth = waterGround(layer, water).level - groundAt(layer, x, y);
    if (depth <= 0) continue;
    const shade = [0, 0, 0, 0, 0, 0, 0];
    waterShader(clearWaterLook(water.clearWater))(depth, shade);
    const opacity = Math.min(1, Math.max(0, water.opacity ?? 1));
    // A tint can only darken: the body colour stands in for the light it would lay over the prop.
    const by = [0, 1, 2].map((c) => 1 - (1 - (shade[c] * (1 - shade[6]) + shade[3 + c] * shade[6])) * opacity);
    const own = isHex(tint.slice(0, 7)) ? channels(tint.slice(0, 7)) : [255, 255, 255];
    return toHex(own.map((c, i) => c * by[i]));
  }
  return null;
}
