import { useEffect } from 'react';
import { create } from 'zustand';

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

/** The pack as it stands: null until it arrives, and whether the last fetch of it failed. */
const useCatalogueState = create<{ list: SoundEntry[] | null; failed: boolean }>()(() => ({ list: null, failed: false }));

const NO_SOUNDS: SoundEntry[] = [];

/** The pack's list, fetched once. A failed fetch reads as an empty pack, says so, and is tried again next time. */
export function loadCatalogue(): Promise<SoundEntry[]> {
  pending ??= fetch(`${SOUNDS_BASE}index.json`)
    .then((r) => (r.ok ? (r.json() as Promise<{ sounds?: SoundEntry[] }>) : Promise.reject(new Error(`sound list: ${r.status}`))))
    .then((index) => {
      const list = Array.isArray(index.sounds) ? index.sounds : [];
      if (list.length === 0) pending = null;
      useCatalogueState.setState({ list, failed: false });
      return list;
    })
    .catch(() => {
      pending = null;
      useCatalogueState.setState({ failed: true });
      return [];
    });
  return pending;
}

export const catalogueNow = (): SoundEntry[] | null => useCatalogueState.getState().list;

/** The pack for a picker; empty until it arrives. */
export function useCatalogue(): SoundEntry[] {
  useEffect(() => void loadCatalogue(), []);
  return useCatalogueState((s) => s.list) ?? NO_SOUNDS;
}

/** Whether the pack could not be fetched, so an empty picker can say why. */
export const useCatalogueFailed = (): boolean => useCatalogueState((s) => s.failed);

/** Tests only. */
export function resetCatalogue(list: SoundEntry[] | null = null): void {
  useCatalogueState.setState({ list, failed: false });
  pending = list ? Promise.resolve(list) : null;
}
