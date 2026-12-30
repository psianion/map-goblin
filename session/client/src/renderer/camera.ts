// Bringing one thing on the map into view.
//
// The runner's camera *is* `stage.position` / `stage.scale` (renderLoop step 1), so framing
// a point is arithmetic plus a tween. Nothing here touches the wire: a DM framing a door
// moves their own screen and nobody else's, which is the only way a "jump to it" control can
// be safe at a shared table.

import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { prefersReducedMotion } from '../session/motion';
import { clearArea, clearCentre } from './clearArea';

/** Long enough to read as travel, short enough that nobody waits for it (PRODUCT §motion). */
export const FRAME_MS = 200;
/** The editor's own zoom ceiling, so the runner never parks somewhere canvas cannot. */
export const MAX_ZOOM = 100;
/** Under this a door mark is a few pixels wide — framing one has to be worth the trip. */
const CLOSE_ZOOM = 28;

/** Ease-out exponential: off the mark at once, glides to a stop. */
export const easeOutExpo = (t: number): number => (t >= 1 ? 1 : 1 - 2 ** (-10 * t));

let pending = 0;

/**
 * Bring a world point to the middle of the clear area (above the dock), zooming in only if the current zoom is too far out
 * to see what is there. Zooming *out* is never done for you — whoever chose this zoom chose
 * it. Reduced motion cuts straight to the destination, per PRODUCT §A11y.
 */
export function frameWorldPoint(x: number, y: number): void {
  const engine = getEngineSingleton()?.engine;
  if (!engine) return;

  const stage = engine.stage();
  const start = clearCentre(engine);
  const fromZoom = stage.scale.x;
  const toZoom = Math.min(MAX_ZOOM, Math.max(fromZoom, CLOSE_ZOOM));
  // Interpolate the *centre* rather than the stage offset: zoom and pan then stay in step
  // and the target never drifts across the screen mid-flight.
  const fromX = (start.x - stage.position.x) / fromZoom;
  const fromY = (start.y - stage.position.y) / fromZoom;

  const at = (e: number): void => {
    const zoom = fromZoom + (toZoom - fromZoom) * e;
    // Read as it flies: a dock that opens or folds on the way moves the middle.
    const middle = clearCentre(engine);
    stage.scale.set(zoom);
    stage.position.set(middle.x - (fromX + (x - fromX) * e) * zoom, middle.y - (fromY + (y - fromY) * e) * zoom);
  };

  cancelAnimationFrame(pending);
  if (prefersReducedMotion()) {
    at(1);
    return;
  }

  const started = performance.now();
  const step = (): void => {
    const t = (performance.now() - started) / FRAME_MS;
    at(easeOutExpo(Math.min(t, 1)));
    if (t < 1) pending = requestAnimationFrame(step);
  };
  step();
}

/** A walking token this close to the edge of the clear area, in squares, brings the camera along. */
const EDGE_CELLS = 2;

/**
 * Slide just far enough that a world point is not within two squares of the clear area's edge.
 * The zoom stays as it is, and a point well inside moves nothing.
 */
export function keepInView(x: number, y: number): void {
  const engine = getEngineSingleton()?.engine;
  if (!engine) return;

  const stage = engine.stage();
  const { top, width, height } = clearArea(engine);
  const zoom = stage.scale.x;
  const fromX = stage.position.x;
  const fromY = stage.position.y;
  /** How far a screen position is past the margin; an area too small for both margins has its middle for one. */
  const past = (at: number, start: number, size: number): number => {
    const margin = Math.min(EDGE_CELLS * zoom, size / 2);
    return at - Math.min(start + size - margin, Math.max(start + margin, at));
  };
  const dx = past(fromX + x * zoom, 0, width);
  const dy = past(fromY + y * zoom, top, height);
  if (dx === 0 && dy === 0) return;

  const at = (e: number): void => {
    stage.position.set(fromX - dx * e, fromY - dy * e);
  };

  cancelAnimationFrame(pending);
  if (prefersReducedMotion()) {
    at(1);
    return;
  }

  const started = performance.now();
  const step = (): void => {
    const t = (performance.now() - started) / FRAME_MS;
    at(easeOutExpo(Math.min(t, 1)));
    if (t < 1) pending = requestAnimationFrame(step);
  };
  step();
}

/** Stop whatever flight is under way, where it is. */
export const cancelFlight = (): void => cancelAnimationFrame(pending);

/** A view of the map: the world point in its middle, and the zoom. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

/** The view that shows a rectangle whole, no closer than `closest` and no wider than `floor`. */
export function fitView(engine: RenderEngine, b: { x: number; y: number; w: number; h: number }, floor = 0, closest = MAX_ZOOM): View {
  const { width, height } = engine.viewport();
  const zoom = Math.min(closest, Math.max(floor, Math.min(width / Math.max(b.w, 1), height / Math.max(b.h, 1))));
  return { x: b.x + b.w / 2, y: b.y + b.h / 2, zoom };
}

/** Slow off the mark, slow to land. */
const easeInOutCubic = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

/**
 * Fly to a view that shows a rectangle whole: the centre and the zoom together, the zoom on a log
 * scale so it closes in at an even pace. Under reduced motion, or in no time, it is a cut.
 */
export function flyTo(bounds: { x: number; y: number; w: number; h: number }, ms: number, floor = 0, closest = MAX_ZOOM): void {
  const engine = getEngineSingleton()?.engine;
  if (!engine) return;
  const stage = engine.stage();
  const to = fitView(engine, bounds, floor, closest);
  const fromZoom = stage.scale.x;
  const start = engine.viewport();
  const fromX = (start.width / 2 - stage.position.x) / fromZoom;
  const fromY = (start.height / 2 - stage.position.y) / fromZoom;

  const at = (e: number): void => {
    const { width, height } = engine.viewport();
    const zoom = fromZoom * (to.zoom / fromZoom) ** e;
    stage.scale.set(zoom);
    stage.position.set(width / 2 - (fromX + (to.x - fromX) * e) * zoom, height / 2 - (fromY + (to.y - fromY) * e) * zoom);
  };

  cancelAnimationFrame(pending);
  if (ms <= 0 || prefersReducedMotion()) {
    at(1);
    return;
  }

  const started = performance.now();
  const step = (): void => {
    const t = (performance.now() - started) / ms;
    at(easeInOutCubic(Math.min(t, 1)));
    if (t < 1) pending = requestAnimationFrame(step);
  };
  step();
}

/**
 * Where a world point sits on the map element right now, in CSS pixels from its top-left.
 * Null before the engine exists. Anchoring chrome to a token or a door reads this every
 * frame it is open, so it stays a pure read with no allocation beyond the result.
 */
export function worldToScreen(x: number, y: number): { x: number; y: number } | null {
  const engine = getEngineSingleton()?.engine;
  if (!engine) return null;
  const stage = engine.stage();
  return { x: stage.position.x + x * stage.scale.x, y: stage.position.y + y * stage.scale.y };
}
