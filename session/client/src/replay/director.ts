// The replay's camera. `shotFor` says what each moment is looked at from; the runner flies there
// as the moment comes and then holds still. The watcher's own drag or zoom takes the camera, and
// Follow gives it back.

import { create } from 'zustand';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { tokenLevelId } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import { fogOn, toBytes, type FogState, type SceneFog } from '@dnd/mechanics/fog';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import type { Beat, Rect } from '@dnd/mechanics/record/beats';
import type { Token, TokensState } from '@dnd/mechanics/tokens';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { cancelFlight, fitView, flyTo, type View } from '../renderer/camera';
import { fitZoom, mapRect, onCameraInput } from '../renderer/cameraInput';
import { useCurtain } from '../renderer/curtain/controller';
import { useSessionStore } from '../session/store';
import { usePlayer } from './player';
import { replaySound } from './replaying';
import type { Span } from './storyTime';

/** Cells kept around what a shot is of. */
const AROUND = { walk: 5, door: 6, room: 2, fight: 3, down: 5, explored: 1 };
/** A turn also shows the combatants this close to whoever acts, cells. */
const TURN_REACH = 8;
/** The walkers may move about in this much of the frame before the camera moves again. */
const MIDDLE = 0.6;
/** A new walk keeps the last shot when it is at least this close. */
const CLOSE_ENOUGH = 0.75;
/** A flight takes this long, by how far it goes. */
const FLIGHT_MS = [500, 1200] as const;

type Placed = Pick<Token, 'x' | 'y'> & { id: string };

/** What a shot is chosen on: the level being shown. */
export interface ShotMap {
  explored: Rect;
  /** The tokens in the turn order. */
  fighting: ReadonlySet<string>;
}

const around = (points: readonly { x: number; y: number; w?: number; h?: number }[], by: number): Rect | null => {
  if (points.length === 0) return null;
  const x = Math.min(...points.map((p) => p.x));
  const y = Math.min(...points.map((p) => p.y));
  const right = Math.max(...points.map((p) => p.x + (p.w ?? 0)));
  const bottom = Math.max(...points.map((p) => p.y + (p.h ?? 0)));
  return { x: x - by, y: y - by, w: right - x + by * 2, h: bottom - y + by * 2 };
};

/** What the camera shows for a moment, in cells; null holds the shot it has. */
export function shotFor(beat: Beat, tokens: readonly Placed[], map: ShotMap): Rect | null {
  const mine = tokens.filter((t) => beat.tokens.includes(t.id));
  switch (beat.kind) {
    case 'sitting':
    case 'scene':
    case 'fight-end':
      return map.explored;
    case 'walk':
    case 'level':
      return around(mine, AROUND.walk);
    case 'door':
    case 'secret-door':
      return around([...(beat.focus ? [beat.focus] : []), ...mine], AROUND.door);
    case 'reveal':
      return beat.focus ? around([beat.focus], AROUND.room) : null;
    case 'fight-start':
      return around(mine, AROUND.fight);
    case 'turn': {
      const near = tokens.filter((t) => map.fighting.has(t.id) && mine.some((m) => Math.hypot(t.x - m.x, t.y - m.y) <= TURN_REACH));
      return mine.length > 0 ? around([...mine, ...near], AROUND.fight) : null;
    }
    case 'down':
    case 'up':
      return around(mine, AROUND.down);
    default:
      // A roll, a call, a handout, a title, a read-aloud: the card is the shot.
      return null;
  }
}

/** The ground cleared on a level; null when nothing is, or the scene has no fog. */
export function exploredRect(fog: SceneFog | undefined, levelId: string): Rect | null {
  const region = fog && fogOn(fog) ? fog.cleared?.[levelId] : undefined;
  if (!region) return null;
  const bytes = toBytes(region.bits);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let row = 0; row < region.rows; row++) {
    for (let col = 0; col < region.cols; col++) {
      const bit = row * region.cols + col;
      if (!((bytes[bit >> 3] ?? 0) & (1 << (bit & 7)))) continue;
      left = Math.min(left, col);
      right = Math.max(right, col + 1);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row + 1);
    }
  }
  return left < right ? { x: region.minX + left, y: region.minY + top, w: right - left, h: bottom - top } : null;
}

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
  const fight = session.modules.initiative as InitiativeState | undefined;
  const cleared = exploredRect((session.modules.fog as FogState | undefined)?.byScene?.[session.activeSceneId], level);
  return {
    tokens: all.filter((t) => tokenLevelId(core, t.levelId) === level && !(asPlayers && t.hidden)),
    map: {
      explored: cleared ? around([cleared], AROUND.explored)! : whole,
      fighting: new Set((fight?.entries ?? []).flatMap((e) => (e.tokenId ? [e.tokenId] : []))),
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

/** Moments whose card is the shot, and which leave the camera where it is. */
const holds = (beat: Beat): boolean => !['sitting', 'scene', 'walk', 'level', 'door', 'secret-door', 'reveal', 'fight-start', 'turn', 'down', 'up', 'fight-end'].includes(beat.kind);

/** The moment the camera is on at `t`: the last one begun that has a shot of its own. */
function onScreen(spans: readonly Span[], t: number): Beat | null {
  let found: Span | null = null;
  for (const span of spans) if (span.from <= t && !holds(span.beat) && (!found || span.from >= found.from)) found = span;
  return found?.beat ?? null;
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
    const { timeline, t, index, ended } = usePlayer.getState();
    const beat = !timeline ? null : ended ? 'end' : onScreen(timeline.spans, t);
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
    const to = fitView(engine, shot, floor);
    if (view && !again && !jumped && beat !== 'end' && beat.kind === 'walk') {
      const { width, height } = engine.viewport();
      const walkers = now.tokens.filter((token) => beat.tokens.includes(token.id));
      if ((walking || view.zoom >= to.zoom * CLOSE_ENOUGH) && inMiddle(walkers, view, width, height)) return;
    }
    view = to;
    flyTo(shot, cut ? 0 : flightMs(engine, to), floor);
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
