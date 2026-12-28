// The table's one AudioContext: a music bus and a sounds bus under a master gain. Voices are
// decoded buffers; a looping voice loops by overlapping copies of itself, so a file's loop
// point and its MP3 padding are never heard. Every gain change is a ramp. Nothing here runs
// per animation frame: loops are scheduled ahead on timers, ramps on the audio clock.

import { create } from 'zustand';
import { SOUNDS_BASE, loadCatalogue, type SoundEntry } from './catalogue';
import type { SoundSettings } from './settings';

export type Bus = 'music' | 'sounds';

/** One voice the director wants playing, with its gain before the player's own levels. */
export interface VoiceSpec {
  key: string;
  soundId: string;
  bus: Bus;
  gain: number;
  muffled: boolean;
}

/** Seconds two copies of a looping file overlap. */
const OVERLAP: Record<Bus, number> = { music: 3, sounds: 1 };
/** Music slots crossfade over this long. */
export const MUSIC_FADE_S = 2;
/** A placed sound's gain follows its listener this smoothly. */
export const SOUND_EASE_S = 0.15;
/** A one-shot cut short by Stop all. */
const SHOT_CUT_S = 0.15;
/** A placed sound or a table loop starting or stopping. */
const SOUND_START_S = 0.4;
/** The player's own levels. */
const LEVEL_RAMP_S = 0.2;
/** Low-pass corner for a sound heard through a wall. */
const MUFFLED_HZ = 700;
/** The trap one-shot the Test button plays. */
const TEST_SOUND = 'click';

interface Copy {
  src: AudioBufferSourceNode;
  env: GainNode;
}

interface Voice {
  spec: VoiceSpec;
  out: GainNode;
  filter: BiquadFilterNode;
  buffer: AudioBuffer | null;
  copies: Copy[];
  timer: ReturnType<typeof setTimeout> | undefined;
  stopping: boolean;
}

/** Whether the context is waiting for a press, while something should be playing. */
export const useSoundBlocked = create<{ blocked: boolean }>()(() => ({ blocked: false }));

/** From wherever it is now to `value`, in a straight line over `seconds`. */
function rampTo(param: AudioParam, value: number, seconds: number, now: number): void {
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(value, now + Math.max(0.01, seconds));
}

class Mixer {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private buses: Record<Bus, GainNode> | null = null;
  private voices = new Map<string, Voice>();
  private buffers = new Map<string, Promise<AudioBuffer | null>>();
  private allowLoad = false;
  private levels: { master: number; music: number; sounds: number } = { master: 1, music: 0.1, sounds: 0.75 };
  private preview: { src: AudioBufferSourceNode; env: GainNode } | null = null;
  /** The table's one-shots sounding now, and how many times they were all cut: one still loading then never starts. */
  private shots = new Set<Copy>();
  private cuts = 0;
  /** A one-shot came while the browser was still waiting for a press. */
  private missed = false;

  /** The context, made on first need. Null where the browser has no Web Audio. */
  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    const Ctor = typeof window !== 'undefined' ? window.AudioContext : undefined;
    if (!Ctor) return null;
    const ctx = new Ctor();
    const master = ctx.createGain();
    master.gain.value = this.levels.master;
    master.connect(ctx.destination);
    const music = ctx.createGain();
    music.gain.value = this.levels.music;
    music.connect(master);
    const sounds = ctx.createGain();
    sounds.gain.value = this.levels.sounds;
    sounds.connect(master);
    this.ctx = ctx;
    this.master = master;
    this.buses = { music, sounds };
    ctx.addEventListener('statechange', () => this.sayBlocked());
    return ctx;
  }

  /** Called inside a press: lets the browser start sound. Synchronous up to `resume`. */
  unlock(): void {
    const ctx = this.context();
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
  }

  /** Files may be fetched from now on (the map, or the lobby, is on screen). */
  setAllowLoad(on: boolean): void {
    if (this.allowLoad === on) return;
    this.allowLoad = on;
    if (on) for (const v of this.voices.values()) if (!v.buffer && !v.stopping) this.fill(v);
  }

  /** The player's own levels and the DM's master switch. */
  setLevels(settings: SoundSettings, on: boolean): void {
    const next = { master: settings.muted || !on ? 0 : 1, music: settings.music, sounds: settings.sounds };
    const was = this.levels;
    if (next.master === was.master && next.music === was.music && next.sounds === was.sounds) return;
    this.levels = next;
    const ctx = this.ctx;
    if (!ctx || !this.master || !this.buses) return;
    const now = ctx.currentTime;
    rampTo(this.master.gain, this.levels.master, LEVEL_RAMP_S, now);
    rampTo(this.buses.music.gain, this.levels.music, LEVEL_RAMP_S, now);
    rampTo(this.buses.sounds.gain, this.levels.sounds, LEVEL_RAMP_S, now);
  }

  /** Bring the playing voices to `specs`: new ones fade in, gone ones fade out, the rest ease. */
  apply(specs: readonly VoiceSpec[]): void {
    if (specs.length === 0 && this.voices.size === 0) return;
    const ctx = this.context();
    if (!ctx || !this.buses) return;
    const now = ctx.currentTime;
    const wanted = new Set<string>();
    for (const spec of specs) {
      wanted.add(spec.key);
      const v = this.voices.get(spec.key);
      if (v && !v.stopping) {
        if (v.spec.gain !== spec.gain) rampTo(v.out.gain, spec.gain, SOUND_EASE_S, now);
        if (v.spec.muffled !== spec.muffled) rampTo(v.filter.frequency, this.corner(spec.muffled), SOUND_EASE_S, now);
        v.spec = spec;
        continue;
      }
      if (v) this.drop(v, 0);
      this.voices.set(spec.key, this.start(ctx, spec));
    }
    for (const v of [...this.voices.values()]) {
      if (wanted.has(v.spec.key) || v.stopping) continue;
      this.drop(v, v.spec.bus === 'music' ? MUSIC_FADE_S : SOUND_START_S);
    }
    this.sayBlocked();
  }

  /** Whether a sound started now is heard now: a context still waiting for a press would keep it for later. */
  running(): boolean {
    return this.context()?.state === 'running';
  }

  /** One sound, once, on the sounds bus. */
  playOnce(soundId: string, gain: number, muffled: boolean): void {
    this.once(soundId, gain, muffled, false);
  }

  /** A one-shot the DM fired for the whole table: as `playOnce`, but `cutShots` stops it. */
  playShot(soundId: string, gain: number): void {
    this.once(soundId, gain, false, true);
  }

  /** The table's one-shots stop, those sounding and those still loading. */
  cutShots(): void {
    this.cuts += 1;
    const now = this.ctx?.currentTime ?? 0;
    for (const { src, env } of this.shots) {
      rampTo(env.gain, 0, SHOT_CUT_S, now);
      src.stop(now + SHOT_CUT_S + 0.05);
    }
    this.shots.clear();
  }

  /** A one-shot this seat could not hear: the prompt shows until a press, as it does for a loop. */
  askForPress(): void {
    this.missed = true;
    this.sayBlocked();
  }

  private once(soundId: string, gain: number, muffled: boolean, shot: boolean): void {
    const ctx = this.context();
    if (!ctx || !this.buses || gain <= 0) return;
    const sounds = this.buses.sounds;
    const cuts = this.cuts;
    void this.buffer(soundId).then((buffer) => {
      if (!buffer || (shot && cuts !== this.cuts)) return;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = this.corner(muffled);
      const env = ctx.createGain();
      env.gain.value = gain;
      src.connect(filter).connect(env).connect(sounds);
      const copy = { src, env };
      if (shot) this.shots.add(copy);
      src.onended = () => {
        env.disconnect();
        this.shots.delete(copy);
      };
      src.start();
    });
  }

  /**
   * P3 — dice made here, no file: a rattle of a few short filtered clicks for the Rolling beat,
   * or one soft click as the result settles. `soft` is someone else's roll. On the sounds bus,
   * so the Sounds level and the DM's master switch hold; never starts the context itself.
   */
  dice(kind: 'rattle' | 'settle', soft: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.buses || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const clicks = kind === 'rattle' ? 5 : 1;
    for (let i = 0; i < clicks; i++) {
      const length = Math.floor(ctx.sampleRate * 0.035);
      const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let j = 0; j < length; j++) data[j] = (Math.random() * 2 - 1) * Math.pow(1 - j / length, 3);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = 1700 + Math.random() * 1900;
      band.Q.value = 1.2;
      const env = ctx.createGain();
      env.gain.value = (soft ? 0.1 : 0.28) * (kind === 'settle' ? 0.6 : 1 - i * 0.13);
      src.connect(band).connect(env).connect(this.buses.sounds);
      src.onended = () => env.disconnect();
      src.start(now + i * 0.075 + Math.random() * 0.03);
    }
  }

  /** The Test button: the trap sound at the player's levels. A press, so it may load and unlock. */
  test(): void {
    this.unlock();
    this.playOnce(TEST_SOUND, 1, false);
  }

  /** A picker tile's play button: the file from its start, faded out after a few seconds. */
  previewSound(entry: SoundEntry): void {
    this.unlock();
    const ctx = this.context();
    if (!ctx || !this.buses) return;
    this.stopPreview();
    const bus = this.buses[entry.kind === 'music' ? 'music' : 'sounds'];
    void this.buffer(entry.id).then((buffer) => {
      if (!buffer) return;
      this.stopPreview();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      const env = ctx.createGain();
      const now = ctx.currentTime;
      const length = Math.min(buffer.duration, 6);
      env.gain.setValueAtTime(0, now);
      env.gain.linearRampToValueAtTime(1, now + 0.05);
      env.gain.setValueAtTime(1, now + length - 0.5);
      env.gain.linearRampToValueAtTime(0, now + length);
      src.connect(env).connect(bus);
      src.onended = () => env.disconnect();
      src.start(now);
      src.stop(now + length);
      this.preview = { src, env };
    });
  }

  private stopPreview(): void {
    const p = this.preview;
    if (!p || !this.ctx) return;
    this.preview = null;
    const now = this.ctx.currentTime;
    rampTo(p.env.gain, 0, 0.1, now);
    p.src.stop(now + 0.12);
  }

  /** `window.__soundProbe()`: the context, the levels, and each voice with its gain. */
  probe() {
    return {
      state: this.ctx?.state ?? 'none',
      levels: { ...this.levels },
      voices: [...this.voices.values()]
        .filter((v) => !v.stopping)
        .map((v) => ({
          key: v.spec.key,
          soundId: v.spec.soundId,
          bus: v.spec.bus,
          gain: v.spec.gain,
          muffled: v.spec.muffled,
          loaded: !!v.buffer,
        })),
    };
  }

  private corner(muffled: boolean): number {
    return muffled ? MUFFLED_HZ : (this.ctx?.sampleRate ?? 48000) / 2;
  }

  private start(ctx: AudioContext, spec: VoiceSpec): Voice {
    const out = ctx.createGain();
    out.gain.value = 0;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = this.corner(spec.muffled);
    filter.connect(out).connect(this.buses![spec.bus]);
    const v: Voice = { spec, out, filter, buffer: null, copies: [], timer: undefined, stopping: false };
    if (this.allowLoad) this.fill(v);
    return v;
  }

  /** Once its file is in, the voice starts looping and fades up to where it should be. */
  private fill(v: Voice): void {
    void this.buffer(v.spec.soundId).then((buffer) => {
      const ctx = this.ctx;
      if (!buffer || !ctx || v.stopping || v.buffer) return;
      v.buffer = buffer;
      const now = ctx.currentTime;
      this.loop(v, now, true);
      rampTo(v.out.gain, v.spec.gain, v.spec.bus === 'music' ? MUSIC_FADE_S : SOUND_START_S, now);
    });
  }

  /** One copy from `at`; the next one is set going a second before it is needed. */
  private loop(v: Voice, at: number, first: boolean): void {
    const ctx = this.ctx!;
    const buffer = v.buffer!;
    const length = buffer.duration;
    const overlap = Math.min(OVERLAP[v.spec.bus], length / 4);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const env = ctx.createGain();
    env.gain.setValueAtTime(first ? 1 : 0, at);
    if (!first) env.gain.linearRampToValueAtTime(1, at + overlap);
    env.gain.setValueAtTime(1, at + length - overlap);
    env.gain.linearRampToValueAtTime(0, at + length);
    src.connect(env).connect(v.filter);
    const copy = { src, env };
    v.copies.push(copy);
    src.onended = () => {
      env.disconnect();
      v.copies = v.copies.filter((c) => c !== copy);
    };
    src.start(at);
    src.stop(at + length);
    const next = at + length - overlap;
    v.timer = setTimeout(() => !v.stopping && this.loop(v, next, false), Math.max(0, (next - ctx.currentTime - 1) * 1000));
  }

  private drop(v: Voice, fade: number): void {
    v.stopping = true;
    clearTimeout(v.timer);
    if (this.voices.get(v.spec.key) === v) this.voices.delete(v.spec.key);
    const ctx = this.ctx!;
    const now = ctx.currentTime;
    rampTo(v.out.gain, 0, fade, now);
    for (const c of v.copies) c.src.stop(now + fade + 0.05);
    setTimeout(() => v.out.disconnect(), (fade + 0.2) * 1000);
  }

  private buffer(soundId: string): Promise<AudioBuffer | null> {
    let p = this.buffers.get(soundId);
    if (!p) {
      p = loadCatalogue()
        .then((list) => {
          const entry = list.find((s) => s.id === soundId);
          if (!entry) {
            // Not in the pack, or the pack did not load: looked for again next time.
            this.buffers.delete(soundId);
            return null;
          }
          return fetch(`${SOUNDS_BASE}${entry.file}`)
            .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`sound ${entry.file}: ${r.status}`))))
            .then((bytes) => this.context()!.decodeAudioData(bytes));
        })
        .catch((err: unknown) => {
          console.warn('[sound] could not load', soundId, err);
          this.buffers.delete(soundId);
          return null;
        });
      this.buffers.set(soundId, p);
    }
    return p;
  }

  private sayBlocked(): void {
    const waiting = this.ctx?.state === 'suspended';
    if (!waiting) this.missed = false;
    const blocked = waiting && (this.voices.size > 0 || this.missed);
    if (useSoundBlocked.getState().blocked !== blocked) useSoundBlocked.setState({ blocked });
  }
}

export const mixer = new Mixer();
