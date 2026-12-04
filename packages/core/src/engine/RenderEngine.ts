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
   * map thumbnails) passes 1, so the texture holds exactly the pixels it will write.
   */
  createRenderTexture(width: number, height: number, resolution?: number): RenderTexture;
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
   * Frames actually drawn since the engine started, never reset: readers take differences.
   * -1 when every tick draws (`frames: 'continuous'`).
   */
  drawnFrames(): number;
  addTickerCallback(fn: () => void): void;
  ticker(): Ticker;
  renderer(): Renderer;
}
