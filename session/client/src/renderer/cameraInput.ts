// Moving the camera by hand.
//
// The camera *is* `stage.position` / `stage.scale` (renderLoop step 1), so this is a thin
// input layer over that transform — no viewport library, no camera state of its own. Wheel
// and keys zoom, drag pans, and every gesture is local: nothing here touches the wire, so
// one seat moving its own screen can never move anybody else's.
//
// Ordering matters more than the arithmetic. Tokens and doors listen on the *canvas* in the
// capture phase and `stopPropagation()` when they take a press (modules/tokens/drag.ts,
// modules/doors/DoorRenderer.ts); this listens on the canvas's *parent* in the bubble phase,
// so a left press that arrives here is one nothing else claimed — the map itself.

import type { Container } from 'pixi.js';
import type { PixiRenderEngine } from '@dnd/core/src/engine/PixiRenderEngine';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { computeContentBounds } from '@dnd/core/src/shared/mapBounds';
import { lockedFrame } from '@dnd/core/src/shared/pieces';
import { useStore } from '@dnd/core/src/store/store';
import { useSessionStore } from '../session/store';
import { onDockResize } from '../shell/dock/dockSize';
import { frozenNow } from '../shell/pause';
import { MAX_ZOOM } from './camera';
import { clearArea, clearCentre, type ClearArea } from './clearArea';

/** The editor's zoom floor, and the floor here too when the map is small enough to clear it. */
const MIN_ZOOM = 10;
/** One wheel notch. The editor's factor, so a scene framed in canvas feels the same here. */
const WHEEL_STEP = 1.1;
/** One `+`/`-` press. Coarser than a notch — a key press should be worth making. */
const KEY_STEP = 1.25;
/** Fit leaves a little air around the map instead of butting it against the window's edges. */
const FIT_MARGIN = 0.9;

interface Extent {
  cx: number;
  cy: number;
  w: number;
  h: number;
}

/**
 * A player's camera frames what they have revealed, nothing more. Their layers are already
 * the server's cut, but `mapSettings.terrain.bounds` rides the document unredacted (the
 * splat bitmap needs it to draw the terrain inside revealed rooms) — so it must not feed a
 * player's fit, or one painted hill leaks the whole map's extent into their zoom floor.
 */
const isPlayerSeat = (): boolean => useSessionStore.getState().you?.role !== 'dm';

// ponytail: the bounds are recomputed per gesture rather than cached — a walk over
// mergedFloor's points, microseconds beside the frame it precedes, and a cache would have to
// be invalidated on every reveal. Cache it the day a map makes this show up in a profile.
function mapExtent(): Extent | null {
  const { layers, mapSettings } = useStore.getState();
  // Table fix pass F16: a sized map is its own frame. Art drawn past its edge is never shown
  // there, so it must not skew the fit either. The size is no secret: the player's copy is
  // stamped with the same frame.
  const sized = lockedFrame(mapSettings);
  if (sized) {
    return { cx: (sized.minX + sized.maxX) / 2, cy: (sized.minY + sized.maxY) / 2, w: sized.maxX - sized.minX, h: sized.maxY - sized.minY };
  }
  // `computeContentBounds` (not `computeMapWorldBounds`) on purpose: the latter answers an
  // empty map with a 10×10 box around the origin — a sensible default for an export, and a
  // trap for a camera, which must refuse to frame nothing rather than frame empty origin.
  // It measures the placed art as well as the floors, which is what a player seat needs:
  // redaction strips their document down to children, so the sprites are often the only
  // geometry there is and a floors-only fit would have nothing to frame.
  const b = computeContentBounds(layers, isPlayerSeat() ? null : (mapSettings.terrain?.bounds ?? null));
  if (!b || !Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) return null;
  return {
    cx: (b.minX + b.maxX) / 2,
    cy: (b.minY + b.maxY) / 2,
    // Collinear or single-point content would otherwise demand infinite zoom.
    w: Math.max(b.maxX - b.minX, 1),
    h: Math.max(b.maxY - b.minY, 1),
  };
}

/** The whole map as a rectangle of cells; null with nothing on it yet. */
export function mapRect(): { x: number; y: number; w: number; h: number } | null {
  const e = mapExtent();
  return e && { x: e.cx - e.w / 2, y: e.cy - e.h / 2, w: e.w, h: e.h };
}

const inputListeners = new Set<() => void>();
/** Told when the camera is moved by hand: a drag begins, the wheel, the keys, the zoom buttons. */
export function onCameraInput(listener: () => void): () => void {
  inputListeners.add(listener);
  return () => inputListeners.delete(listener);
}
export const cameraMoved = (): void => inputListeners.forEach((tell) => tell());

/** A press that moves less than this is a click, not a drag, px. */
const DRAG_PX = 3;

/** The clear area has its own air above and below, so there a map fills the whole height. */
const zoomThatFits = (e: Extent, { width, height, framed }: Pick<ClearArea, 'width' | 'height' | 'framed'>): number =>
  Math.min(MAX_ZOOM, (width / e.w) * FIT_MARGIN, (height / e.h) * (framed ? 1 : FIT_MARGIN));

/**
 * The zoom floor: far enough out to hold the whole map, and no further — past that you only
 * get a smaller map in more emptiness. A map small enough that fitting it means zooming *in*
 * keeps the editor's floor instead, so a single revealed room is never a locked camera. Never
 * above the zoom the camera is at: a step out must not zoom in after the dock folded.
 */
export function minZoom(engine: RenderEngine): number {
  const extent = mapExtent();
  if (!extent) return MIN_ZOOM;
  return Math.min(zoomThatFits(extent, clearArea(engine)), MIN_ZOOM, engine.stage().scale.x);
}

/** Where the last fit left the camera: still there, nobody has moved it since. */
let fitted: { x: number; y: number; zoom: number } | null = null;

const atLastFit = (stage: Container): boolean =>
  fitted !== null &&
  Math.abs(stage.position.x - fitted.x) < 0.5 &&
  Math.abs(stage.position.y - fitted.y) < 0.5 &&
  Math.abs(stage.scale.x / fitted.zoom - 1) < 1e-4;

/**
 * Centre the map in the clear area at the zoom that fits it. False when there is no geometry
 * yet: a player seat is handed a document stripped to what it has revealed, and the floor
 * union the bounds are measured from can arrive a beat after the document does. Framing on
 * nothing is what leaves a joining player parked at the default zoom over empty space.
 */
export function fitMap(engine: RenderEngine): boolean {
  const extent = mapExtent();
  if (!extent) return false;
  const zoom = zoomThatFits(extent, clearArea(engine));
  const centre = clearCentre(engine);
  const stage = engine.stage();
  stage.scale.set(zoom);
  stage.position.set(centre.x - extent.cx * zoom, centre.y - extent.cy * zoom);
  fitted = { x: stage.position.x, y: stage.position.y, zoom };
  return true;
}

/** The zoom `fitMap` would pick right now; null with nothing to frame. The zoom pill's 100%. */
export function fitZoom(engine: RenderEngine): number | null {
  const extent = mapExtent();
  return extent && zoomThatFits(extent, clearArea(engine));
}

/** A window dragged by its edge resizes every frame: the camera moves once it has rested this long. */
const RESIZE_REST_MS = 150;

/**
 * Keeps the camera with the clear area whenever that changes size: the dock opening or folding, and
 * the window. A camera still where the last fit put it is fitted again; one zoomed or panned since
 * keeps its zoom, and slides so what was in the middle of the clear area stays in its middle. One
 * move per change: at once for the dock, at the end of a burst for the window.
 */
export function followClearArea(engine: RenderEngine & Pick<PixiRenderEngine, 'onResize'>): () => void {
  let area = clearArea(engine);
  let rest: ReturnType<typeof setTimeout> | undefined;
  const follow = (): void => {
    clearTimeout(rest);
    const was = area;
    area = clearArea(engine);
    if (area.top === was.top && area.width === was.width && area.height === was.height) return;
    const { position } = engine.stage();
    if (atLastFit(engine.stage())) fitMap(engine);
    else position.set(position.x + (area.width - was.width) / 2, position.y + area.top - was.top + (area.height - was.height) / 2);
  };
  const stops = [
    onDockResize(follow),
    engine.onResize(() => {
      clearTimeout(rest);
      rest = setTimeout(follow, RESIZE_REST_MS);
    }),
    () => clearTimeout(rest),
  ];
  return () => stops.forEach((stop) => stop());
}

/** One `+` (1) or `-` (-1) step about the middle of the clear area: the keys and the zoom buttons. */
export function zoomStep(engine: RenderEngine, dir: 1 | -1): void {
  const { x, y } = clearCentre(engine);
  zoomAbout(engine.stage(), x, y, dir > 0 ? KEY_STEP : 1 / KEY_STEP, minZoom(engine), MAX_ZOOM);
}

/**
 * Scale about a point in viewport space, leaving the world point under it exactly where it
 * is. This is the whole of "zoom towards the cursor", which is why it is exported: it is the
 * one piece of arithmetic here that can be wrong without looking wrong.
 */
export function zoomAbout(
  stage: Container,
  sx: number,
  sy: number,
  factor: number,
  min: number,
  max: number,
): void {
  const from = stage.scale.x;
  const to = Math.min(max, Math.max(min, from * factor));
  if (to === from) return;
  stage.position.x = sx - (sx - stage.position.x) * (to / from);
  stage.position.y = sy - (sy - stage.position.y) * (to / from);
  stage.scale.set(to);
}

/** Keys belong to whoever is typing, not to the camera. */
const isTyping = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Wire wheel/drag/keyboard camera control to a container. Returns the detach.
 *
 * ponytail: no touch pinch. The gesture is two pointers of bookkeeping for a seat nobody has
 * asked for yet; add it here when a tablet turns up at a table.
 */
export function attachCameraInput(engine: RenderEngine, container: HTMLElement): () => void {
  const stage = engine.stage();
  let panning = false;
  let lastX = 0;
  let lastY = 0;
  let downX = 0;
  let downY = 0;
  let dragged = false;

  const onPointerDown = (e: PointerEvent) => {
    // A player's seat while the DM has paused the table: the camera holds still.
    if (frozenNow()) return;
    // Middle drags the map always; left only because nothing above claimed the press.
    if (e.button !== 0 && e.button !== 1) return;
    panning = true;
    dragged = false;
    lastX = downX = e.clientX;
    lastY = downY = e.clientY;
    container.setPointerCapture(e.pointerId);
    e.preventDefault();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!panning) return;
    if (!dragged && Math.hypot(e.clientX - downX, e.clientY - downY) > DRAG_PX) {
      dragged = true;
      cameraMoved();
    }
    stage.position.x += e.clientX - lastX;
    stage.position.y += e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
  };

  const onPointerUp = (e: PointerEvent) => {
    panning = false;
    if (container.hasPointerCapture(e.pointerId)) container.releasePointerCapture(e.pointerId);
  };

  const onWheel = (e: WheelEvent) => {
    // Non-passive, and preventDefault first: over the map a wheel is a zoom, never a page
    // scroll and never the browser's own zoom (trackpad pinch arrives here as ctrl+wheel).
    e.preventDefault();
    if (frozenNow()) return;
    cameraMoved();
    const rect = container.getBoundingClientRect();
    zoomAbout(
      stage,
      e.clientX - rect.left,
      e.clientY - rect.top,
      e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP,
      minZoom(engine),
      MAX_ZOOM,
    );
  };

  // Zoom about the middle of the clear area, for a seat that is not driving a mouse (PRODUCT §A11y).
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || frozenNow()) return;
    const dir = e.key === '+' || e.key === '=' ? 1 : e.key === '-' || e.key === '_' ? -1 : 0;
    if (dir) {
      e.preventDefault();
      cameraMoved();
      zoomStep(engine, dir);
      return;
    }
    // The way back from anywhere — the same view the table opened on.
    if (e.key === '0') {
      e.preventDefault();
      cameraMoved();
      fitMap(engine);
    }
  };

  container.addEventListener('pointerdown', onPointerDown);
  container.addEventListener('pointermove', onPointerMove);
  container.addEventListener('pointerup', onPointerUp);
  container.addEventListener('pointercancel', onPointerUp);
  container.addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);

  return () => {
    container.removeEventListener('pointerdown', onPointerDown);
    container.removeEventListener('pointermove', onPointerMove);
    container.removeEventListener('pointerup', onPointerUp);
    container.removeEventListener('pointercancel', onPointerUp);
    container.removeEventListener('wheel', onWheel);
    window.removeEventListener('keydown', onKeyDown);
  };
}
