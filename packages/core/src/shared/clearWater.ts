// Clear water: a piece with no texture of its own that tints whatever lies under it in its
// layer's stack (the floor, its ink, the lower steps of a platform), with a dark rim just inside
// its outline and pale lines over the surface (engine/clearWaterRenderer.ts draws it). What is
// stacked above it is dry. Always ground: never walled, never a room.
//
// The stored look keeps only what was set; every reader takes it through `clearWaterLook`, so
// a value out of range (a hand-edited file) draws as its nearest good one.

import type { AnyChild, ClearWater, ShapeChild } from './types';
import { pieceCovers } from './pieces';

/** The tint new clear water takes. */
export const CLEAR_WATER_TINT = '#4DBDFF';
export const CLEAR_WATER_DEPTH = 1;
export const CLEAR_WATER_RIM_SHADE = 0.5;
export const CLEAR_WATER_RIM_WIDTH = 0.75;
export const CLEAR_WATER_LINES = 0.2;
export const CLEAR_WATER_LINE_SIZE = 2;
export const CLEAR_WATER_LINE_SOFTNESS = 0.6;

/** How wide the rim may be set, cells. */
export const RIM_WIDTH_RANGE = { min: 0.25, max: 3 } as const;
/** How far apart the lines may be set, cells. */
export const LINE_SIZE_RANGE = { min: 0.5, max: 6 } as const;
/** The highest seed a "new pattern" picks; any whole number from 0 draws. */
export const LINE_SEED_MAX = 9999;

const unit = (v: number | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);
const within = (v: number | undefined, fallback: number, r: { min: number; max: number }): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(r.max, Math.max(r.min, v)) : fallback;
const seedOf = (v: number | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0);
const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);

/** A clear water look with every value present and in range. */
export type ClearWaterLook = Required<ClearWater>;

/** `cw` with its defaults filled in and every value kept to its range. */
export function clearWaterLook(cw: ClearWater): ClearWaterLook {
  return {
    tint: isHex(cw.tint) ? cw.tint : CLEAR_WATER_TINT,
    depth: unit(cw.depth, CLEAR_WATER_DEPTH),
    rimShade: unit(cw.rimShade, CLEAR_WATER_RIM_SHADE),
    rimWidth: within(cw.rimWidth, CLEAR_WATER_RIM_WIDTH, RIM_WIDTH_RANGE),
    lines: unit(cw.lines, CLEAR_WATER_LINES),
    lineSize: within(cw.lineSize, CLEAR_WATER_LINE_SIZE, LINE_SIZE_RANGE),
    lineSoftness: unit(cw.lineSoftness, CLEAR_WATER_LINE_SOFTNESS),
    lineSeed: seedOf(cw.lineSeed),
  };
}

/**
 * A stored look as a file may hold it, kept to the ranges: itself when it already is, else a
 * copy with each bad value at its nearest good one (a missing or broken tint takes the default).
 * Null for something that is no look at all.
 */
export function clampClearWater(cw: unknown): ClearWater | null {
  if (!cw || typeof cw !== 'object' || Array.isArray(cw)) return null;
  const raw = cw as ClearWater;
  const look = clearWaterLook(raw);
  const out: ClearWater = { ...raw, tint: look.tint };
  const keys = ['depth', 'rimShade', 'rimWidth', 'lines', 'lineSize', 'lineSoftness', 'lineSeed'] as const;
  for (const k of keys) if (raw[k] !== undefined) out[k] = look[k];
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

/**
 * The tint a below-water prop draws with: its own tint multiplied by the topmost clear water
 * under its centre (`waters`, topmost first), as strongly as that water's depth and opacity
 * apply it. Null where no clear water is under it.
 */
export function clearWaterPropTint(tint: string, waters: readonly ShapeChild[], x: number, y: number): string | null {
  const water = waters.find((w) => pieceCovers(w, x, y));
  if (!water?.clearWater) return null;
  const by = waterMultiplyColor(clearWaterLook(water.clearWater), water.opacity ?? 1);
  const own = isHex(tint.slice(0, 7)) ? channels(tint.slice(0, 7)) : [255, 255, 255];
  const w = [(by >> 16) & 255, (by >> 8) & 255, by & 255];
  return toHex(own.map((c, i) => (c * w[i]) / 255));
}
