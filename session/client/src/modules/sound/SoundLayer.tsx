// The DM's placed sounds on the map while the Sound tab is open: a marker on each, with its
// range circle, kept over its cell as the camera moves; a marker drags (one `update` per drag)
// and a click opens its card. Players never see any of it.

import { useEffect, useLayoutEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { PlacedSound } from '@dnd/mechanics/sound';
import { cn } from '@dnd/ui';
import { Volume2, VolumeX } from '@dnd/ui/icons';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { worldToScreen } from '../../renderer/camera';
import { mountWhenEngineReady } from '../../renderer/overlayLayer';
import { useSessionStore } from '../../session/store';
import { useTableShell } from '../../shell/tableShell';
import { useAsPlayers } from '../fog/asPlayers';
import { useCatalogue } from './catalogue';
import { soundOf } from './director';
import { cellCentre, mountSoundTool, openPendingCard, sendSound } from './place';
import { SoundCard } from './SoundCard';
import { Tip } from './SoundTiles';

/** Screen px a press must travel before it is a drag. */
const DRAG_SLOP_PX = 3;
const NO_SOUNDS: PlacedSound[] = [];

/** This scene's placed sounds, as the DM's copy holds them. */
export function useSceneSounds(): { sceneId: string | null; sounds: PlacedSound[] } {
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const sounds = useSessionStore((s) => (sceneId ? soundOf(s.session).byScene[sceneId] : undefined)) ?? NO_SOUNDS;
  return { sceneId, sounds };
}

function worldAt(e: { clientX: number; clientY: number }): { x: number; y: number } | null {
  const engine = getEngineSingleton()?.engine;
  if (!engine) return null;
  const r = engine.canvas().getBoundingClientRect();
  return engine.screenToWorld(e.clientX - r.left, e.clientY - r.top);
}

function Marker({ sound, title, sceneId }: { sound: PlacedSound; title: string; sceneId: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  /** Where the marker is while it is dragged; null at rest. */
  const drag = useRef<{ x: number; y: number } | null>(null);
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    let raf = 0;
    const step = (): void => {
      const at = drag.current ?? sound;
      const c = worldToScreen(at.x, at.y);
      const edge = worldToScreen(at.x + sound.range, at.y);
      if (ref.current && ring.current && c && edge) {
        const r = edge.x - c.x;
        ref.current.style.transform = `translate(${c.x}px, ${c.y}px)`;
        ring.current.style.width = ring.current.style.height = `${2 * r}px`;
        ref.current.style.visibility = 'visible';
      }
      raf = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(raf);
  }, [sound]);

  const label = `${title}${sound.on ? '' : ' (off)'}`;
  return (
    <div ref={ref} className="absolute top-0 left-0" style={{ visibility: 'hidden' }} data-testid="sound-marker" data-sound-id={sound.id}>
      {/* Drawn over the map, so fixed colours: a dark line under a light dashed one. */}
      <div ref={ring} aria-hidden className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2">
        <svg className="absolute inset-0 size-full overflow-visible">
          <circle cx="50%" cy="50%" r="50%" fill="rgb(255 255 255 / 0.06)" stroke="rgb(17 17 17 / 0.6)" strokeWidth="3" />
          <circle cx="50%" cy="50%" r="50%" fill="none" stroke="rgb(250 250 250)" strokeWidth="1.5" strokeDasharray="6 5" />
        </svg>
      </div>
      <Tip label={label}>
        <button
          type="button"
          aria-label={label}
          className={cn(
            'pointer-events-auto absolute flex size-7 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none items-center justify-center rounded-pill border border-line bg-panel text-text shadow-sm outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus',
            !sound.on && 'text-text-3',
          )}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.stopPropagation();
            e.currentTarget.setPointerCapture(e.pointerId);
            press.current = { x: e.clientX, y: e.clientY, moved: false };
          }}
          onPointerMove={(e) => {
            const p = press.current;
            if (!p) return;
            if (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= DRAG_SLOP_PX) return;
            p.moved = true;
            const w = worldAt(e);
            if (w) drag.current = { x: cellCentre(w.x), y: cellCentre(w.y) };
          }}
          onPointerUp={() => {
            const p = press.current;
            press.current = null;
            const to = drag.current;
            drag.current = null;
            if (!p?.moved) {
              useTableShell.getState().openCard(`sound:${sound.id}`);
              return;
            }
            if (to && (to.x !== sound.x || to.y !== sound.y)) sendSound('update', { sceneId, id: sound.id, patch: to });
          }}
          onClick={(e) => {
            // A keyboard press: open the card.
            if (e.detail === 0) useTableShell.getState().openCard(`sound:${sound.id}`);
          }}
        >
          {sound.on ? <Volume2 aria-hidden strokeWidth={1.75} className="size-3.5" /> : <VolumeX aria-hidden strokeWidth={1.75} className="size-3.5" />}
        </button>
      </Tip>
    </div>
  );
}

/** The markers and the open card, while the Sound tab is open and "As players see it" is off. */
export function SoundLayer() {
  const open = useTableShell((s) => s.dockTab === 'sound');
  const asPlayers = useAsPlayers((s) => s.on);
  const card = useTableShell((s) => s.card);
  const { sceneId, sounds } = useSceneSounds();
  const titles = new Map(useCatalogue().map((s) => [s.id, s.title]));
  useEffect(() => openPendingCard(sounds), [sounds]);
  if (!open || asPlayers || !sceneId) return null;
  const carded = card?.startsWith('sound:') ? sounds.find((s) => `sound:${s.id}` === card) : undefined;
  return (
    <>
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-testid="sound-layer">
        {sounds.map((s) => (
          <Marker key={s.id} sound={s} sceneId={sceneId} title={titles.get(s.soundId) ?? 'Sound'} />
        ))}
      </div>
      {carded ? <SoundCard key={carded.id} sceneId={sceneId} sound={carded} at={() => ({ x: carded.x, y: carded.y })} /> : null}
    </>
  );
}

/** The tab's `onMap`: the Sound tool, and the layer in its own root over the map. */
export function soundOnMap(): () => void {
  return mountWhenEngineReady((engine: RenderEngine) => {
    const downTool = mountSoundTool(engine);
    const host = document.createElement('div');
    // No box of its own: the layer sizes to the map, and the card is fixed.
    host.style.display = 'contents';
    engine.canvas().closest('[data-testid="game-canvas"]')?.parentElement?.appendChild(host);
    const root = createRoot(host);
    root.render(<SoundLayer />);
    return () => {
      downTool();
      // Outside React's own commit: the dock's effects are what tear this down.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
    };
  });
}
