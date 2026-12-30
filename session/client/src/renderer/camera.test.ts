// The framing arithmetic, pinned without a GPU. The tween itself is one rAF loop over the
// same `at()` the instant path calls, so checking the endpoints checks the animation too.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Container } from 'pixi.js';
import { clearEngineSingleton, setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { FRAME_MS, easeOutExpo, frameWorldPoint, keepInView } from './camera';

const VIEWPORT = { x: 0, y: 0, width: 800, height: 600 };

function mountStage(zoom: number): Container {
  const stage = new Container();
  stage.scale.set(zoom);
  const engine = {
    stage: () => stage,
    viewport: () => VIEWPORT,
  } as unknown as RenderEngine;
  setEngineSingleton(engine, {} as SceneGraph);
  return stage;
}

/** Reduced motion is the deterministic path: one call, straight to the destination. */
function withReducedMotion(): void {
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
}

afterEach(() => {
  clearEngineSingleton();
  vi.unstubAllGlobals();
});

describe('frameWorldPoint', () => {
  it('centres the point and cuts straight there under reduced motion', () => {
    withReducedMotion();
    const stage = mountStage(40);
    frameWorldPoint(10, 5);
    expect(stage.scale.x).toBe(40);
    expect(stage.position.x).toBe(400 - 10 * 40);
    expect(stage.position.y).toBe(300 - 5 * 40);
  });

  it('lands in the middle of the clear area on the table, above the dock', () => {
    withReducedMotion();
    document.body.innerHTML = '<div data-page="table"><div data-testid="dock"></div></div>';
    const dock = document.querySelector('[data-testid="dock"]')!;
    dock.getBoundingClientRect = () => ({ height: 210 }) as DOMRect;
    const stage = mountStage(40);
    frameWorldPoint(10, 5);
    // From 68 to 600 - 210 - 24.
    expect(stage.position.y).toBe((68 + 366) / 2 - 5 * 40);
    document.body.innerHTML = '';
  });

  it('zooms in when the map is framed too far out to see a door', () => {
    withReducedMotion();
    const stage = mountStage(12);
    frameWorldPoint(10, 5);
    expect(stage.scale.x).toBe(28);
    expect(stage.position.x).toBe(400 - 10 * 28);
  });

  it('never zooms out — whoever chose this zoom chose it', () => {
    withReducedMotion();
    const stage = mountStage(70);
    frameWorldPoint(0, 0);
    expect(stage.scale.x).toBe(70);
  });

  it('lands on the same camera at the end of the tween', async () => {
    const stage = mountStage(40);
    frameWorldPoint(10, 5);
    await new Promise((resolve) => setTimeout(resolve, FRAME_MS + 80));
    expect(stage.position.x).toBeCloseTo(400 - 10 * 40, 3);
    expect(stage.position.y).toBeCloseTo(300 - 5 * 40, 3);
  });

  it('is a no-op before the engine has booted', () => {
    clearEngineSingleton();
    expect(() => frameWorldPoint(1, 1)).not.toThrow();
  });

  it('eases out — most of the distance is covered early', () => {
    expect(easeOutExpo(0)).toBe(0);
    expect(easeOutExpo(1)).toBe(1);
    expect(easeOutExpo(0.5)).toBeGreaterThan(0.9);
  });
});

describe('keepInView', () => {
  // 800 by 600 at zoom 40: two squares are 80 px, so a point rests between 80 and 720, 80 and 520.
  it('leaves the camera alone while the point is well inside', () => {
    withReducedMotion();
    const stage = mountStage(40);
    keepInView(10, 5);
    keepInView(2, 13);
    expect([stage.position.x, stage.position.y]).toEqual([0, 0]);
  });

  it('slides by the overshoot past two squares from the edge, and never zooms', () => {
    withReducedMotion();
    const stage = mountStage(40);
    keepInView(18.5, 5); // 740 across: 20 past
    expect([stage.position.x, stage.position.y]).toEqual([-20, 0]);
    keepInView(1.5, 0.5); // 40 across and 20 down: 40 and 60 short
    expect([stage.position.x, stage.position.y]).toEqual([20, 60]);
    expect(stage.scale.x).toBe(40);
  });

  it('brings the point to the middle where the area is too small for both margins', () => {
    withReducedMotion();
    const stage = mountStage(400);
    keepInView(10, 5);
    expect([stage.position.x, stage.position.y]).toEqual([400 - 4000, 300 - 2000]);
    expect(stage.scale.x).toBe(400);
  });

  it('is a no-op before the engine has booted', () => {
    expect(() => keepInView(1, 1)).not.toThrow();
  });
});
