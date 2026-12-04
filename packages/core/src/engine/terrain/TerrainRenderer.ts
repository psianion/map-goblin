import {
  BufferImageSource,
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  Rectangle,
  RenderTexture,
  Shader,
  Sprite,
  Texture,
} from 'pixi.js';
import { mapViewOf, type RenderEngine } from '../RenderEngine';
import { useStore } from '../../store/store';
import { DEFAULT_TERRAIN_PALETTE } from '../../store/slices/mapSettings';
import * as textureLoader from '../../assets/textureLoader';
import { readPixelsAsync, warmupReadback } from '../asyncReadback';
import { getAssetPackManager } from '../assetPackInstance';
import {
  SPLAT_MAP_INDICES,
  SPLAT_SIZE,
  TERRAIN_EXTENT_HALF,
  TERRAIN_SLOTS,
  TEXELS_PER_CELL,
  TINT_MAP_INDEX,
  WORLD_SIZE,
  planWindowBake,
  splatRegionsEqual,
  strokePasses,
  type SplatMapIndex,
  type StrokePass,
  type SplatPngs,
} from './terrainShared';
import { SplatWorkerClient } from './splatWorkerClient';

export { SPLAT_IMAGE_KEYS, SPLAT_SIZE, TERRAIN_EXTENT_HALF, TERRAIN_SLOTS } from './terrainShared';
/** Max size for extracted palette tile textures (memory cap). */
const MAX_TILE_EXTRACT = 1024;
/** Channel tints for additive single-channel painting. */

/**
 * Terrain bake resolution — 32 texels/cell over the 128-cell extent = 4096².
 * The splat-blend shader below is 8 samples + 6 pow() per pixel; on integrated
 * GPUs that is 60-250ms per full-screen frame. So it never runs per frame:
 * edits render it into this world-space cache (only the touched rect), and the
 * per-frame cost is one plain textured quad.
 * ponytail: fixed full-extent cache, plus a viewport-sized crisp window
 * re-baked on zoom-settle when display density exceeds it (see WINDOW_* below).
 */
const BAKE_TEXELS_PER_CELL = 32;
const BAKE_SIZE = WORLD_SIZE * BAKE_TEXELS_PER_CELL;
/** Splat texel → bake texel scale. */
const BAKE_SCALE = BAKE_TEXELS_PER_CELL / TEXELS_PER_CELL;

/**
 * Crisp viewport window: a second, smaller RT re-baked at display density over
 * just the visible region, so deep zoom reads as sharp as the old live
 * 200px/cell splat shader without paying that shader's per-frame cost anywhere
 * else. Caps at 200 — the splat/texture native density; more would upsample
 * nothing. Triggered on camera-settle (same pattern as GridRenderer), never on
 * the movement path itself.
 */
const WINDOW_MAX_TEXELS_PER_CELL = 200;
/** Sane VRAM/perf cap on the window RT's largest side. */
const WINDOW_MAX_RT_DIM = 4096;
/** Same settle threshold GridRenderer uses; also doubles as the paint-invalidation debounce. */
const WINDOW_SETTLE_MS = 120;

const VERTEX_SRC = `
  in vec2 aPosition;
  in vec2 aUV;
  out vec2 vUV;
  uniform mat3 uProjectionMatrix;
  uniform mat3 uWorldTransformMatrix;
  uniform mat3 uTransformMatrix;
  void main() {
    mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
    gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
    vUV = aUV;
  }
`;

// Dungeondraft-style splat blending: per-slot weights from the splatmap
// channels, sharpened by per-pixel texture luminance (pseudo-height) so
// boundaries interlock naturally instead of crossfading. With smooth blending
// on (uSmooth 1, the terrain's own switch) the weights are plain and the edge
// a soft fade; off, both the seams and the edge onto the floor run ragged.
const FRAGMENT_SRC = `
  in vec2 vUV;
  out vec4 finalColor;
  uniform sampler2D uSplat0;
  uniform sampler2D uSplat1;
  uniform sampler2D uSplatTint;
  uniform sampler2D uTex0;
  uniform sampler2D uTex1;
  uniform sampler2D uTex2;
  uniform sampler2D uTex3;
  uniform sampler2D uTex4;
  uniform sampler2D uTex5;
  uniform vec2 uExtentMin;
  uniform float uExtentSize;
  uniform vec2 uTile0;
  uniform vec2 uTile1;
  uniform vec2 uTile2;
  uniform vec2 uTile3;
  uniform vec2 uTile4;
  uniform vec2 uTile5;
  uniform float uSmooth;

  float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

  void main() {
    vec3 s0 = texture(uSplat0, vUV).rgb;
    vec3 s1 = texture(uSplat1, vUV).rgb;
    float raw = s0.r + s0.g + s0.b + s1.r + s1.g + s1.b;
    if (raw < 0.004) {
      finalColor = vec4(0.0);
      return;
    }
    vec2 wp = uExtentMin + vUV * uExtentSize;
    vec3 c0 = texture(uTex0, fract(wp / uTile0)).rgb;
    vec3 c1 = texture(uTex1, fract(wp / uTile1)).rgb;
    vec3 c2 = texture(uTex2, fract(wp / uTile2)).rgb;
    vec3 c3 = texture(uTex3, fract(wp / uTile3)).rgb;
    vec3 c4 = texture(uTex4, fract(wp / uTile4)).rgb;
    vec3 c5 = texture(uTex5, fract(wp / uTile5)).rgb;

    float e = 0.35;
    float k = mix(3.0, 1.0, uSmooth);
    float w0 = pow(s0.r * mix(e + lum(c0), 1.0, uSmooth), k);
    float w1 = pow(s0.g * mix(e + lum(c1), 1.0, uSmooth), k);
    float w2 = pow(s0.b * mix(e + lum(c2), 1.0, uSmooth), k);
    float w3 = pow(s1.r * mix(e + lum(c3), 1.0, uSmooth), k);
    float w4 = pow(s1.g * mix(e + lum(c4), 1.0, uSmooth), k);
    float w5 = pow(s1.b * mix(e + lum(c5), 1.0, uSmooth), k);
    float sum = w0 + w1 + w2 + w3 + w4 + w5 + 1e-6;

    vec3 col = (c0 * w0 + c1 * w1 + c2 * w2 + c3 * w3 + c4 * w4 + c5 * w5) / sum;
    float height = lum(col);
    // Brush tint layer: premultiplied colour in rgb, coverage in alpha. An
    // untinted texel (a=0) leaves the blend untouched, so maps saved before
    // the layer existed render exactly as they always did.
    vec4 tnt = texture(uSplatTint, vUV);
    col = mix(col, col * (tnt.rgb / max(tnt.a, 0.004)), tnt.a);
    // A smooth ramp, steepest at nothing, so every amount of paint shows and more paint
    // shows more (it used to saturate at 0.4). Ragged lets the bright texels of the
    // paint through first, so thin paint reads as patches rather than a wash.
    float r = 1.0 - min(raw, 1.0);
    float ramp = 1.0 - r * r;
    float ragged = clamp((ramp - (1.0 - height) * 0.5) * 2.0, 0.0, 1.0);
    float alpha = mix(ragged, ramp, uSmooth);
    finalColor = vec4(col * alpha, alpha);
  }
`;

/**
 * What the meshes actually draw every frame: the baked cache, one sample per
 * pixel. Shared by the base/floor meshes (32 texel/cell bake) and the crisp
 * window mesh (viewport-density bake) — only which RT is bound differs.
 *
 * A custom mesh shader gets no automatic alpha. Pixi's mesh pipe fills
 * `uColor` (the mesh's premultiplied tint and alpha within its render group)
 * and the global `uWorldColorAlpha` (the render group's own) for every mesh,
 * but only its built-in shader multiplies them in. Doing the same here is what
 * lets the terrain opacity (container and floor-quad alpha) and a dungeon
 * layer's opacity (the floor quads sit inside the layer container) reach the
 * picture. Bake output is premultiplied, so the whole vec4 is scaled.
 */
export const DISPLAY_FRAGMENT_SRC = `
  in vec2 vUV;
  out vec4 finalColor;
  uniform sampler2D uBake;
  uniform vec4 uColor;
  uniform vec4 uWorldColorAlpha;
  void main() {
    finalColor = texture(uBake, vUV) * uColor * uWorldColorAlpha;
  }
`;

export interface StrokeRegionSnapshot {
  rtIndex: SplatMapIndex;
  rect: { x: number; y: number; width: number; height: number };
  before: Uint8Array;
  after: Uint8Array;
}

/** Create a soft radial brush texture (white core → transparent edge). */
function createRadialTexture(stops: [number, number][]): Texture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, size * 0.15, size / 2, size / 2, size / 2);
  for (const [offset, alpha] of stops) g.addColorStop(offset, `rgba(255,255,255,${alpha})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return Texture.from(canvas);
}

// Full weight to 0.5r, then an eased tail. The display shader's 2.5× alpha
// gain keeps the stroke reading close to the brush ring's size (solid to
// where weight × 2.5 ≥ 1, ~0.8r), so the long tail buys a real feather band
// instead of shrinking the stroke the way the old short 0.6→0.55 ramp did.
const WEIGHT_BRUSH_STOPS: [number, number][] = [[0, 1], [0.5, 1], [0.75, 0.55], [1, 0]];

// The Solid brush: full weight across the brush, then a short even ramp at the rim, so one
// full stamp lays the texture to the brush ring with an edge the blending can soften.
const SOLID_BRUSH_STOPS: [number, number][] = [[0, 1], [0.85, 1], [1, 0]];

// The tint mask must track the stroke's VISIBLE opacity — clamp(2.5 × weight),
// solid to ~0.82r — not the raw weight ramp. A mask that follows the weight
// tail fades ahead of the stroke's own fade, leaving a fully-opaque but
// untinted ring of raw stone: a light border around every tinted stroke.
const TINT_MASK_STOPS: [number, number][] = [[0, 1], [0.82, 1], [1, 0]];

export class TerrainRenderer {
  readonly container: Container;
  private engine: RenderEngine;
  private geometry: MeshGeometry | null = null;
  private mesh: Mesh<MeshGeometry, Shader> | null = null;
  private shader: Shader | null = null;
  /**
   * Extra quads drawing the same paint over each layer's floor fill. A floor is
   * just ground with walls around it, so terrain reads across the boundary —
   * the quads are clipped to the floor union, and the base mesh below covers
   * everything else, so each painted texel still shows exactly once.
   */
  private floorMeshes: Mesh<MeshGeometry, Shader>[] = [];
  /** Crisp-window counterpart of `floorMeshes`, one per floor mesh once the window shader exists. */
  private floorWindowMeshes: Mesh<MeshGeometry, Shader>[] = [];
  /** Allocated on first paint/restore — 48MB of VRAM maps that never paint don't need. */
  private splatRTs: [RenderTexture, RenderTexture, RenderTexture] | null = null;
  /** World-space baked terrain (see BAKE_TEXELS_PER_CELL) — what the meshes sample per frame. */
  private bakeRT: RenderTexture | null = null;
  /** Cheap display shader on every mesh; `shader` (the heavy blend) only runs in bake passes. */
  private displayShader: Shader | null = null;
  /** Reusable scratch quad for region bakes — buffers updated in place per call. */
  private bakeGeometry: MeshGeometry | null = null;
  private bakeHolder: Container | null = null;
  /** Crisp viewport-window bake — see WINDOW_* constants. Null until the first settle. */
  private windowRT: RenderTexture | null = null;
  private windowMesh: Mesh<MeshGeometry, Shader> | null = null;
  private windowShader: Shader | null = null;
  private windowGeometry: MeshGeometry | null = null;
  /** Splat-texel rect the window RT currently holds — used to detect paint overlap. */
  private windowSplatRect: { x: number; y: number; x2: number; y2: number } | null = null;
  /** Identifies "the view this window was baked for" — world rect + RT size. */
  private windowBakedKey = '';
  // Frame-to-frame camera tracking, same settle pattern as GridRenderer.
  private lastViewMinX = NaN;
  private lastViewMinY = NaN;
  private lastViewMaxX = NaN;
  private lastViewMaxY = NaN;
  private lastZoomPx = NaN;
  /** Last time the camera moved OR a paint stroke invalidated the window — settle timer for both. */
  private lastDisturbanceTime = 0;
  private tileRTs: (RenderTexture | null)[] = new Array(TERRAIN_SLOTS).fill(null);
  private brushTexture: Texture | null = null;
  /** The Solid brush's stamp (SOLID_BRUSH_STOPS). */
  private solidBrushTexture: Texture | null = null;
  /** Tint-mask stamp — same disc, falloff matched to the visible stroke (see TINT_MASK_STOPS). */
  private tintMaskTexture: Texture | null = null;
  private stampSprite: Sprite | null = null;
  private stampContainer: Container | null = null;
  private strokeBackup: RenderTexture | null = null;
  /** Per-stroke brush coverage: what each stamp adds to, and what the splats are re-laid through. */
  private strokeMask: RenderTexture | null = null;
  /** Per-stroke tint coverage mask — see the tint branch in paintStamp. */
  private tintScratch: RenderTexture | null = null;
  private strokeDirty: { minX: number; minY: number; maxX: number; maxY: number } | null = null;
  private loadedPaletteKey = '';
  /** Palette ids the last load could not resolve yet (pack art not decoded): retried as textures land. */
  private missingPaletteIds: string[] = [];
  /** Bumped per loadPalette() call so a slow load can tell it has been superseded. */
  private paletteToken = 0;
  /** Bumped per restoreFromStore() call so a slow decode can tell it has been superseded. */
  private restoreToken = 0;
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** In-flight worker flush — save paths await it; a new flush queues behind it. */
  private flushChain: Promise<void> = Promise.resolve();
  /** True while we write terrainSplats ourselves — the store watcher skips those. */
  private ownSplatsWrite = false;
  /** Lazy — a map that never paints terrain never spawns the worker. */
  private splatWorker: SplatWorkerClient | null = null;
  private unsubscribers: (() => void)[] = [];
  private destroyed = false;
  /** Set once by {@link fail} — terrain is permanently hidden after a GL death, see setAppearance. */
  private failed = false;
  /** Current global terrain alpha — applied to floor-clipped quads too, see setAppearance. */
  private terrainOpacity = 1;
  /** Bumped whenever the painted ground changes on screen; see `revision`. */
  private drawRev = 0;

  constructor(engine: RenderEngine) {
    this.engine = engine;
    this.container = new Container();
    this.container.label = 'terrainLayer';

    this.buildMesh();
    this.watchStore();
    // Probe readback orientation now so endStroke() can issue its GPU reads
    // synchronously before the stroke backup is reused.
    try {
      warmupReadback(this.engine.renderer());
    } catch {
      // Renderer not ready — the first endStroke calibrates instead.
    }
  }

  private worker(): SplatWorkerClient {
    if (!this.splatWorker) this.splatWorker = new SplatWorkerClient();
    return this.splatWorker;
  }

  /** Allocate the splatmaps on first use and bind them to the shader. */
  private splats(): [RenderTexture, RenderTexture, RenderTexture] {
    if (!this.splatRTs) {
      this.splatRTs = [
        RenderTexture.create({ width: SPLAT_SIZE, height: SPLAT_SIZE, resolution: 1 }),
        RenderTexture.create({ width: SPLAT_SIZE, height: SPLAT_SIZE, resolution: 1 }),
        RenderTexture.create({ width: SPLAT_SIZE, height: SPLAT_SIZE, resolution: 1 }),
      ];
      if (this.shader) {
        this.shader.resources.uSplat0 = this.splatRTs[0].source;
        this.shader.resources.uSplat1 = this.splatRTs[1].source;
        this.shader.resources.uSplatTint = this.splatRTs[TINT_MAP_INDEX].source;
      }
    }
    return this.splatRTs;
  }

  private buildMesh(): void {
    const min = -TERRAIN_EXTENT_HALF;
    const max = TERRAIN_EXTENT_HALF;
    // One geometry and one shader for every quad — they cover the same extent
    // and read the same splatmaps; only their place in the scene differs.
    const geometry = new MeshGeometry({
      positions: new Float32Array([min, min, max, min, max, max, min, max]),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    });
    this.geometry = geometry;

    const white = Texture.WHITE.source;
    const tiles: Record<string, { value: Float32Array; type: string }> = {};
    for (let i = 0; i < TERRAIN_SLOTS; i++) {
      tiles[`uTile${i}`] = { value: new Float32Array([1, 1]), type: 'vec2<f32>' };
    }

    this.shader = Shader.from({
      gl: { vertex: VERTEX_SRC, fragment: FRAGMENT_SRC },
      resources: {
        terrainUniforms: {
          uExtentMin: { value: new Float32Array([min, min]), type: 'vec2<f32>' },
          uExtentSize: { value: WORLD_SIZE, type: 'f32' },
          uSmooth: { value: useStore.getState().mapSettings.terrain?.smoothBlend ? 1 : 0, type: 'f32' },
          ...tiles,
        },
        // Empty until the first paint/restore allocates the real splatmaps —
        // sampling it yields 0 weight, so the mesh renders nothing.
        uSplat0: Texture.EMPTY.source,
        uSplat1: Texture.EMPTY.source,
        uSplatTint: Texture.EMPTY.source,
        uTex0: white,
        uTex1: white,
        uTex2: white,
        uTex3: white,
        uTex4: white,
        uTex5: white,
      },
    });

    this.displayShader = Shader.from({
      gl: { vertex: VERTEX_SRC, fragment: DISPLAY_FRAGMENT_SRC },
      resources: {
        // Empty until the bake RT exists — samples to 0 alpha, renders nothing.
        uBake: Texture.EMPTY.source,
      },
    });

    this.mesh = new Mesh({ geometry, shader: this.displayShader });
    this.mesh.label = 'terrainMesh';
    this.container.addChild(this.mesh);
  }

  // ─── Bake cache ──────────────────────────────────────────

  /** Allocate the bake RT + scratch quad on first use and bind to the display shader. */
  private ensureBake(): RenderTexture {
    if (!this.bakeRT) {
      this.bakeRT = RenderTexture.create({ width: BAKE_SIZE, height: BAKE_SIZE, resolution: 1 });
      const empty = new Container();
      this.engine.renderToTexture(empty, this.bakeRT, true);
      empty.destroy();
      if (this.displayShader) this.displayShader.resources.uBake = this.bakeRT.source;

      this.bakeGeometry = new MeshGeometry({
        positions: new Float32Array(8),
        uvs: new Float32Array(8),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      });
      const bakeMesh = new Mesh({ geometry: this.bakeGeometry, shader: this.shader! });
      bakeMesh.blendMode = 'none';
      this.bakeHolder = new Container();
      this.bakeHolder.addChild(bakeMesh);
    }
    return this.bakeRT;
  }

  /**
   * Run the heavy splat-blend pass for a splat-texel rect into an arbitrary
   * target RT, `scale` texels-per-splat-texel, offset so (originX, originY)
   * lands at target (0,0). bakeRegion is this with the base bake's fixed
   * scale/origin; bakeWindow is the same pass at a different RT, scale and
   * origin — no duplicated shader/geometry wiring between the two.
   */
  private paintBake(
    rt: RenderTexture,
    x: number,
    y: number,
    x2: number,
    y2: number,
    scaleX: number,
    scaleY: number,
    originX: number,
    originY: number,
    clear: boolean,
  ): void {
    const positions = this.bakeGeometry!.getBuffer('aPosition');
    const uvs = this.bakeGeometry!.getBuffer('aUV');
    const p = positions.data as Float32Array;
    const u = uvs.data as Float32Array;
    const tx = (x - originX) * scaleX;
    const ty = (y - originY) * scaleY;
    const tx2 = (x2 - originX) * scaleX;
    const ty2 = (y2 - originY) * scaleY;
    p.set([tx, ty, tx2, ty, tx2, ty2, tx, ty2]);
    const ux = x / SPLAT_SIZE;
    const uy = y / SPLAT_SIZE;
    const ux2 = x2 / SPLAT_SIZE;
    const uy2 = y2 / SPLAT_SIZE;
    u.set([ux, uy, ux2, uy, ux2, uy2, ux, uy2]);
    positions.update();
    uvs.update();

    this.engine.renderToTexture(this.bakeHolder!, rt, clear);
  }

  /**
   * Re-render the heavy splat blend into the bake cache, restricted to a splat
   * texel rect. Brush stamps pass their own small rect, so a stroke costs
   * brush-area pixels — not the screen, not the extent.
   */
  /**
   * Changes whenever the painted ground changes on screen: a stamp, a restore, a decoded map
   * load landing frames after the store change that asked for it. The lighting's content mask
   * re-reads the scene on it (`LightingRenderer.setContent`).
   */
  revision(): number {
    return this.drawRev;
  }

  private bakeRegion(minX: number, minY: number, maxX: number, maxY: number): void {
    this.drawRev++;
    const x = Math.max(0, Math.floor(minX));
    const y = Math.max(0, Math.floor(minY));
    const x2 = Math.min(SPLAT_SIZE, Math.ceil(maxX));
    const y2 = Math.min(SPLAT_SIZE, Math.ceil(maxY));
    if (x2 <= x || y2 <= y) return;
    const rt = this.ensureBake();
    this.paintBake(rt, x, y, x2, y2, BAKE_SCALE, BAKE_SCALE, 0, 0, false);
    // Fresh paint under a stale crisp window would look missing/blurry until
    // the next settle — hide it and let the settle timer re-bake it.
    this.invalidateWindowIfOverlaps(x, y, x2, y2);
  }

  /** Bake the painted bounds (world units) — or clear the cache when there are none. */
  private bakeBounds(bounds: { minX: number; minY: number; maxX: number; maxY: number } | null): void {
    this.drawRev++;
    if (!bounds) {
      if (!this.bakeRT) return;
      const empty = new Container();
      this.engine.renderToTexture(empty, this.bakeRT, true);
      empty.destroy();
      this.clearWindow();
      return;
    }
    const pad = TEXELS_PER_CELL;
    this.bakeRegion(
      (bounds.minX + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL - pad,
      (bounds.minY + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL - pad,
      (bounds.maxX + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL + pad,
      (bounds.maxY + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL + pad,
    );
  }

  // ─── Crisp viewport window ───────────────────────────────

  /**
   * The window is always covered by the base/floor meshes with identical
   * content at higher res, so it never composites over them — it swaps for
   * them. Exactly one of {base+floor meshes, window+floor-window meshes} is
   * visible at a time. Every site that changes window visibility routes
   * through here so the swap can never drift out of lockstep.
   */
  private setWindowVisible(visible: boolean): void {
    if (this.windowMesh) this.windowMesh.visible = visible;
    if (this.mesh) this.mesh.visible = !visible;
    // fail() already hid these and nothing should re-show them afterward —
    // update()'s own destroyed/container.visible guard covers the common
    // path, but bake/invalidate calls can still land via a paint stroke.
    if (this.container.visible) {
      for (const m of this.floorMeshes) if (!m.destroyed) m.visible = !visible;
      for (const m of this.floorWindowMeshes) if (!m.destroyed) m.visible = visible;
    }
  }

  /** Allocate the window RT + mesh on first use; resize the RT in place on later settles. */
  private ensureWindowRT(width: number, height: number): RenderTexture {
    if (!this.windowRT) {
      this.windowRT = RenderTexture.create({ width, height, resolution: 1, dynamic: true });
      this.windowGeometry = new MeshGeometry({
        positions: new Float32Array(8),
        // Constant — the window RT always exactly spans the world rect it was baked for.
        uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      });
      this.windowShader = Shader.from({
        gl: { vertex: VERTEX_SRC, fragment: DISPLAY_FRAGMENT_SRC },
        resources: { uBake: this.windowRT.source },
      });
      this.windowMesh = new Mesh({ geometry: this.windowGeometry, shader: this.windowShader });
      this.windowMesh.label = 'terrainWindowMesh';
      this.container.addChild(this.windowMesh);

      // Floor meshes created before the first window bake never got a paired
      // window mesh — windowShader/windowGeometry didn't exist yet. Backfill
      // them now, above their base mesh in the same clipped per-layer container.
      for (const mesh of this.floorMeshes) {
        if (mesh.destroyed || !mesh.parent) continue;
        const floorWindowMesh = new Mesh({ geometry: this.windowGeometry, shader: this.windowShader });
        floorWindowMesh.label = 'terrainFloorWindowMesh';
        mesh.parent.addChild(floorWindowMesh);
        this.floorWindowMeshes.push(floorWindowMesh);
      }

      this.setWindowVisible(false);
    } else if (this.windowRT.width !== width || this.windowRT.height !== height) {
      this.windowRT.resize(width, height);
    }
    return this.windowRT;
  }

  /** Re-bake the crisp window for the given (already extent-clamped) world rect. */
  private bakeWindow(minX: number, minY: number, maxX: number, maxY: number, plan: { width: number; height: number }): void {
    const rt = this.ensureWindowRT(plan.width, plan.height);

    const x = (minX + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL;
    const y = (minY + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL;
    const x2 = (maxX + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL;
    const y2 = (maxY + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL;
    this.paintBake(rt, x, y, x2, y2, plan.width / (x2 - x), plan.height / (y2 - y), x, y, true);
    this.windowSplatRect = { x, y, x2, y2 };

    const positions = this.windowGeometry!.getBuffer('aPosition');
    (positions.data as Float32Array).set([minX, minY, maxX, minY, maxX, maxY, minX, maxY]);
    positions.update();

    this.setWindowVisible(true);
  }

  /** A base-bake write landed inside the window's coverage — it's stale now. */
  private invalidateWindowIfOverlaps(x: number, y: number, x2: number, y2: number): void {
    const w = this.windowSplatRect;
    if (!w) return;
    if (x2 <= w.x || x >= w.x2 || y2 <= w.y || y >= w.y2) return;
    this.setWindowVisible(false);
    this.windowBakedKey = '';
    // Reuses the settle timer: a stroke that keeps landing inside the window
    // keeps pushing the re-bake out, same as it does for camera movement.
    this.lastDisturbanceTime = performance.now();
  }

  /** Drop the window entirely — map clear/reset, nothing left worth sharpening. */
  private clearWindow(): void {
    this.setWindowVisible(false);
    this.windowBakedKey = '';
    this.windowSplatRect = null;
  }

  /**
   * Per-frame: settle-triggered re-bake of the crisp viewport window. Mirrors
   * GridRenderer's camera-settle pattern — called from renderLoop every tick.
   * No-ops entirely (skips even the screenToWorld calls) once zoom is low
   * enough that the base bake already meets display density.
   */
  update(engine: RenderEngine): void {
    if (this.destroyed || !this.container.visible) return;
    // DPR-aware: worldToScreen deltas are CSS px, but the bake density that
    // matters is device texels — a 2x-DPR screen needs the window at 2x the
    // CSS-px zoom would suggest, or it stays soft on retina/high-DPI displays.
    // The rect and zoom the map is drawn for: the view, or at the table the window the kept
    // picture covers (`mapView`), which the crisp window then covers whole.
    const view = mapViewOf(engine);
    const zoomPx = view.zoom * engine.viewport().dpr;
    if (!this.bakeRT || zoomPx <= BAKE_TEXELS_PER_CELL) {
      this.clearWindow();
      return;
    }

    const tl = { x: view.minX, y: view.minY };
    const br = { x: view.maxX, y: view.maxY };
    const now = performance.now();

    if (
      tl.x !== this.lastViewMinX ||
      tl.y !== this.lastViewMinY ||
      br.x !== this.lastViewMaxX ||
      br.y !== this.lastViewMaxY ||
      zoomPx !== this.lastZoomPx
    ) {
      this.lastViewMinX = tl.x;
      this.lastViewMinY = tl.y;
      this.lastViewMaxX = br.x;
      this.lastViewMaxY = br.y;
      this.lastZoomPx = zoomPx;
      // A kept window moves only when its picture is drawn again: re-baked with it, at once.
      if (!view.held) this.lastDisturbanceTime = now;
      // Moving again — the base bake carries the picture until it rests.
      this.setWindowVisible(false);
    }

    if (now - this.lastDisturbanceTime < WINDOW_SETTLE_MS) return;

    const minX = Math.max(tl.x, -TERRAIN_EXTENT_HALF);
    const minY = Math.max(tl.y, -TERRAIN_EXTENT_HALF);
    const maxX = Math.min(br.x, TERRAIN_EXTENT_HALF);
    const maxY = Math.min(br.y, TERRAIN_EXTENT_HALF);
    const plan = planWindowBake(zoomPx, BAKE_TEXELS_PER_CELL, WINDOW_MAX_TEXELS_PER_CELL, WINDOW_MAX_RT_DIM, maxX - minX, maxY - minY);

    if (!plan) {
      this.clearWindow();
      return;
    }

    const key = `${minX},${minY},${maxX},${maxY},${plan.width},${plan.height}`;
    if (key !== this.windowBakedKey) {
      this.bakeWindow(minX, minY, maxX, maxY, plan);
      this.windowBakedKey = key;
    } else if (this.windowMesh && !this.windowMesh.visible) {
      // Same view was already baked and is still current — reached when the
      // camera moved away and settled back onto it (the move hid the window
      // without clearing the key) rather than via paint invalidation, which
      // always clears windowBakedKey and so re-bakes through the branch above.
      this.setWindowVisible(true);
    }
  }

  /**
   * A terrain quad for a layer's floor sublayer, plus its crisp-window
   * counterpart when the window shader already exists (or lazily backfilled
   * in {@link ensureWindowRT} on first window activation otherwise). The
   * caller adds the returned wrapper above the floor fill and clips it to
   * that layer's floor union; the window mesh sits above the floor mesh
   * inside it so FIX2's mesh swap applies unchanged per layer.
   *
   * Fresh Meshes per call: layer rebuilds destroy their children, and
   * Mesh.destroy() leaves the shared geometry and shader alone.
   */
  createFloorMesh(): Container | null {
    if (this.destroyed || !this.geometry || !this.displayShader) return null;
    this.floorMeshes = this.floorMeshes.filter((m) => !m.destroyed);
    this.floorWindowMeshes = this.floorWindowMeshes.filter((m) => !m.destroyed);

    const windowVisible = this.windowMesh?.visible ?? false;
    const mesh = new Mesh({ geometry: this.geometry, shader: this.displayShader });
    mesh.label = 'terrainFloorMesh';
    mesh.visible = this.container.visible && !windowVisible;
    mesh.alpha = this.terrainOpacity;
    this.floorMeshes.push(mesh);

    const wrapper = new Container();
    wrapper.label = 'terrainFloorMeshWrapper';
    wrapper.addChild(mesh);

    if (this.windowShader && this.windowGeometry) {
      const windowMesh = new Mesh({ geometry: this.windowGeometry, shader: this.windowShader });
      windowMesh.label = 'terrainFloorWindowMesh';
      windowMesh.visible = this.container.visible && windowVisible;
      windowMesh.alpha = this.terrainOpacity;
      this.floorWindowMeshes.push(windowMesh);
      wrapper.addChild(windowMesh);
    }

    return wrapper;
  }

  /**
   * Global show/hide + opacity (mapSettings.terrain.visible/opacity), driven by
   * a subscribeToStore subscription. `container.alpha` alone would miss the
   * floor-clipped quads {@link createFloorMesh} hands to each dungeon layer —
   * they live in that layer's own container tree, not under `this.container` —
   * so both the visibility flip and the opacity are mirrored onto them here too.
   * O(dungeon layer count), not a rebuild.
   */
  setAppearance(visible: boolean, opacity: number): void {
    // A GL-death guard already hid this subtree for good (see fail()) — a
    // later appearance change (map load, opacity slider) must not resurrect
    // a container sitting on a dead shader.
    if (this.failed) return;
    this.container.visible = visible;
    this.container.alpha = opacity;
    this.terrainOpacity = opacity;
    const windowVisible = this.windowMesh?.visible ?? false;
    for (const m of this.floorMeshes) {
      if (m.destroyed) continue;
      m.visible = visible && !windowVisible;
      m.alpha = opacity;
    }
    for (const m of this.floorWindowMeshes) {
      if (m.destroyed) continue;
      m.visible = visible && windowVisible;
      m.alpha = opacity;
    }
  }

  // ─── Palette ─────────────────────────────────────────────

  getPalette(): (string | null)[] {
    const stored = useStore.getState().mapSettings.terrain?.palette;
    const palette = stored ?? DEFAULT_TERRAIN_PALETTE;
    const out = palette.slice(0, TERRAIN_SLOTS);
    while (out.length < TERRAIN_SLOTS) out.push(null);
    return out;
  }

  /** Load palette textures and extract each into a standalone repeat-tileable RT. */
  async loadPalette(): Promise<void> {
    const palette = this.getPalette();
    const key = palette.join('|');
    if (key === this.loadedPaletteKey) return;
    // Staleness is tracked by token, not by the key — the key is only recorded
    // once every slot has landed, so a failed slot is retried on the next call.
    const token = ++this.paletteToken;
    let complete = true;
    const missing: string[] = [];

    for (let slot = 0; slot < TERRAIN_SLOTS; slot++) {
      const id = palette[slot];
      if (!id) {
        // Cleared slot: drop the old tile so it stops being painted. Rebind BEFORE
        // destroying — pixi nulls a BindGroup's whole resource map when a resource it
        // still holds is destroyed, and setResource unhooks the old one first.
        if (this.shader) this.shader.resources[`uTex${slot}`] = Texture.WHITE.source;
        this.tileRTs[slot]?.destroy(true);
        this.tileRTs[slot] = null;
        continue;
      }
      try {
        if (!id.includes(':') && !textureLoader.getSync(id)) {
          await textureLoader.load(id);
        }
      } catch {
        complete = false;
        continue;
      }
      if (this.destroyed || this.paletteToken !== token) return;

      // unitTexture: the tile to extract (whole texture, unless the manifest
      // marks a sub-rect for a variant sheet) plus its true px-per-cell size —
      // one source of truth so the RT content and uTile can never disagree.
      const unit = textureLoader.unitTexture(id);
      if (unit.texture.width <= 1) {
        // Pack art decodes on first use — resolving it above asked for it, and the
        // texture subscription in watchStore loads the palette again once it lands.
        complete = false;
        missing.push(id);
        continue;
      }

      const w = Math.min(unit.texture.width, MAX_TILE_EXTRACT);
      const h = Math.min(unit.texture.height, MAX_TILE_EXTRACT);
      const rt = RenderTexture.create({ width: w, height: h, resolution: 1 });
      const sprite = new Sprite(unit.texture);
      sprite.width = w;
      sprite.height = h;
      const holder = new Container();
      holder.addChild(sprite);
      this.engine.renderToTexture(holder, rt, true);
      holder.destroy({ children: true });

      // Same order as the cleared slot above: rebind first, then release the old tile.
      const previous = this.tileRTs[slot];
      this.tileRTs[slot] = rt;

      if (this.shader) {
        this.shader.resources[`uTex${slot}`] = rt.source;
        // Tile size in world units — same unit rect the RT above was extracted from.
        const tile = this.shader.resources.terrainUniforms.uniforms[`uTile${slot}`] as Float32Array;
        tile[0] = unit.cellsWide;
        tile[1] = unit.cellsHigh;
        // A shader setting: Pixi's change queues do not see it.
        this.engine.requestRender();
      }
      previous?.destroy(true);
    }

    if (complete) this.loadedPaletteKey = key;
    this.missingPaletteIds = missing;

    // New tile textures change what every painted texel looks like — refresh
    // the cache. No-ops for a map that never allocated one.
    if (this.bakeRT) {
      this.bakeBounds(useStore.getState().mapSettings.terrain?.bounds ?? null);
    }
  }

  // ─── Painting ────────────────────────────────────────────

  private ensureStampObjects(): void {
    if (!this.brushTexture) this.brushTexture = createRadialTexture(WEIGHT_BRUSH_STOPS);
    if (!this.solidBrushTexture) this.solidBrushTexture = createRadialTexture(SOLID_BRUSH_STOPS);
    if (!this.tintMaskTexture) this.tintMaskTexture = createRadialTexture(TINT_MASK_STOPS);
    if (!this.stampSprite) {
      this.stampSprite = new Sprite(this.brushTexture);
      this.stampSprite.anchor.set(0.5);
      this.stampContainer = new Container();
      this.stampContainer.addChild(this.stampSprite);
    }
  }

  private worldToTexel(wx: number, wy: number): { x: number; y: number } {
    return {
      x: (wx + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL,
      y: (wy + TERRAIN_EXTENT_HALF) * TEXELS_PER_CELL,
    };
  }

  /** Call before the first stamp of a stroke: snapshots both splat RTs for undo/cancel. */
  beginStroke(): void {
    this.copyToBackup();
    for (const mask of [this.strokeMask, this.tintScratch]) {
      if (!mask) continue;
      const empty = new Container();
      this.engine.renderToTexture(empty, mask, true);
      empty.destroy();
    }
    this.strokeDirty = null;
  }

  /**
   * Stamp the brush once, laying `amount` of paint (0 to 1) at its centre, less towards
   * its rim. The stamp adds to the stroke's coverage mask, which is the paint the stroke
   * has laid so far, and the splats under it are re-laid from the pre-stroke copy as a
   * lerp towards the slot (or, erasing, towards nothing) by that mask: see strokePasses.
   * A held brush stamps again every tick (TerrainTool), so the paint builds with time.
   * A `solid` stamp is the Solid brush's disc: full weight to near its rim.
   *
   * `tint`/`tintOpacity` drive the brush-tint layer: the tint mask builds like the
   * paint, and the tint map is re-laid as its pre-stroke copy plus mask × colour ×
   * opacity, so the colour a stroke was painted with stays with those texels; later
   * strokes with a different tint only recolour what they cover. A zero opacity leaves
   * the layer alone (paint without touching existing tint).
   */
  paintStamp(
    wx: number,
    wy: number,
    radius: number,
    amount: number,
    slot: number,
    erase: boolean,
    tint = 0xffffff,
    tintOpacity = 0,
    solid = false,
  ): void {
    if (Math.abs(wx) > TERRAIN_EXTENT_HALF + radius || Math.abs(wy) > TERRAIN_EXTENT_HALF + radius) return;
    this.ensureStampObjects();
    const sprite = this.stampSprite!;
    const holder = this.stampContainer!;
    const brush = solid ? this.solidBrushTexture! : this.brushTexture!;

    const t = this.worldToTexel(wx, wy);
    const texelRadius = radius * TEXELS_PER_CELL;
    // Before the size: a texture swap resets it.
    sprite.texture = brush;
    sprite.position.set(t.x, t.y);
    sprite.width = texelRadius * 2;
    sprite.height = texelRadius * 2;

    // The stamp adds its paint to the stroke's coverage mask (the eight-bit target clamps
    // it at full); the splats under it are then re-laid from their pre-stroke copy through
    // the mask, so the paint is exactly what the mask holds.
    sprite.tint = 0xffffff;
    sprite.alpha = Math.min(1, Math.max(0, amount));
    sprite.blendMode = 'add';
    this.engine.renderToTexture(holder, this.ensureMask(), false);
    const pad = texelRadius + 2;
    if (this.strokeBackup) this.compositeStroke(t.x - pad, t.y - pad, t.x + pad, t.y + pad, strokePasses(slot, erase));

    if (!erase && tintOpacity > 0) {
      // The tint mask builds with the paint; the live tint map is re-laid below as
      // backup + mask × colour × opacity, so no texel passes `tintOpacity`.
      sprite.texture = this.tintMaskTexture!;
      this.engine.renderToTexture(holder, this.ensureTintMask(), false);
      sprite.texture = brush;
      // Texture swap resets the sprite's size — restore the stamp footprint
      // for whoever stamps next.
      sprite.width = texelRadius * 2;
      sprite.height = texelRadius * 2;
    }

    // Track dirty texel bounds for the stroke snapshot
    const d = this.strokeDirty ?? { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
    d.minX = Math.min(d.minX, t.x - pad);
    d.minY = Math.min(d.minY, t.y - pad);
    d.maxX = Math.max(d.maxX, t.x + pad);
    d.maxY = Math.max(d.maxY, t.y + pad);
    this.strokeDirty = d;

    if (!erase && tintOpacity > 0 && this.strokeBackup) this.compositeTint(tint, tintOpacity);

    // Live feedback: refresh the bake cache under the stamp only.
    this.bakeRegion(t.x - pad, t.y - pad, t.x + pad, t.y + pad);
  }

  private ensureMask(): RenderTexture {
    this.strokeMask ??= RenderTexture.create({ width: SPLAT_SIZE, height: SPLAT_SIZE, resolution: 1 });
    return this.strokeMask;
  }

  private ensureTintMask(): RenderTexture {
    this.tintScratch ??= RenderTexture.create({ width: SPLAT_SIZE, height: SPLAT_SIZE, resolution: 1 });
    return this.tintScratch;
  }

  /**
   * Fill enclosed floor: lay the slot at full over one floor (its outer ring less its
   * holes, world units) as a stroke of its own. Call between beginStroke and endStroke;
   * the caller makes the stroke one undo step. The brush tint goes with it, as a stroke's.
   */
  fillRegion(outer: [number, number][], holes: [number, number][][], slot: number, tint = 0xffffff, tintOpacity = 0): void {
    const toTexel = (ring: [number, number][]) => ring.flatMap(([x, y]) => {
      const t = this.worldToTexel(x, y);
      return [t.x, t.y];
    });
    const g = new Graphics();
    g.poly(toTexel(outer)).fill({ color: 0xffffff });
    for (const hole of holes) g.poly(toTexel(hole)).cut();
    this.engine.renderToTexture(g, this.ensureMask(), false);
    if (tintOpacity > 0) this.engine.renderToTexture(g, this.ensureTintMask(), false);
    g.destroy();

    const xs = outer.map(([x, y]) => this.worldToTexel(x, y));
    const d = {
      minX: Math.min(...xs.map((p) => p.x)) - 2,
      minY: Math.min(...xs.map((p) => p.y)) - 2,
      maxX: Math.max(...xs.map((p) => p.x)) + 2,
      maxY: Math.max(...xs.map((p) => p.y)) + 2,
    };
    if (this.strokeBackup) this.compositeStroke(d.minX, d.minY, d.maxX, d.maxY, strokePasses(slot, false));
    const was = this.strokeDirty;
    this.strokeDirty = was
      ? { minX: Math.min(was.minX, d.minX), minY: Math.min(was.minY, d.minY), maxX: Math.max(was.maxX, d.maxX), maxY: Math.max(was.maxY, d.maxY) }
      : d;
    if (tintOpacity > 0 && this.strokeBackup) this.compositeTint(tint, tintOpacity);
    this.bakeRegion(d.minX, d.minY, d.maxX, d.maxY);
  }

  /**
   * Re-lay the splat maps under one stamp (texel rect x0..x1, y0..y1) from their pre-stroke
   * copy through the stroke's coverage mask: the passes of strokePasses, the same arithmetic
   * compositeTexel runs on the CPU. Idempotent, so overlapping stamps never compound.
   */
  private compositeStroke(x0: number, y0: number, x1: number, y1: number, passes: readonly StrokePass[]): void {
    if (!this.strokeMask || !this.strokeBackup) return;
    const x = Math.max(0, Math.floor(x0));
    const y = Math.max(0, Math.floor(y0));
    const w = Math.min(SPLAT_SIZE, Math.ceil(x1)) - x;
    const h = Math.min(SPLAT_SIZE, Math.ceil(y1)) - y;
    if (w <= 0 || h <= 0) return;
    const maskTex = new Texture({ source: this.strokeMask.source, frame: new Rectangle(x, y, w, h) });
    const splats = this.splats();
    for (const map of SPLAT_MAP_INDICES) {
      const mine = passes.filter((p) => p.map === map);
      if (mine.length === 0) continue;
      const backupTex = new Texture({
        source: this.strokeBackup.source,
        frame: new Rectangle(x, y + map * SPLAT_SIZE, w, h),
      });
      const holder = new Container();
      const before = new Sprite(backupTex);
      before.position.set(x, y);
      before.blendMode = 'none';
      holder.addChild(before);
      for (const p of mine) {
        const m = new Sprite(maskTex);
        m.position.set(x, y);
        m.tint = p.tint;
        m.alpha = p.alpha;
        m.blendMode = p.blend;
        holder.addChild(m);
      }
      this.engine.renderToTexture(holder, splats[map], false);
      holder.destroy({ children: true });
      backupTex.destroy();
    }
    maskTex.destroy();
  }

  /**
   * Re-lay the live tint map over the stroke's dirty rect as
   * pre-stroke backup + coverage mask × colour × opacity. Idempotent per
   * stamp, so no texel a single stroke touches can exceed `tintOpacity`.
   */
  private compositeTint(tint: number, tintOpacity: number): void {
    const dirty = this.strokeDirty;
    if (!dirty || !this.tintScratch) return;
    const x = Math.max(0, Math.floor(dirty.minX));
    const y = Math.max(0, Math.floor(dirty.minY));
    const w = Math.min(SPLAT_SIZE, Math.ceil(dirty.maxX)) - x;
    const h = Math.min(SPLAT_SIZE, Math.ceil(dirty.maxY)) - y;
    if (w <= 0 || h <= 0) return;

    const backupTex = new Texture({
      source: this.strokeBackup!.source,
      frame: new Rectangle(x, y + TINT_MAP_INDEX * SPLAT_SIZE, w, h),
    });
    const before = new Sprite(backupTex);
    before.position.set(x, y);
    before.blendMode = 'none';

    const maskTex = new Texture({ source: this.tintScratch.source, frame: new Rectangle(x, y, w, h) });
    const strokeTint = new Sprite(maskTex);
    strokeTint.position.set(x, y);
    strokeTint.tint = tint;
    strokeTint.alpha = tintOpacity;

    const holder = new Container();
    holder.addChild(before, strokeTint);
    this.engine.renderToTexture(holder, this.splats()[TINT_MAP_INDEX], false);
    holder.destroy({ children: true });
    backupTex.destroy();
    maskTex.destroy();
  }

  /**
   * Snapshot the stroke's dirty region from backup (before) and live (after)
   * RTs. All four GPU reads are *issued* synchronously here (so the backup RT
   * can be safely reused by the next stroke); only the copy-back is awaited.
   */
  async endStroke(): Promise<StrokeRegionSnapshot[]> {
    const d = this.strokeDirty;
    this.strokeDirty = null;
    if (!d) return [];

    const x = Math.max(0, Math.floor(d.minX));
    const y = Math.max(0, Math.floor(d.minY));
    const x2 = Math.min(SPLAT_SIZE, Math.ceil(d.maxX));
    const y2 = Math.min(SPLAT_SIZE, Math.ceil(d.maxY));
    const width = x2 - x;
    const height = y2 - y;
    if (width <= 0 || height <= 0) return [];

    const rect = { x, y, width, height };
    const frame = new Rectangle(x, y, width, height);

    // Issue every read before awaiting any of them.
    const reads: Promise<Uint8Array>[] = [];
    for (const rtIndex of SPLAT_MAP_INDICES) {
      // "before" pixels come from the backup copied at beginStroke —
      // the backup is stacked: each map at y = rtIndex * SPLAT_SIZE.
      const backupFrame = new Rectangle(x, y + rtIndex * SPLAT_SIZE, width, height);
      reads.push(this.extractRegion(this.strokeBackup!, backupFrame));
      reads.push(this.extractRegion(this.splats()[rtIndex], frame));
    }
    const results = await Promise.all(reads);
    if (this.destroyed) return [];

    const snapshots: StrokeRegionSnapshot[] = [];
    for (const rtIndex of SPLAT_MAP_INDICES) {
      const before = results[rtIndex * 2];
      const after = results[rtIndex * 2 + 1];
      // The tint layer keeps real data in alpha (coverage), which the rgb-only
      // compare can miss on its own — but its rgb is premultiplied by that same
      // coverage, so any visible change moves rgb too.
      if (!splatRegionsEqual(before, after)) {
        snapshots.push({ rtIndex, rect, before, after });
        this.worker().patch(rtIndex, rect, after);
      }
    }

    // Scheduled only after the patches are posted — the worker's message queue
    // then guarantees the flush sees them.
    if (snapshots.length > 0) this.schedulePersist();
    return snapshots;
  }

  /**
   * Backup handling: beginStroke() is called before any stamp, so we copy every
   * splat RT into a single stacked backup (map n at y = n * SPLAT_SIZE).
   */
  copyToBackup(): void {
    if (!this.strokeBackup) {
      this.strokeBackup = RenderTexture.create({
        width: SPLAT_SIZE,
        height: SPLAT_SIZE * SPLAT_MAP_INDICES.length,
        resolution: 1,
      });
    }
    const splats = this.splats();
    const holder = new Container();
    for (const rtIndex of SPLAT_MAP_INDICES) {
      const s = new Sprite(splats[rtIndex]);
      s.position.set(0, rtIndex * SPLAT_SIZE);
      s.blendMode = 'none';
      holder.addChild(s);
    }
    this.engine.renderToTexture(holder, this.strokeBackup, true);
    holder.destroy({ children: true });
  }

  /**
   * Read back an RT region without stalling the GPU pipeline. extract.pixels'
   * `frame` option is unreliable for RenderTextures, so blit the region into
   * a small temp RT first; the blit and the readback *issue* are synchronous,
   * the wait for the bytes is not.
   */
  private async extractRegion(rt: RenderTexture, frame: Rectangle): Promise<Uint8Array> {
    const temp = RenderTexture.create({ width: frame.width, height: frame.height, resolution: 1 });
    const regionTex = new Texture({ source: rt.source, frame });
    const sprite = new Sprite(regionTex);
    sprite.blendMode = 'none';
    const holder = new Container();
    holder.addChild(sprite);
    this.engine.renderToTexture(holder, temp, true);
    holder.destroy({ children: true });
    regionTex.destroy();
    try {
      return await readPixelsAsync(this.engine.renderer(), temp, frame.width, frame.height);
    } finally {
      temp.destroy(true);
    }
  }

  /**
   * Whether ground is painted at a point, over the world box `b`: the two weight maps read
   * back for the box once, then a texel lookup per point (painted = any slot's weight, the
   * shader's own cutoff). Null when the box is off the paintable region.
   */
  async paintedSampler(b: { minX: number; minY: number; maxX: number; maxY: number }): Promise<((x: number, y: number) => boolean) | null> {
    const lo = this.worldToTexel(b.minX, b.minY);
    const hi = this.worldToTexel(b.maxX, b.maxY);
    const x0 = Math.max(0, Math.floor(lo.x));
    const y0 = Math.max(0, Math.floor(lo.y));
    const x1 = Math.min(SPLAT_SIZE, Math.ceil(hi.x));
    const y1 = Math.min(SPLAT_SIZE, Math.ceil(hi.y));
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= 0 || h <= 0) return null;
    const frame = new Rectangle(x0, y0, w, h);
    const splats = this.splats();
    const [a, c] = await Promise.all([this.extractRegion(splats[0], frame), this.extractRegion(splats[1], frame)]);
    return (x, y) => {
      const t = this.worldToTexel(x, y);
      const tx = Math.floor(t.x) - x0;
      const ty = Math.floor(t.y) - y0;
      if (tx < 0 || ty < 0 || tx >= w || ty >= h) return false;
      const i = (ty * w + tx) * 4;
      return a[i] + a[i + 1] + a[i + 2] >= 1 || c[i] + c[i + 1] + c[i + 2] >= 1;
    };
  }

  /** Write raw RGBA pixels back into a splatmap region (undo/redo restore). */
  restoreRegion(rtIndex: SplatMapIndex, rect: { x: number; y: number; width: number; height: number }, pixels: Uint8Array): void {
    const source = new BufferImageSource({
      resource: pixels,
      width: rect.width,
      height: rect.height,
      alphaMode: 'premultiplied-alpha',
    });
    const texture = new Texture({ source });
    const sprite = new Sprite(texture);
    sprite.position.set(rect.x, rect.y);
    sprite.blendMode = 'none';
    const holder = new Container();
    holder.addChild(sprite);
    this.engine.renderToTexture(holder, this.splats()[rtIndex], false);
    holder.destroy({ children: true });
    texture.destroy(true);
    this.bakeRegion(rect.x, rect.y, rect.x + rect.width, rect.y + rect.height);
    // Undo/redo already has the pixels — mirror them into the worker copy.
    this.worker().patch(rtIndex, rect, pixels);
    this.schedulePersist();
  }

  /** Cancel an in-flight stroke: restore every splat RT from the backup. */
  cancelStroke(): void {
    if (!this.strokeBackup) return;
    const d = this.strokeDirty;
    for (const rtIndex of SPLAT_MAP_INDICES) {
      const frame = new Rectangle(0, rtIndex * SPLAT_SIZE, SPLAT_SIZE, SPLAT_SIZE);
      const tex = new Texture({ source: this.strokeBackup.source, frame });
      const sprite = new Sprite(tex);
      sprite.blendMode = 'none';
      const holder = new Container();
      holder.addChild(sprite);
      this.engine.renderToTexture(holder, this.splats()[rtIndex], true);
      holder.destroy({ children: true });
      tex.destroy();
    }
    // Un-paint the cancelled stamps from the bake cache too.
    if (d) this.bakeRegion(d.minX, d.minY, d.maxX, d.maxY);
    this.strokeDirty = null;
  }

  // ─── Persistence ─────────────────────────────────────────

  /**
   * Debounced: flush the worker's splat copy — bounds scan and PNG encode
   * both happen in the worker; the main thread only posts a message and
   * stores the resulting Blobs.
   */
  schedulePersist(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushChain = this.flushChain.then(() => this.flushPersist());
    }, 1200);
  }

  /**
   * Save paths call this to get an up-to-date store before serializing:
   * cancels the pending debounce and awaits any in-flight flush.
   */
  flushPersistNow(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
      this.flushChain = this.flushChain.then(() => this.flushPersist());
    }
    return this.flushChain;
  }

  private async flushPersist(): Promise<void> {
    if (this.destroyed || !this.splatWorker) return;
    try {
      const { bounds, pngs } = await this.splatWorker.flush();
      if (this.destroyed) return;
      const store = useStore.getState();
      store.setTerrainData({ bounds });
      if (pngs.length > 0) {
        const next = [...store.terrainSplats.pngs] as SplatPngs;
        for (const { rtIndex, png } of pngs) {
          next[rtIndex] = new Blob([png], { type: 'image/png' });
        }
        this.ownSplatsWrite = true;
        try {
          store.setTerrainSplats(next);
        } finally {
          this.ownSplatsWrite = false;
        }
      }
    } catch (err) {
      console.error('[terrain] splatmap persist failed:', err);
    }
  }

  /** Blit loaded splat PNGs into the splat RTs and seed the worker (map load / switch). */
  private async restoreFromStore(pngs: SplatPngs): Promise<void> {
    // An incoming bitmap supersedes anything we were about to write back, and
    // any earlier restore still waiting on decode.
    const token = ++this.restoreToken;
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }

    // Seed the worker's canonical copy (it decodes the PNG itself, off-thread).
    // Skipped entirely for a blank map that never spawned the worker.
    if (this.splatWorker || pngs.some(Boolean)) {
      const w = this.worker();
      for (const rtIndex of SPLAT_MAP_INDICES) {
        const blob = pngs[rtIndex];
        void (blob ? blob.arrayBuffer().then((buf) => w.seed(rtIndex, buf)) : w.seed(rtIndex, null));
      }
    }

    for (const rtIndex of SPLAT_MAP_INDICES) {
      const blob = pngs[rtIndex];
      if (!blob) {
        if (!this.splatRTs) continue; // nothing allocated = already blank
        const empty = new Container();
        this.engine.renderToTexture(empty, this.splatRTs[rtIndex], true);
        empty.destroy();
        continue;
      }
      try {
        // createImageBitmap decodes off the main thread.
        const bitmap = await createImageBitmap(blob);
        if (this.destroyed || this.restoreToken !== token) {
          bitmap.close();
          return;
        }
        const tex = Texture.from(bitmap);
        const sprite = new Sprite(tex);
        sprite.width = SPLAT_SIZE;
        sprite.height = SPLAT_SIZE;
        sprite.blendMode = 'none';
        const holder = new Container();
        holder.addChild(sprite);
        this.engine.renderToTexture(holder, this.splats()[rtIndex], true);
        holder.destroy({ children: true });
        tex.destroy(true);
      } catch (err) {
        this.fail('splatmap restore', err);
      }
    }

    // Loaded splats → bake cache. Bounds landed in the same store pass as the
    // blobs, so this covers exactly the painted area (or clears a blank map).
    if (pngs.some(Boolean)) {
      const bounds = useStore.getState().mapSettings.terrain?.bounds;
      // Pre-bounds save: no recorded bounds but real paint — bake everything once.
      if (bounds) this.bakeBounds(bounds);
      else this.bakeRegion(0, 0, SPLAT_SIZE, SPLAT_SIZE);
    } else {
      this.bakeBounds(null);
    }
  }

  /**
   * Terrain is the one layer with a hand-written shader, so it is the one that can leave a
   * dead resource bound and take every later frame down with it. Failing costs the ground
   * layer and one log line instead of the whole canvas — pixi skips a hidden subtree.
   */
  private fail(what: string, err: unknown): void {
    this.failed = true;
    this.container.visible = false;
    // The floor quads sit in layer containers, outside this subtree.
    for (const mesh of this.floorMeshes) if (!mesh.destroyed) mesh.visible = false;
    for (const mesh of this.floorWindowMeshes) if (!mesh.destroyed) mesh.visible = false;
    console.error(`[terrain] ${what} failed — terrain layer hidden:`, err);
  }

  // ─── Store subscriptions ─────────────────────────────────

  private watchStore(): void {
    // Splat bitmap changes from outside (map load/switch/new map)
    const unsubSplats = useStore.subscribe(
      (s) => s.terrainSplats.rev,
      () => {
        if (this.ownSplatsWrite) return; // our own persist write
        const pngs = useStore.getState().terrainSplats.pngs;
        // Fire-and-forget: an unhandled rejection here reaches no boundary (the hosts'
        // try/catch around loadFromFile is long gone by the time it settles).
        this.restoreFromStore(pngs).catch((err) => this.fail('splatmap restore', err));
      },
      { fireImmediately: true },
    );
    this.unsubscribers.push(unsubSplats);

    // Palette changes → reload tile textures
    const unsubPalette = useStore.subscribe(
      (s) => s.mapSettings.terrain?.palette?.join('|') ?? DEFAULT_TERRAIN_PALETTE.join('|'),
      () => void this.loadPalette().catch((err) => this.fail('palette load', err)),
      { fireImmediately: true },
    );
    this.unsubscribers.push(unsubPalette);

    // A palette slot whose pack art had not decoded when the palette loaded bakes as plain
    // white (a reopened map paints before its files land): load the palette again, and so
    // re-bake, once one of those textures has arrived.
    const unsubTextures = getAssetPackManager().subscribeTextures(() => {
      if (!this.missingPaletteIds.some((id) => textureLoader.resolveTexture(id).width > 1)) return;
      void this.loadPalette().catch((err) => this.fail('palette load', err));
    });
    this.unsubscribers.push(unsubTextures);

    // Smooth blending is the terrain's own switch: a new look for every painted texel.
    const unsubSmooth = useStore.subscribe(
      (s) => s.mapSettings.terrain?.smoothBlend === true,
      (smooth) => this.setSmoothBlend(smooth),
    );
    this.unsubscribers.push(unsubSmooth);
  }

  /** Switch the blend and re-bake what is painted; nothing to do on a map with no paint. */
  private setSmoothBlend(smooth: boolean): void {
    if (!this.shader) return;
    this.shader.resources.terrainUniforms.uniforms.uSmooth = smooth ? 1 : 0;
    this.engine.requestRender();
    if (this.bakeRT) this.bakeBounds(useStore.getState().mapSettings.terrain?.bounds ?? null);
  }

  destroy(): void {
    this.destroyed = true;
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.splatWorker?.destroy();
    this.splatWorker = null;
    for (const unsub of this.unsubscribers) unsub();
    this.unsubscribers = [];
    // Floor quads live in layer containers, which can outlive this renderer —
    // drop them before their shader goes, or the next frame renders a dead one.
    for (const mesh of this.floorMeshes) {
      if (mesh.destroyed) continue;
      mesh.parent?.removeChild(mesh);
      mesh.destroy();
    }
    this.floorMeshes = [];
    for (const mesh of this.floorWindowMeshes) {
      if (mesh.destroyed) continue;
      mesh.parent?.removeChild(mesh);
      mesh.destroy();
    }
    this.floorWindowMeshes = [];
    // Mesh.destroy() only nulls its geometry/shader refs — the GPU buffers and
    // the compiled shader survive unless they're destroyed explicitly.
    this.container.destroy({ children: true });
    this.bakeHolder?.destroy({ children: true });
    this.bakeHolder = null;
    // Mesh.destroy() leaves its geometry alone — free the scratch quad explicitly.
    this.bakeGeometry?.destroy();
    this.bakeGeometry = null;
    this.geometry?.destroy();
    this.shader?.destroy();
    this.displayShader?.destroy();
    this.displayShader = null;
    this.geometry = null;
    this.mesh = null;
    this.shader = null;
    if (this.splatRTs) for (const rt of this.splatRTs) rt.destroy(true);
    this.splatRTs = null;
    this.bakeRT?.destroy(true);
    this.bakeRT = null;
    // Same story as the base mesh: container.destroy() above already nulled
    // windowMesh's own refs, but the geometry/shader/RT it pointed at survive
    // unless destroyed here too.
    this.windowGeometry?.destroy();
    this.windowGeometry = null;
    this.windowShader?.destroy();
    this.windowShader = null;
    this.windowMesh = null;
    this.windowRT?.destroy(true);
    this.windowRT = null;
    this.strokeBackup?.destroy(true);
    this.strokeBackup = null;
    this.tintScratch?.destroy(true);
    this.tintScratch = null;
    this.strokeMask?.destroy(true);
    this.strokeMask = null;
    for (const rt of this.tileRTs) rt?.destroy(true);
    this.tileRTs.fill(null);
    this.brushTexture?.destroy(true);
    this.brushTexture = null;
    this.solidBrushTexture?.destroy(true);
    this.solidBrushTexture = null;
    this.tintMaskTexture?.destroy(true);
    this.tintMaskTexture = null;
  }
}

// ─── Module singleton (mirrors getLayerEntries pattern) ────
let _terrainRenderer: TerrainRenderer | null = null;

export function setTerrainRenderer(r: TerrainRenderer | null): void {
  _terrainRenderer = r;
}

export function getTerrainRenderer(): TerrainRenderer | null {
  return _terrainRenderer;
}
