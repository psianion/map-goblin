// The players' lobby backdrop, made on the DM's table. The scene thumbnail is the whole map,
// unfogged, so it stays the DM's; the DM's browser shrinks it to a few dozen grey pixels and
// sends that (`PUT /api/maps/:mapId/backdrop`), which any seat may read. The player's page blurs
// it back up (`LobbyBackdrop.tsx`).

import { endpoints } from '../../endpoints';
import { useTableAssets } from '../../renderer/assetLoading';
import { useSessionStore } from '../../session/store';
import { tableOf } from './lobbyState';

/** Widest the backdrop gets, in pixels: enough for a blur, far too little to read a map. */
export const BACKDROP_MAX_WIDTH = 64;

/** The backdrop's size for a picture of `width` × `height`: at most 64 wide, same aspect. */
export function backdropSize(width: number, height: number): { width: number; height: number } {
  const w = Math.max(1, Math.min(BACKDROP_MAX_WIDTH, Math.round(width)));
  return { width: w, height: Math.max(1, Math.round((height * w) / Math.max(1, width))) };
}

/** Turns RGBA pixels grey in place (Rec. 601 luma), alpha kept. `ctx.filter` is missing on Safari. */
export function greyPixels(data: Uint8ClampedArray): void {
  for (let i = 0; i < data.length; i += 4) {
    const y = Math.round(0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!);
    data[i] = y;
    data[i + 1] = y;
    data[i + 2] = y;
  }
}

/** How long to wait before asking for a thumbnail again, and how often: a scene imported at the
 *  table gets its thumbnail a couple of seconds after the map is drawn (`renderer/thumbnail.ts`). */
const RETRY_MS = 4000;
const RETRIES = 3;

/** The map's thumbnail made into a backdrop and sent. False when the map has no thumbnail yet. */
async function sendBackdrop(mapId: string, token: string): Promise<boolean> {
  const url = `${endpoints.httpBase}/api/maps/${encodeURIComponent(mapId)}/`;
  const auth = { Authorization: `Bearer ${token}` };
  const thumb = await fetch(`${url}thumbnail`, { headers: auth });
  if (!thumb.ok) return false;
  const bitmap = await createImageBitmap(await thumb.blob());
  const { width, height } = backdropSize(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return true;
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const pixels = ctx.getImageData(0, 0, width, height);
  greyPixels(pixels.data);
  ctx.putImageData(pixels, 0, 0);
  const image = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.7));
  if (!image) return true;
  await fetch(`${url}backdrop`, { method: 'PUT', headers: { ...auth, 'Content-Type': image.type }, body: image });
  return true;
}

/** Runs `job` when the browser is idle (or soon, where there is no idle callback). Returns its cancel. */
function whenIdle(job: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(job);
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(job, 200);
  return () => clearTimeout(id);
}

/**
 * Sends the live scene's backdrop while the DM's table is in the lobby with "Show the scene in
 * the lobby" on: once that holds for a map, after the DM's own map is drawn, when idle. Again when
 * the live map changes or the switch comes back on. Returns the detach function. Quiet on failure.
 */
export function watchLobbyBackdrop(): () => void {
  let last: string | null = null;
  let cancel: (() => void) | null = null;

  const onChange = (): void => {
    const { you, session, loadedScene, token } = useSessionStore.getState();
    const table = tableOf(session);
    const mapId = session?.scenes.find((s) => s.id === session.activeSceneId)?.mapId ?? null;
    const drawn = useTableAssets.getState().firstSceneDone && !!mapId && loadedScene?.mapId === mapId;
    const key = you?.role === 'dm' && !table.started && table.lobbyShowsScene && drawn ? mapId : null;
    if (key === last) return;
    last = key;
    cancel?.();
    cancel = null;
    if (!key || !token) return;
    const attempt = (left: number): void => {
      cancel = whenIdle(() => {
        cancel = null;
        sendBackdrop(key, token).then(
          (sent) => {
            if (sent || left === 0 || last !== key) return;
            const timer = setTimeout(() => attempt(left - 1), RETRY_MS);
            cancel = () => clearTimeout(timer);
          },
          () => {},
        );
      });
    };
    attempt(RETRIES);
  };

  onChange();
  const offSession = useSessionStore.subscribe(onChange);
  const offAssets = useTableAssets.subscribe(onChange);
  return () => {
    offSession();
    offAssets();
    cancel?.();
  };
}
