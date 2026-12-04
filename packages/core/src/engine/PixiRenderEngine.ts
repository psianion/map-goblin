import { Application, Container, RenderTexture, Sprite, UPDATE_PRIORITY, type Matrix, type Renderer, type Ticker } from 'pixi.js';
import type { RenderEngine, CameraState, EngineOptions } from './RenderEngine';
import type { Point, Viewport } from '../types/geometry';
import { classify, widen, worldKey, type FrameScope } from './frameScheduler';

/** Screen px per grid cell the camera opens at. */
export const INITIAL_ZOOM = 20;

/** True when the page was opened with ?e2e=1 — opts into the perf costs E2E pixel-sampling needs. */
function isE2E(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('e2e') === '1';
}

export class PixiRenderEngine implements RenderEngine {
  private app: Application | null = null;
  private worldContainer = new Container();
  private overlayContainer = new Container();
  private _viewport: Viewport = { width: 0, height: 0, dpr: 1 };
  /** The screen's own DPR; the canvas draws at the lower of it and `maxResolution`. */
  private screenDpr = 1;
  private maxResolution = Infinity;
  private resizeCallbacks: Array<(width: number, height: number) => void> = [];

  // ── Frames on change (`EngineOptions.frames`) ──
  private onChange = false;
  /** What has been asked for since the last frame, on top of what Pixi's queues say. */
  private pending: FrameScope = 'all';
  /** The map as last drawn, kept for frames where only the layers over it change. */
  private keptMap: RenderTexture | null = null;
  private keptSprite: Sprite | null = null;
  /** The map changed since the kept picture was drawn. */
  private keptStale = true;
  private worldAt: string | null = null;
  private drawn = 0;

  /** `autoStart: false` leaves the ticker stopped: frames are drawn only by explicit ticker calls. */
  async init(container: HTMLDivElement, options: EngineOptions = {}): Promise<void> {
    this.screenDpr = window.devicePixelRatio;
    this.maxResolution = options.maxResolution ?? Infinity;
    const dpr = Math.min(this.screenDpr, this.maxResolution);
    this._viewport.dpr = dpr;

    this.app = new Application();
    await this.app.init({
      autoStart: options.autoStart !== false,
      resizeTo: undefined,
      resolution: dpr,
      autoDensity: true,
      antialias: true,
      // Moss surface-0 — the void around the map matches the chrome's deepest ground,
      // so the map reads as the stage instead of a lighter grey hole punched in it.
      backgroundColor: 0x0f100e,
      // preserveDrawingBuffer costs a present-copy every frame — real users never pay
      // it. E2E specs that pixel-sample the canvas (ctx.drawImage on WebGL canvas) opt
      // in by navigating with ?e2e=1; see canvas/tests/e2e/helpers.ts (gotoApp) and
      // session/client/e2e/table.ts (hostTable/joinTable).
      preserveDrawingBuffer: isE2E(),
      // Dual-GPU laptops default new WebGL contexts to the integrated GPU unless asked
      // for the discrete one explicitly.
      powerPreference: 'high-performance',
      // Every pointer, wheel and click path in the app is a DOM listener on the
      // canvas element (useCanvasInput, tokens/drag, DoorRenderer, FogOverlay) —
      // nothing sets eventMode or subscribes to a Pixi federated event. Left on,
      // Pixi hit-tests the whole scene tree on every pointermove for listeners
      // that do not exist.
      eventFeatures: { move: false, globalMove: false, click: false, wheel: false },
    });

    // Guard: destroy() may have been called during async init (React Strict Mode)
    if (!this.app) return;

    // Asset-browser manifest comes from the installed packs — CanvasHost sets
    // it after rehydrate/first-boot install (buildMergedManifest).
    this.app.stage.addChild(this.worldContainer);
    this.app.stage.addChild(this.overlayContainer);

    container.appendChild(this.app.canvas);

    const rect = container.getBoundingClientRect();
    this.resize(rect.width, rect.height);

    // Set initial camera: zoom=20 (1 world unit = 20px), centered on origin
    this.worldContainer.scale.set(INITIAL_ZOOM);
    this.worldContainer.position.set(rect.width / 2, rect.height / 2);

    this.app.ticker.maxFPS = 60;
    if (options.frames === 'on-change') this.drawOnChange(this.app);

    // Expose for E2E/automation (dev only): lets tests force a frame while the
    // tab is hidden, where rAF (and thus the ticker) is suspended.
    if (import.meta.env.DEV) {
      (window as Window & { __pixiApp?: Application }).__pixiApp = this.app;
    }
  }

  /**
   * Draw a frame only when something on screen changed, and when only the layers over the map
   * changed, draw them over a kept picture of the map (see frameScheduler.ts).
   *
   * The ticker still runs every listener every tick — they are what move things — but the draw
   * Application put on it is swapped for `drawFrame`. The world and the screen layers become
   * render groups, so each keeps its own change queue and the two can be told apart.
   */
  private drawOnChange(app: Application): void {
    this.onChange = true;
    app.stage.enableRenderGroup();
    this.worldContainer.enableRenderGroup();
    this.overlayContainer.enableRenderGroup();
    const sprite = new Sprite();
    sprite.label = 'keptMap';
    sprite.renderable = false;
    app.stage.addChildAt(sprite, 0);
    this.keptSprite = sprite;
    app.ticker.remove(app.render, app);
    app.ticker.add(this.drawFrame, this, UPDATE_PRIORITY.LOW);
  }

  private drawFrame(): void {
    const app = this.app;
    const sprite = this.keptSprite;
    if (!app || !sprite) return;
    const scope = widen(
      this.pending,
      classify({ stage: app.stage, world: this.worldContainer, live: this.overlayContainer, own: new Set([sprite]), worldAt: this.worldAt }),
    );
    this.pending = 'none';
    if (scope === 'none') return;
    if (scope === 'all') {
      // The map changed (a pan, a zoom, an edit): drawn straight to the screen, as every frame
      // used to be. The kept picture is redrawn only when a frame of the layers alone comes
      // next, so a pan pays for no second full-screen pass.
      app.render();
      this.keptStale = true;
    } else {
      if (this.keptStale || !this.keptMap) this.drawMap(sprite);
      this.keptStale = false;
      // The kept picture stands in for the world for this one draw; the world is shown again
      // straight after, so anything else that renders it (the lighting's content pass, the
      // players' view page, the export) finds it as it always was.
      this.worldContainer.renderable = false;
      sprite.renderable = true;
      app.render();
      this.worldContainer.renderable = true;
      sprite.renderable = false;
    }
    this.worldAt = worldKey(this.worldContainer);
    this.drawn++;
  }

  /** Draw the world into the kept picture, sized to the screen at the screen's resolution. */
  private drawMap(sprite: Sprite): void {
    const app = this.app;
    if (!app) return;
    const { width, height } = this._viewport;
    const resolution = app.renderer.resolution;
    const kept = this.keptMap;
    if (!kept || kept.width !== width || kept.height !== height || kept.source.resolution !== resolution) {
      kept?.destroy(true);
      this.keptMap = RenderTexture.create({ width: Math.max(1, width), height: Math.max(1, height), resolution });
      sprite.texture = this.keptMap;
      sprite.width = Math.max(1, width);
      sprite.height = Math.max(1, height);
    }
    app.renderer.render({
      container: this.worldContainer,
      target: this.keptMap!,
      clear: true,
      clearColor: app.renderer.background.colorRgba,
    });
  }

  requestRender(scope: 'live' | 'all' = 'all'): void {
    if (this.onChange) this.pending = widen(this.pending, scope);
  }

  /** Frames drawn since start; the diagnostics readout and the table's picture rule take differences. */
  drawnFrames(): number {
    return this.onChange ? this.drawn : -1;
  }

  destroy(): void {
    if (!this.app) return;
    this.keptMap?.destroy(true);
    this.keptMap = null;
    this.keptSprite = null;
    try {
      const canvas = this.app.canvas;
      // The scene only: not the textures it drew, which are the packs' (cached and handed to the
      // next map's engine) or let go by their own owners, nor Pixi's global pools (mask effects,
      // pooled render targets), which the next engine on the page draws with too.
      this.app.destroy({ removeView: true }, { children: true });
      canvas?.parentElement?.removeChild(canvas);
    } catch {
      // PixiJS v8 may throw if init hasn't fully completed (Strict Mode)
    }
    this.app = null;
  }

  stage(): Container {
    return this.worldContainer;
  }

  overlay(): Container {
    return this.overlayContainer;
  }

  canvas(): HTMLCanvasElement {
    if (!this.app) throw new Error('Engine not initialized');
    return this.app.canvas as HTMLCanvasElement;
  }

  render(): void {
    this.app?.render();
  }

  startRenderLoop(): void {
    if (this.app) this.app.ticker.start();
  }

  stopRenderLoop(): void {
    if (this.app) this.app.ticker.stop();
  }

  resize(width: number, height: number): void {
    if (!this.app) return;
    this.app.renderer.resize(width, height);
    this._viewport.width = width;
    this._viewport.height = height;
    this.requestRender('all');
    for (const cb of this.resizeCallbacks) cb(width, height);
  }

  /** Register a callback to be invoked on resize. Returns an unregister function. */
  onResize(cb: (width: number, height: number) => void): () => void {
    this.resizeCallbacks.push(cb);
    return () => {
      this.resizeCallbacks = this.resizeCallbacks.filter((c) => c !== cb);
    };
  }

  setResolution(dpr: number): void {
    if (!this.app) return;
    this.screenDpr = dpr;
    this.applyResolution();
  }

  setMaxResolution(cap: number): void {
    this.maxResolution = cap;
    if (!this.app || Math.min(this.screenDpr, cap) === this._viewport.dpr) return;
    this.applyResolution();
  }

  private applyResolution(): void {
    if (!this.app) return;
    const dpr = Math.min(this.screenDpr, this.maxResolution);
    this._viewport.dpr = dpr;
    this.app.renderer.resolution = dpr;
    this.resize(this._viewport.width, this._viewport.height);
  }

  viewport(): Viewport {
    return { ...this._viewport };
  }

  setCamera(state: CameraState): void {
    this.worldContainer.position.set(state.x, state.y);
    this.worldContainer.scale.set(state.zoom);
  }

  screenToWorld(sx: number, sy: number): Point {
    const { x: cx, y: cy } = this.worldContainer.position;
    const zoom = this.worldContainer.scale.x;
    return {
      x: (sx - cx) / zoom,
      y: (sy - cy) / zoom,
    };
  }

  worldToScreen(wx: number, wy: number): Point {
    const { x: cx, y: cy } = this.worldContainer.position;
    const zoom = this.worldContainer.scale.x;
    return {
      x: wx * zoom + cx,
      y: wy * zoom + cy,
    };
  }

  createRenderTexture(width: number, height: number, resolution = this._viewport.dpr): RenderTexture {
    if (!this.app) throw new Error('Engine not initialized');
    return RenderTexture.create({
      width,
      height,
      resolution,
    });
  }

  renderToTexture(container: Container, texture: RenderTexture, clear = true, shows: 'live' | 'all' = 'all', transform?: Matrix): void {
    if (!this.app) throw new Error('Engine not initialized');
    this.app.renderer.render(transform ? { container, target: texture, clear, transform } : { container, target: texture, clear });
    // A picture drawn offscreen is invisible to Pixi's change queues, and drawing a piece of
    // the scene this way empties that piece's queue: either way the screen is due a frame.
    this.requestRender(shows);
  }

  addTickerCallback(fn: () => void): void {
    if (!this.app) throw new Error('Engine not initialized');
    this.app.ticker.add(fn);
  }

  ticker(): Ticker {
    if (!this.app) throw new Error('Engine not initialized');
    return this.app.ticker;
  }

  renderer(): Renderer {
    if (!this.app) throw new Error('Engine not initialized');
    return this.app.renderer as unknown as Renderer;
  }
}
