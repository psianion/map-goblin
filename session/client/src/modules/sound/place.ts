// The DM's Sound tool: a click on the map drops a sound at that cell and opens its card once
// the table hands it back (the pin pattern). Listens on the window's capture phase, ahead of
// the canvas's own, so the press reaches neither token drag nor the camera.

import { create } from 'zustand';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { useStore } from '@dnd/core/src/store/store';
import type { PlacedSound } from '@dnd/mechanics/sound';
import { shownSceneId, useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useTableShell } from '../../shell/tableShell';
import { catalogueNow } from './catalogue';

export const sendSound = (action: string, payload: unknown): void =>
  useSessionStore.getState().sendCommand('sound', action, payload);

/** Where the last drop went, until its sound comes back and its card opens. */
export const usePendingSound = create<{ at: { x: number; y: number } | null }>()(() => ({ at: null }));

/** The cell's middle: sounds sit on cells. */
export const cellCentre = (v: number): number => Math.floor(v) + 0.5;

export function placeSoundAt(x: number, y: number): void {
  // On the scene whose map is under the click, not one still loading behind it.
  const sceneId = shownSceneId();
  const { levels, ui } = useStore.getState();
  const soundId = catalogueNow()?.find((s) => s.kind === 'loop')?.id ?? 'fireplace';
  const at = { x: cellCentre(x), y: cellCentre(y) };
  usePendingSound.setState({ at });
  sendSound('place', {
    ...(sceneId ? { sceneId } : {}),
    soundId,
    ...at,
    ...(levels.length > 1 && ui.activeLevelId ? { levelId: ui.activeLevelId } : {}),
  });
}

/** Open the card of a sound that just came back at the pending spot; with the Sound tab shut no card is drawn, so none opens. */
export function openPendingCard(sounds: readonly PlacedSound[]): void {
  const at = usePendingSound.getState().at;
  if (!at) return;
  const fresh = [...sounds].reverse().find((s) => s.x === at.x && s.y === at.y);
  if (!fresh) return;
  usePendingSound.setState({ at: null });
  const shell = useTableShell.getState();
  if (shell.dockTab === 'sound') shell.openCard(`sound:${fresh.id}`);
}

/** A refused place brings no sound back, so the spot stops waiting for one. */
export function watchRefusedPlace(): () => void {
  return useSessionStore.subscribe((s, prev) => {
    if (s.lastError !== prev.lastError && s.lastError && usePendingSound.getState().at) usePendingSound.setState({ at: null });
  });
}

/** While the tool is armed, a left press on the map drops a sound; the tool then puts itself down. */
export function mountSoundTool(engine: RenderEngine): () => void {
  const canvas = engine.canvas();
  const onDown = (e: PointerEvent): void => {
    if (useActiveTool.getState().activeTool !== 'sound') return;
    if (e.button !== 0 || !canvas.contains(e.target as Node)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const w = engine.screenToWorld(e.clientX - r.left, e.clientY - r.top);
    placeSoundAt(w.x, w.y);
    useActiveTool.getState().setActiveTool(null);
  };
  const cursor = useActiveTool.subscribe((s) => {
    canvas.style.cursor = s.activeTool === 'sound' ? 'crosshair' : canvas.style.cursor === 'crosshair' ? '' : canvas.style.cursor;
  });
  window.addEventListener('pointerdown', onDown, true);
  const refused = watchRefusedPlace();
  return () => {
    window.removeEventListener('pointerdown', onDown, true);
    cursor();
    refused();
    if (canvas.style.cursor === 'crosshair') canvas.style.cursor = '';
  };
}
