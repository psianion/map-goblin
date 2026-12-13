import { useSyncExternalStore } from 'react';
import { useStore } from '@dnd/core/src/store/store';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';

/**
 * How sharp the table's canvas draws, chosen per device in View → Picture. Every full-screen
 * pass costs four times as much at 2x as at 1x, so a weak laptop on a Retina screen runs the
 * table far smoother a step down. Auto starts sharp and steps down by itself when the table
 * keeps running slow, past 1x down to 0.5x. Sharp (the top), Fast (1x) and Low (0.5x, for the
 * weakest devices) each hold one level.
 */
export const PICTURE_CHOICES = ['auto', 'sharp', 'fast', 'low'] as const;
export type PictureChoice = (typeof PICTURE_CHOICES)[number];

/** Sharpness never goes above this in any mode. */
export const TOP_RESOLUTION = 2;
/** Where Auto may step down to, highest first. */
const STEPS = [1.5, 1, 0.75, 0.5] as const;

const KEY = 'gg.table.picture';
const listeners = new Set<() => void>();

export function readPictureChoice(): PictureChoice {
  try {
    const v = localStorage.getItem(KEY);
    return (PICTURE_CHOICES as readonly (string | null)[]).includes(v) ? (v as PictureChoice) : 'auto';
  } catch {
    return 'auto';
  }
}

export function applyPictureChoice(choice: PictureChoice): void {
  try {
    localStorage.setItem(KEY, choice);
  } catch {
    /* private mode: the choice lasts the session */
  }
  for (const l of listeners) l();
}

function onPictureChoice(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function usePictureChoice(): PictureChoice {
  return useSyncExternalStore(onPictureChoice, readPictureChoice, () => 'auto' as PictureChoice);
}

/** The cap a choice starts at: Low draws at 0.5x, Fast at 1x, Sharp and Auto at the top. */
export function capFor(choice: PictureChoice): number {
  if (choice === 'low') return 0.5;
  return choice === 'fast' ? 1 : TOP_RESOLUTION;
}

// ── The Auto step-down rule ─────────────────────────────────────────────────

export const WINDOW_MS = 1000;
/** A window with fewer drawn frames than this is the table at rest: it says nothing about speed. */
export const DRAWING_FRAMES = 10;
/** A drawing window with fewer ticks than this ran slow. */
export const SLOW_TICKS = 40;
/** Slow drawing windows in a row that step the sharpness down. */
export const SLOW_WINDOWS = 3;
/** After a map load or a step, the numbers are the load's or the step's, not the table's. */
export const QUIET_MS = 5000;

export interface RuleState {
  /** Slow drawing windows in a row. */
  streak: number;
  /** Windows that overlap the time before this are ignored. */
  quietUntil: number;
  /** The core store's `terrainSplats.rev` last seen: it moves on every map load. */
  mapRev: number;
}

/** One second of the table, as the rule reads it. */
export interface WindowCounts {
  /** When the window ended (ms, same clock as `quietUntil`). */
  at: number;
  ticks: number;
  drawn: number;
  hidden: boolean;
  mapRev: number;
  /** The canvas's resolution now. */
  resolution: number;
}

export function startRule(mapRev: number): RuleState {
  return { streak: 0, quietUntil: -Infinity, mapRev };
}

/** The next level down from `resolution`, or null when there is none (0.5x is the floor). */
export function nextResolution(resolution: number): number | null {
  for (const step of STEPS) if (step < resolution) return step;
  return null;
}

/** Read one window. `stepTo` is the cap to step down to, or null to stay. */
export function judgeWindow(state: RuleState, w: WindowCounts): { state: RuleState; stepTo: number | null } {
  const next = nextResolution(w.resolution);
  if (next === null) return { state, stepTo: null };
  const quietUntil = w.mapRev !== state.mapRev ? Math.max(state.quietUntil, w.at + QUIET_MS) : state.quietUntil;
  const base = { ...state, quietUntil, mapRev: w.mapRev };
  if (w.hidden || w.at - WINDOW_MS < quietUntil) return { state: { ...base, streak: 0 }, stepTo: null };
  if (w.drawn < DRAWING_FRAMES) return { state: base, stepTo: null };
  if (w.ticks >= SLOW_TICKS) return { state: { ...base, streak: 0 }, stepTo: null };
  const streak = base.streak + 1;
  if (streak < SLOW_WINDOWS) return { state: { ...base, streak }, stepTo: null };
  return { state: { ...base, streak: 0, quietUntil: w.at + QUIET_MS }, stepTo: next };
}

/**
 * Put the saved choice on the engine and follow it. With `watch` (every table but the players'
 * view page, whose ticker does not run on its own) Auto also reads the table once a second and
 * steps the sharpness down when it keeps running slow. The step is never saved: each page load
 * starts sharp again.
 */
export function mountPictureQuality(engine: RenderEngine, { watch }: { watch: boolean }): () => void {
  const mapRev = (): number => useStore.getState().terrainSplats.rev;
  let choice = readPictureChoice();
  let state = startRule(mapRev());
  engine.setMaxResolution(capFor(choice));

  const unsubscribe = onPictureChoice(() => {
    const next = readPictureChoice();
    if (next === choice) return;
    choice = next;
    engine.setMaxResolution(capFor(choice));
    state = startRule(mapRev());
  });
  if (!watch) return unsubscribe;

  // The only thing added per tick: a count.
  let ticks = 0;
  const count = (): void => {
    ticks++;
  };
  const ticker = engine.ticker();
  ticker.add(count);
  let drawnFrom = engine.drawnFrames();
  const timer = setInterval(() => {
    const drawnNow = engine.drawnFrames();
    const w: WindowCounts = {
      at: performance.now(),
      ticks,
      drawn: drawnNow - drawnFrom,
      hidden: document.hidden,
      mapRev: mapRev(),
      resolution: engine.viewport().dpr,
    };
    ticks = 0;
    drawnFrom = drawnNow;
    if (choice !== 'auto') return;
    const judged = judgeWindow(state, w);
    state = judged.state;
    if (judged.stepTo !== null) engine.setMaxResolution(judged.stepTo);
  }, WINDOW_MS);

  return () => {
    clearInterval(timer);
    ticker.remove(count);
    unsubscribe();
  };
}
