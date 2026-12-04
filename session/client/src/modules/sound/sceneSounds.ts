import type { PlacedSound } from '@dnd/mechanics/sound';
import { shownSceneId, useSessionStore } from '../../session/store';
import { soundOf } from './director';

const NO_SOUNDS: PlacedSound[] = [];

/** The shown scene's placed sounds, as the DM's copy holds them. */
export function useSceneSounds(): { sceneId: string | null; sounds: PlacedSound[] } {
  // The scene whose map is on screen: through a switch, the old map keeps its own sounds.
  const sceneId = useSessionStore(shownSceneId);
  const sounds = useSessionStore((s) => (sceneId ? soundOf(s.session).byScene[sceneId] : undefined)) ?? NO_SOUNDS;
  return { sceneId, sounds };
}
