import { describe, it, expect, vi, afterEach } from 'vitest';
import { Container, Graphics, RenderTexture, RendererType, type Sprite } from 'pixi.js';
import { PixiRenderEngine } from './PixiRenderEngine';

/** Pixi's Application without a GPU: records what init was asked for and what the renderer was set to. */
const { FakeApplication } = vi.hoisted(() => {
  class FakeApplication {
    static last: FakeApplication;
    options: { resolution?: number } = {};
    stage = { addChild: () => {} };
    canvas = document.createElement('canvas');
    ticker = { maxFPS: 0 };
    renderer = { resolution: 0, resize: () => {} };
    constructor() {
      FakeApplication.last = this;
    }
    async init(options: { resolution: number }): Promise<void> {
      this.options = options;
      this.renderer.resolution = options.resolution;
    }
    destroy(): void {}
  }
  return { FakeApplication };
});

vi.mock('pixi.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('pixi.js')>()), Application: FakeApplication }));

afterEach(() => vi.unstubAllGlobals());

/** An engine past init without a GPU: only the fields createRenderTexture reads. */
function engineAt(dpr: number): PixiRenderEngine {
  const engine = new PixiRenderEngine();
  const fields = engine as unknown as { app: unknown; _viewport: { width: number; height: number; dpr: number } };
  fields.app = {};
  fields._viewport = { width: 800, height: 600, dpr };
  return engine;
}

describe('PixiRenderEngine.createRenderTexture', () => {
  it("takes the screen's DPR by default, for the passes that stand in for the canvas", () => {
    const rt = engineAt(2).createRenderTexture(100, 50);
    expect(rt.source.resolution).toBe(2);
    expect(rt.source.pixelWidth).toBe(200);
    rt.destroy(true);
  });

  it('holds exactly the asked pixels at resolution 1, as a file needs', () => {
    const rt = engineAt(2).createRenderTexture(1408, 1024, 1);
    expect(rt.source.resolution).toBe(1);
    expect(rt.source.pixelWidth).toBe(1408);
    expect(rt.source.pixelHeight).toBe(1024);
    expect(rt.width).toBe(1408);
    rt.destroy(true);
  });

  it('refuses before init', () => {
    expect(() => new PixiRenderEngine().createRenderTexture(10, 10, 1)).toThrow('Engine not initialized');
  });
});

describe('PixiRenderEngine half-float targets', () => {
  afterEach(() => vi.restoreAllMocks());

  it('passes the format on only when one is asked for', () => {
    const create = vi.spyOn(RenderTexture, 'create');
    const engine = engineAt(2);
    const float = engine.createRenderTexture(100, 50, 1, 'rgba16float');
    const plain = engine.createRenderTexture(100, 50, 1);
    expect(create.mock.calls).toEqual([
      [{ width: 100, height: 50, resolution: 1, format: 'rgba16float' }],
      [{ width: 100, height: 50, resolution: 1 }],
    ]);
    expect(float.source.format).toBe('rgba16float');
    float.destroy(true);
    plain.destroy(true);
  });

  /** An engine whose renderer has `gl` for a context. */
  function engineWith(gl: unknown, type: number = RendererType.WEBGL): PixiRenderEngine {
    const engine = engineAt(1);
    (engine as unknown as { app: unknown }).app = { renderer: { type, gl } };
    return engine;
  }

  /** A WebGL2 context that keeps count of what is bound, with `status` for every framebuffer. */
  function context(status: string, extension: object | null = {}) {
    const bound: Record<string, unknown> = { unit: 'unit 3', texture: 'their texture', framebuffer: 'their framebuffer' };
    const deleted: unknown[] = [];
    let probes = 0;
    const gl = {
      FRAMEBUFFER_BINDING: 'framebuffer',
      ACTIVE_TEXTURE: 'unit',
      TEXTURE_BINDING_2D: 'texture',
      FRAMEBUFFER_COMPLETE: 'complete',
      fenceSync: () => {},
      getExtension: () => extension,
      getParameter: (name: string) => bound[name],
      createTexture: () => 'our texture',
      createFramebuffer: () => 'our framebuffer',
      activeTexture: (unit: unknown) => { bound.unit = unit; },
      bindTexture: (_: unknown, texture: unknown) => { bound.texture = texture; },
      bindFramebuffer: (_: unknown, framebuffer: unknown) => { bound.framebuffer = framebuffer; },
      texStorage2D: () => {},
      framebufferTexture2D: () => {},
      checkFramebufferStatus: () => {
        probes++;
        if (status === 'throws') throw new Error('context lost');
        return status;
      },
      deleteTexture: (t: unknown) => deleted.push(t),
      deleteFramebuffer: (f: unknown) => deleted.push(f),
    };
    return { gl, bound, deleted, probes: () => probes };
  }

  it('says no without a WebGL2 context', () => {
    expect(new PixiRenderEngine().supportsFloatTargets()).toBe(false);
    expect(engineAt(1).supportsFloatTargets()).toBe(false);
    expect(engineWith(undefined).supportsFloatTargets()).toBe(false);
    expect(engineWith({ getExtension: () => ({}) }).supportsFloatTargets()).toBe(false);
    expect(engineWith(context('complete').gl, RendererType.WEBGPU).supportsFloatTargets()).toBe(false);
    expect(engineWith(context('complete', null).gl).supportsFloatTargets()).toBe(false);
  });

  it('goes by a real framebuffer, asked once, and puts back what was bound', () => {
    for (const [status, answer] of [['complete', true], ['incomplete', false], ['throws', false]] as const) {
      const t = context(status);
      const engine = engineWith(t.gl);
      expect(engine.supportsFloatTargets()).toBe(answer);
      expect(engine.supportsFloatTargets()).toBe(answer);
      expect(t.probes()).toBe(1);
      expect(t.bound).toEqual({ unit: 'unit 3', texture: 'their texture', framebuffer: 'their framebuffer' });
      expect(t.deleted.sort()).toEqual(['our framebuffer', 'our texture']);
    }
  });
});

/** An engine booted on a screen of `screen` DPR, with a resize counter. */
async function booted(screen: number, maxResolution?: number) {
  vi.stubGlobal('devicePixelRatio', screen);
  const engine = new PixiRenderEngine();
  await engine.init(document.createElement('div'), maxResolution === undefined ? {} : { maxResolution });
  const app = FakeApplication.last;
  let resizes = 0;
  engine.onResize(() => resizes++);
  return { engine, app, resizes: () => resizes };
}

describe('PixiRenderEngine sharpness cap', () => {
  it('without a cap, draws at the screen’s DPR, as before', async () => {
    const { engine, app } = await booted(3);
    expect(app.options.resolution).toBe(3);
    expect(engine.viewport().dpr).toBe(3);
    engine.setResolution(2.5);
    expect(app.renderer.resolution).toBe(2.5);
    expect(engine.viewport().dpr).toBe(2.5);
  });

  it('caps the resolution at init', async () => {
    const { engine, app } = await booted(2, 1.5);
    expect(app.options.resolution).toBe(1.5);
    expect(engine.viewport().dpr).toBe(1.5);
  });

  it('leaves a screen below the cap at its own DPR', async () => {
    const { engine, app } = await booted(1.25, 2);
    expect(app.options.resolution).toBe(1.25);
    expect(engine.viewport().dpr).toBe(1.25);
  });

  it('holds the cap when the window moves to another screen', async () => {
    const { engine, app } = await booted(1, 2);
    engine.setResolution(3);
    expect(app.renderer.resolution).toBe(2);
    expect(engine.viewport().dpr).toBe(2);
    engine.setResolution(1);
    expect(app.renderer.resolution).toBe(1);
  });

  it('changes the cap at run time, and does nothing when the resolution would not change', async () => {
    const t = await booted(2, 2);
    t.engine.setMaxResolution(1.5);
    expect(t.app.renderer.resolution).toBe(1.5);
    expect(t.engine.viewport().dpr).toBe(1.5);
    expect(t.resizes()).toBe(1);
    t.engine.setMaxResolution(1.5);
    expect(t.resizes()).toBe(1);
    t.engine.setMaxResolution(4);
    expect(t.engine.viewport().dpr).toBe(2);
    expect(t.resizes()).toBe(2);
    t.engine.setMaxResolution(3);
    expect(t.resizes()).toBe(2);
  });

  it('takes the capped DPR as the default for screen-sized buffers', async () => {
    const { engine } = await booted(2, 1);
    const rt = engine.createRenderTexture(100, 50);
    expect(rt.source.resolution).toBe(1);
    rt.destroy(true);
  });
});

// ── Frames on change: the kept picture survives a pan and a zoom ────────────

interface Group {
  structureDidChange: boolean;
  childrenToUpdate: Record<number, { list: unknown[]; index: number }>;
  childrenRenderablesToUpdate: { list: unknown[]; index: number };
  renderGroupChildren: Group[];
}

/** What a draw does to Pixi's queues: empties them, and marks every object under `c` as up to date. */
function drawnUnder(c: Container): void {
  const clear = (g: Group): void => {
    g.structureDidChange = false;
    for (const depth in g.childrenToUpdate) g.childrenToUpdate[depth]!.index = 0;
    g.childrenRenderablesToUpdate.index = 0;
    g.renderGroupChildren.forEach(clear);
  };
  clear((c as unknown as { renderGroup: Group }).renderGroup);
  const settle = (n: Container): void => {
    const flags = n as unknown as { didChange: boolean; didViewUpdate: boolean };
    flags.didChange = false;
    flags.didViewUpdate = false;
    n.children.forEach(settle);
  };
  settle(c);
}

/**
 * An engine drawing on change over a stand-in Application: its renderer counts every time the
 * world is drawn (into the kept picture, or straight to the screen), and a stand-in for the
 * sheet fill follows `mapView` the way the render loop's does. `tick` runs the ticker's
 * listeners in priority order at the page clock `now`.
 */
function tableEngine(width = 1000, height = 500, resolution = 1) {
  const engine = new PixiRenderEngine();
  const f = engine as unknown as {
    app: unknown;
    _viewport: { width: number; height: number; dpr: number };
    worldContainer: Container;
    overlayContainer: Container;
    drawOnChange(app: unknown): void;
  };
  const world = f.worldContainer;
  const stage = new Container();
  stage.addChild(world, f.overlayContainer);
  let worldRenders = 0;
  let bakes = 0;
  let straight = 0;
  const listeners: { fn: () => void; ctx: unknown; priority: number }[] = [];
  const app = {
    stage,
    renderer: {
      resolution,
      background: { colorRgba: [0, 0, 0, 1] },
      resize: () => {},
      render: (o: { container: Container }) => {
        if (o.container !== world) return;
        worldRenders++;
        bakes++;
        drawnUnder(world);
      },
    },
    ticker: {
      add: (fn: () => void, ctx: unknown, priority = 0) => listeners.push({ fn, ctx, priority }),
      remove: () => {},
    },
    render: () => {
      if (world.renderable) {
        worldRenders++;
        straight++;
      }
      drawnUnder(stage);
    },
  };
  f.app = app;
  (engine as unknown as { screenDpr: number }).screenDpr = resolution;
  f._viewport = { width, height, dpr: resolution };
  world.scale.set(20);
  world.position.set(width / 2, height / 2);
  f.drawOnChange(app);

  const fill = new Graphics();
  world.addChild(fill);
  let fillKey = '';
  listeners.push({
    fn: () => {
      const v = engine.mapView();
      const key = `${v.minX},${v.minY},${v.maxX},${v.maxY}`;
      if (key === fillKey) return;
      fillKey = key;
      fill.clear().rect(v.minX, v.minY, v.maxX - v.minX, v.maxY - v.minY).fill(0xffffff);
    },
    ctx: null,
    priority: 0,
  });

  let now = 1000;
  const tick = (ms = 16): void => {
    now += ms;
    vi.spyOn(performance, 'now').mockReturnValue(now);
    try {
      for (const l of [...listeners].sort((a, b) => b.priority - a.priority)) l.fn.call(l.ctx);
    } finally {
      vi.restoreAllMocks();
    }
  };
  /** Zoom by `k` about the screen's centre, as the camera input does. */
  const zoomBy = (k: number): void => {
    const cx = width / 2;
    const cy = height / 2;
    world.position.set(cx - (cx - world.position.x) * k, cy - (cy - world.position.y) * k);
    world.scale.set(world.scale.x * k);
  };
  const kept = () => stage.children.find((c) => c.label === 'keptMap') as Sprite;
  tick();
  tick(200);
  return { engine, world, tick, zoomBy, kept, renders: () => worldRenders, bakes: () => bakes, straight: () => straight };
}

describe('PixiRenderEngine frames on change: the kept picture survives a pan and a zoom', () => {
  it('pans inside the window without drawing the world', () => {
    const t = tableEngine();
    const before = t.renders();
    const frames = t.engine.drawnFrames();
    for (let i = 0; i < 40; i++) {
      t.world.position.x -= 5;
      t.world.position.y += 2;
      t.tick();
    }
    expect(t.renders() - before).toBe(0);
    // Every one of them was still a frame on screen, the kept picture posed from the camera.
    expect(t.engine.drawnFrames() - frames).toBe(40);
    expect(t.kept().position.x).toBeCloseTo(t.engine.mapView().minX * 20 + t.world.position.x, 9);
  });

  it('draws the world once on leaving the window, then pans inside the new one for free', () => {
    const t = tableEngine();
    const before = t.renders();
    // A view is 1000 px wide and the window reaches half a view past each side.
    t.world.position.x -= 700;
    t.tick();
    expect(t.renders() - before).toBe(1);
    for (let i = 0; i < 20; i++) {
      t.world.position.x -= 5;
      t.tick();
    }
    expect(t.renders() - before).toBe(1);
  });

  it('draws the world at most once per stretch bound in a zoom gesture, and once more at rest', () => {
    const t = tableEngine();
    const before = t.renders();
    // 20 to 60 px a cell in steps of 5 %: three times over, so the 1.5× bound is passed twice.
    while (t.world.scale.x < 60) {
      t.zoomBy(1.05);
      t.tick();
    }
    const gesture = t.renders() - before;
    expect(gesture).toBeGreaterThanOrEqual(1);
    expect(gesture).toBeLessThanOrEqual(Math.ceil(Math.log(3) / Math.log(1.5)));
    expect(t.kept().scale.x).not.toBe(1);
    t.tick(200);
    expect(t.renders() - before).toBe(gesture + 1);
    // At rest the picture lands texel for pixel: unscaled, on whole pixels.
    expect(t.kept().scale.x).toBe(1);
    expect(Math.abs(t.kept().position.x - Math.round(t.kept().position.x))).toBeLessThan(1e-6);
    // And stays put while nothing moves.
    for (let i = 0; i < 20; i++) t.tick();
    expect(t.renders() - before).toBe(gesture + 1);
  });

  it('draws again once at rest when a pan left the picture off the pixel grid', () => {
    const t = tableEngine(1000, 500, 1.5);
    const before = t.renders();
    t.world.position.x -= 1;
    t.tick();
    expect(t.renders() - before).toBe(0);
    t.tick(200);
    expect(t.renders() - before).toBe(1);
    const x = t.kept().position.x * 1.5;
    expect(Math.abs(x - Math.round(x))).toBeLessThan(1e-6);
    t.tick(200);
    expect(t.renders() - before).toBe(1);
  });

  it('still draws a change to the map straight to the screen, as before', () => {
    const t = tableEngine();
    const before = t.renders();
    const wall = new Graphics();
    t.world.addChild(wall);
    t.tick();
    expect(t.renders() - before).toBe(1);
    expect(t.world.renderable).toBe(true);
    // The kept picture is drawn again only when a frame that can use it comes next.
    t.world.position.x -= 5;
    t.tick();
    expect(t.renders() - before).toBe(2);
  });

  it('plans a new window after a resize', () => {
    const t = tableEngine();
    const was = t.engine.mapView();
    t.engine.resize(1200, 600);
    t.tick();
    const now = t.engine.mapView();
    expect(now.held).toBe(true);
    expect(now.maxX - now.minX).toBeGreaterThan(was.maxX - was.minX);
  });

  it('without frames on change, the map is drawn for the view, as before', () => {
    const engine = engineAt(1);
    const world = (engine as unknown as { worldContainer: Container }).worldContainer;
    world.scale.set(20);
    world.position.set(400, 300);
    expect(engine.mapView()).toEqual({ minX: -20, minY: -15, maxX: 20, maxY: 15, zoom: 20, held: false });
  });
});

describe('PixiRenderEngine frames on change: never dearer than the straight draw', () => {
  it('draws pans straight on a screen too big for a margin, and keeps the window once the resolution drops', () => {
    // 1920×1080 at 2× is 8.3 million device pixels: the budget leaves the window no margin.
    const t = tableEngine(1920, 1080, 2);
    expect(t.engine.mapView().held).toBe(false);
    const renders = t.renders();
    const bakes = t.bakes();
    const straight = t.straight();
    for (let i = 0; i < 12; i++) {
      t.world.position.x -= 5;
      t.tick();
    }
    expect(t.renders() - renders).toBe(12);
    expect(t.straight() - straight).toBe(12);
    expect(t.bakes() - bakes).toBe(0);

    // The table's Auto sharpness lowers it to 1×: half a view of margin again.
    t.engine.setMaxResolution(1);
    t.tick();
    expect(t.engine.mapView().held).toBe(true);
    const settled = t.renders();
    for (let i = 0; i < 12; i++) {
      t.world.position.x -= 5;
      t.tick();
    }
    expect(t.renders() - settled).toBe(0);
  });
});
