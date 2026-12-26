// The party start area on the DM's map (plan 3.5, finishing pass 12.1): a rounded rectangle,
// a light dashed line over a dark one on a soft fill, labelled "Party start" on a pill, shown while the table is not started and while the tool is armed. On a map with several levels
// it is the shown level's own spot instead ("Arrival" where the party start is on another level),
// shown while the dock is on the Map tab too. The tool
// ('party-start' in `useActiveTool`, so Esc disarms it) drags a rectangle snapped to cells and
// sends `tokens.set-party-start`; `level-spot` is the same drag for a level's spot. Its listeners sit on the window's capture phase, ahead of the
// canvas's own, so the press never reaches the token drag or the camera.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { levelSpotOf, type PartyStartArea, type TokensState } from '@dnd/mechanics/tokens';
import { MapPinned, SquareDashed, Users } from '@dnd/ui/icons';
import { shownLevelId } from '@dnd/core/src/store/selectors';
import { useStore } from '@dnd/core/src/store/store';
import { useEncounterPick } from '../../modules/initiative/selection';
import { mountWhenEngineReady } from '../../renderer/overlayLayer';
import { worldToScreen } from '../../renderer/camera';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useTableShell } from '../tableShell';
import { cellRect, sendBring, sendCommand, useLevelSpotTarget, useTable, type Cell } from './lobbyState';

/** The party start's own landing: the live scene's area, sent, on the level being viewed. */
function sendPartyStart(rect: PartyStartArea): void {
  const { session } = useSessionStore.getState();
  const { levels, ui } = useStore.getState();
  sendCommand('tokens', 'set-party-start', {
    ...(session?.activeSceneId ? { sceneId: session.activeSceneId } : {}),
    rect,
    ...(levels.length > 1 && ui.activeLevelId ? { levelId: ui.activeLevelId } : {}),
  });
}

/** A level's spot: sent for the level its card armed, then the tokens that were waiting for it. */
function sendLevelSpot(rect: PartyStartArea): void {
  const { target } = useLevelSpotTarget.getState();
  const sceneId = useSessionStore.getState().session?.activeSceneId;
  if (!target || !sceneId) return;
  sendCommand('tokens', 'set-level-spot', { sceneId, levelId: target.levelId, rect });
  if (target.thenBring) sendBring(target.levelId, target.thenBring);
}

/** The Encounter tab's marked area: kept on this seat for its Start list, never sent. */
const markEncounterArea = (rect: PartyStartArea): void => useEncounterPick.setState({ area: rect, picked: {} });

/** The drag itself, while the tool is armed; `onDone` takes the rectangle and the tool disarms. */
function usePartyStartDrag(
  armed: boolean,
  onDraft: (rect: PartyStartArea | null) => void,
  onDone: (rect: PartyStartArea) => void,
): void {
  useEffect(() => {
    if (!armed) return;
    const unmount = mountWhenEngineReady((engine) => {
      const canvas = engine.canvas();
      let from: Cell | null = null;
      const cellAt = (e: PointerEvent): Cell => {
        const r = canvas.getBoundingClientRect();
        const w = engine.screenToWorld(e.clientX - r.left, e.clientY - r.top);
        return { x: Math.floor(w.x), y: Math.floor(w.y) };
      };
      const take = (e: PointerEvent) => {
        e.stopImmediatePropagation();
        e.preventDefault();
      };
      const onDown = (e: PointerEvent) => {
        if (e.button !== 0 || !canvas.contains(e.target as Node)) return;
        take(e);
        from = cellAt(e);
        onDraft(cellRect(from, from));
      };
      const onMove = (e: PointerEvent) => {
        if (!from) return;
        take(e);
        onDraft(cellRect(from, cellAt(e)));
      };
      const onUp = (e: PointerEvent) => {
        if (!from) return;
        take(e);
        const rect = cellRect(from, cellAt(e));
        from = null;
        onDraft(null);
        onDone(rect);
        useActiveTool.getState().setActiveTool(null);
      };
      window.addEventListener('pointerdown', onDown, true);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      canvas.style.cursor = 'crosshair';
      return () => {
        window.removeEventListener('pointerdown', onDown, true);
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        canvas.style.cursor = '';
        onDraft(null);
      };
    });
    return unmount;
  }, [armed, onDraft, onDone]);
}

const OUTLINE = {
  party: { label: 'Party start', icon: Users, testId: 'party-start-outline' },
  arrival: { label: 'Arrival', icon: MapPinned, testId: 'level-spot-outline' },
  encounter: { label: 'Encounter area', icon: SquareDashed, testId: 'encounter-area-outline' },
} as const;

/** The outline, kept over its cells as the camera moves; written straight to the node. */
function Outline({ rect, draft, kind = 'party' }: { rect: PartyStartArea; draft: boolean; kind?: keyof typeof OUTLINE }) {
  const { label, icon: Icon, testId } = OUTLINE[kind];
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    let raf = 0;
    const step = () => {
      const el = ref.current;
      const a = worldToScreen(rect.x0, rect.y0);
      const b = worldToScreen(rect.x1 + 1, rect.y1 + 1);
      if (el && a && b) {
        el.style.transform = `translate(${a.x}px, ${a.y}px)`;
        el.style.width = `${b.x - a.x}px`;
        el.style.height = `${b.y - a.y}px`;
        el.style.visibility = 'visible';
      }
      raf = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(raf);
  }, [rect]);
  // Drawn over the map, not the page, so its colours are fixed rather than themed: a dark line
  // under a light dashed one reads on pale floor, dark rock and black fog alike. The node is
  // sized in screen pixels, so line and label stay one size at every zoom.
  return (
    <div
      ref={ref}
      aria-hidden
      data-testid={testId}
      data-draft={draft || undefined}
      className="pointer-events-none absolute top-0 left-0 z-10"
      style={{ visibility: 'hidden' }}
    >
      <svg className="absolute inset-0 size-full overflow-visible">
        <rect width="100%" height="100%" rx="6" fill="rgb(255 255 255 / 0.12)" stroke="rgb(17 17 17 / 0.7)" strokeWidth="4" />
        <rect width="100%" height="100%" rx="6" fill="none" stroke="rgb(250 250 250)" strokeWidth="2" strokeDasharray="7 5" strokeLinecap="round" />
      </svg>
      <span className="absolute top-0 left-2 inline-flex -translate-y-1/2 items-center gap-1 rounded-pill border border-line bg-panel py-0.5 pr-2 pl-1.5 text-[11px] leading-4 font-medium whitespace-nowrap text-text shadow-sm">
        <Icon aria-hidden strokeWidth={1.75} className="size-3 text-text-2" />
        {label}
      </span>
    </div>
  );
}

/**
 * The DM's party start area and its tool, the levels' spots (`level-spot`) and the Encounter tab's
 * marked area (`encounter-area`) with the same gesture. Nothing on a player's seat.
 */
export function PartyStartLayer() {
  const dm = useSessionStore((s) => s.you?.role === 'dm');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  // The one area, not the module: a token moving on the map leaves this layer alone.
  const area = useSessionStore((s) => (s.session?.modules.tokens as TokensState | undefined)?.partyStart?.[sceneId ?? '']);
  const many = useStore((s) => s.levels.length > 1);
  const levelId = useStore((s) => shownLevelId(s));
  const spot = useSessionStore((s) => (many ? levelSpotOf(s.session?.modules.tokens as TokensState | undefined, sceneId ?? '', levelId) : undefined));
  const marked = useEncounterPick((s) => s.area);
  const { started } = useTable();
  const armed = useActiveTool((s) => s.activeTool === 'party-start') && dm;
  const marking = useActiveTool((s) => s.activeTool === 'encounter-area') && dm;
  const spotting = useActiveTool((s) => s.activeTool === 'level-spot') && dm;
  const target = useLevelSpotTarget((s) => s.target);
  const mapTab = useTableShell((s) => s.dockTab === 'map');
  const [draft, setDraft] = useState<PartyStartArea | null>(null);
  usePartyStartDrag(armed, setDraft, sendPartyStart);
  usePartyStartDrag(spotting, setDraft, sendLevelSpot);
  usePartyStartDrag(marking, setDraft, markEncounterArea);
  // A marked area belongs to the map it was marked on.
  useEffect(() => useEncounterPick.getState().clear(), [sceneId]);
  // A level belongs to its map too: a scene switch puts its armed spot down.
  useEffect(
    () => () => {
      if (useActiveTool.getState().activeTool === 'level-spot') useActiveTool.getState().setActiveTool(null);
    },
    [sceneId],
  );
  if (!dm) return null;
  const drawsArrival = spotting && target?.levelId !== area?.levelId;
  if (draft) return <Outline rect={draft} draft kind={marking ? 'encounter' : drawsArrival ? 'arrival' : 'party'} />;
  // A party start with no level, or on a map with one, is on whatever is shown.
  const anyLevel = area && !(many && area.levelId);
  return (
    <>
      {anyLevel && (!started || armed) && <Outline rect={area} draft={false} />}
      {spot && (!started || armed || spotting || mapTab) && <Outline rect={spot} draft={false} kind={spot === area ? 'party' : 'arrival'} />}
      {marked && <Outline rect={marked} draft={false} kind="encounter" />}
    </>
  );
}
