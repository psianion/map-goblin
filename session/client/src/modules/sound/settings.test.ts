import { beforeEach, describe, expect, it } from 'vitest';
import { SOUND_SETTINGS_DEFAULT, readSoundSettings, resetSoundSettingsCache, setSoundSettings, subscribeSoundSettings } from './settings';

describe('sound settings', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSoundSettingsCache();
  });

  it('starts with music under the voices: Music 10%, Sounds 75%, not muted', () => {
    expect(readSoundSettings()).toEqual({ muted: false, music: 0.1, sounds: 0.75 });
    expect(SOUND_SETTINGS_DEFAULT.music).toBe(0.1);
  });

  it('keeps a change in this browser and tells its readers', () => {
    let told = 0;
    const off = subscribeSoundSettings(() => told++);
    setSoundSettings({ music: 0.5, muted: true });
    off();
    expect(told).toBe(1);
    resetSoundSettingsCache();
    expect(readSoundSettings()).toEqual({ muted: true, music: 0.5, sounds: 0.75 });
  });

  it('reads a broken or out-of-range saved value as the defaults', () => {
    localStorage.setItem('gg.table.sound', JSON.stringify({ muted: 'yes', music: 4, sounds: 'loud' }));
    expect(readSoundSettings()).toEqual({ muted: false, music: 1, sounds: 0.75 });
    resetSoundSettingsCache();
    localStorage.setItem('gg.table.sound', '{not json');
    expect(readSoundSettings()).toEqual(SOUND_SETTINGS_DEFAULT);
  });
});
