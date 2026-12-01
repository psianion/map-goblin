import { afterEach, describe, expect, it, vi } from 'vitest';
import { installTimerFrames } from './frameTimers';

describe('drawing page frames', () => {
  afterEach(() => vi.useRealTimers());

  it('runs frame callbacks on a timer, so a hidden frame still draws', () => {
    vi.useFakeTimers();
    const target = { requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined } as unknown as Window;
    installTimerFrames(target);
    const ran = vi.fn();
    target.requestAnimationFrame(ran);
    vi.advanceTimersByTime(20);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('cancels a frame that has not run', () => {
    vi.useFakeTimers();
    const target = { requestAnimationFrame: () => 0, cancelAnimationFrame: () => undefined } as unknown as Window;
    installTimerFrames(target);
    const ran = vi.fn();
    target.cancelAnimationFrame(target.requestAnimationFrame(ran));
    vi.advanceTimersByTime(20);
    expect(ran).not.toHaveBeenCalled();
  });
});
