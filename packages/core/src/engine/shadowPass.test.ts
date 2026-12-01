// The clip, and when it gets cut.
//
// Two gate walks found the shadow pass computing correct geometry and rendering nothing: the
// stencil it was masked by had been cut from a floor union that had not arrived yet, and the
// draw memo the cut was hiding behind keys on nothing the union moves. This reproduces that
// exact shape — a map loaded with floors but `mergedFloor: null`, then the union landing with
// no other input changing — so it cannot come back.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock classes live inside the factory — vi.mock is hoisted above any top-level class
// declaration it would otherwise close over (TDZ).
vi.mock('pixi.js', () => {
  class MockContainer {
    children: MockContainer[] = [];
    label = '';
    visible = true;
    destroyed = false;
    blendMode = 'normal';
    mask: unknown = null;
    filters: unknown[] = [];
    parent: MockContainer | null = null;
    worldTransform = { a: 20, b: 0 };
    /** Every `poly`/`rect` since the last `clear`, and every `fill` that committed them. */
    paths = 0;
    fills = 0;
    addChild(c: MockContainer): MockContainer {
      c.parent = this;
      this.children.push(c);
      return c;
    }
    removeChildren(): MockContainer[] {
      return this.children.splice(0);
    }
    removeChild(c: MockContainer): void {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
    }
    destroy(): void {
      this.destroyed = true;
    }
  }
  class MockGraphics extends MockContainer {
    clears = 0;
    clear(): this {
      this.clears++;
      this.paths = 0;
      this.fills = 0;
      return this;
    }
    poly(): this {
      this.paths++;
      return this;
    }
    rect(): this {
      this.paths++;
      return this;
    }
    fill(): this {
      this.fills++;
      return this;
    }
  }
  class MockSprite extends MockContainer {
    anchor = { set: (): void => {} };
    position = { set: (): void => {} };
    scale = { set: (): void => {} };
    skew = { x: 0 };
    alpha = 1;
    tint = 0;
    texture: unknown;
    // As Pixi's: a destroyed container lets go of its transform.
    destroy(): void {
      super.destroy();
      this.position = null as never;
    }
  }
  class MockBlurFilter {
    strength = 0;
    resolution = 1;
  }
  return { Container: MockContainer, Graphics: MockGraphics, Sprite: MockSprite, BlurFilter: MockBlurFilter };
});
vi.mock('./sceneGraph', () => ({ getLayerEntry: vi.fn() }));
// Clipper2's WASM is not loaded in a unit test (its real `intersection` answers [] without it),
// so the clip is the identity here — what is asserted is *which* ground the pass hands it and
// whether it draws at all, not Clipper's own arithmetic.
vi.mock('../geometry/Clipper2Engine', () => ({
  clipper2Engine: { intersection: (subjects: unknown[], clips: unknown[]) => (clips.length > 0 ? subjects : []) },
}));

import { Container, Sprite } from 'pixi.js';
import { syncPropShadows, updateShadows } from './shadowPass';
import { setTableWorld } from './worldOverride';
import { type MapEnvironment } from '../shared/world';
import { skyFrame, type SkyFrame } from '../shared/sky';
import type { TimeOfDay } from '../shared/prep';
import { SHADOW_STEPS } from '../shared/shadows';
import { useStore } from '../store/store';
import { getLayerEntry } from './sceneGraph';
import type { AssetChild, DungeonLayer, Polygon } from '../store/types';

const MAP: MapEnvironment = { environment: 'outdoor', naturalLight: true, orientation: 90 };
/** Dusk — a low sun, still clear of the sunset zero. */
const EVENING: TimeOfDay = 'dusk';
const frameAt = (time: TimeOfDay): SkyFrame => skyFrame({ ...MAP, time });

const COURTYARD: Polygon[] = [[[2, 43], [26, 43], [26, 58], [2, 58]]];

/** Fresh id per test: the pass keeps per-layer state keyed on it, for the life of the module. */
let nextId = 0;

/** One standalone wall, no floor union yet — a map as it arrives off the wire. */
const freshLayer = (): DungeonLayer =>
  ({
    id: `dungeon-${++nextId}`,
    type: 'dungeon',
    children: [],
    mergedFloor: null,
    standaloneWalls: [
      { id: 'w1', points: [[9, 43], [26, 43]], wallType: 'normal', direction: 'both', color: '#26221c', width: 0.5, roughness: 0 },
    ],
  }) as unknown as DungeonLayer;

/** What the mocked Graphics records — the real type knows nothing of these counters. */
interface Recorder {
  label: string;
  paths: number;
  fills: number;
  mask: unknown;
  children: Recorder[];
  clears: number;
}

const childLabelled = (parent: unknown, label: string): Recorder =>
  (parent as Recorder).children.find((c) => c.label === label)!;


describe('the shadow clip', () => {
  let entry: { container: InstanceType<typeof Container>; sublayers: Record<string, InstanceType<typeof Container>> };

  const drawnOf = (): Recorder => childLabelled(entry.sublayers.shadows, 'wallShadows');

  beforeEach(() => {
    useStore.getState().resetToDefault();
    // The sun falls by region: the map in the store is as Outdoor as the sky the frames are built on.
    useStore.setState((s) => {
      s.mapSettings.environment = MAP.environment;
    });
    const container = new Container();
    const shadows = new Container();
    container.addChild(shadows);
    entry = { container, sublayers: { shadows } as never };
    vi.mocked(getLayerEntry).mockReturnValue(entry as never);
  });

  afterEach(() => setTableWorld(null));

  it('draws once the floor union lands, though nothing else changed', () => {
    const layer = freshLayer();
    const frame = frameAt(EVENING);

    // Frame 1: on screen, sun casting, and no union yet — `subscribeToStore` only builds it for
    // a layer whose scene-graph entry exists, so it lands a notification later than this.
    updateShadows([layer], 1, frame);
    expect(drawnOf().fills).toBe(0);

    // The union arrives. No wall edited, no clock tick, no orientation nudge — every term the
    // draw memo used to key on is byte-identical, which is exactly why this used to be missed.
    layer.mergedFloor = COURTYARD;
    updateShadows([layer], 1, frame);
    expect(drawnOf().fills).toBe(SHADOW_STEPS);
    expect(drawnOf().paths).toBeGreaterThan(0);
  });

  it('takes the painted terrain as ground too, with no floor under it', () => {
    const layer = freshLayer();
    updateShadows([layer], 1, frameAt(EVENING));
    expect(drawnOf().fills).toBe(0);

    useStore.setState((s) => {
      s.mapSettings.terrain = { palette: [], bounds: { minX: 0, minY: 0, maxX: 30, maxY: 30 } };
    });
    updateShadows([layer], 1, frameAt(EVENING));
    expect(drawnOf().fills).toBe(SHADOW_STEPS);
  });

  it('leaves a wall standing in the void casting nothing', () => {
    // No floors, no terrain: correct behaviour, not a gap to paper over.
    updateShadows([freshLayer()], 1, frameAt(EVENING));
    expect(drawnOf().fills).toBe(0);
    expect(drawnOf().paths).toBe(0);
  });

  it('redraws when the floor is edited, not just when it first lands', () => {
    const layer = freshLayer();
    layer.mergedFloor = COURTYARD;
    updateShadows([layer], 1, frameAt(EVENING));
    const first = drawnOf().paths;
    layer.mergedFloor = [[[0, 0], [40, 0], [40, 40], [0, 40]]];
    updateShadows([layer], 1, frameAt(EVENING));
    expect(drawnOf().paths).toBe(first);
    expect(drawnOf().fills).toBe(SHADOW_STEPS);
  });

  it('hangs no PixiJS mask on the sublayer — the clip is in the geometry', () => {
    const layer = freshLayer();
    layer.mergedFloor = COURTYARD;
    updateShadows([layer], 1, frameAt(EVENING));
    expect(entry.sublayers.shadows.mask).toBeNull();
    expect(entry.container.children.some((c) => c.label === 'shadowClip')).toBe(false);
  });
});

describe('a second engine on the same page', () => {
  /** A fresh scene-graph entry for the layer, as `buildSceneGraph` makes one per engine. */
  const mountEntry = () => {
    const container = new Container();
    const shadows = new Container();
    container.addChild(shadows);
    vi.mocked(getLayerEntry).mockReturnValue({ container, sublayers: { shadows } } as never);
    return shadows;
  };
  /** The engine's teardown: the stage and everything under it destroyed, children too. */
  const destroyTree = (c: InstanceType<typeof Container>): void => {
    for (const child of c.children) destroyTree(child);
    c.destroy();
  };
  const litProp = (): { sprite: InstanceType<typeof Sprite>; obj: AssetChild } => {
    const sprite = new Sprite();
    sprite.texture = { width: 10, height: 10 } as never;
    const obj = { id: 'torch', position: { x: 10, y: 50 }, width: 1, height: 1, scale: 1, visible: true } as unknown as AssetChild;
    return { sprite, obj };
  };

  beforeEach(() => {
    useStore.getState().resetToDefault();
    useStore.setState((s) => {
      s.mapSettings.environment = MAP.environment;
    });
    // The table's clock, as `syncWorldToScene` states it: the sun every asset sync casts by.
    setTableWorld(frameAt(EVENING));
  });
  afterEach(() => setTableWorld(null));

  it('casts a prop shadow again after the engine is torn down and set up with the map still loaded', () => {
    const layer = freshLayer();
    layer.mergedFloor = COURTYARD;

    // First engine: a frame under the sun, then the asset sync mints the prop's silhouette.
    const first = mountEntry();
    updateShadows([layer], 1, frameAt(EVENING));
    syncPropShadows(layer.id, [litProp()]);
    expect(first.children.some((c) => c.label === 'prop-shadow-torch')).toBe(true);
    destroyTree(first);

    // Second engine: the asset sync fires before any frame (subscribeToAssets' fireImmediately).
    const second = mountEntry();
    expect(() => syncPropShadows(layer.id, [litProp()])).not.toThrow();
    updateShadows([layer], 1, frameAt(EVENING));
    const shadow = second.children.find((c) => c.label === 'prop-shadow-torch');
    expect(shadow?.visible).toBe(true);
    expect(shadow?.destroyed).toBe(false);
  });
});
