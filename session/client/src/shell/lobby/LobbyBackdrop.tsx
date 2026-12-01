// Behind the lobby (plan 2.1 item 1): the live scene's picture, blurred and greyed, under a
// scrim of the page colour. The thumbnail does not wait for the map download. With no picture
// the letter SceneThumb falls back to is transparent, so the page stays plain.

import { SceneThumb } from '../../modules/scene/SceneThumb';

export function LobbyBackdrop({ scene }: { scene: { name: string; mapId: string } }) {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden" data-testid="lobby-backdrop">
      <SceneThumb scene={{ ...scene, thumbnail: true }} className="absolute -inset-16 block text-transparent blur-[22px] grayscale select-none" />
      <div className="absolute inset-0 bg-bg/45" />
    </div>
  );
}
