// The compositor keeps its drawing objects between runs: a fog mutation redraws the ones it has
// rather than building and dropping a set of Graphics each time. Display objects need no GPU, so
// what a run leaves in the target scenes is countable in jsdom.

import { describe, expect, it } from 'vitest';
import type { Container } from 'pixi.js';
import { regionOf, setCells } from '@dnd/mechanics/fog';
import { createTierCompositor } from './tierCompositor';
import { tierPlan } from './tierPlan';

const FRAME = { minX: 0, minY: 0, maxX: 20, maxY: 10 };
const square: [number, number][] = [
  [2, 2],
  [3, 2],
  [3, 3],
  [2, 3],
];

/** Every display object under the scenes the compositor rendered. */
function liveObjects(scenes: Set<Container>): Set<Container> {
  const out = new Set<Container>();
  const walk = (c: Container): void => {
    for (const child of c.children) {
      out.add(child);
      walk(child);
    }
  };
  for (const scene of scenes) walk(scene);
  return out;
}

describe('the tier compositor', () => {
  it('draws every run with the same objects, so rebuilds do not grow what is alive', () => {
    const scenes = new Set<Container>();
    const tiers = createTierCompositor({ renderToTexture: (c) => void scenes.add(c) });
    const cleared = setCells(regionOf(FRAME)!, [
      [3, 3],
      [4, 3],
    ]);
    const withOwn = tierPlan({ frame: FRAME, cleared, own: [square], band: 0.5 });
    const without = tierPlan({ frame: FRAME, cleared, band: 0.5 });
    const look = { scale: 4, fade: 1 };

    tiers.run(withOwn, look);
    const first = liveObjects(scenes);
    expect(first.size).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) tiers.run(withOwn, look);
    expect([...liveObjects(scenes)]).toEqual([...first]);

    // A plan of another shape, nothing at all, and back: never more alive than the largest plan.
    for (let i = 0; i < 5; i++) {
      tiers.run(without, look);
      expect(liveObjects(scenes).size).toBeLessThanOrEqual(first.size);
      tiers.run({ cover: null, ops: [], cells: 0 }, look);
      expect(liveObjects(scenes).size).toBeLessThan(first.size);
      tiers.run(withOwn, look);
      expect(liveObjects(scenes).size).toBe(first.size);
    }
    tiers.destroy();
  });
});
