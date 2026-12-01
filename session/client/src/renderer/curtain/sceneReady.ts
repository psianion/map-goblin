// When the scene under the clouds is ready to be seen: its map is drawn, its art is in and its
// fog is cut for it. The same waits the players' picture makes before it is taken (`viewer.ts`),
// bounded, so art that never comes in leaves the clouds to part on its placeholders rather than
// stay shut.
import type { MapTextureSource } from '@dnd/core/src/engine/mapTextureRefs';
import type { TokensState } from '@dnd/mechanics/tokens';
import { sceneTokens } from '../../modules/tokens/play';
import { useSessionStore } from '../../session/store';
import { sceneArtIds, waitForArt } from '../../view/viewer';

/** The longest the clouds wait on a scene's art and fog once its map is drawn. */
const DRAWN_MS = 6000;

/** The next animation frame, or a tenth of a second where a hidden tab gets none. */
const nextFrame = (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
    setTimeout(resolve, 100);
  });

/** Resolves once `test` holds, or at the deadline, whichever is first. */
function until(test: () => boolean, deadline: number): Promise<void> {
  if (test()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(finish, Math.max(0, deadline - performance.now()));
    const stop = useSessionStore.subscribe(() => {
      if (test()) finish();
    });
  });
}

export async function waitSceneDrawn(sceneId: string): Promise<void> {
  const deadline = performance.now() + DRAWN_MS;
  // The painted ground the fog is cut round, decoded off the new map's splats.
  await until(() => useSessionStore.getState().paintedArea !== null, deadline);
  const { mapData, session } = useSessionStore.getState();
  const tokens = sceneTokens(session?.modules.tokens as TokensState | undefined, sceneId);
  const pictures = [...new Set(tokens.flatMap((t) => (!t.packAsset && t.imageAssetId ? [t.imageAssetId] : [])))];
  try {
    if (mapData) await waitForArt(sceneArtIds(mapData as MapTextureSource, tokens), pictures, deadline);
  } catch {
    /* past the deadline: what has not come in draws as its placeholder, as it would without the clouds */
  }
  // The fog rebuilds on the paint on its next frame; the engine then draws both.
  await nextFrame();
  await nextFrame();
}
