import { createRoot } from 'react-dom/client';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import { mountWhenEngineReady } from '../../renderer/overlayLayer';
import { mountSoundTool } from './place';
import { SoundLayer } from './SoundLayer';

/** The Sound tab's `onMap`: the Sound tool, and the markers and card in their own root over the map. */
export function soundOnMap(): () => void {
  return mountWhenEngineReady((engine: RenderEngine) => {
    const downTool = mountSoundTool(engine);
    const host = document.createElement('div');
    // No box of its own: the layer sizes to the map, and the card is fixed.
    host.style.display = 'contents';
    engine.canvas().closest('[data-testid="game-canvas"]')?.parentElement?.appendChild(host);
    const root = createRoot(host);
    root.render(<SoundLayer />);
    return () => {
      downTool();
      // Outside React's own commit: the dock's effects are what tear this down.
      queueMicrotask(() => {
        root.unmount();
        host.remove();
      });
    };
  });
}
