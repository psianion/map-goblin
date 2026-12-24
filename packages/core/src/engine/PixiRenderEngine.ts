import { Application, Container, Matrix, RendererType, RenderTexture, Sprite, UPDATE_PRIORITY, type Renderer, type Ticker } from 'pixi.js';
import { liveViewOf, type RenderEngine, type CameraState, type EngineOptions, type MapView } from './RenderEngine';
import type { Point, Viewport } from '../types/geometry';
import { classify, widen, worldKey, type FrameScope } from './frameScheduler';

/** Screen px per grid cell the camera opens at. */
export const INITIAL_ZOOM = 20;

/**
 * Device pixels the kept picture may hold: its window reaches up to half a view past each
 * side of the screen, less where that would pass this.
 */
const KEPT_TEXEL_BUDGET = 8_000_000;
/** How far a zoom may stretch the kept picture, either way, before it is drawn again. */
const KEPT_STRETCH = 1.5;
/** How long the camera must be still before a stretched or off-grid picture is drawn again, ms. */
const KEPT_REST_MS = 120;
/**
 * The least share of a view the window must reach past each side to be worth keeping through a
 * pan. Under it every pan would leave the window and pay for a bake and a copy, more than the
 * straight draw it replaces, so camera frames on such a screen are drawn straight as before.
 */
const KEPT_MIN_MARGIN = 0.1;

/** The share of a view the window reaches past the screen, both sides together, within the texel budget. */
function keptReach(width: number, height: number, resolution: number): number {
  return Math.min(1, Math.max(0, Math.sqrt(KEPT_TEXEL_BUDGET / Math.max(1, width * height * resolution * resolution)) - 1));
}

/** The world rect the kept picture covers, the zoom it was drawn at and the resolution it holds. */
interface KeptWindow {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  zoom: number;
  resolution: number;
  /** Its size in device pixels, the kept texture's. */
  pixelWidth: number;
  pixelHeight: number;
}

/** True when the page was opened with ?e2e=1 — opts into the perf costs E2E pixel-sampling needs. */
function isE2E(): boolean {
  return typeof location !== 'undefined' && new URLSearchParams(location.search).get('e2e') === '1';
}

/**
 * Whether this renderer's context can draw into a half-float texture: WebGL2, one of the two
 * extensions that allow it, and a small framebuffer that really comes out complete. Pixi caches
 * what it has bound, so everything touched here is put back as it was.
 */
function probeFloatTargets(renderer: Application['renderer']): boolean {
  try {
    if (renderer.type !== RendererType.WEBGL) return false;
    const context = (renderer as unknown as { gl?: WebGLRenderingContext | WebGL2RenderingContext }).gl;
    if (!context || !('fenceSync' in context)) return false;
    const gl = context as WebGL2RenderingContext;
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) return false;
    const framebufferWas = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const unitWas = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    const textureWas = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const texture = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 4, 4);
      // The draw binding alone: the read one may differ from it, and stays as it is.
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    } finally {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebufferWas);
      gl.activeTexture(unitWas);
      gl.bindTexture(gl.TEXTURE_2D, textureWas);
      gl.deleteFramebuffer(framebuffer);
      gl.deleteTexture(texture);
    }
  } catch {
    return false;
  }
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
  /** The map as last drawn over a window round the view, kept for frames where it did not change. */
  private keptMap: RenderTexture | null = null;
  private keptSprite: Sprite | null = null;
  /** The map changed since the kept picture was drawn. */
  private keptStale = true;
  /** The window the map should be drawn over now (`planWindow`), and the one the kept picture holds. */
  private window: KeptWindow | null = null;
  private keptWindow: KeptWindow | null = null;
  /** The last frame on screen came from the kept picture, not from the world drawn straight. */
  private onKept = false;
  private cameraAt = '';
  private cameraMovedAt = 0;
  private bakeTransform = new Matrix();
  private worldAt: string | null = null;
  private drawn = 0;
  /** What the float-target probe found; null until it is asked (`supportsFloatTargets`). */
  private floatTargets: boolean | null = null;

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
      // Tab is an editor key (wall node editing) and nothing on the stage is marked
      // accessible, so a Tab press must not build Pixi's accessibility overlay.
      accessibilityOptions: { activateOnTab: false },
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
   * Draw a frame only when something on screen changed, and when the map itself did not, draw
   * the layers over it on a kept picture of the map, posed from the camera (see frameScheduler.ts).
   *
   * The ticker still runs every listener every tick — they are what move things — but the draw
   * Application put on it is swapped for `drawFrame`, and `planWindow` runs before them all.
   * The world and the screen layers become render groups, so each keeps its own change queue
   * and the two can be told apart.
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
    // First on the tick, so what follows the camera inside the world (`mapView`) draws for the
    // window the draw at the end of the tick will keep.
    app.ticker.add(this.planWindow, this, UPDATE_PRIORITY.HIGH);
    app.ticker.add(this.drawFrame, this, UPDATE_PRIORITY.LOW);
  }

  /**
   * The window the map is kept over for this tick. It holds while the view stays inside it and
   * the zoom within KEPT_STRETCH of the one it was drawn at, and is planned afresh round the view
   * when either fails — and once more when the camera has rested KEPT_REST_MS on a picture that
   * is stretched or off the pixel grid, so the map at rest is pixel-exact.
   */
  private planWindow(): void {
    const app = this.app;
    if (!app) return;
    const camera = worldKey(this.worldContainer);
    const now = performance.now();
    if (camera !== this.cameraAt) {
      this.cameraAt = camera;
      this.cameraMovedAt = now;
    }
    const resolution = app.renderer.resolution;
    const w = this.window;
    if (!w || w.resolution !== resolution || !this.holds(w)) {
      this.window = this.windowFor(resolution);
    } else if (this.windowed() && this.onKept && now - this.cameraMovedAt >= KEPT_REST_MS && !this.exact(w)) {
      this.window = this.windowFor(resolution);
    }
  }

  /**
   * Whether this screen, at this resolution, leaves the window a margin worth keeping through a
   * pan (KEPT_MIN_MARGIN). Read every time, so a resize or a lowered resolution (the table's
   * Auto sharpness) brings the window back, or takes it away, on the next frame.
   */
  private windowed(): boolean {
    const { width, height, dpr } = this._viewport;
    return keptReach(width, height, dpr) / 2 >= KEPT_MIN_MARGIN;
  }

  /** Whether the kept picture over `w` can stand in for the world: the view inside it, the zoom within the stretch. */
  private holds(w: KeptWindow): boolean {
    const view = liveViewOf(this);
    const stretch = this.worldContainer.scale.x / w.zoom;
    return (
      view.minX >= w.minX &&
      view.minY >= w.minY &&
      view.maxX <= w.maxX &&
      view.maxY <= w.maxY &&
      stretch <= KEPT_STRETCH &&
      stretch >= 1 / KEPT_STRETCH
    );
  }

  /** Whether the picture over `w` lands texel for pixel under the camera: unscaled, on whole device pixels. */
  private exact(w: KeptWindow): boolean {
    const zoom = this.worldContainer.scale.x;
    if (w.zoom !== zoom) return false;
    const { x, y } = this.worldContainer.position;
    const px = (w.minX * zoom + x) * w.resolution;
    const py = (w.minY * zoom + y) * w.resolution;
    return Math.abs(px - Math.round(px)) < 1e-3 && Math.abs(py - Math.round(py)) < 1e-3;
  }

  /**
   * A window round the view at the camera's zoom: as far past each side as the texel budget
   * allows, up to half a view, with its corner on a whole device pixel. Its size in pixels
   * depends on the screen alone, so a new window reuses the kept texture.
   */
  private windowFor(resolution: number): KeptWindow {
    const { width, height } = this._viewport;
    const zoom = this.worldContainer.scale.x;
    const { x, y } = this.worldContainer.position;
    const reach = keptReach(width, height, resolution);
    // Device pixels from the screen's corner to the window's, and the window's size in them.
    const left = Math.floor((-reach * width * resolution) / 2);
    const top = Math.floor((-reach * height * resolution) / 2);
    const pixelWidth = Math.max(1, Math.ceil(width * (1 + reach) * resolution) + 2);
    const pixelHeight = Math.max(1, Math.ceil(height * (1 + reach) * resolution) + 2);
    const minX = (left / resolution - x) / zoom;
    const minY = (top / resolution - y) / zoom;
    return {
      minX,
      minY,
      maxX: minX + pixelWidth / resolution / zoom,
      maxY: minY + pixelHeight / resolution / zoom,
      zoom,
      resolution,
      pixelWidth,
      pixelHeight,
    };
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
    // A window planned since the last bake: the camera left the old one, or came to rest on it
    // stretched or off the pixel grid.
    const windowed = this.windowed();
    const replanned = this.window !== this.keptWindow;
    if (scope === 'none' && !(windowed && replanned && this.onKept)) return;
    if ((scope === 'all' && (!windowed || !replanned)) || (scope === 'camera' && !windowed)) {
      // The map itself changed (an edit, a door, a stroke), or the camera moved on a screen too
      // big for the window to reach past it: drawn straight to the screen, as every frame used
      // to be. The kept picture is drawn again only when a frame that can use it comes next, so
      // continuous changes to the map, and pans there, pay for no second pass.
      app.render();
      this.keptStale = true;
      this.onKept = false;
    } else {
      // The camera moved, a screen layer changed, or the map is due a new window: the kept
      // picture, drawn again first when it is stale or does not hold the view, posed from the
      // camera, with the screen layers over it. A camera moved after `planWindow` (by a later
      // listener) gets its window here.
      if (!this.window || this.window.resolution !== app.renderer.resolution || !this.holds(this.window)) {
        this.window = this.windowFor(app.renderer.resolution);
      }
      if (this.keptStale || !this.keptMap || this.window !== this.keptWindow) this.bake(sprite, this.window);
      this.pose(sprite);
      // The kept picture stands in for the world for this one draw; the world is shown again
      // straight after, so anything else that renders it (the lighting's content pass, the
      // players' view page, the export) finds it as it always was.
      this.worldContainer.renderable = false;
      sprite.renderable = true;
      app.render();
      this.worldContainer.renderable = true;
      sprite.renderable = false;
      this.onKept = true;
    }
    this.worldAt = worldKey(this.worldContainer);
    this.drawn++;
  }

  /** Draw the world over `w` into the kept picture, at its zoom and resolution, through a pose of its own. */
  private bake(sprite: Sprite, w: KeptWindow): void {
    const app = this.app;
    if (!app) return;
    const kept = this.keptMap;
    if (!kept || kept.source.pixelWidth !== w.pixelWidth || kept.source.pixelHeight !== w.pixelHeight || kept.source.resolution !== w.resolution) {
      kept?.destroy(true);
      this.keptMap = RenderTexture.create({ width: w.pixelWidth / w.resolution, height: w.pixelHeight / w.resolution, resolution: w.resolution });
      sprite.texture = this.keptMap;
    }
    app.renderer.render({
      container: this.worldContainer,
      target: this.keptMap!,
      clear: true,
      clearColor: app.renderer.background.colorRgba,
      transform: this.bakeTransform.set(w.zoom, 0, 0, w.zoom, -w.minX * w.zoom, -w.minY * w.zoom),
    });
    this.keptWindow = w;
    this.keptStale = false;
  }

  /** Put the kept picture where its window lies under the camera, stretched by the zoom since it was drawn. */
  private pose(sprite: Sprite): void {
    const w = this.keptWindow;
    if (!w) return;
    const zoom = this.worldContainer.scale.x;
    const { x, y } = this.worldContainer.position;
    sprite.position.set(w.minX * zoom + x, w.minY * zoom + y);
    sprite.scale.set(zoom / w.zoom);
  }

  mapView(): MapView {
    // Without a margin worth keeping, the map follows the view, as it did before the window.
    const w = this.onChange && this.windowed() ? this.window : null;
    return w ?{ minX: w.minX, minY: w.minY, maxX: w.maxX, maxY: w.maxY, zoom: w.zoom, held: true } : liveViewOf(this);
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
    // A window sized for the old screen or resolution: planned again on the next tick.
    this.window = null;
    this.keptStale = true;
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

  createRenderTexture(width: number, height: number, resolution = this._viewport.dpr, format?: 'rgba16float'): RenderTexture {
    if (!this.app) throw new Error('Engine not initialized');
    return RenderTexture.create({
      width,
      height,
      resolution,
      ...(format ? { format } : {}),
    });
  }

  supportsFloatTargets(): boolean {
    if (!this.app) return false;
    this.floatTargets ??= probeFloatTargets(this.app.renderer);
    return this.floatTargets;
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
