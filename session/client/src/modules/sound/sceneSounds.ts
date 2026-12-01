import type { PlacedSound } from '@dnd/mechanics/sound';
import { useSessionStore } from '../../session/store';
import { soundOf } from './director';

const NO_SOUNDS: PlacedSound[] = [];

/** The live scene's placed sounds, as the DM's copy holds them. */
export function useSceneSounds(): { sceneId: string | null; sounds: PlacedSound[] } {
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const sounds = useSessionStore((s) => (sceneId ? soundOf(s.session).byScene[sceneId] : undefined)) ?? NO_SOUNDS;
  return { sceneId, sounds };
}
