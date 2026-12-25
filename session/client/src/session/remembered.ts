// Small choices this browser keeps (the Map tab's family, the fog brush's size, map labels), one
// `gg-` key each. Storage can be missing or refuse (private mode): the choice then lasts the
// session. What comes back is only text; the caller checks it is still a choice it offers.

/** The value kept under `key`, or null for none. */
export function readRemembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode: the choice lasts the session */
  }
}
