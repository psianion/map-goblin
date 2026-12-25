import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { dockHeight } from '../shell/dock/dockSize';

/** The part of the canvas nothing of the chrome covers, in CSS px from its top-left. */
export interface ClearArea {
  top: number;
  width: number;
  height: number;
  /** The table on a desktop: between the top bars and the dock, where a fitted map fills the height. */
  framed: boolean;
}

/** From the top edge to the clear area: the top bars and the air under them. */
const TOP_REM = 4.25;
/** The dock's own distance from the window's edge, and the air between it and the map. */
const EDGE_REM = 0.75;
/** Tailwind's `sm`: under it the table has its phone layout, with no bars to keep clear of. */
const PHONE_PX = 640;

const remPx = (): number => parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;

/**
 * F16: the part of the viewport the map is fitted and centred in. On the table's page on a
 * desktop that is from under the top bars to just above the dock (above the window's edge on a
 * seat with no dock); elsewhere, all but what a dock covers. Read off the page each time, so an
 * open dock, a folded one and one with the chip row are each measured as they are.
 */
export function clearArea(engine: RenderEngine): ClearArea {
  const { width, height } = engine.viewport();
  if (typeof document === 'undefined') return { top: 0, width, height, framed: false };
  const dock = Math.min(dockHeight(), height * 0.6);
  if (width < PHONE_PX || !document.querySelector('[data-page="table"]')) {
    return { top: 0, width, height: Math.max(1, height - dock), framed: false };
  }
  const rem = remPx();
  const top = TOP_REM * rem;
  const bottom = height - (dock > 0 ? dock + 2 * EDGE_REM * rem : EDGE_REM * rem);
  return { top, width, height: Math.max(1, bottom - top), framed: true };
}

/** The clear area's middle, where a fitted map, a found token and a zoom step are centred. */
export function clearCentre(engine: RenderEngine): { x: number; y: number } {
  const { top, width, height } = clearArea(engine);
  return { x: width / 2, y: top + height / 2 };
}
