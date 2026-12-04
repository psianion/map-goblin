// Behind the lobby (plan 2.1 item 1): the live scene's backdrop, blurred, under a scrim of the
// page colour. The backdrop is a tiny grey picture the DM's table makes from the thumbnail
// (`backdropUpload.ts`); the thumbnail itself is the unfogged map and never reaches a player. It
// does not wait for the map download. With no backdrop the page stays plain.

import { useEffect, useState } from 'react';
import { endpoints } from '../../endpoints';
import { useSessionStore } from '../../session/store';

/** When to ask again after finding no backdrop: the DM's table may still be making it. */
const RETRY_AFTER_MS = [3000, 8000, 20000];

/** The backdrop's object URL; null while loading or when the map has none. */
function useBackdrop(mapId: string): string | null {
  const [resolved, setResolved] = useState<{ id: string; url: string | null } | null>(null);
  useEffect(() => {
    let cancelled = false;
    let made: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const token = useSessionStore.getState().token;
    const ask = (tries: number): void => {
      fetch(`${endpoints.httpBase}/api/maps/${encodeURIComponent(mapId)}/backdrop`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
        .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
        .then((url) => {
          made = url;
          if (cancelled) {
            if (url) URL.revokeObjectURL(url);
            return;
          }
          setResolved({ id: mapId, url });
          const wait = url ? undefined : RETRY_AFTER_MS[tries];
          if (wait !== undefined) timer = setTimeout(() => ask(tries + 1), wait);
        })
        .catch(() => {});
    };
    ask(0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      if (made) URL.revokeObjectURL(made);
    };
  }, [mapId]);
  return resolved?.id === mapId ? resolved.url : null;
}

export function LobbyBackdrop({ scene }: { scene: { mapId: string } }) {
  const url = useBackdrop(scene.mapId);
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 overflow-hidden" data-testid="lobby-backdrop" data-image={url ? 'true' : undefined}>
      {url && (
        <span className="absolute -inset-16 block overflow-hidden blur-[22px] grayscale select-none">
          {/* Dimmed in the dark theme, so the picture stays calm behind the dark card. */}
          <img src={url} alt="" className="size-full object-cover dark:brightness-[0.55]" />
        </span>
      )}
      <div className="absolute inset-0 bg-bg/45" />
    </div>
  );
}
