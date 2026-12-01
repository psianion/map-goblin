// The scene-change clouds as a clock: idle → closing → shut → opening → idle. Pure, so every
// rule the table leans on (the new scene waits for shut, the clouds part only on ready) can be
// checked without a screen. `controller.ts` runs it; nothing here schedules anything.

/** How long the clouds take to close and to part, and the reduced-motion fade's two halves. */
export const CLOSE_MS = 1100;
export const OPEN_MS = 1500;
export const PLAIN_CLOSE_MS = 300;
export const PLAIN_OPEN_MS = 400;

export type Phase = 'idle' | 'closing' | 'shut' | 'opening';

export interface Curtain {
  phase: Phase;
  /** The cover the phase's ramp starts from: a reversal starts part-way, not from the end. */
  from: number;
  /** When the ramp began, ms. An opening may be dated ahead, holding the clouds shut till then. */
  at: number;
  /** How long the ramp runs, ms. */
  ms: number;
  /** The scene the clouds wait on; null while none is picked yet (a first join). */
  target: string | null;
  /** That scene is in and drawn. Only an opening acts on it, at shut. */
  ready: boolean;
  /** Reduced motion, or no WebGL2: a flat fade in the look's base colour, on the short timings. */
  plain: boolean;
}

export const IDLE: Curtain = { phase: 'idle', from: 0, at: 0, ms: 0, target: null, ready: false, plain: false };

/** 6t⁵ − 15t⁴ + 10t³: still at both ends, so the bank neither jolts off nor slams shut. */
export const smootherstep = (t: number): number => {
  const x = Math.min(1, Math.max(0, t));
  return x * x * x * (x * (x * 6 - 15) + 10);
};

const progress = (c: Curtain, now: number): number => (c.ms <= 0 ? (now >= c.at ? 1 : 0) : (now - c.at) / c.ms);

/** How much of the screen the clouds hold, 0..1. */
export function coverAt(c: Curtain, now: number): number {
  switch (c.phase) {
    case 'idle':
      return 0;
    case 'shut':
      return 1;
    case 'closing':
      return c.from + (1 - c.from) * smootherstep(progress(c, now));
    case 'opening':
      return c.from * (1 - smootherstep(progress(c, now)));
  }
}

/** A first join: the clouds are shut before anything is drawn under them. */
export const startShut = (target: string | null, now: number, plain: boolean): Curtain => ({
  phase: 'shut',
  from: 1,
  at: now,
  ms: 0,
  target,
  ready: false,
  plain,
});

/**
 * The table is moving to `target`: close over whatever is on screen. Already closing or shut, the
 * clouds only take the new target and forget any ready they had, since that was another scene's.
 * Opening, they turn back from where they are, over the share of the close that is left.
 */
export function close(c: Curtain, target: string, now: number, plain: boolean): Curtain {
  switch (c.phase) {
    case 'idle':
      return { phase: 'closing', from: 0, at: now, ms: plain ? PLAIN_CLOSE_MS : CLOSE_MS, target, ready: false, plain };
    case 'closing':
    case 'shut':
      return { ...c, target, ready: false };
    case 'opening': {
      const from = coverAt(c, now);
      return { phase: 'closing', from, at: now, ms: (plain ? PLAIN_CLOSE_MS : CLOSE_MS) * (1 - from), target, ready: false, plain };
    }
  }
}

/**
 * `sceneId` is in and drawn. Shut on that scene, the clouds part — no earlier than `holdUntil`, so
 * a look still blending finishes under full cover. Still closing, it is noted for when they shut.
 * Any other scene, or any other phase, changes nothing.
 */
export function ready(c: Curtain, sceneId: string, now: number, holdUntil = now): Curtain {
  if (c.target !== sceneId) return c;
  if (c.phase === 'closing') return { ...c, ready: true };
  if (c.phase !== 'shut') return c;
  return { ...c, phase: 'opening', from: 1, at: Math.max(now, holdUntil), ms: c.plain ? PLAIN_OPEN_MS : OPEN_MS, ready: false };
}

/** Move the phases on with the clock: a close that has run its course is shut, an opening idle. */
export function step(c: Curtain, now: number): Curtain {
  if (c.phase === 'closing' && progress(c, now) >= 1) {
    const shut: Curtain = { ...c, phase: 'shut', from: 1, at: c.at + c.ms, ms: 0, ready: false };
    return c.ready && c.target !== null ? ready(shut, c.target, now) : shut;
  }
  if (c.phase === 'opening' && progress(c, now) >= 1) return IDLE;
  return c;
}

/** When the clouds next change phase on their own, or null when only an outside call moves them. */
export function nextChangeAt(c: Curtain): number | null {
  return c.phase === 'closing' || c.phase === 'opening' ? c.at + c.ms : null;
}
