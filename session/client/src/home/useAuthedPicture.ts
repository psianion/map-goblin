// The home page's pictures all need a token in a header, so none can be a plain `<img src>`:
// the DM's scene thumbnail (`GET {server}/api/maps/:mapId/thumbnail`, DM token), a seat's scene
// backdrop (`GET {server}/api/maps/:mapId/backdrop`, seat token) and a seat's character
// (`GET {server}/api/assets/:assetId`, seat token). Each is fetched with `Authorization: Bearer`
// and handed back as an object URL, released again when the picture changes or the row goes.

import { useEffect, useState } from 'react';

/**
 * An object URL for `src` fetched with `token`, or null while loading, on any failure, or with
 * no `src` or no token (the row then shows its fallback).
 */
export function useAuthedPicture(src: string | null, token: string | null): string | null {
  const key = src && token ? `${src}\n${token}` : null;
  const [shown, setShown] = useState<{ key: string; url: string | null } | null>(null);

  useEffect(() => {
    if (!src || !token || !key) return;
    const controller = new AbortController();
    let made: string | null = null;
    fetch(src, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal })
      .then(async (res) => (res.ok ? URL.createObjectURL(await res.blob()) : null))
      .then(
        (url) => {
          if (controller.signal.aborted) {
            if (url) URL.revokeObjectURL(url);
            return;
          }
          made = url;
          setShown({ key, url });
        },
        () => {
          if (!controller.signal.aborted) setShown({ key, url: null });
        },
      );
    return () => {
      controller.abort();
      if (made) URL.revokeObjectURL(made);
    };
  }, [src, token, key]);

  return shown && shown.key === key ? shown.url : null;
}
