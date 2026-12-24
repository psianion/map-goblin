import type { Container, Matrix, Renderer, RenderTexture, Ticker } from 'pixi.js';
import type { Point, Viewport } from '../types/geometry';

export interface CameraState {
  x: number;
  y: number;
  zoom: number;
}

export interface EngineOptions {
  autoStart?: boolean;
  /**
   * Highest resolution the canvas draws at, whatever the screen's DPR. Left out, the canvas
   * follows the screen. See `setMaxResolution`.
   */
  maxResolution?: number;
  /**
   * 'continuous' (the default) draws every tick. 'on-change' draws only when something on
   * screen changed, and keeps the map as a picture for frames where only the screen layers
   * over it change (frameScheduler.ts). Changes Pixi cannot see are asked for with `requestRender`.
   */
  frames?: 'continuous' | 'on-change';
}

/** A world rect and the zoom (screen px a cell) the map is drawn for; see `RenderEngine.mapView`. */
export interface MapView {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  zoom: number;
  /**
   * True when it is the kept picture's window, which moves only when that picture is drawn
   * again: a follower redraws for it at once. False when it is the view, which moves with every
   * pan: a follower may wait for the camera to settle, as it always has.
   */
  held: boolean;
}

/** What is on screen: the view's world rect and zoom. */
export function liveViewOf(engine: Pick<RenderEngine, 'viewport' | 'screenToWorld' | 'worldToScreen'>): MapView {
  const vp = engine.viewport();
  const tl = engine.screenToWorld(0, 0);
  const br = engine.screenToWorld(vp.width, vp.height);
  const zoom = engine.worldToScreen(1, 0).x - engine.worldToScreen(0, 0).x;
  return { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y, zoom, held: false };
}

/** `engine.mapView()`, or the view for an engine without one. */
export function mapViewOf(engine: RenderEngine): MapView {
  return engine.mapView ? engine.mapView() : liveViewOf(engine);
}

export interface RenderEngine {
  init(container: HTMLDivElement, options?: EngineOptions): Promise<void>;
  destroy(): void;
  stage(): Container;
  overlay(): Container;
  canvas(): HTMLCanvasElement;
  render(): void;
  startRenderLoop(): void;
  stopRenderLoop(): void;
  resize(width: number, height: number): void;
  setResolution(dpr: number): void;
  /**
   * Change the highest resolution the canvas draws at, and redraw at it. The canvas draws at
   * the lower of this and the screen's DPR; `viewport().dpr` is that lower value.
   */
  setMaxResolution(cap: number): void;
  viewport(): Viewport;
  setCamera(state: CameraState): void;
  screenToWorld(sx: number, sy: number): Point;
  worldToScreen(wx: number, wy: number): Point;
  /**
   * An offscreen target of `width`x`height` logical pixels. `resolution` defaults to the
   * screen's DPR, which suits the passes that stand in for the canvas. A file (the export,
   * map thumbnails) passes 1, so the texture holds exactly the pixels it will write. `format`
   * asks for half-float texels in place of 8-bit ones, where `supportsFloatTargets` says so.
   */
  createRenderTexture(width: number, height: number, resolution?: number, format?: 'rgba16float'): RenderTexture;
  /** Whether a half-float texture can be drawn into on this device. Optional: an engine without it cannot. */
  supportsFloatTargets?(): boolean;
  /**
   * `shows` is what the picture is part of on screen: 'all' (the default) when it is, or may be,
   * under the map; 'live' when it is only drawn by the screen layers over the map. `transform`,
   * when given, poses `container` for this one render in place of its own transform (the
   * lighting's content pass draws the world over the whole map, not through the camera).
   */
  renderToTexture(container: Container, texture: RenderTexture, clear?: boolean, shows?: 'live' | 'all', transform?: Matrix): void;
  /**
   * Ask for a frame for a change Pixi cannot see (a shader setting, a clock). 'live' when the
   * change is in the screen layers over the map, 'all' (the default) when it may touch the map.
   * Only does anything with `frames: 'on-change'`.
   */
  requestRender(scope?: 'live' | 'all'): void;
  /**
   * The world rect and zoom the map should be drawn for: what a thing inside the world that
   * follows the camera (the sheet fill, the grid, the terrain's crisp window) must cover. With
   * `frames: 'on-change'` it is the window the kept picture is drawn over, which moves only when
   * the picture is drawn again; otherwise the view. Optional: read it through `mapViewOf`.
   */
  mapView?(): MapView;
  /**
   * Frames actually drawn since the engine started, never reset: readers take differences.
   * -1 when every tick draws (`frames: 'continuous'`).
   */
  drawnFrames(): number;
  addTickerCallback(fn: () => void): void;
  ticker(): Ticker;
  renderer(): Renderer;
}
