import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import {
  QUIET_MS,
  WINDOW_MS,
  applyPictureChoice,
  capFor,
  judgeWindow,
  mountPictureQuality,
  nextResolution,
  readPictureChoice,
  startRule,
  type RuleState,
  type WindowCounts,
} from './pictureQuality';

/** A second of a 2x table drawing every tick at 60 fps; override what a test is about. */
const second = (at: number, over: Partial<WindowCounts> = {}): WindowCounts => ({
  at,
  ticks: 60,
  drawn: 60,
  hidden: false,
  mapRev: 0,
  resolution: 2,
  ...over,
});
const slow = (at: number, over: Partial<WindowCounts> = {}): WindowCounts => second(at, { ticks: 20, drawn: 20, ...over });

/** Feed windows in order; the caps stepped to, in order. */
function run(windows: WindowCounts[], state: RuleState = startRule(0)): { steps: number[]; state: RuleState } {
  const steps: number[] = [];
  for (const w of windows) {
    const judged = judgeWindow(state, w);
    state = judged.state;
    if (judged.stepTo !== null) steps.push(judged.stepTo);
  }
  return { steps, state };
}

const s = (n: number): number => n * WINDOW_MS;

describe('the Auto step-down rule', () => {
  it('steps down after three slow drawing windows in a row', () => {
    expect(run([slow(s(1)), slow(s(2))]).steps).toEqual([]);
    expect(run([slow(s(1)), slow(s(2)), slow(s(3))]).steps).toEqual([1.5]);
  });

  it('lets a window at rest neither count nor reset the streak', () => {
    const idle = (at: number) => second(at, { ticks: 15, drawn: 9 });
    expect(run([slow(s(1)), idle(s(2)), idle(s(3)), slow(s(4))]).steps).toEqual([]);
    expect(run([slow(s(1)), idle(s(2)), slow(s(3)), idle(s(4)), slow(s(5))]).steps).toEqual([1.5]);
  });

  it('resets the streak on a drawing window that ran fast', () => {
    expect(run([slow(s(1)), slow(s(2)), second(s(3)), slow(s(4)), slow(s(5))]).steps).toEqual([]);
    expect(run([slow(s(1)), slow(s(2)), second(s(3), { ticks: 40 }), slow(s(4)), slow(s(5)), slow(s(6))]).steps).toEqual([1.5]);
  });

  it('ignores, and resets on, a window while the tab is hidden', () => {
    expect(run([slow(s(1)), slow(s(2)), slow(s(3), { hidden: true }), slow(s(4))]).steps).toEqual([]);
  });

  it('ignores the windows in the five seconds after a map load', () => {
    const loaded = (at: number) => slow(at, { mapRev: 1 });
    // The load is seen in the window ending at 2 s: that window and the five after it say nothing.
    const quiet = [slow(s(1)), loaded(s(2)), loaded(s(3)), loaded(s(4)), loaded(s(5)), loaded(s(6)), loaded(s(7))];
    expect(run(quiet).steps).toEqual([]);
    expect(run([...quiet, loaded(s(8)), loaded(s(9))]).steps).toEqual([]);
    expect(run([...quiet, loaded(s(8)), loaded(s(9)), loaded(s(10))]).steps).toEqual([1.5]);
  });

  it('ignores the windows in the five seconds after a step, then steps 2 → 1.5 → 1 → 0.75 → 0.5 and no further', () => {
    let state = startRule(0);
    const steps: number[] = [];
    let resolution = 2;
    for (let i = 1; i <= 40; i++) {
      const judged = judgeWindow(state, slow(s(i), { resolution }));
      state = judged.state;
      if (judged.stepTo !== null) {
        steps.push(judged.stepTo);
        resolution = judged.stepTo;
        // The three windows after a step are inside its quiet time.
        expect(run([slow(s(i + 1), { resolution }), slow(s(i + 2), { resolution }), slow(s(i + 3), { resolution })], state).steps).toEqual([]);
      }
    }
    expect(steps).toEqual([1.5, 1, 0.75, 0.5]);
    expect(QUIET_MS).toBe(5000);
  });

  it('steps down to 0.5 and no further', () => {
    expect(nextResolution(2)).toBe(1.5);
    expect(nextResolution(1.5)).toBe(1);
    expect(nextResolution(1)).toBe(0.75);
    expect(nextResolution(0.75)).toBe(0.5);
    expect(nextResolution(0.5)).toBeNull();
  });

  it('steps a 1x screen to 0.75 after three slow windows', () => {
    expect(run([slow(s(1), { resolution: 1 }), slow(s(2), { resolution: 1 })]).steps).toEqual([]);
    const windows = Array.from({ length: 3 }, (_, i) => slow(s(i + 1), { resolution: 1 }));
    expect(run(windows).steps).toEqual([0.75]);
  });

  it('never steps a table already at 0.5', () => {
    const windows = Array.from({ length: 20 }, (_, i) => slow(s(i + 1), { resolution: 0.5 }));
    expect(run(windows).steps).toEqual([]);
  });

  it('steps a 1.25x screen straight to 1', () => {
    expect(nextResolution(1.25)).toBe(1);
    const windows = Array.from({ length: 3 }, (_, i) => slow(s(i + 1), { resolution: 1.25 }));
    expect(run(windows).steps).toEqual([1]);
  });
});

/** An engine on a 2x screen whose ticker and frame count the test drives by hand. */
function fakeEngine() {
  const listeners = new Set<() => void>();
  let drawn = 0;
  const caps: number[] = [];
  const viewport = { width: 800, height: 600, dpr: 2 };
  const engine = {
    ticker: () => ({ add: (fn: () => void) => listeners.add(fn), remove: (fn: () => void) => listeners.delete(fn) }),
    drawnFrames: () => drawn,
    viewport: () => ({ ...viewport }),
    setMaxResolution: (cap: number) => {
      caps.push(cap);
      viewport.dpr = Math.min(2, cap);
    },
  } as unknown as RenderEngine;
  /** One second at `fps`, every tick drawing. */
  const second = (fps: number) => {
    for (let i = 0; i < fps; i++) for (const l of listeners) l();
    drawn += fps;
    vi.advanceTimersByTime(WINDOW_MS);
  };
  return { engine, caps, second, listeners };
}

describe('mountPictureQuality', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
  afterEach(() => {
    vi.useRealTimers();
    localStorage.removeItem('gg.table.picture');
  });

  it('on Auto, steps down a table that keeps running slow', () => {
    const t = fakeEngine();
    const unmount = mountPictureQuality(t.engine, { watch: true });
    for (let i = 0; i < 3; i++) t.second(20);
    expect(t.caps).toEqual([2, 1.5]);
    unmount();
    expect(t.listeners.size).toBe(0);
  });

  it('never steps on Sharp, Fast or Low', () => {
    for (const choice of ['sharp', 'fast', 'low'] as const) {
      applyPictureChoice(choice);
      const t = fakeEngine();
      const unmount = mountPictureQuality(t.engine, { watch: true });
      for (let i = 0; i < 10; i++) t.second(20);
      expect(t.caps).toEqual([capFor(choice)]);
      unmount();
    }
  });

  it('applies a change of choice at once, and Auto again starts sharp', () => {
    const t = fakeEngine();
    const unmount = mountPictureQuality(t.engine, { watch: true });
    applyPictureChoice('fast');
    applyPictureChoice('auto');
    expect(t.caps).toEqual([2, 1, 2]);
    unmount();
  });

  it('without watch, sets the cap but adds nothing to the ticker', () => {
    applyPictureChoice('fast');
    const t = fakeEngine();
    const unmount = mountPictureQuality(t.engine, { watch: false });
    expect(t.caps).toEqual([1]);
    expect(t.listeners.size).toBe(0);
    unmount();
  });
});

describe('the picture choice', () => {
  afterEach(() => localStorage.removeItem('gg.table.picture'));

  it('is Auto until chosen, and remembers the choice on this device', () => {
    expect(readPictureChoice()).toBe('auto');
    applyPictureChoice('fast');
    expect(localStorage.getItem('gg.table.picture')).toBe('fast');
    expect(readPictureChoice()).toBe('fast');
    applyPictureChoice('sharp');
    expect(readPictureChoice()).toBe('sharp');
    applyPictureChoice('low');
    expect(localStorage.getItem('gg.table.picture')).toBe('low');
    expect(readPictureChoice()).toBe('low');
  });

  it('reads anything unknown as Auto', () => {
    localStorage.setItem('gg.table.picture', 'ultra');
    expect(readPictureChoice()).toBe('auto');
  });

  it('caps Sharp and Auto at 2, Fast at 1, Low at 0.5', () => {
    expect(capFor('sharp')).toBe(2);
    expect(capFor('auto')).toBe(2);
    expect(capFor('fast')).toBe(1);
    expect(capFor('low')).toBe(0.5);
  });
});
