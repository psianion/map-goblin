// What should be playing, as a pure function of the table: the music slot the table is in, the
// loops the whole table hears, and each placed sound at the gain its best-placed listener hears it. One function for the lobby
// and the table (and, later, replay). Reach fields come in through `fieldOf`, so the caller
// decides when one is worked out; a listener moving never asks for a new one.

import type { OcclusionSegment } from '@dnd/core/src/shared/occlusion';
import { heard, type Listener, type ReachField } from '@dnd/core/src/shared/hearing';
import type { MusicSlot, PlacedSound, SoundCue, SoundState } from '@dnd/mechanics/sound';
import type { VoiceSpec } from './mixer';

export interface WantInput {
  sound: SoundState;
  /** The `table` slice says Start has been pressed. */
  started: boolean;
  /** The DM has closed the table this seat still shows. */
  ended: boolean;
  /** Initiative is running on the scene on screen. */
  combat: boolean;
  /** The scene on screen; null in the lobby. */
  sceneId: string | null;
  /** Where this seat hears from: its tokens, or the DM's view. Empty hears music only. */
  listeners: readonly Listener[];
  /** The map's first level: a sound or token with no level is on it. */
  firstLevelId: string | undefined;
  segmentsOf: (levelId: string | undefined) => readonly OcclusionSegment[];
  /** The reach field of a sound that is not heard through walls. */
  fieldOf: (sound: PlacedSound, levelId: string | undefined) => ReachField | null;
}

export function musicSlot(started: boolean, combat: boolean): MusicSlot {
  return !started ? 'lobby' : combat ? 'combat' : 'table';
}

/**
 * The music voice is keyed by its track, so a slot change to the same track keeps it playing
 * and a change to another crossfades. A table loop is at its volume for every seat, wherever its
 * tokens stand, from Start until the table ends. Placed sounds no listener hears are left out.
 */
export function want(input: WantInput): VoiceSpec[] {
  const { sound } = input;
  if (!sound.on) return [];
  const voices: VoiceSpec[] = [];
  const track = sound.music[musicSlot(input.started, input.combat)];
  if (track) voices.push({ key: `music:${track}`, soundId: track, bus: 'music', gain: 1, muffled: false });
  if (input.started && !input.ended) {
    for (const loop of sound.loops) voices.push({ key: `loop:${loop.id}`, soundId: loop.soundId, bus: 'sounds', gain: loop.volume, muffled: false });
  }
  if (!input.sceneId || input.listeners.length === 0) return voices;
  for (const placed of sound.byScene[input.sceneId] ?? []) {
    if (!placed.on) continue;
    const best = loudest(input, placed, placed.throughWalls ? null : () => input.fieldOf(placed, level(input, placed.levelId)));
    if (best.gain > 0) voices.push({ key: `placed:${placed.id}`, soundId: placed.soundId, bus: 'sounds', ...best });
  }
  return voices;
}

/** How loud a trap's one-shot is here. A cue with no spot is heard by the whole table at its volume. */
export function cueGain(
  cue: SoundCue,
  input: Pick<WantInput, 'listeners' | 'firstLevelId' | 'segmentsOf'>,
  fieldOf: (levelId: string | undefined) => ReachField | null,
): { gain: number; muffled: boolean } {
  if (cue.x === undefined || cue.y === undefined) return { gain: cue.volume, muffled: false };
  const placed = { x: cue.x, y: cue.y, levelId: cue.levelId, volume: cue.volume, range: cue.range ?? 6, throughWalls: !!cue.throughWalls };
  return loudest(input, placed, placed.throughWalls ? null : () => fieldOf(level(input, cue.levelId)));
}

const level = (input: Pick<WantInput, 'firstLevelId'>, id: string | undefined): string | undefined => id ?? input.firstLevelId;

type Source = Pick<PlacedSound, 'x' | 'y' | 'levelId' | 'volume' | 'range' | 'throughWalls'>;

/** The listener that hears it loudest decides; the field is asked for once, and only if needed. */
function loudest(
  input: Pick<WantInput, 'listeners' | 'firstLevelId' | 'segmentsOf'>,
  source: Source,
  field: (() => ReachField | null) | null,
): { gain: number; muffled: boolean } {
  const levelId = level(input, source.levelId);
  const at = { ...source, levelId };
  const segments = input.segmentsOf(levelId);
  let best = { gain: 0, muffled: false };
  let reach: ReachField | null | undefined;
  for (const l of input.listeners) {
    const listener = { ...l, levelId: level(input, l.levelId) };
    if (listener.levelId !== levelId) continue;
    if (field && reach === undefined) reach = field();
    const h = heard(at, listener, reach ?? null, segments);
    if (h.gain > best.gain) best = h;
  }
  return best;
}
