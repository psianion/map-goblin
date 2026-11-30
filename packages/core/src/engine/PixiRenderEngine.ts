import { Application, Container, RenderTexture, type Renderer, type Ticker } from 'pixi.js';
import type { RenderEngine, CameraState } from './RenderEngine';
import type { Point, Viewport } from '../types/geometry';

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
  private resizeCallbacks: Array<(width: number, height: number) => void> = [];

  /** `autoStart: false` leaves the ticker stopped: frames are drawn only by explicit ticker calls. */
  async init(container: HTMLDivElement, options: { useBackBuffer?: boolean; autoStart?: boolean } = {}): Promise<void> {
    const dpr = window.devicePixelRatio;
    this._viewport.dpr = dpr;

    this.app = new Application();
    await this.app.init({
      // WebGL skips an advanced blend mode (a 'saturation' sprite draws as a flat fill, with a
      // warning every frame) unless the frame is drawn through a back buffer.
      useBackBuffer: options.useBackBuffer === true,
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

    // Expose for E2E/automation (dev only): lets tests force a frame while the
    // tab is hidden, where rAF (and thus the ticker) is suspended.
    if (import.meta.env.DEV) {
      (window as Window & { __pixiApp?: Application }).__pixiApp = this.app;
    }
  }

  destroy(): void {
    if (!this.app) return;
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

  renderToTexture(container: Container, texture: RenderTexture, clear = true): void {
    if (!this.app) throw new Error('Engine not initialized');
    this.app.renderer.render({ container, target: texture, clear });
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
