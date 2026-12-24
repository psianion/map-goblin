import { describe, expect, it, vi, beforeEach } from 'vitest';

// The composite itself needs a GPU, so the browser gate owns "does it look right". What is
// checkable here is which draws run, in which order, into which buffers, and that nothing is
// allocated per recomposite — so Pixi and the texture loader are stubbed down to bookkeeping
// and `updateAndRender` runs end to end on the CPU.
const counts = vi.hoisted(() => ({ graphics: 0, sprites: 0, gradients: 0 }));
vi.mock('pixi.js', () => {
  class Point {
    x = 0;
    y = 0;
    set(x: number, y?: number): void {
      this.x = x;
      this.y = y ?? x;
    }
  }
  class MockContainer {
    label = '';
    children: MockContainer[] = [];
    visible = true;
    alpha = 1;
    tint = 0xffffff;
    blendMode = 'normal';
    filters: unknown[] = [];
    mask: unknown = null;
    rotation = 0;
    position = new Point();
    scale = new Point();
    addChild(c: MockContainer): MockContainer {
      this.children.push(c);
      return c;
    }
    removeChild(c: MockContainer): MockContainer {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      return c;
    }
    removeChildren(): void {
      this.children = [];
    }
    destroy(): void {}
  }
  class MockGraphics extends MockContainer {
    /** Every fill this shape was given since its last clear. */
    fills: unknown[] = [];
    /** How many times its geometry was rebuilt. */
    clears = 0;
    constructor() {
      super();
      counts.graphics++;
    }
    clear(): this {
      this.clears++;
      this.fills = [];
      return this;
    }
    rect(): this { return this; }
    poly(): this { return this; }
    fill(style?: unknown): this { this.fills.push(style); return this; }
    stroke(): this { return this; }
    moveTo(): this { return this; }
    lineTo(): this { return this; }
    closePath(): this { return this; }
  }
  class MockSprite extends MockContainer {
    texture: unknown;
    // PixiJS's size setters keep the scale's current sign (measureMixin's _setWidth /
    // _setHeight), so a flip applied on one sync is still there on the next.
    private w = 0;
    private h = 0;
    get width(): number { return this.w; }
    set width(v: number) {
      const local = (this.texture as { width?: number } | undefined)?.width ?? 0;
      const sign = Math.sign(this.scale.x) || 1;
      this.scale.x = local ? (v / local) * sign : sign;
      this.w = v;
    }
    get height(): number { return this.h; }
    set height(v: number) {
      const local = (this.texture as { height?: number } | undefined)?.height ?? 0;
      const sign = Math.sign(this.scale.y) || 1;
      this.scale.y = local ? (v / local) * sign : sign;
      this.h = v;
    }
    anchor = { set: (): void => {} };
    constructor(texture?: unknown) {
      super();
      this.texture = texture;
      counts.sprites++;
    }
  }
  class MockFillGradient {
    constructor() {
      counts.gradients++;
    }
    destroy(): void {}
  }
  class MockRenderTexture {}
  class MockMeshGeometry {
    private buffers: Record<string, { data: Float32Array; update: () => void }>;
    constructor(o: { positions: Float32Array; uvs: Float32Array }) {
      this.buffers = { aPosition: { data: o.positions, update: () => {} }, aUV: { data: o.uvs, update: () => {} } };
    }
    getBuffer(name: string) { return this.buffers[name]; }
    destroy(): void {}
  }
  class MockMesh extends MockContainer {
    geometry: unknown;
    shader: unknown;
    constructor(o: { geometry: unknown; shader: unknown }) {
      super();
      this.geometry = o.geometry;
      this.shader = o.shader;
    }
  }
  // Pixi turns a plain object of { value, type } into a uniform group; a texture source stays itself.
  const shaderFrom = (o: { resources: Record<string, Record<string, { value?: unknown }>> }) => ({
    resources: Object.fromEntries(
      Object.entries(o.resources).map(([name, r]) => [
        name,
        name.endsWith('Uniforms') ? { uniforms: Object.fromEntries(Object.entries(r).map(([k, u]) => [k, u.value])) } : r,
      ]),
    ),
    destroy: () => {},
  });
  class MockMatrix {
    a = 1;
    b = 0;
    c = 0;
    d = 1;
    tx = 0;
    ty = 0;
    set(a: number, b: number, c: number, d: number, tx: number, ty: number): this {
      Object.assign(this, { a, b, c, d, tx, ty });
      return this;
    }
  }
  class MockFilter {
    strength: number;
    blendMode = 'normal';
    matrix: number[] = [];
    constructor(o: { strength?: number } = {}) {
      this.strength = o.strength ?? 0;
    }
    destroy(): void {}
  }
  return {
    BlurFilter: MockFilter,
    ColorMatrixFilter: MockFilter,
    Container: MockContainer,
    Graphics: MockGraphics,
    Sprite: MockSprite,
    FillGradient: MockFillGradient,
    Matrix: MockMatrix,
    RenderTexture: MockRenderTexture,
    Mesh: MockMesh,
    MeshGeometry: MockMeshGeometry,
    Shader: { from: shaderFrom },
    // The icon glyphs rasterize through `lucideIcons`, which falls back to `Texture.WHITE`
    // wherever there is no 2D context — jsdom, i.e. here.
    Texture: { WHITE: { width: 1, height: 1 }, from: () => ({ width: 1, height: 1 }), EMPTY: { source: {} } },
  };
});
vi.mock('../../assets/textureLoader', () => ({
  resolveTexture: () => ({ width: 64, height: 64 }),
}));

import {
  AMBIENT_STEP_MS,
  HOT_MS,
  DARKNESS_ALPHA,
  LightingRenderer,
  animationFactor,
  falloffAt,
  flickerNoise,
  gradedLight,
  headroom,
  isolateContent,
  lightingSignature,
  nightOnlyActive,
  rgb,
  W_LIGHT_GRADE,
  type LightingContent,
} from './LightingRenderer';
import { Container, Graphics } from 'pixi.js';
import { LightManager } from './LightManager';
import type { RenderEngine } from '../RenderEngine';
import type { AssetChild, LightChild } from '../../store/types';
import { skyFrame } from '../../shared/sky';
import { clearFreeze } from '../../shared/freeze';
import { mergeWeight } from '../../shared/lightMerge';
import { blurPasses } from '../../shared/plateauShade';

const light = (over: Partial<LightChild> = {}): LightChild => ({
  id: 'light-1',
  name: 'Brazier',
  childType: 'light',
  visible: true,
  color: '#ffaa55',
  radius: 40,
  featherRadius: 8,
  intensity: 0.9,
  falloff: 'quadratic',
  position: { x: 12, y: 20 },
  ...over,
});

const prop = (over: Partial<AssetChild> = {}): AssetChild => ({
  id: 'brazier',
  name: 'Brazier',
  childType: 'asset',
  visible: true,
  objectType: 'asset',
  assetId: 'brazier',
  position: { x: 3, y: 3 },
  rotation: 0,
  scale: 1,
  width: 1,
  height: 1,
  tint: '#ffffff',
  flipX: false,
  flipY: false,
  glows: true,
  ...over,
});

const NIGHT = skyFrame({ environment: 'outdoor', time: 'night' });
const NOON = skyFrame({ environment: 'outdoor', time: 'day' });

const clean = () => 0;
const sig = (
  lights: LightChild[] = [light()],
  cam: [number, number, number] = [100, 200, 1.5],
  size: [number, number] = [1280, 720],
  gradeKey = 'grade',
  staleness: (id: string) => number = clean,
) => lightingSignature(cam[0], cam[1], cam[2], size[0], size[1], gradeKey, lights, staleness);

beforeEach(() => {
  clearFreeze();
});

describe('lightingSignature', () => {
  it('is stable while nothing moves — the frame the guard skips', () => {
    expect(sig()).toBe(sig());
  });

  const changes: [string, () => string][] = [
    ['camera x (pan)', () => sig([light()], [101, 200, 1.5])],
    ['camera y (pan)', () => sig([light()], [100, 201, 1.5])],
    ['zoom', () => sig([light()], [100, 200, 1.6])],
    ['viewport width', () => sig([light()], [100, 200, 1.5], [1281, 720])],
    ['viewport height', () => sig([light()], [100, 200, 1.5], [1280, 721])],
    ['the grade (regions, sky, DM-lit)', () => sig([light()], [100, 200, 1.5], [1280, 720], 'other')],
    ['light moved', () => sig([light({ position: { x: 13, y: 20 } })])],
    ['light radius', () => sig([light({ radius: 41 })])],
    ['light colour', () => sig([light({ color: '#ff0000' })])],
    ['light intensity', () => sig([light({ intensity: 0.5 })])],
    ['light falloff', () => sig([light({ falloff: 'linear' })])],
    ['light bright edge', () => sig([light({ featherRadius: 9 })])],
    ['light cone', () => sig([light({ cone: { angle: 90, direction: 0 } })])],
    ['light animation', () => sig([light({ animation: { kind: 'pulse', speed: 1 } })])],
    ['light becomes darkness', () => sig([light({ darkness: true })])],
    ['light through walls', () => sig([light({ throughWalls: true })])],
    ['a second light', () => sig([light(), light({ id: 'light-2' })])],
    ['no lights at all', () => sig([])],
    ['visibility polygon invalidated', () => sig([light()], [100, 200, 1.5], [1280, 720], 'grade', () => 1)],
    ['the glowing props', () => lightingSignature(100, 200, 1.5, 1280, 720, 'grade', [light()], clean, () => 1, 'glow')],
    ['the animation clock, when given', () => lightingSignature(100, 200, 1.5, 1280, 720, 'grade', [light()], clean, () => 1, '', 5)],
    ['the content revision', () => lightingSignature(100, 200, 1.5, 1280, 720, 'grade', [light()], clean, () => 1, '', undefined, '7')],
  ];

  for (const [what, produce] of changes) {
    it(`changes when ${what}`, () => {
      expect(produce()).not.toBe(sig());
    });
  }
});

// ── The renderer on a fake engine ───────────────────────────────────────────

type FakeTexture = { width: number; height: number; resolution?: number; format?: string; source?: object; destroy: () => void };

/**
 * The map every fake table stands on: 40 by 30 cells. With the two-cell margin that is 44 by 34,
 * so the static buffers take 2048 / 44 texels a cell and come out 2048 by 1583.
 */
const MAP_FRAME = { minX: 0, minY: 0, maxX: 40, maxY: 30 };
const MAP_TPU = 2048 / 44;
const MAP_BUFFER = { width: 2048, height: Math.round(34 * MAP_TPU), resolution: 1 };
type Node = { label?: string; children?: Node[]; visible?: boolean; fills?: unknown[]; clears?: number; alpha?: number; texture?: unknown };

/** A renderer on a fake engine that records every pass as (root label, target). `float` gives the engine half-float targets. */
function table(initialLights: LightChild[] = [light()], glows: AssetChild[] = [], float = false) {
  const overlay = {
    children: [] as Node[],
    addChild(c: Node) {
      this.children.push(c);
      return c;
    },
    removeChild(c: Node) {
      const i = this.children.indexOf(c);
      if (i >= 0) this.children.splice(i, 1);
      return c;
    },
  };
  const viewport = { width: 1280, height: 720, dpr: 1 };
  const passes: { label: string; target: FakeTexture; root: Node; clear?: boolean; transform?: { a: number; tx: number; ty: number } }[] = [];
  let made = 0;
  const textures: FakeTexture[] = [];
  const engine = {
    overlay: () => overlay,
    viewport: () => viewport,
    worldToScreen: (wx: number, wy: number) => ({ x: wx, y: wy }),
    ...(float ? { supportsFloatTargets: () => true } : {}),
    createRenderTexture: (width: number, height: number, resolution?: number, format?: string): FakeTexture => {
      made++;
      const texture: FakeTexture = { width, height, resolution, format, source: {}, destroy: () => {} };
      textures.push(texture);
      return texture;
    },
    renderToTexture: (c: unknown, texture: FakeTexture, clear?: boolean, _shows?: string, transform?: { a: number; tx: number; ty: number }) => {
      const root = c as Node;
      passes.push({
        label: root.label || root.children?.[0]?.label || '',
        target: texture,
        root,
        clear,
        ...(transform ? { transform: { a: transform.a, tx: transform.tx, ty: transform.ty } } : {}),
      });
    },
  } as unknown as RenderEngine;

  const lights = new LightManager();
  lights.syncFromStore(initialLights);
  lights.rebuildIfDirty([]);
  lights.setGlows(
    glows.map((p) => ({ prop: p, strength: p.glow?.strength ?? 0.9, animation: p.glow?.animation })),
    glows.map((p) => p.id).join(','),
  );

  const renderer = new LightingRenderer(engine, viewport.width, viewport.height);
  renderer.setSky(NIGHT);
  // The map's frame, as the render loop hands it over: the static buffers lie over it.
  renderer.setFrame(MAP_FRAME);
  const frame = (ambient = '#ffffff'): void => renderer.updateAndRender(lights, 100, 200, 1.5, ambient);
  frame();
  frame();
  const labels = (): string[] => passes.map((p) => p.label);
  const find = (root: Node, label: string): Node | undefined => {
    if (root.label === label) return root;
    for (const c of root.children ?? []) {
      const hit = find(c, label);
      if (hit) return hit;
    }
    return undefined;
  };
  const lastRoot = (label: string): Node => passes.filter((p) => p.label === label).at(-1)!.root;
  const sprite = (): { visible: boolean } =>
    overlay.children.find((c) => c.label === 'lightingComposite') as unknown as { visible: boolean };
  return { renderer, lights, overlay, viewport, passes, labels, frame, sprite, find, lastRoot, made: () => made, textures };
}

const iconCount = (overlay: { children: Node[] }): number =>
  overlay.children.filter((c) => (c.label ?? '').startsWith('light-icon-')).length;

describe('the four draws', () => {
  it('grade, light, final in that order — and the darkness mask only when a darkness source burns', () => {
    const t = table();
    t.passes.length = 0;
    t.renderer.invalidate();
    t.frame('#202030');
    expect(t.labels()).toEqual(['gradeRoot', 'lightRoot', 'finalRoot']);

    const d = table([light(), light({ id: 'void', darkness: true, position: { x: 20, y: 20 } })]);
    d.passes.length = 0;
    d.renderer.invalidate();
    d.frame('#202030');
    expect(d.labels()).toEqual(['gradeRoot', 'lightRoot', 'darkRoot', 'finalRoot']);
  });

  it('draws nothing on an idle frame', () => {
    const t = table();
    const settled = t.passes.length;
    t.frame();
    expect(t.passes.length).toBe(settled);
  });

  it('composes grade + light, then lays the darkness over both in black', () => {
    const t = table([light({ id: 'void', darkness: true })]);
    const final = t.lastRoot('finalRoot');
    const [bg, grade, lit, , dark] = final.children as (Node & { blendMode?: string; tint?: number })[];
    // The level's grade under it all, for the view round the map's frame.
    expect(bg).toMatchObject({ label: 'finalBg', visible: true });
    expect(grade!.label).toBe('gradeSprite');
    expect(lit).toMatchObject({ label: 'lightSprite', blendMode: 'add' });
    expect(dark).toMatchObject({ label: 'darkSprite', tint: 0x000000, alpha: DARKNESS_ALPHA, visible: true });
  });

  it('draws darkness sources into the darkness mask, never into the light buffer', () => {
    const t = table([light({ id: 'void', darkness: true })]);
    const lightLayer = t.find(t.lastRoot('lightRoot'), 'lightLayer')!;
    expect((lightLayer.children ?? []).filter((c) => c.label === 'light-void' && c.visible)).toHaveLength(0);
    const dark = t.find(t.lastRoot('darkRoot'), 'darkLayer')!;
    expect((dark.children ?? []).filter((c) => c.label === 'light-void' && c.visible)).toHaveLength(1);
  });

  it('the DM-lit view drops the darkness masks and lights every region', () => {
    const t = table([light({ id: 'void', darkness: true })]);
    t.renderer.setSky(NIGHT, { allLit: true });
    t.passes.length = 0;
    t.frame();
    expect(t.labels()).not.toContain('darkRoot');
    expect(t.renderer.currentGrade()).toBe('#ffffff');
  });
});

describe('no light cap (agreed gap: the 24 cap, and the fog mask used another set)', () => {
  const many = (n: number): LightChild[] =>
    Array.from({ length: n }, (_, i) => light({ id: `light-${i}`, position: { x: i * 3, y: 0 } }));

  it('draws all 60 lights into the one light buffer', () => {
    const t = table(many(60));
    const layer = t.find(t.lastRoot('lightRoot'), 'lightLayer')!;
    expect((layer.children ?? []).filter((c) => c.label?.startsWith('light-light-') && c.visible)).toHaveLength(60);
  });

  it('costs the same number of draws for 1 light as for 60', () => {
    const one = table(many(1));
    one.passes.length = 0;
    one.lights.invalidateAll();
    one.frame('#101010');
    const sixty = table(many(60));
    sixty.passes.length = 0;
    sixty.lights.invalidateAll();
    sixty.frame('#101010');
    expect(sixty.passes.length).toBe(one.passes.length);
  });
});

describe('nothing allocated per recomposite (agreed gap: a Graphics leak per frame)', () => {
  it('keeps the pool and every allocation constant over 500 recomposites', () => {
    const t = table(
      Array.from({ length: 20 }, (_, i) => light({ id: `l${i}`, position: { x: i, y: i } })),
      [prop()],
    );
    const pool = t.renderer.poolSize();
    const graphics = counts.graphics;
    const sprites = counts.sprites;
    const gradients = counts.gradients;
    for (let i = 0; i < 500; i++) t.renderer.updateAndRender(t.lights, 100 + i, 200, 1.5, '#ffffff');
    expect(t.renderer.stats.recomposites).toBeGreaterThanOrEqual(500);
    expect(t.renderer.poolSize()).toBe(pool);
    expect(counts.graphics).toBe(graphics);
    expect(counts.sprites).toBe(sprites);
    expect(counts.gradients).toBe(gradients);
  });

  it('rebuilds a light’s geometry only when its polygon goes stale, never on a pan', () => {
    const t = table();
    const g = t.find(t.lastRoot('lightRoot'), 'light-light-1')!;
    const clears = g.clears!;
    t.renderer.updateAndRender(t.lights, 300, 200, 1.5, '#ffffff');
    expect(g.clears).toBe(clears);
    t.lights.invalidateAll();
    t.frame();
    expect(g.clears).toBe(clears + 1);
  });

  it('drops a pooled light when it leaves the map', () => {
    const t = table([light(), light({ id: 'b' })]);
    expect(t.renderer.poolSize()).toBe(2);
    t.lights.syncFromStore([light()]);
    t.frame('#000001');
    expect(t.renderer.poolSize()).toBe(1);
  });
});

/** Runs `fn` with the page clock `ms` ahead: a flicker or pulse redraws on its own slower clock. */
function laterBy(ms: number, fn: () => void): void {
  const now = performance.now() + ms;
  vi.spyOn(performance, 'now').mockReturnValue(now);
  try {
    fn();
  } finally {
    vi.restoreAllMocks();
  }
}

describe('glowing props', () => {
  it('draw their own sprite into the light buffer, white, at their strength', () => {
    const t = table([], [prop({ glow: { strength: 0.4 } })]);
    const glows = t.find(t.lastRoot('lightRoot'), 'glowLayer')!;
    const sprite = (glows.children ?? []).find((c) => c.label === 'glow-brazier')!;
    expect(sprite.alpha).toBeCloseTo(0.4);
  });

  it('count as animated when their glow is', () => {
    const steady = table([], [prop()]);
    steady.passes.length = 0;
    steady.frame();
    expect(steady.passes).toHaveLength(0);
    const pulsing = table([], [prop({ glow: { strength: 0.9, animation: { kind: 'pulse', speed: 1 } } })]);
    pulsing.passes.length = 0;
    laterBy(AMBIENT_STEP_MS, () => pulsing.frame());
    expect(pulsing.labels()).toEqual(['lightRoot', 'finalRoot']);
  });

  it('keep a flipped glow flipped through re-syncs caused by other things', () => {
    // The glow pool re-poses every pooled sprite on every light pass, so the flip has to
    // come out the same each time or a mirrored prop's glow mirrors back and forth.
    const candle = prop({ id: 'candle', glow: { strength: 0.9 } });
    const t = table([], [prop({ flipY: true }), prop({ id: 'lamp', flipX: true }), candle]);
    type Glow = { label?: string; alpha: number; scale: { x: number; y: number } };
    const glow = (id: string): Glow =>
      (t.find(t.lastRoot('lightRoot'), 'glowLayer')!.children as unknown as Glow[]).find((c) => c.label === `glow-${id}`)!;
    const scales = () => ({ brazier: { ...glow('brazier').scale }, lamp: { ...glow('lamp').scale } });
    const first = scales();
    expect(first.brazier.y).toBeLessThan(0);
    expect(first.brazier.x).toBeGreaterThan(0);
    expect(first.lamp.x).toBeLessThan(0);
    expect(first.lamp.y).toBeGreaterThan(0);

    // A change of sky redraws the light buffer (a pan no longer does: it lies over the map).
    t.passes.length = 0;
    t.renderer.setSky(NOON);
    t.renderer.updateAndRender(t.lights, 101, 200, 1.5, '#ffffff');
    expect(t.labels()).toContain('lightRoot');
    expect(scales()).toEqual(first);

    // Another prop's glow changes.
    const glows = [prop({ flipY: true }), prop({ id: 'lamp', flipX: true }), { ...candle, glow: { strength: 0.3 } }];
    t.lights.setGlows(
      glows.map((p) => ({ prop: p, strength: p.glow?.strength ?? 0.9, animation: p.glow?.animation })),
      'candle-dimmed',
    );
    t.renderer.updateAndRender(t.lights, 101, 200, 1.5, '#ffffff');
    expect(glow('candle').alpha).toBeCloseTo(0.3);
    expect(scales()).toEqual(first);
  });
});

describe('animation', () => {
  it('adds the time term only while something animates, and then redraws only the light buffer', () => {
    const t = table([light({ animation: { kind: 'flicker', speed: 1 } })]);
    t.passes.length = 0;
    laterBy(AMBIENT_STEP_MS, () => t.frame());
    expect(t.labels()).toEqual(['lightRoot', 'finalRoot']);
    const still = table([light()]);
    still.passes.length = 0;
    still.frame();
    expect(still.passes).toHaveLength(0);
  });

  it('flicker shakes intensity by ±20 % and reach by ±6 %, seeded per light', () => {
    let swing = 0;
    for (let t = 0; t < 20; t += 0.037) {
      const f = animationFactor({ kind: 'flicker', speed: 1 }, 'a', t);
      expect(f.intensity).toBeGreaterThanOrEqual(0.8 - 1e-9);
      expect(f.intensity).toBeLessThanOrEqual(1.2 + 1e-9);
      expect(Math.abs(f.radius - 1)).toBeLessThanOrEqual(0.06 + 1e-9);
      expect(f.radius - 1).toBeCloseTo((f.intensity - 1) * 0.3, 9);
      swing = Math.max(swing, Math.abs(f.intensity - 1));
    }
    // Visibly stronger than the old ±12 % shimmer.
    expect(swing).toBeGreaterThan(0.12);
    expect(flickerNoise('a', 1)).not.toBe(flickerNoise('b', 1));
    expect(flickerNoise('a', 1)).toBe(flickerNoise('a', 1));
  });

  it('pulse breathes between 70 % and 100 %, and no animation is steady', () => {
    const values = [0, 0.5, 1, 1.5, 2, 2.5].map((t) => animationFactor({ kind: 'pulse', speed: 1 }, 'x', t).intensity);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0.7);
    expect(Math.max(...values)).toBeLessThanOrEqual(1);
    expect(animationFactor(undefined, 'x', 3)).toEqual({ intensity: 1, radius: 1 });
  });

  it('stands still under a freeze', () => {
    (globalThis as { __GG_FREEZE__?: unknown }).__GG_FREEZE__ = { minutes: 720 };
    const t = table([light({ animation: { kind: 'flicker', speed: 1 } })]);
    t.passes.length = 0;
    t.frame();
    expect(t.passes).toHaveLength(0);
  });
});

describe('night-only and level-filtered lights', () => {
  it('a night-only light burns inside its darkness window only', () => {
    expect(nightOnlyActive({ nightOnly: { min: 0.5, max: 1 } }, 0.2)).toBe(false);
    expect(nightOnlyActive({ nightOnly: { min: 0.5, max: 1 } }, 0.9)).toBe(true);
    expect(nightOnlyActive({}, 0)).toBe(true);
    const t = table([light({ nightOnly: { min: 0.5, max: 1 } })]);
    const visible = () =>
      (t.find(t.lastRoot('lightRoot'), 'lightLayer')!.children ?? []).filter((c) => c.label === 'light-light-1' && c.visible);
    expect(visible()).toHaveLength(1);
    // Frozen, so the light goes out at once rather than over its 300 ms fade.
    (globalThis as { __GG_FREEZE__?: unknown }).__GG_FREEZE__ = { minutes: 720 };
    t.renderer.setSky(NOON);
    for (let i = 0; i < 3; i++) t.renderer.updateAndRender(t.lights, 100 + i, 200, 1.5, '#ffffff');
    expect(visible()).toHaveLength(0);
  });

  it('draws only the lights the manager holds — the shown level’s (subscribeToStore filters by level)', () => {
    const t = table([light({ id: 'here' })]);
    const layer = t.find(t.lastRoot('lightRoot'), 'lightLayer')!;
    expect((layer.children ?? []).map((c) => c.label)).toContain('light-here');
    t.lights.syncFromStore([]);
    t.frame('#000002');
    expect((layer.children ?? []).map((c) => c.label)).not.toContain('light-here');
  });
});

describe('the grade mask', () => {
  it('grades by the regions the manager was given, each room face its own colour', () => {
    const t = table([]);
    t.renderer.setSky(NOON);
    t.lights.setRegions({
      level: { place: 'outdoor', tint: '#ffffff' },
      rooms: [{ id: 'r', face: [[0, 0], [4, 0], [4, 4], [0, 4]], light: { place: 'underground', tint: '#ffffff' } }],
      key: 'k1',
    });
    t.frame();
    const faces = t.find(t.lastRoot('gradeRoot'), 'gradeFaces') as Node & { fills: { color: number }[] };
    expect(faces.fills).toHaveLength(1);
    expect(faces.fills[0]!.color).toBeLessThan(0x404040);
    expect(t.renderer.currentGrade()).toBe('#ffffff');
  });

  it('without regions grades by the frame’s ambient, as before (a lightless map still composites)', () => {
    const t = table([]);
    t.renderer.setSky(NOON);
    t.frame('#2d2d44');
    expect(t.sprite().visible).toBe(true);
    expect(t.renderer.currentGrade()).toBe('#2d2d44');
  });
});

describe('the guard in place', () => {
  it('recomposites at the new (half-res) size when the viewport resized', () => {
    const t = table();
    t.viewport.width = 1600;
    t.viewport.height = 900;
    t.frame();
    expect(t.passes.at(-1)!.target).toMatchObject({ width: 800, height: 450 });
  });

  it('remakes only the screen-sized buffer once when the screen density changes, then nothing while it holds', () => {
    const t = table();
    const before = t.made();
    const settled = t.passes.length;
    t.viewport.dpr = 2;
    t.frame();
    // The static buffers lie over the map at resolution 1: the density does not touch them.
    expect(t.made() - before).toBe(1);
    expect(t.labels().slice(settled)).toEqual(['finalRoot']);
    const redrawn = t.passes.length;
    t.frame();
    expect(t.made() - before).toBe(1);
    expect(t.passes.length).toBe(redrawn);
  });

  it('recomposites when a door swing invalidates the light polygons', () => {
    const t = table();
    const settled = t.passes.length;
    t.lights.invalidateAll();
    t.frame();
    expect(t.passes.length).toBeGreaterThan(settled);
  });

  it('recomposites when the sky changes', () => {
    const t = table();
    const settled = t.passes.length;
    t.renderer.setSky(NOON);
    t.frame();
    expect(t.passes.length).toBeGreaterThan(settled);
  });

  it('stays out of the live view while the composite is off, and comes back when on', () => {
    const t = table();
    t.renderer.setLiveComposite(false);
    t.frame('#101010');
    expect(t.sprite().visible).toBe(false);
    t.renderer.setLiveComposite(true);
    t.frame('#101010');
    expect(t.sprite().visible).toBe(true);
  });
});

describe('the grade, as arithmetic', () => {
  it('leaves a torch reading as a torch under a cold night', () => {
    const graded = gradedLight('#ffb454', '#1a1a2e');
    expect(graded[0]).toBeGreaterThan(graded[1]);
    expect(graded[1]).toBeGreaterThan(graded[2]);
    expect(W_LIGHT_GRADE).toBeGreaterThan(0);
  });

  it('a neutral white grade leaves a torch as authored', () => {
    expect(gradedLight('#ffb454', '#ffffff')).toEqual(rgb('#ffb454'));
  });

  it('keeps one light inside the range at every grade (headroom)', () => {
    for (const grade of ['#000000', '#181c28', '#808080', '#ffffff']) {
      const [gr, gg, gb] = rgb(grade);
      const c = gradedLight('#ffffff', grade).map((v) => v * headroom(grade));
      expect(Math.max(gr + c[0]!, gg + c[1]!, gb + c[2]!)).toBeLessThanOrEqual(255);
    }
  });

  it('falloff runs out at the rim with no ring', () => {
    for (const f of ['quadratic', 'linear'] as const) {
      expect(falloffAt(f, 0)).toBe(1);
      expect(falloffAt(f, 1)).toBe(0);
    }
    expect(falloffAt('quadratic', 0.5)).toBeCloseTo(0.75, 10);
  });
});

describe('icons', () => {
  it('draws the editing icons unless something opts out', () => {
    const t = table();
    expect(iconCount(t.overlay)).toBe(1);
    t.renderer.setIconsVisible(false);
    expect(iconCount(t.overlay)).toBe(0);
  });

  it('keeps the excepted lights` icons while the rest are hidden, and brings all back', () => {
    const t = table([light({ id: 'a' }), light({ id: 'b', position: { x: 30, y: 30 } })]);
    expect(iconCount(t.overlay)).toBe(2);
    t.renderer.setIconsVisible(false, ['b']);
    t.frame();
    const labels = () => t.overlay.children.map((c) => c.label).filter((l) => (l ?? '').startsWith('light-icon-'));
    expect(labels()).toEqual(['light-icon-b']);
    t.renderer.setIconsVisible(true);
    t.frame();
    expect(iconCount(t.overlay)).toBe(2);
  });
});

describe('the export: renderInto takes a frame', () => {
  const target = (): FakeTexture => ({ width: 4096, height: 3072, destroy: () => {} });

  it('runs the same four draws at the export size, resolution 1, and multiplies onto the file', () => {
    const t = table();
    const tex = target();
    t.passes.length = 0;
    t.renderer.renderInto(tex as never, 128, 4096, 3072, NOON);
    expect(t.labels().slice(0, 3)).toEqual(['gradeRoot', 'lightRoot', 'finalRoot']);
    expect(t.passes[0]!.target).toMatchObject({ width: 2048, height: 1536, resolution: 1 });
    expect(t.passes.at(-1)).toMatchObject({ label: 'lightingCompositeExport', target: tex });
  });

  it('grades by the frame it is handed, not the last live one', () => {
    const t = table([]);
    t.lights.setRegions({ level: { place: 'outdoor', tint: '#ffffff' }, rooms: [], key: 'k' });
    t.renderer.setSky(NIGHT);
    t.frame();
    const nightGrade = t.renderer.currentGrade();
    t.passes.length = 0;
    t.renderer.renderInto(target() as never, 128, 4096, 3072, NOON);
    const bg = t.find(t.passes[0]!.root, 'gradeBg') as Node & { fills: { color: number }[] };
    expect(bg.fills[0]!.color).toBe(0xffffff);
    expect(nightGrade).not.toBe('#ffffff');
  });

  it('draws a night-only light by the export’s darkness, every light with no fade', () => {
    const t = table([light({ id: 'night', nightOnly: { min: 0.5, max: 1 } })]);
    t.passes.length = 0;
    t.renderer.renderInto(target() as never, 128, 4096, 3072, NOON);
    const layer = t.find(t.passes.find((p) => p.label === 'lightRoot')!.root, 'lightLayer')!;
    expect((layer.children ?? []).filter((c) => c.label === 'light-night' && c.visible)).toHaveLength(0);
  });
});

describe('content only: the bare sheet is never lit', () => {
  /** A world container shaped like the scene graph's: content, the sheet fill, and the rest. */
  function world() {
    const root = new Container();
    root.label = 'worldContainer';
    const background = new Container();
    const fill = new Graphics();
    background.addChild(fill);
    const sheetClip = new Graphics();
    background.mask = sheetClip;
    const terrain = new Container();
    const grid = new Container();
    const layers = new Container();
    const overhead = new Container();
    const preview = new Container();
    const handles = new Graphics();
    for (const c of [background, terrain, grid, layers, overhead, preview, sheetClip, handles]) root.addChild(c);
    let rev = 0;
    const content: LightingContent = {
      root,
      content: [background, terrain, layers, overhead],
      exclude: [fill],
      revision: () => String(rev),
    };
    return { root, background, fill, sheetClip, terrain, grid, layers, overhead, preview, handles, content, bump: () => rev++ };
  }

  it('mutes everything but the content for the pass — the fill, the grid, the overlays — and puts it back', () => {
    const w = world();
    w.preview.alpha = 0.5;
    w.handles.alpha = 0;
    const restore = isolateContent(w.content);
    for (const c of [w.fill, w.grid, w.preview, w.handles]) expect(c.alpha).toBe(0);
    for (const c of [w.background, w.terrain, w.layers, w.overhead]) expect(c.alpha).toBe(1);
    // The sheet's clip is a mask the content wears: left alone, or the background texture would vanish.
    expect(w.sheetClip.alpha).toBe(1);
    restore();
    expect([w.fill.alpha, w.grid.alpha, w.preview.alpha, w.handles.alpha]).toEqual([1, 1, 0.5, 0]);
  });

  /** A sprite of the last final pass, by label. */
  const finalChild = (t: ReturnType<typeof table>, label: string): Node & { blendMode?: string } =>
    t.lastRoot('finalRoot').children!.find((c) => c.label === label)!;

  it('renders the content over the map, inverts its coverage onto white, and screens that over the final', () => {
    const t = table();
    const w = world();
    t.renderer.setContent(w.content);
    t.passes.length = 0;
    t.frame();
    expect(t.labels()).toEqual(['gradeRoot', 'lightRoot', 'worldContainer', 'paperRoot', 'finalRoot']);
    const [, , content, paper] = t.passes;
    // The world posed over the map's frame (two cells of margin) at the static density, not through the camera.
    expect(content!.target).toMatchObject(MAP_BUFFER);
    expect(content!.transform).toEqual({ a: MAP_TPU, tx: 2 * MAP_TPU, ty: 2 * MAP_TPU });
    expect(paper!.target).toMatchObject(MAP_BUFFER);
    const coverage = t.find(paper!.root, 'contentSprite') as Node & { tint: number };
    expect(coverage).toMatchObject({ tint: 0x000000, texture: content!.target });
    expect(t.find(paper!.root, 'paperBg')!.fills).toEqual([0xffffff]);
    expect(finalChild(t, 'paperSprite')).toMatchObject({ blendMode: 'screen', visible: true, texture: paper!.target });
    // No content is drawn round the frame: white there, screened like the paper, so the bare sheet stays untinted.
    expect(finalChild(t, 'paperOutside')).toMatchObject({ blendMode: 'screen', visible: true });
    // The world is back as it was once the pass is done.
    expect([w.fill.alpha, w.grid.alpha, w.preview.alpha]).toEqual([1, 1, 1]);
  });

  it('re-reads the content on an edit, and not on a change of sky, a pan or a zoom', () => {
    const t = table();
    const w = world();
    t.renderer.setContent(w.content);
    t.frame();
    t.passes.length = 0;
    t.frame();
    expect(t.passes).toHaveLength(0);

    w.bump();
    t.frame();
    expect(t.labels()).toEqual(['worldContainer', 'paperRoot', 'finalRoot']);

    t.passes.length = 0;
    t.renderer.setSky(NOON);
    t.frame();
    expect(t.labels()).toEqual(['gradeRoot', 'lightRoot', 'finalRoot']);
    expect(finalChild(t, 'paperSprite')).toMatchObject({ visible: true });

    t.passes.length = 0;
    t.renderer.updateAndRender(t.lights, 100, 200, 1.6, '#ffffff');
    t.renderer.updateAndRender(t.lights, 140, 230, 1.6, '#ffffff');
    expect(t.labels()).toEqual(['finalRoot', 'finalRoot']);
  });

  it('lights the whole view, as before, until a host says what the content is — and again once it lifts it', () => {
    const t = table();
    t.passes.length = 0;
    t.renderer.invalidate();
    t.frame();
    expect(t.labels()).toEqual(['gradeRoot', 'lightRoot', 'finalRoot']);
    expect(finalChild(t, 'paperSprite')).toMatchObject({ visible: false });
    // Round the frame the level's grade, as before: nothing screens it white.
    expect(finalChild(t, 'paperOutside')).toMatchObject({ visible: false });
    expect(finalChild(t, 'finalBg')).toMatchObject({ visible: true });

    t.renderer.setContent(world().content);
    t.frame();
    t.renderer.setContent(null);
    t.passes.length = 0;
    t.frame();
    expect(t.labels()).not.toContain('paperRoot');
    expect(finalChild(t, 'paperSprite')).toMatchObject({ visible: false });
    expect(finalChild(t, 'paperOutside')).toMatchObject({ visible: false });
  });

  it('masks the export by its own content pass, at the file size, and leaves the live buffers alone', () => {
    const t = table();
    const w = world();
    t.renderer.setContent(w.content);
    t.frame();
    const live = finalChild(t, 'paperSprite').texture;
    t.passes.length = 0;
    t.renderer.renderInto({ width: 4096, height: 3072, destroy: () => {} } as never, 128, 4096, 3072, NOON);
    const content = t.passes.find((p) => p.label === 'worldContainer')!;
    // Through the export's own transform, as before: no pose handed in.
    expect(content.target).toMatchObject({ width: 4096, height: 3072, resolution: 0.5 });
    expect(content.transform).toBeUndefined();
    expect(t.passes.find((p) => p.label === 'paperRoot')!.target).toMatchObject({ width: 2048, height: 1536, resolution: 1 });
    // The export's final: every buffer at the origin, unscaled, and nothing round it.
    const final = t.lastRoot('finalRoot');
    for (const label of ['gradeSprite', 'lightSprite', 'paperSprite']) {
      const s = final.children!.find((c) => c.label === label) as Node & { position: { x: number; y: number }; scale: { x: number } };
      expect([s.position.x, s.position.y, s.scale.x]).toEqual([0, 0, 1]);
    }
    expect(final.children!.filter((c) => c.visible).map((c) => c.label)).toEqual(['gradeSprite', 'lightSprite', 'paperSprite']);
    expect(finalChild(t, 'paperSprite').texture).toBe(live);
  });
});

// ── Prop lights: work-count guards (plan "Speed budgets") ──────────────────

describe('work-count guards: idle, flicker and moving cones', () => {
  const FRAMES = 120;
  const cone = { angle: 60, direction: 0 };
  const spin = { kind: 'spin' as const, rpm: 6, clockwise: true };
  const sweep = { kind: 'sweep' as const, from: 0, to: 90, degPerSec: 45 };

  /** Runs `FRAMES` frames with both clocks stepping a frame (16 ms) at a time. */
  function run(t: ReturnType<typeof table>): void {
    const start = Date.now();
    const perfStart = performance.now();
    for (let i = 1; i <= FRAMES; i++) {
      vi.spyOn(Date, 'now').mockReturnValue(start + i * 16);
      vi.spyOn(performance, 'now').mockReturnValue(perfStart + i * 16);
      t.frame();
    }
    vi.restoreAllMocks();
  }

  it('static lights, no flicker, lit: no recomposite and no sweep over 120 idle frames', () => {
    const t = table([light(), light({ id: 'cone', cone, position: { x: 30, y: 5 } })]);
    const recomposites = t.renderer.stats.recomposites;
    const passes = t.passes.length;
    const sweeps = t.lights.stats.sweeps;
    run(t);
    expect(t.sprite().visible).toBe(true);
    expect(t.renderer.stats.recomposites).toBe(recomposites);
    expect(t.passes.length).toBe(passes);
    expect(t.lights.stats.sweeps).toBe(sweeps);
  });

  it('a flickering light recomposites on its own clock, ten times a second, never every frame (the counter can fail)', () => {
    const t = table([light({ animation: { kind: 'flicker', speed: 1 } })]);
    const recomposites = t.renderer.stats.recomposites;
    run(t);
    // 120 frames of 16 ms is 1.92 s: 19 or 20 steps of AMBIENT_STEP_MS, depending on where the clock started.
    const steps = (FRAMES * 16) / AMBIENT_STEP_MS;
    expect(t.renderer.stats.recomposites - recomposites).toBeGreaterThanOrEqual(Math.floor(steps));
    expect(t.renderer.stats.recomposites - recomposites).toBeLessThanOrEqual(Math.ceil(steps));
  });

  it('a spinning cone recomposites every frame but is swept exactly once over 120 frames', () => {
    const t = table([light({ id: 'spin', cone, motion: spin })]);
    // `table()` drew two frames already: the one sweep happened there.
    expect(t.lights.stats.sweeps).toBe(1);
    const recomposites = t.renderer.stats.recomposites;
    const wedge = t.find(t.lastRoot('lightRoot'), 'wedge-spin') as Node & { rotation: number };
    const angles = new Set<number>();
    const start = Date.now();
    for (let i = 1; i <= FRAMES; i++) {
      vi.spyOn(Date, 'now').mockReturnValue(start + i * 16);
      t.frame();
      angles.add(Math.round(wedge.rotation * 1000));
    }
    vi.restoreAllMocks();
    expect(t.lights.stats.sweeps).toBe(1);
    expect(t.renderer.stats.recomposites - recomposites).toBe(FRAMES);
    // It turned: 6 rpm over ~2 s is about 70 degrees, a different angle nearly every frame.
    expect(angles.size).toBeGreaterThan(FRAMES / 2);
  });

  it('four stacked spinning cones (a lighthouse) are swept once each, never per frame, and turn in step', () => {
    const since = Date.now() / 1000;
    const beams = [0, 90, 180, 270].map((direction, i) =>
      light({ id: `beam${i}`, position: { x: 13, y: 15 }, cone: { angle: 60, direction }, motion: { ...spin, since } }),
    );
    const t = table(beams);
    expect(t.lights.stats.sweeps).toBe(4);
    const recomposites = t.renderer.stats.recomposites;
    run(t);
    expect(t.lights.stats.sweeps).toBe(4);
    expect(t.renderer.stats.recomposites - recomposites).toBe(FRAMES);
    // One clock: the wedges stay a quarter turn apart.
    const turn = (i: number) => (t.find(t.lastRoot('lightRoot'), `wedge-beam${i}`) as Node & { rotation: number }).rotation;
    for (let i = 1; i < 4; i++) {
      const apart = (((turn(i) - turn(0)) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      expect(apart).toBeCloseTo((i * Math.PI) / 2, 5);
    }
  });

  it('a sweeping cone is swept once too, and its wedge masks the full-circle pool', () => {
    const t = table([light({ id: 'sweep', cone, motion: sweep })]);
    run(t);
    expect(t.lights.stats.sweeps).toBe(1);
    const g = t.find(t.lastRoot('lightRoot'), 'light-sweep') as Node & { mask: unknown };
    const wedge = t.find(t.lastRoot('lightRoot'), 'wedge-sweep');
    expect(g.mask).toBe(wedge);
    // Built once: turning it never rebuilds its geometry.
    expect((wedge as Node).clears).toBe(1);
  });

  it('negative control: re-aiming a still cone does sweep again (the sweep counter can fail)', () => {
    const t = table([light({ id: 'still', cone })]);
    const sweeps = t.lights.stats.sweeps;
    t.lights.syncFromStore([light({ id: 'still', cone: { angle: 60, direction: 90 } })]);
    t.frame();
    expect(t.lights.stats.sweeps).toBe(sweeps + 1);
  });

  it('a moving cone points where it would at t = 0 under a freeze, and is still', () => {
    (globalThis as { __GG_FREEZE__?: { minutes: number } }).__GG_FREEZE__ = { minutes: 600 };
    const t = table([light({ id: 'spin', cone: { angle: 60, direction: 45 }, motion: spin })]);
    const wedge = t.find(t.lastRoot('lightRoot'), 'wedge-spin') as Node & { rotation: number };
    expect(wedge.rotation).toBeCloseTo((45 * Math.PI) / 180);
    const recomposites = t.renderer.stats.recomposites;
    run(t);
    expect(t.renderer.stats.recomposites).toBe(recomposites);
  });

  it('drops the wedge when the light stops moving', () => {
    const t = table([light({ id: 'spin', cone, motion: spin })]);
    t.lights.syncFromStore([light({ id: 'spin', cone })]);
    t.frame();
    const g = t.find(t.lastRoot('lightRoot'), 'light-spin') as Node & { mask: unknown };
    expect(g.mask).toBeNull();
    expect(t.find(t.lastRoot('lightRoot'), 'wedge-spin')).toBeUndefined();
  });
});

describe('embers', () => {
  it('lights with the embers values while on, and the authored ones again when back to On', () => {
    const t = table([light({ id: 'b', embers: true, radius: 9, featherRadius: 6, intensity: 1 })]);
    const shown = t.lights.getLights()[0]!;
    expect(shown.radius).toBeCloseTo(3);
    expect(shown.featherRadius).toBeCloseTo(2);
    expect(shown.intensity).toBeCloseTo(0.6);
    expect(shown.color).toBe('#d0451b');
    t.lights.syncFromStore([light({ id: 'b', radius: 9, featherRadius: 6, intensity: 1 })]);
    expect(t.lights.getLights()[0]!.radius).toBe(9);
  });

  it('keeps one object per stored light, so an unchanged embers light is not seen as changed', () => {
    const stored = light({ id: 'b', embers: true });
    const m = new LightManager();
    m.syncFromStore([stored]);
    const first = m.getLights()[0];
    m.syncFromStore([stored]);
    expect(m.getLights()[0]).toBe(first);
  });
});

// ── Static lighting in map space: work-count guards ─────────────────────────

describe('work-count guards: static lighting lives in map space', () => {
  const totals = (t: ReturnType<typeof table>) => {
    const { gradePasses, lightPasses, darkPasses, contentPasses, hotPasses, finalPasses } = t.renderer.stats;
    return { gradePasses, lightPasses, darkPasses, contentPasses, hotPasses, finalPasses };
  };

  /** A table with a torch, a darkness source and the content mask on, all settled. */
  function lit() {
    const t = table([light(), light({ id: 'void', darkness: true, position: { x: 30, y: 20 } })]);
    const w = { root: new Container(), content: [] as Container[], exclude: [] as Container[], revision: () => '1' };
    w.root.label = 'worldContainer';
    t.renderer.setContent(w as LightingContent);
    t.frame();
    return t;
  }

  it('a pan and a zoom with nothing else changed run the final pass alone', () => {
    const t = lit();
    const before = totals(t);
    for (let i = 1; i <= 30; i++) t.renderer.updateAndRender(t.lights, 100 + i * 3, 200 - i, 1.5, '#ffffff');
    for (let i = 1; i <= 30; i++) t.renderer.updateAndRender(t.lights, 190, 170, 1.5 * 1.1 ** i, '#ffffff');
    const after = totals(t);
    expect(after.gradePasses - before.gradePasses).toBe(0);
    expect(after.lightPasses - before.lightPasses).toBe(0);
    expect(after.darkPasses - before.darkPasses).toBe(0);
    expect(after.contentPasses - before.contentPasses).toBe(0);
    expect(after.hotPasses - before.hotPasses).toBe(0);
    expect(after.finalPasses - before.finalPasses).toBe(60);
  });

  it('negative control: a change of the map frame redraws the static buffers (the counters can fail)', () => {
    const t = lit();
    const before = totals(t);
    t.renderer.setFrame({ minX: 0, minY: 0, maxX: 60, maxY: 30 });
    t.frame();
    const after = totals(t);
    expect(after.gradePasses - before.gradePasses).toBe(1);
    expect(after.lightPasses - before.lightPasses).toBe(1);
    expect(after.darkPasses - before.darkPasses).toBe(1);
    expect(after.contentPasses - before.contentPasses).toBe(1);
  });

  it('poses the static buffers under the camera: where the map lies on screen, at half scale', () => {
    const t = lit();
    t.renderer.updateAndRender(t.lights, 10, 20, 4, '#ffffff');
    const grade = t.lastRoot('finalRoot').children!.find((c) => c.label === 'gradeSprite') as Node & {
      position: { x: number; y: number };
      scale: { x: number };
    };
    // World (-2, -2), the buffer's corner, lands at ((-2 - 10) × 4, (-2 - 20) × 4) on screen; half that in the buffer.
    expect(grade.scale.x).toBeCloseTo((4 * 0.5) / MAP_TPU, 9);
    expect(grade.position.x).toBeCloseTo(-12 * 4 * 0.5, 9);
    expect(grade.position.y).toBeCloseTo(-22 * 4 * 0.5, 9);
  });

  it('a flicker tick redraws only the hot buffer and the final, at the screen’s half size', () => {
    const t = table([light(), light({ id: 'candle', animation: { kind: 'flicker', speed: 1 }, position: { x: 5, y: 5 } })]);
    const before = totals(t);
    t.passes.length = 0;
    laterBy(AMBIENT_STEP_MS, () => t.frame());
    const after = totals(t);
    expect(t.labels()).toEqual(['lightRoot', 'finalRoot']);
    expect(t.passes[0]!.target).toMatchObject({ width: 640, height: 360 });
    expect(after.hotPasses - before.hotPasses).toBe(1);
    expect(after.lightPasses - before.lightPasses).toBe(0);
    expect(after.gradePasses - before.gradePasses).toBe(0);
    // The static buffer holds the still torch; the hot one the candle alone.
    const layer = t.find(t.passes[0]!.root, 'lightLayer')!;
    expect((layer.children ?? []).filter((c) => c.visible).map((c) => c.label)).toEqual(['light-candle']);
    expect(t.lastRoot('finalRoot').children!.find((c) => c.label === 'hotSprite')).toMatchObject({ visible: true });
  });

  it('a dragged light is drawn hot while it moves, baked once when it rests, and then costs nothing', () => {
    const t = table();
    const start = performance.now();
    const at = (ms: number, fn: () => void): void => {
      vi.spyOn(performance, 'now').mockReturnValue(start + ms);
      try {
        fn();
      } finally {
        vi.restoreAllMocks();
      }
    };
    const before = totals(t);
    for (let i = 1; i <= 20; i++) {
      at(i * 16, () => {
        t.lights.syncFromStore([light({ position: { x: 12 + i * 0.25, y: 20 } })]);
        t.lights.rebuildIfDirty([]);
        t.frame();
      });
    }
    const dragged = totals(t);
    // The first moved frame redraws the static buffer once without it; every frame after draws it hot.
    expect(dragged.lightPasses - before.lightPasses).toBe(1);
    expect(dragged.hotPasses - before.hotPasses).toBe(20);
    // Still within HOT_MS of its last move: nothing to do.
    at(20 * 16 + HOT_MS / 2, () => t.frame());
    expect(totals(t).lightPasses).toBe(dragged.lightPasses);
    // Rested: baked into the static buffer once, the hot buffer dropped.
    at(20 * 16 + HOT_MS + 1, () => t.frame());
    const baked = totals(t);
    expect(baked.lightPasses - dragged.lightPasses).toBe(1);
    expect(baked.hotPasses).toBe(dragged.hotPasses);
    expect(t.lastRoot('finalRoot').children!.find((c) => c.label === 'hotSprite')).toMatchObject({ visible: false });
    const passes = t.passes.length;
    for (let i = 1; i <= 30; i++) at(20 * 16 + HOT_MS + 1 + i * 16, () => t.frame());
    expect(t.passes.length).toBe(passes);
  });

  it('a spinning darkness source is drawn hot; the still one stays baked', () => {
    const spin = { kind: 'spin' as const, rpm: 6, clockwise: true };
    const t = table([
      light({ id: 'still', darkness: true }),
      light({ id: 'wheel', darkness: true, cone: { angle: 60, direction: 0 }, motion: spin, position: { x: 30, y: 10 } }),
    ]);
    const before = totals(t);
    const start = Date.now();
    for (let i = 1; i <= 10; i++) {
      vi.spyOn(Date, 'now').mockReturnValue(start + i * 16);
      t.frame();
    }
    vi.restoreAllMocks();
    const after = totals(t);
    expect(after.darkPasses - before.darkPasses).toBe(0);
    expect(after.hotPasses - before.hotPasses).toBe(10);
    const final = t.lastRoot('finalRoot');
    expect(final.children!.find((c) => c.label === 'darkSprite')).toMatchObject({ visible: true });
    expect(final.children!.find((c) => c.label === 'hotDarkSprite')).toMatchObject({ visible: true });
  });

  it('never draws the hot buffer denser than the static ones, zoomed far in', () => {
    const t = table([light({ animation: { kind: 'pulse', speed: 1 } })]);
    laterBy(AMBIENT_STEP_MS, () => t.renderer.updateAndRender(t.lights, 0, 0, 400, '#ffffff'));
    const layer = t.find(t.lastRoot('lightRoot'), 'lightLayer') as Node & { scale: { x: number } };
    // 400 px a cell would be 200 texels at half scale; the static buffers hold MAP_TPU.
    expect(layer.scale.x).toBeCloseTo(MAP_TPU, 9);
    const hot = t.lastRoot('finalRoot').children!.find((c) => c.label === 'hotSprite') as Node & { scale: { x: number } };
    expect(hot.scale.x).toBeCloseTo(200 / MAP_TPU, 9);
  });

  it('keeps the blur in map units, so it no longer grows with zoom', () => {
    const t = lit();
    t.renderer.setFrame({ minX: 0, minY: 0, maxX: 20, maxY: 10 });
    t.frame();
    const strength = (t.find(t.lastRoot('lightRoot'), 'lightLayer') as Node & { filters: { strength: number }[] }).filters[0]!
      .strength;
    // A quarter cell at 48 texels a cell (24 cells with the margin fit under 2048 at 48).
    expect(strength).toBeCloseTo(0.25 * 48 * NIGHT.penumbraScale, 9);
    const passes = t.renderer.stats.lightPasses;
    t.renderer.updateAndRender(t.lights, 0, 0, 200, '#ffffff');
    expect(t.renderer.stats.lightPasses).toBe(passes);
  });
});

// ── Merged lights: the half-float path ──────────────────────────────────────

describe('merged lights, on an engine with half-float targets', () => {
  const flicker = { kind: 'flicker' as const, speed: 1 };
  const candle = light({ id: 'candle', animation: flicker, position: { x: 5, y: 5 } });
  /** The blur's passes over the static buffer, both ways. */
  const strength = Math.min(12, 0.25 * MAP_TPU) * NIGHT.penumbraScale;
  const BLURS = Array.from({ length: 2 * blurPasses(strength) }, () => 'lightBlur');

  type Join = Node & {
    blendMode: string;
    shader: { resources: Record<string, unknown> & { joinUniforms: { uniforms: { uHasHot: number; uStaticMap: Float32Array; uHotMap: Float32Array } } } };
  };
  const joinOf = (t: ReturnType<typeof table>): Join =>
    t.lastRoot('finalRoot').children!.find((c) => c.label === 'lightJoin') as Join;

  it('says which path it took', () => {
    expect(table([light()], [], true).renderer.stats.floatLights).toBe(true);
    expect(table().renderer.stats.floatLights).toBe(false);
  });

  it('makes its four light buffers half-float at resolution 1, and no other buffer', () => {
    const t = table([light(), candle], [], true);
    const float = t.textures.filter((x) => x.format === 'rgba16float');
    expect(float.map(({ width, height, resolution }) => ({ width, height, resolution }))).toEqual([
      MAP_BUFFER,
      MAP_BUFFER,
      { width: 640, height: 360, resolution: 1 },
      { width: 640, height: 360, resolution: 1 },
    ]);
    expect(table([light(), candle]).textures.some((x) => x.format !== undefined)).toBe(false);
  });

  it('draws the lights, resolves them and blurs the result, ending in the light buffer', () => {
    const t = table([light()], [], true);
    t.passes.length = 0;
    t.renderer.invalidate();
    t.frame();
    expect(BLURS.length).toBeGreaterThan(2);
    expect(t.labels()).toEqual(['gradeRoot', 'lightRoot', 'lightResolve', ...BLURS, 'finalRoot']);
    const acc = t.passes[1]!.target;
    const lit = t.passes[2]!.target;
    expect(acc).not.toBe(lit);
    // To and fro between the two, the last pass into the light buffer.
    t.passes.slice(3, -1).forEach((p, i) => expect(p.target).toBe(i % 2 ? lit : acc));
    expect(t.passes.at(-2)!.target).toBe(lit);
    expect((t.find(t.passes[1]!.root, 'lightLayer') as Node & { filters: unknown[] }).filters).toEqual([]);
    expect(joinOf(t).shader.resources.uStatic).toBe(lit.source);
    expect(joinOf(t).shader.resources.joinUniforms.uniforms.uHasHot).toBe(0);
  });

  it('lays the glows on last, sharp, over the blurred light', () => {
    const t = table([light()], [prop({ glow: { strength: 0.4 } })], true);
    t.passes.length = 0;
    t.renderer.invalidate();
    t.frame();
    expect(t.labels()).toEqual(['gradeRoot', 'lightRoot', 'lightResolve', ...BLURS, 'glowRoot', 'finalRoot']);
    const glow = t.passes.at(-2)!;
    expect(glow).toMatchObject({ clear: false });
    expect(glow.target).toBe(t.passes[2]!.target);
    expect(t.find(glow.root, 'glow-brazier')!.alpha).toBeCloseTo(0.4);
  });

  it('joins the light over the grade in the place of the two light sprites', () => {
    const t = table([light()], [], true);
    expect(t.lastRoot('finalRoot').children!.map((c) => c.label)).toEqual([
      'finalBg',
      'gradeSprite',
      'lightJoin',
      'darkSprite',
      'hotDarkSprite',
      'paperSprite',
      'paperOutside',
    ]);
    expect(joinOf(t).blendMode).toBe('add');
  });

  it('hands the join the static and the hot buffer where they lie under the camera', () => {
    const t = table([light(), candle], [], true);
    t.passes.length = 0;
    laterBy(AMBIENT_STEP_MS, () => t.renderer.updateAndRender(t.lights, 10, 20, 4, '#ffffff'));
    const { resources } = joinOf(t).shader;
    const { uHasHot, uStaticMap, uHotMap } = resources.joinUniforms.uniforms;
    expect(uHasHot).toBe(1);
    expect(resources.uHot).toBe(t.passes.find((p) => p.label === 'lightResolve')!.target.source);
    // The map's middle, world (20, 15), is the static buffer's middle; at half scale it is (20, -10) here.
    expect(20 * uStaticMap[0]! + uStaticMap[2]!).toBeCloseTo(0.5, 3);
    expect(-10 * uStaticMap[1]! + uStaticMap[3]!).toBeCloseTo(0.5, 3);
    // The hot buffer is the view's own.
    expect(640 * uHotMap[0]! + uHotMap[2]!).toBeCloseTo(1, 6);
    expect(360 * uHotMap[1]! + uHotMap[3]!).toBeCloseTo(1, 6);
  });

  it('draws a pooled light at its strength raised to the merge’s power, in the same tint', () => {
    const drawn = (float: boolean) => {
      const t = table([light()], [], float);
      return t.find(t.lastRoot('lightRoot'), 'light-light-1') as Node & { alpha: number; tint: number };
    };
    expect(drawn(true).alpha).toBeCloseTo(mergeWeight(drawn(false).alpha), 9);
    expect(drawn(true).tint).toBe(drawn(false).tint);
  });

  it('exports through buffers of its own, then puts the live ones back', () => {
    const t = table([light()], [], true);
    const live = joinOf(t).shader.resources.uStatic;
    t.passes.length = 0;
    t.renderer.renderInto({ width: 4096, height: 3072, destroy: () => {} } as never, 128, 4096, 3072, NIGHT);
    const lights = t.passes.filter((p) => ['lightRoot', 'lightResolve'].includes(p.label));
    expect(lights).toHaveLength(2);
    for (const p of lights) expect(p.target).toMatchObject({ width: 2048, height: 1536, resolution: 1, format: 'rgba16float' });
    t.frame();
    expect(joinOf(t).shader.resources.uStatic).toBe(live);
  });

  it('counts its passes exactly as the 8-bit path does', () => {
    const run = (float: boolean) => {
      let now = 1000;
      vi.spyOn(performance, 'now').mockImplementation(() => now);
      try {
        const t = table([light(), candle, light({ id: 'void', darkness: true, position: { x: 30, y: 20 } })], [prop()], float);
        const step = (ms: number, x: number, zoom: number): void => {
          now += ms;
          t.renderer.updateAndRender(t.lights, x, 200, zoom, '#ffffff');
        };
        for (let i = 0; i < 10; i++) step(0, 100, 1.5); // still
        for (let i = 0; i < 10; i++) step(0, 100 + i, 1.5); // a pan
        for (let i = 0; i < 10; i++) step(0, 100, 1.5 + i / 10); // a zoom
        for (let i = 0; i < 60; i++) step(1000 / 60, 100, 1.5); // a second of flicker
        t.renderer.setSky(NOON);
        step(16, 100, 1.5);
        t.viewport.width = 1000;
        step(16, 100, 1.5);
        t.renderer.renderInto({ width: 512, height: 512, destroy: () => {} } as never, 16, 512, 512, NIGHT);
        step(16, 100, 1.5);
        const { recomposites, gradePasses, lightPasses, darkPasses, finalPasses, contentPasses, hotPasses } = t.renderer.stats;
        return { recomposites, gradePasses, lightPasses, darkPasses, finalPasses, contentPasses, hotPasses };
      } finally {
        vi.restoreAllMocks();
      }
    };
    const merged = run(true);
    expect(merged.hotPasses).toBeGreaterThan(5);
    expect(merged).toEqual(run(false));
  });

  it('frees everything without a fuss', () => {
    const t = table([light(), candle], [prop()], true);
    expect(() => t.renderer.destroy()).not.toThrow();
  });
});
