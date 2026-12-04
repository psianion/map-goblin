import { describe, it, expect, vi, afterEach } from 'vitest';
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
