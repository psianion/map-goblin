// The replay's camera. `shotFor` (shot.ts) says what each moment is looked at from; the runner flies
// there as the moment comes and then holds still. The watcher's own drag or zoom takes the camera, and
// Follow gives it back.

import { create } from 'zustand';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { tokenLevelId } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import type { FogState } from '@dnd/mechanics/fog';
import type { Beat } from '@dnd/mechanics/record/beats';
import type { Token, TokensState } from '@dnd/mechanics/tokens';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { MAX_ZOOM, cancelFlight, fitView, flyTo, type View } from '../renderer/camera';
import { fitZoom, mapRect, onCameraInput } from '../renderer/cameraInput';
import { useCurtain } from '../renderer/curtain/controller';
import { useSessionStore } from '../session/store';
import { usePlayer } from './player';
import { replaySound } from './replaying';
import { AROUND, CLOSE_ENOUGH, MIDDLE, around, exploredRect, fightingIn, shotFor, type ShotMap } from './shot';
import type { Span } from './storyTime';

/** A flight takes this long, by how far it goes. */
const FLIGHT_MS = [500, 1200] as const;
/** The director may go this much closer than the watcher's own zoom. */
const CLOSEST = MAX_ZOOM * 1.5;

/** Whether every one of these stands in the middle of a view. */
export const inMiddle = (points: readonly { x: number; y: number }[], view: View, width: number, height: number): boolean =>
  points.every((p) => Math.abs(p.x - view.x) * view.zoom <= (width * MIDDLE) / 2 && Math.abs(p.y - view.y) * view.zoom <= (height * MIDDLE) / 2);

/** Whether the camera follows the story, or the watcher has it. */
export const useDirector = create<{ following: boolean }>()(() => ({ following: true }));

/** The tokens and the ground the camera may show now. */
function stage(): { tokens: Token[]; map: ShotMap } | null {
  const { session } = useSessionStore.getState();
  const whole = mapRect();
  if (!session?.activeSceneId || !whole) return null;
  const core = useStore.getState();
  const level = tokenLevelId(core, core.ui.activeLevelId);
  const asPlayers = useAsPlayers.getState().on;
  const all = Object.values((session.modules.tokens as TokensState | undefined)?.byScene?.[session.activeSceneId] ?? {});
  const cleared = exploredRect((session.modules.fog as FogState | undefined)?.byScene?.[session.activeSceneId], level);
  return {
    tokens: all.filter((t) => tokenLevelId(core, t.levelId) === level && !(asPlayers && t.hidden)),
    map: {
      explored: cleared ? around([cleared], AROUND.explored)! : whole,
      fighting: fightingIn(session.modules),
    },
  };
}

function flightMs(engine: RenderEngine, to: View): number {
  const { width, height } = engine.viewport();
  const s = engine.stage();
  const zoom = s.scale.x;
  const pan = (Math.hypot(to.x - (width / 2 - s.position.x) / zoom, to.y - (height / 2 - s.position.y) / zoom) * Math.min(zoom, to.zoom)) / width;
  const far = Math.min(1, pan + Math.abs(Math.log2(to.zoom / zoom)) / 3);
  return FLIGHT_MS[0] + (FLIGHT_MS[1] - FLIGHT_MS[0]) * far;
}

/** Moments whose card is the shot, and which leave the camera where it is; so does a roll with nobody on the map to show. */
const holds = (beat: Beat): boolean => (beat.kind === 'roll' || beat.kind === 'roll-call' ? beat.tokens.length === 0 : !['sitting', 'scene', 'walk', 'level', 'door', 'secret-door', 'reveal', 'fight-start', 'turn', 'down', 'up', 'fight-end'].includes(beat.kind));

/** The moment the camera is on at `t`: the last one begun, or about to be, that has a shot of its own. */
function onScreen(spans: readonly Span[], t: number): Span | null {
  let found: Span | null = null;
  for (const span of spans) if (span.from - span.lead <= t && !holds(span.beat) && (!found || span.from >= found.from)) found = span;
  return found;
}

/** Run the camera until the returned stop. */
export function startDirector(): () => void {
  /** What the shot on screen is of, and the row it was last looked at on. */
  let shown: Beat | 'end' | null = null;
  let row = -1;
  let seeks = replaySound().seeks;
  /** Where the camera is, or is flying to. */
  let view: View | null = null;

  const look = (again: boolean, cut = false): void => {
    if (!useDirector.getState().following) return;
    // Behind the clouds the next scene frames itself first; its shot is taken as they part.
    const { phase } = useCurtain.getState();
    if (phase === 'shut' || phase === 'closing') return;
    const { timeline, t, index, ended, speed } = usePlayer.getState();
    const span = timeline && !ended ? onScreen(timeline.spans, t) : null;
    const beat = ended ? 'end' : span?.beat;
    if (!beat) return;
    const jumped = replaySound().seeks !== seeks;
    const fresh = again || jumped || beat !== shown;
    // Within one moment only a walk can leave its frame.
    if (!fresh && (index === row || beat === 'end' || beat.kind !== 'walk')) return;
    const engine = getEngineSingleton()?.engine;
    const now = stage();
    if (!engine || !now) return;
    const walking = shown !== null && shown !== 'end' && shown.kind === 'walk';
    shown = beat;
    row = index;
    seeks = replaySound().seeks;
    const shot = beat === 'end' ? now.map.explored : shotFor(beat, now.tokens, now.map);
    if (!shot) return;
    const floor = fitZoom(engine) ?? 0;
    const to = fitView(engine, shot, floor, CLOSEST);
    if (view && !again && !jumped && beat !== 'end' && beat.kind === 'walk') {
      const { width, height } = engine.viewport();
      const walkers = now.tokens.filter((token) => beat.tokens.includes(token.id));
      if ((walking || view.zoom >= to.zoom * CLOSE_ENOUGH) && inMiddle(walkers, view, width, height)) return;
    }
    view = to;
    // A moment with a lead is flown to within it, so its first step is seen.
    const lead = span && span.from > t ? (span.from - t) / speed : Infinity;
    flyTo(shot, cut ? 0 : Math.min(flightMs(engine, to), lead), floor, CLOSEST);
  };

  useDirector.setState({ following: true });
  const downs = [
    usePlayer.subscribe(() => look(false)),
    useCurtain.subscribe((now, was) => {
      if (now.phase !== was.phase && (now.phase === 'opening' || (now.phase === 'idle' && was.phase === 'shut'))) look(true, true);
    }),
    useDirector.subscribe((now, was) => {
      if (now.following && !was.following) look(true);
    }),
    onCameraInput(() => {
      if (!useDirector.getState().following) return;
      cancelFlight();
      useDirector.setState({ following: false });
    }),
  ];
  look(true, true);
  return () => {
    downs.forEach((down) => down());
    cancelFlight();
  };
}
