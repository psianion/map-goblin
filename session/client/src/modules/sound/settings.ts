import { useSyncExternalStore } from 'react';

/** One player's own sound levels, kept in this browser. Volumes are 0..1. */
export interface SoundSettings {
  muted: boolean;
  music: number;
  sounds: number;
}

/** Music sits under Discord voices; sounds a little above it. */
export const SOUND_SETTINGS_DEFAULT: SoundSettings = { muted: false, music: 0.1, sounds: 0.75 };

const KEY = 'gg.table.sound';
const listeners = new Set<() => void>();
let cached: SoundSettings | null = null;

const unit = (v: unknown, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback;

function load(): SoundSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<SoundSettings> | null;
    if (!raw || typeof raw !== 'object') return SOUND_SETTINGS_DEFAULT;
    return {
      muted: raw.muted === true,
      music: unit(raw.music, SOUND_SETTINGS_DEFAULT.music),
      sounds: unit(raw.sounds, SOUND_SETTINGS_DEFAULT.sounds),
    };
  } catch {
    return SOUND_SETTINGS_DEFAULT;
  }
}

export function readSoundSettings(): SoundSettings {
  cached ??= load();
  return cached;
}

export function setSoundSettings(patch: Partial<SoundSettings>): void {
  cached = { ...readSoundSettings(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(cached));
  } catch {
    /* private mode: the levels last the session */
  }
  for (const l of listeners) l();
}

export function subscribeSoundSettings(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useSoundSettings(): SoundSettings {
  return useSyncExternalStore(subscribeSoundSettings, readSoundSettings, () => SOUND_SETTINGS_DEFAULT);
}

/** Tests only: forget the cached read so the next one goes back to storage. */
export function resetSoundSettingsCache(): void {
  cached = null;
}
