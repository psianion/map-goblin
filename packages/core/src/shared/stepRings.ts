// Steps drawn as rings inside a floor piece's outline, so it reads as steps rising toward the
// middle (engine/stepRingsRenderer.ts draws them). A look only: the piece's height and all the
// table reads stay as they are.

import type { StepRings } from './types';

export const STEP_COUNT_MAX = 12;
export const STEP_WIDTH_DEFAULT = 0.5;
export const STEP_WIDTH_RANGE = { min: 0.25, max: 2 } as const;
export const STEP_LINE_DEFAULT = 0.7;
export const STEP_SHADE_DEFAULT = 0.5;
export const STEP_LIFT_DEFAULT = 0.3;

const unit = (v: number | undefined, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);

/** Steps with every value present and in range. */
export type StepRingsLook = Required<StepRings>;

/** `steps` with its defaults filled in and every value kept to its range. */
export function stepRingsLook(steps: StepRings): StepRingsLook {
  const count = typeof steps.count === 'number' && Number.isFinite(steps.count) ? Math.round(steps.count) : 1;
  const width = typeof steps.width === 'number' && Number.isFinite(steps.width) ? steps.width : STEP_WIDTH_DEFAULT;
  return {
    count: Math.min(STEP_COUNT_MAX, Math.max(1, count)),
    width: Math.min(STEP_WIDTH_RANGE.max, Math.max(STEP_WIDTH_RANGE.min, width)),
    line: unit(steps.line, STEP_LINE_DEFAULT),
    shade: unit(steps.shade, STEP_SHADE_DEFAULT),
    lift: unit(steps.lift, STEP_LIFT_DEFAULT),
  };
}

/**
 * Stored steps as a file may hold them, kept to the ranges: themselves when they already are,
 * else a copy with each bad value at its nearest good one. Null for something that is no steps
 * at all.
 */
export function clampStepRings(steps: unknown): StepRings | null {
  if (!steps || typeof steps !== 'object' || Array.isArray(steps)) return null;
  const raw = steps as StepRings;
  const look = stepRingsLook(raw);
  const out: StepRings = { ...raw, count: look.count };
  const keys = ['width', 'line', 'shade', 'lift'] as const;
  for (const k of keys) if (raw[k] !== undefined) out[k] = look[k];
  return raw.count === out.count && keys.every((k) => raw[k] === out[k]) ? raw : out;
}
