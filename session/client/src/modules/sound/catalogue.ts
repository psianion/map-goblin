import { useEffect, useState } from 'react';

/** One file in the sound pack (`/sounds/index.json`). */
export interface SoundEntry {
  id: string;
  title: string;
  kind: 'music' | 'loop' | 'once';
  /** Name of the file next to the index, hashed. */
  file: string;
  seconds: number;
  author: string;
  licence: string;
  source: string;
}

export const SOUNDS_BASE = '/sounds/';

let pending: Promise<SoundEntry[]> | null = null;
let loaded: SoundEntry[] | null = null;

/** The pack's list, fetched once. A failed fetch reads as an empty pack and is tried again next time. */
export function loadCatalogue(): Promise<SoundEntry[]> {
  pending ??= fetch(`${SOUNDS_BASE}index.json`)
    .then((r) => (r.ok ? (r.json() as Promise<{ sounds?: SoundEntry[] }>) : { sounds: [] }))
    .then((index) => {
      loaded = Array.isArray(index.sounds) ? index.sounds : [];
      if (loaded.length === 0) pending = null;
      return loaded;
    })
    .catch(() => {
      pending = null;
      return [];
    });
  return pending;
}

export const catalogueNow = (): SoundEntry[] | null => loaded;

/** The pack for a picker; empty until it arrives. */
export function useCatalogue(): SoundEntry[] {
  const [list, setList] = useState<SoundEntry[]>(() => loaded ?? []);
  useEffect(() => {
    let live = true;
    void loadCatalogue().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);
  return list;
}

/** Tests only. */
export function resetCatalogue(list: SoundEntry[] | null = null): void {
  loaded = list;
  pending = list ? Promise.resolve(list) : null;
}
