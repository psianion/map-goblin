// The director: watches the table and brings the mixer to what `want` says should be playing.
// One per tab, for every role, in the lobby too; a replay is heard from the middle of its view. Reach
// fields are worked out per sound and door state (`HearingMap`), never on a token move: a move
// only re-reads gains, which the mixer eases over 150 ms.

import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import type { Listener } from '@dnd/core/src/shared/hearing';
import { tokenLevelId } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import { SOUND_INITIAL, type SoundState } from '@dnd/mechanics/sound';
import type { TokensState } from '@dnd/mechanics/tokens';
import { sceneTriggersOf, type TriggerLogEntry, type TriggersState } from '@dnd/mechanics/triggers';
import { useTableAssets } from '../../renderer/assetLoading';
import { replaySound, subscribeReplay } from '../../replay/replaying';
import { shownSceneId, useSessionStore } from '../../session/store';
import { isInLobby, tableOf } from '../../shell/lobby/lobbyState';
import { useTokenInteraction } from '../tokens/drag';
import { tokensOf } from '../tokens/TokenRenderer';
import { HearingMap } from './fields';
import { mixer } from './mixer';
import { readSoundSettings, subscribeSoundSettings } from './settings';
import { cueGain, want } from './want';

/** How often the DM's view is read for where they hear from, when no token is selected. */
const VIEW_POLL_MS = 300;

type Session = ReturnType<typeof useSessionStore.getState>;

/** The `sound` slice with every field filled; an old table has none. */
export function soundOf(session: Session['session']): SoundState {
  const slice = session?.modules.sound as Partial<SoundState> | undefined;
  return { ...SOUND_INITIAL, ...slice, music: { ...SOUND_INITIAL.music, ...slice?.music } };
}

/** New trap lines carrying a sound, out of ones not seen. Exported for the tests. */
export function newCues(log: readonly TriggerLogEntry[], seen: Set<string>): TriggerLogEntry[] {
  const fresh = log.filter((e) => e.sound && !seen.has(e.id));
  for (const e of log) seen.add(e.id);
  return fresh;
}

/** Where this seat hears from: a player's own tokens; the DM's selected token, else the view's middle. */
function listenersOf(s: Session, sceneId: string, view: Listener | null): Listener[] {
  const tokens = tokensOf(s.session?.modules.tokens as TokensState | undefined, sceneId);
  // A token with no level hears from Level 1, where it stands (`tokenLevelId`), not from the
  // first level a sound with no level is on.
  const at = (t: { x: number; y: number; levelId?: string }): Listener => {
    const levelId = tokenLevelId(useStore.getState(), t.levelId);
    return { x: t.x, y: t.y, ...(levelId ? { levelId } : {}) };
  };
  if (s.you?.role !== 'dm') return tokens.filter((t) => t.ownerId === s.you?.identityId).map(at);
  const selected = replaySound().on ? null : useTokenInteraction.getState().selectedId;
  const token = selected ? tokens.find((t) => t.id === selected) : undefined;
  if (token) return [at(token)];
  return view ? [view] : [];
}

function viewCentre(): Listener | null {
  const engine = getEngineSingleton()?.engine;
  const canvas = engine?.canvas();
  if (!engine || !canvas) return null;
  const w = engine.screenToWorld(canvas.clientWidth / 2, canvas.clientHeight / 2);
  return { x: Math.round(w.x * 4) / 4, y: Math.round(w.y * 4) / 4, levelId: useStore.getState().ui.activeLevelId };
}

/** Start directing; returns the teardown. */
export function startSoundDirector(): () => void {
  const map = new HearingMap();
  let deps: unknown[] = [];
  let view: Listener | null = null;
  let lobbyPainted = false;
  let paintAsked = false;
  let paintTimer: ReturnType<typeof setTimeout> | undefined;
  let seenScene: string | null = null;
  let seenSeeks = 0;
  const seen = new Set<string>();

  const update = (): void => {
    const s = useSessionStore.getState();
    const session = s.session;
    const core = useStore.getState();
    const lobby = isInLobby(s);
    const replay = replaySound();
    const settings = readSoundSettings();
    const selected = useTokenInteraction.getState().selectedId;
    const drawn = useTableAssets.getState().firstSceneDone;
    const m = session?.modules;
    const next = [
      m?.sound, m?.table, m?.initiative, m?.tokens, m?.triggers, s.loadedScene, s.you, session?.activeSceneId,
      core.layers, core.levels, core.ui.activeLevelId, selected, view, settings, replay, lobby, lobbyPainted, drawn,
    ];
    if (next.length === deps.length && next.every((d, i) => d === deps[i])) return;
    deps = next;

    if (!session || !s.you || (replay.on && replay.paused)) {
      mixer.apply([]);
      return;
    }
    // The lobby's track is fetched once the lobby has painted; the table's once its first scene is drawn.
    if (lobby && !lobbyPainted && !paintAsked) {
      paintAsked = true;
      requestAnimationFrame(() => {
        paintTimer = setTimeout(() => {
          lobbyPainted = true;
          update();
        }, 0);
      });
    }
    mixer.setAllowLoad(lobby ? lobbyPainted : drawn);

    const sound = soundOf(session);
    const sceneId = lobby || !s.loadedScene ? null : shownSceneId(s);
    const initiative = m?.initiative as InitiativeState | undefined;
    map.setLayers(core.layers);
    const input = {
      sound,
      started: tableOf(session).started,
      // From "roll initiative" on, as the combat bar counts it (`useCombatBar`).
      combat: !!sceneId && !!initiative && initiative.status !== 'idle' && initiative.sceneId === sceneId,
      sceneId,
      listeners: sceneId ? listenersOf(s, sceneId, view) : [],
      firstLevelId: core.levels[0]?.id,
      segmentsOf: map.segmentsOf,
      fieldOf: map.fieldOf,
    };
    mixer.setLevels(settings, sound.on);
    mixer.apply(want(input));

    // A trap's sound: lines already there when the scene is first seen are history.
    const triggers = m?.triggers as TriggersState | undefined;
    if (!sceneId || !triggers) return;
    const { log } = sceneTriggersOf(triggers, sceneId);
    // So are the lines a jump in a replay brought.
    if (seenScene !== sceneId || seenSeeks !== replay.seeks) {
      seenScene = sceneId;
      seenSeeks = replay.seeks;
      seen.clear();
      newCues(log, seen);
      return;
    }
    for (const line of newCues(log, seen)) {
      if (!sound.on || !line.sound || (replay.on && !replay.cues)) continue;
      const cue = line.sound;
      const { gain, muffled } = cueGain(cue, input, (levelId) =>
        cue.x === undefined || cue.y === undefined ? null : map.cueField({ x: cue.x, y: cue.y, range: cue.range ?? 6 }, levelId),
      );
      mixer.playOnce(cue.soundId, gain, muffled);
    }
  };

  // The DM with no token selected hears from the middle of the view: read on a slow timer.
  const poll = setInterval(() => {
    const s = useSessionStore.getState();
    if (s.you?.role !== 'dm' || useTokenInteraction.getState().selectedId) return;
    const c = viewCentre();
    if (c?.x === view?.x && c?.y === view?.y && c?.levelId === view?.levelId) return;
    view = c;
    update();
  }, VIEW_POLL_MS);

  // A press anywhere lets the browser start sound (a reload, a return from Discord).
  const unlock = (): void => {
    if (useSessionStore.getState().session) mixer.unlock();
  };
  window.addEventListener('pointerdown', unlock, true);
  window.addEventListener('keydown', unlock, true);

  const downs = [
    useSessionStore.subscribe(update),
    useStore.subscribe(update),
    useTokenInteraction.subscribe(update),
    useTableAssets.subscribe(update),
    subscribeSoundSettings(update),
    subscribeReplay(update),
  ];
  const debug = window as Window & { __soundProbe?: () => ReturnType<typeof mixer.probe> };
  const probe = () => mixer.probe();
  debug.__soundProbe = probe;
  update();

  return () => {
    downs.forEach((d) => d());
    clearInterval(poll);
    clearTimeout(paintTimer);
    window.removeEventListener('pointerdown', unlock, true);
    window.removeEventListener('keydown', unlock, true);
    if (debug.__soundProbe === probe) delete debug.__soundProbe;
    mixer.apply([]);
  };
}
