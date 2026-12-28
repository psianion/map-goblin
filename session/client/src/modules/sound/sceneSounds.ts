import type { Level } from '@dnd/core/src/shared/types';
import { useStore } from '@dnd/core/src/store/store';
import type { PlacedSound } from '@dnd/mechanics/sound';
import { shownSceneId, useSessionStore } from '../../session/store';
import { useAsPlayers } from '../fog/asPlayers';
import { soundOf } from './director';

const NO_SOUNDS: PlacedSound[] = [];

/** The shown scene's placed sounds, as the DM's copy holds them. */
export function useSceneSounds(): { sceneId: string | null; sounds: PlacedSound[] } {
  // The scene whose map is on screen: through a switch, the old map keeps its own sounds.
  const sceneId = useSessionStore(shownSceneId);
  const sounds = useSessionStore((s) => (sceneId ? soundOf(s.session).byScene[sceneId] : undefined)) ?? NO_SOUNDS;
  return { sceneId, sounds };
}

/** The level a sound is on, to say beside it; undefined on a one-level scene. A sound with no level is on the first. */
export function useSoundLevel(): (sound: PlacedSound) => Level | undefined {
  const levels = useStore((s) => s.levels);
  return (sound) => (levels.length > 1 ? (levels.find((l) => l.id === sound.levelId) ?? levels[0]) : undefined);
}

/** Why sounds cannot be placed or opened right now, for the Sound tab to say; null when they can. */
export function usePlaceBlocked(): string | null {
  const on = useSessionStore((s) => soundOf(s.session).on);
  const asPlayers = useAsPlayers((s) => s.on);
  if (!on) return 'Table sound is off, so nobody hears a thing. Turn it on to use these.';
  if (asPlayers) return 'Players do not see sound markers. Turn off "As players see it" to place or open one.';
  return null;
}

/** What the dock's Sound tab says of itself while table sound is off, open or not. */
export function useSoundOffWords(): string | null {
  return useSessionStore((s) => soundOf(s.session).on) ? null : 'Table sound is off, nobody hears anything';
}
