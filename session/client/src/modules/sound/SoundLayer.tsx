// The DM's placed sounds on the map while the Sound tab is open: a marker on each, with its
// range circle, kept over its cell as the camera moves; a marker drags (one `update` per drag)
// and a click opens its card. Players never see any of it.

import { useEffect, useLayoutEffect, useRef } from 'react';
import type { PlacedSound } from '@dnd/mechanics/sound';
import { cn } from '@dnd/ui';
import { Volume2, VolumeX } from '@dnd/ui/icons';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { worldToScreen } from '../../renderer/camera';
import { useToolPoint } from '../../session/toolPoint';
import { useActiveTool } from '../../session/tools';
import { useTableShell } from '../../shell/tableShell';
import { useAsPlayers } from '../fog/asPlayers';
import { useCatalogue } from './catalogue';
import { cellCentre, openPendingCard, sendSound } from './place';
import { usePlaceBlocked, useSceneSounds, useSoundLevel } from './sceneSounds';
import { SoundCard } from './SoundCard';
import { Tip } from './SoundTiles';

/** Screen px a press must travel before it is a drag. */
const DRAG_SLOP_PX = 3;

/** The round chip a sound is on the map, centred on its point. */
const CHIP = 'absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-pill border border-line bg-panel text-text shadow-sm';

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
            CHIP,
            'pointer-events-auto cursor-grab touch-none outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus',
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

/** With the Sound tool armed: the marker a click would put down, dimmed, on the cell under the pointer. */
function PlaceGhost() {
  const at = useToolPoint('sound');
  const ref = useRef<HTMLDivElement>(null);
  const x = at && cellCentre(at.x);
  const y = at && cellCentre(at.y);
  useLayoutEffect(() => {
    if (x === null || y === null) return;
    let raf = 0;
    const step = (): void => {
      const c = worldToScreen(x, y);
      if (ref.current && c) ref.current.style.transform = `translate(${c.x}px, ${c.y}px)`;
      raf = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(raf);
  }, [x, y]);
  if (!at) return null;
  return (
    <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" aria-hidden>
      <div ref={ref} className="absolute top-0 left-0 opacity-[0.42]" data-testid="sound-ghost">
        <div className={CHIP}>
          <Volume2 strokeWidth={1.75} className="size-3.5" />
        </div>
      </div>
    </div>
  );
}

/** The markers and the open card, while the Sound tab is open and "As players see it" is off. The armed tool's preview shows with the tab shut too, as a click still places a sound. */
export function SoundLayer() {
  const open = useTableShell((s) => s.dockTab === 'sound');
  const asPlayers = useAsPlayers((s) => s.on);
  const card = useTableShell((s) => s.card);
  const { sceneId, sounds } = useSceneSounds();
  const titles = new Map(useCatalogue().map((s) => [s.id, s.title]));
  const levelOfSound = useSoundLevel();
  useEffect(() => openPendingCard(sounds), [sounds]);
  // Where Place a sound is off (`usePlaceBlocked`), a tool armed before goes down too.
  const blocked = usePlaceBlocked() !== null;
  useEffect(() => {
    const { activeTool, setActiveTool } = useActiveTool.getState();
    if (blocked && activeTool === 'sound') setActiveTool(null);
  }, [blocked]);
  if (!open || asPlayers || !sceneId) return <PlaceGhost />;
  const carded = card?.startsWith('sound:') ? sounds.find((s) => `sound:${s.id}` === card) : undefined;
  return (
    <>
      <div className="pointer-events-none absolute inset-0 z-10 overflow-hidden" data-testid="sound-layer">
        {sounds.map((s) => (
          <Marker key={s.id} sound={s} sceneId={sceneId} title={[titles.get(s.soundId) ?? 'Sound', levelOfSound(s)?.name].filter(Boolean).join(', ')} />
        ))}
      </div>
      {carded ? <SoundCard key={carded.id} sceneId={sceneId} sound={carded} at={() => ({ x: carded.x, y: carded.y })} /> : null}
      <PlaceGhost />
    </>
  );
}
