// The table's one-shots in the mixer: Stop all cuts the ones sounding and the ones still loading,
// and a seat whose browser waits for a press is asked for one when a one-shot comes.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetCatalogue } from './catalogue';

const param = () => ({ value: 1, cancelScheduledValues: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() });
const node = <T extends object>(over: T) => {
  const n = { connect: (to: unknown) => to, disconnect: vi.fn(), ...over };
  return n;
};
interface Source {
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}
let sources: Source[];
let ctx: FakeContext;

class FakeContext {
  state = 'running';
  currentTime = 10;
  sampleRate = 48000;
  destination = {};
  changed: () => void = () => {};
  constructor() {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    ctx = this;
  }
  createGain = () => node({ gain: param() });
  createBiquadFilter = () => node({ type: '', frequency: param() });
  createBufferSource = () => {
    const src = node({ buffer: null, onended: null, start: vi.fn(), stop: vi.fn() });
    sources.push(src);
    return src;
  };
  decodeAudioData = async () => ({ duration: 4 });
  addEventListener(_: string, fn: () => void) {
    this.changed = fn;
  }
}

const settle = () => new Promise((done) => setTimeout(done));

describe('the table’s one-shots', () => {
  let mixer: (typeof import('./mixer'))['mixer'];
  let useSoundBlocked: (typeof import('./mixer'))['useSoundBlocked'];
  beforeEach(async () => {
    sources = [];
    vi.stubGlobal('AudioContext', FakeContext);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
    vi.resetModules();
    ({ mixer, useSoundBlocked } = await import('./mixer'));
    (await import('./catalogue')).resetCatalogue([
      { id: 'woman-scream', title: 'Scream', kind: 'once', file: 'a.mp3', seconds: 4, author: 'a', licence: 'CC0', source: 's' },
    ]);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    resetCatalogue();
  });

  it('are cut while they sound, and one still loading never starts', async () => {
    mixer.playShot('woman-scream', 0.8);
    await settle();
    expect(sources[0]!.start).toHaveBeenCalledTimes(1);
    mixer.playShot('woman-scream', 0.8);
    mixer.cutShots();
    await settle();
    expect(sources[0]!.stop).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(1);
    mixer.playShot('woman-scream', 0.8);
    await settle();
    expect(sources[1]!.start).toHaveBeenCalledTimes(1);
  });

  it('leave a trap’s sound to ring out', async () => {
    mixer.playOnce('woman-scream', 0.8, false);
    await settle();
    mixer.cutShots();
    expect(sources[0]!.stop).not.toHaveBeenCalled();
  });

  it('ask for a press when one could not be heard, until there is one', () => {
    expect(mixer.running()).toBe(true);
    mixer.askForPress();
    expect(useSoundBlocked.getState().blocked).toBe(false);
    ctx.state = 'suspended';
    mixer.askForPress();
    expect(useSoundBlocked.getState().blocked).toBe(true);
    ctx.state = 'running';
    ctx.changed();
    expect(useSoundBlocked.getState().blocked).toBe(false);
    ctx.state = 'suspended';
    ctx.changed();
    expect(useSoundBlocked.getState().blocked).toBe(false);
  });
});
