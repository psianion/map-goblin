import { describe, expect, it } from 'vitest';
import {
  CLOSE_MS,
  IDLE,
  OPEN_MS,
  PLAIN_CLOSE_MS,
  PLAIN_OPEN_MS,
  close,
  coverAt,
  nextChangeAt,
  ready,
  smootherstep,
  startShut,
  step,
  type Curtain,
} from './machine';

/** Run the clock to `now`, as the controller does on each frame. */
const at = (c: Curtain, now: number): Curtain => step(c, now);

describe('scene-change clouds: the clock', () => {
  it('closes over the old scene, shuts, and waits there for the new one', () => {
    let c = close(IDLE, 'b', 0, false);
    expect(c.phase).toBe('closing');
    expect(coverAt(c, 0)).toBe(0);
    expect(coverAt(c, CLOSE_MS / 2)).toBeCloseTo(0.5, 5);
    c = at(c, CLOSE_MS - 1);
    expect(c.phase).toBe('closing');
    c = at(c, CLOSE_MS);
    expect(c.phase).toBe('shut');
    expect(coverAt(c, CLOSE_MS)).toBe(1);
    // However long the scene takes, the clouds stay shut.
    c = at(c, CLOSE_MS + 60_000);
    expect(c.phase).toBe('shut');
    expect(nextChangeAt(c)).toBeNull();
  });

  it('parts only on ready for the scene it waits on', () => {
    let c = at(close(IDLE, 'b', 0, false), CLOSE_MS);
    expect(ready(c, 'a', CLOSE_MS + 10)).toBe(c);
    c = ready(c, 'b', CLOSE_MS + 10);
    expect(c.phase).toBe('opening');
    expect(coverAt(c, CLOSE_MS + 10)).toBe(1);
    expect(coverAt(c, CLOSE_MS + 10 + OPEN_MS / 2)).toBeCloseTo(0.5, 5);
    c = at(c, CLOSE_MS + 10 + OPEN_MS);
    expect(c).toEqual(IDLE);
  });

  it('holds the opening until the look has finished blending', () => {
    const shut = at(close(IDLE, 'b', 0, false), CLOSE_MS);
    const c = ready(shut, 'b', 1200, 1500);
    expect(c.phase).toBe('opening');
    expect(coverAt(c, 1200)).toBe(1);
    expect(coverAt(c, 1499)).toBe(1);
    expect(coverAt(c, 1500 + OPEN_MS / 2)).toBeCloseTo(0.5, 5);
  });

  it('a ready that comes while still closing waits for shut', () => {
    let c = ready(close(IDLE, 'b', 0, false), 'b', 100);
    expect(c.phase).toBe('closing');
    expect(coverAt(c, 100)).toBeLessThan(1);
    c = at(c, CLOSE_MS);
    expect(c.phase).toBe('opening');
    expect(coverAt(c, CLOSE_MS)).toBe(1);
  });

  it('a second switch while closing keeps closing, toward the newer scene, forgetting the old ready', () => {
    let c = ready(close(IDLE, 'b', 0, false), 'b', 100);
    c = close(c, 'c', 400, false);
    expect(c.phase).toBe('closing');
    expect(c.target).toBe('c');
    expect(c.ready).toBe(false);
    // The ramp is not restarted: the cover goes on from where it was.
    expect(coverAt(c, 400)).toBeCloseTo(smootherstep(400 / CLOSE_MS), 5);
    c = at(c, CLOSE_MS);
    expect(c.phase).toBe('shut');
    expect(ready(c, 'b', CLOSE_MS + 1).phase).toBe('shut');
    expect(ready(c, 'c', CLOSE_MS + 1).phase).toBe('opening');
  });

  it('a second switch while shut waits on the newer scene', () => {
    let c = at(close(IDLE, 'b', 0, false), CLOSE_MS);
    c = close(c, 'c', CLOSE_MS + 50, false);
    expect(c.phase).toBe('shut');
    expect(c.target).toBe('c');
    expect(ready(c, 'b', CLOSE_MS + 60)).toBe(c);
  });

  it('a second switch while opening turns the clouds back from where they are, without a jump', () => {
    let c = ready(at(close(IDLE, 'b', 0, false), CLOSE_MS), 'b', 2000);
    const now = 2000 + OPEN_MS / 2;
    const cover = coverAt(c, now);
    c = close(c, 'c', now, false);
    expect(c.phase).toBe('closing');
    expect(coverAt(c, now)).toBeCloseTo(cover, 5);
    expect(nextChangeAt(c)).toBeCloseTo(now + CLOSE_MS * (1 - cover), 5);
    c = at(c, nextChangeAt(c)!);
    expect(c.phase).toBe('shut');
    expect(c.target).toBe('c');
  });

  it('a first join starts shut and parts on ready', () => {
    let c = startShut(null, 0, false);
    expect(coverAt(c, 0)).toBe(1);
    // The DM picks a scene: still shut, now waiting on it.
    c = close(c, 'a', 500, false);
    expect(c.phase).toBe('shut');
    c = ready(c, 'a', 900);
    expect(c.phase).toBe('opening');
  });

  it('reduced motion runs the short timings', () => {
    let c = close(IDLE, 'b', 0, true);
    expect(nextChangeAt(c)).toBe(PLAIN_CLOSE_MS);
    c = ready(at(c, PLAIN_CLOSE_MS), 'b', PLAIN_CLOSE_MS);
    expect(c.plain).toBe(true);
    expect(nextChangeAt(c)).toBe(PLAIN_CLOSE_MS + PLAIN_OPEN_MS);
  });

  it('ramps are continuous: no step between neighbouring moments', () => {
    const c = close(IDLE, 'b', 0, false);
    let worst = 0;
    for (let t = 1; t <= CLOSE_MS; t++) worst = Math.max(worst, Math.abs(coverAt(c, t) - coverAt(c, t - 1)));
    // Smootherstep's steepest slope is 15/8 per unit of time.
    expect(worst).toBeLessThan((15 / 8) * (1 / CLOSE_MS) + 1e-9);
    expect(smootherstep(0)).toBe(0);
    expect(smootherstep(1)).toBe(1);
  });
});
