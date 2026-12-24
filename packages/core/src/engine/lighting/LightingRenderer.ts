import { BlurFilter, ColorMatrixFilter, Container, FillGradient, Graphics, Matrix, RenderTexture, Sprite } from 'pixi.js'
import type { RenderEngine } from '../RenderEngine'
import type { WorldBounds } from '../../shared/mapBounds'
import type { LightChild } from '../../store/types'
import type { GlowProp, LightManager, Regions } from './LightManager'
import type { VisibilityVertex } from './ClockwiseSweep'
import { resolveTexture } from '../../assets/textureLoader'
import { LIGHT_ICON_RADIUS_PX } from '../hitTest'
import { lucideTexture } from '../lucideIcons'
import { prefersReducedMotion } from '../motion'
import { LIGHT_FADE_MS, advancePresence, easePresence } from './presence'
import { NEUTRAL, NOON } from '../../shared/world'
import { litFrame, skyKey, type SkyFrame } from '../../shared/sky'
import { regionGrade, type RegionLight } from '../../shared/regionGrade'
import { animationTime, isFrozen } from '../../shared/freeze'
import type { LightAnimation } from '../../shared/types'
import { blurPasses } from '../../shared/plateauShade'
import { mergeWeight } from '../../shared/lightMerge'
import { LightMergePass } from './lightMergePass'
import { coneAt, isMoving, motionTime } from '../../shared/lightMotion'
import type { LightMotion } from '../../shared/types'

const NO_IDS: ReadonlySet<string> = new Set()

/** A motion as one comparable string. */
const motionKey = (m: LightMotion): string =>
  m.kind === 'spin'
    ? `spin/${m.rpm}/${m.clockwise ? 1 : 0}/${m.since ?? 0}`
    : `sweep/${m.from}/${m.to}/${m.degPerSec}/${m.since ?? 0}`

/**
 * What one light contributes to the picture, as one comparable string: everything the light
 * buffer draws from it. Positions, reach, colour, strength, the falloff, the wedge, the flags
 * and when its polygon was last invalidated (`LightManager.staleStamp` — a door swung, a wall
 * moved), plus its presence weight while it fades in or out.
 */
export function lightSetSignature(
  lights: readonly LightChild[],
  staleness: (lightId: string) => number,
  weightOf: (lightId: string) => number = () => 1,
): string {
  const parts: (string | number)[] = []
  for (const l of lights) {
    parts.push(
      l.id,
      // Coarsened: the fade moves this a few dozen times, then it is 1 and the memo holds.
      Math.round(weightOf(l.id) * 64),
      l.position.x,
      l.position.y,
      l.radius,
      l.featherRadius ?? 0,
      l.color,
      l.intensity,
      l.falloff,
      l.cone ? `${l.cone.angle}/${l.cone.direction}` : '',
      l.animation ? `${l.animation.kind}/${l.animation.speed}` : '',
      l.motion ? motionKey(l.motion) : '',
      l.darkness ? 'd' : '',
      l.throughWalls ? 't' : '',
      staleness(l.id),
    )
  }
  return parts.join('|')
}

/**
 * Everything the composite is a function of, as one string. The draws below are memoised
 * on it: an idle frame (nothing moved, nothing animating) compares one string and draws
 * nothing.
 *
 * - camera and viewport: the final pass and the hot buffer are screen space;
 * - `gradeKey`: the shown level's regions, the sky (coarsened, `skyKey`) and the DM-lit switch;
 * - the light set (`lightSetSignature`) and the glowing props;
 * - `time`, only while something animates (a flicker, a pulse, an animated glow): then every
 *   tick is a new frame, and only the light buffer is redrawn.
 */
export function lightingSignature(
  camX: number,
  camY: number,
  zoom: number,
  width: number,
  height: number,
  gradeKey: string,
  lights: readonly LightChild[],
  staleness: (lightId: string) => number,
  weightOf: (lightId: string) => number = () => 1,
  glowKey = '',
  time?: number,
  contentKey = '',
): string {
  return [
    camX,
    camY,
    zoom,
    width,
    height,
    gradeKey,
    glowKey,
    time ?? '',
    contentKey,
    lightSetSignature(lights, staleness, weightOf),
  ].join('|')
}

/**
 * What the lighting falls on: map content only. The composite multiplies where the scene drew
 * something — drawn ground (a background texture, painted terrain), every layer, the overhead
 * props — and is white, a no-op, wherever nothing but the solid sheet fill is under it. The
 * map's empty ground keeps its own colour at every hour, in the editor, the export and at the
 * table.
 */
export interface LightingContent {
  /** The camera-transformed world container. The content pass renders it whole, everything but the content muted. */
  root: Container
  /** The children of `root` that hold map content. Everything else under it (the grid, tool previews, highlights) is not. */
  content: readonly Container[]
  /** Display objects inside the content that are not content themselves: the solid sheet fill. */
  exclude: readonly Container[]
  /** Changes whenever what the content draws may have changed (an edit, a layer flush, a level switch). */
  revision: () => string
}

/**
 * Leaves only the map content under `root` drawing, for the content pass, and returns the undo.
 * Everything else under the root, and every excluded object, drops to alpha 0: an alpha change
 * re-colours a few small containers, where a visibility change would rebuild the whole world's
 * draw list twice per recomposite. A mask the content wears is left as it is.
 */
export function isolateContent(spec: Pick<LightingContent, 'root' | 'content' | 'exclude'>): () => void {
  const keep = new Set<unknown>(spec.content)
  for (const c of spec.content) if (c.mask) keep.add(c.mask)
  const muted: [Container, number][] = []
  const mute = (c: Container): void => {
    if (c.alpha === 0) return
    muted.push([c, c.alpha])
    c.alpha = 0
  }
  for (const child of spec.root.children) if (!keep.has(child)) mute(child)
  for (const c of spec.exclude) mute(c)
  return () => {
    for (const [c, alpha] of muted) c.alpha = alpha
  }
}

/** '#rrggbb' → [r, g, b]. Anything unparseable reads as black, as the old parse did. */
export function rgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1]
  const v = m ? parseInt(m, 16) : 0
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]
}

/**
 * How much of the grade a light's own colour carries — W1's mechanism, and a tuning knob.
 *
 * The grade fills the buffer and the lights *add* on top of it, so a bright enough pool washes
 * the fill out from under itself and lit ground escapes the world's mood entirely. Tinting each
 * light's contribution by `lerp(white, grade, w)` puts the grade back into the pool without
 * desaturating every torch toward the grade's hue. At 0.35 a torch keeps its own hue dominant.
 */
export const W_LIGHT_GRADE = 0.35

/** A light's colour once the grade has had its share of it. */
export function gradedLight(light: string, grade: string): [number, number, number] {
  const l = rgb(light)
  const g = rgb(grade)
  const ch = (i: number): number =>
    Math.round(l[i] * (1 - W_LIGHT_GRADE + (W_LIGHT_GRADE * g[i]) / 255))
  return [ch(0), ch(1), ch(2)]
}

/**
 * How much room the grade leaves a light to burn into, 0..1 — the reason a torch stops
 * mattering at noon. The buffer is the grade plus every light, then it multiplies the scene;
 * add is unsigned, so a pool over a near-white grade would clamp to white, which multiplies as
 * *no pool at all*. Scaling each light by the headroom above the grade's brightest channel
 * keeps one light inside the range at every hour.
 *
 * ponytail: bounds one light, not a stack — two pools dead on top of each other can still
 * saturate where they overlap (the light buffer is 8-bit).
 */
export function headroom(grade: string): number {
  const [r, g, b] = rgb(grade)
  return 1 - Math.max(r, g, b) / 255
}

/** Where the rim starts rounding off, as a share of the falloff zone. */
export const RIM_START = 0.75

/**
 * How much of a light is left at `t` of the way from the bright edge to the dim edge, 0..1.
 * The authored curve, with the last quarter eased out so a pool runs out instead of ending on
 * a ring.
 */
export function falloffAt(falloff: LightChild['falloff'], t: number): number {
  const u = Math.min(1, Math.max(0, t))
  const authored = falloff === 'linear' ? 1 - u : 1 - u * u
  const r = Math.min(1, Math.max(0, (u - RIM_START) / (1 - RIM_START)))
  return authored * (1 - r * r * (3 - 2 * r))
}

/** Stops per gradient. Twelve, because the curves above are smooth enough to show banding at six. */
const FALLOFF_STOPS = 12

/**
 * The penumbra, in world units: how far a wall's shadow edge is softened. A quarter cell reads
 * as light wrapping a corner rather than as a blur. Weather widens it (`SkyFrame.penumbraScale`).
 */
export const PENUMBRA_CELLS = 0.25
/** Cap on the blur in buffer pixels (times the weather's softness). */
const PENUMBRA_MAX_PX = 12
/** The grade mask's own soft edge, buffer pixels: a mood threshold is a fade, not a line. */
const GRADE_BLUR_PX = 3
/**
 * The same soft edge over the map, in cells: GRADE_BLUR_PX at 20 px a cell, the zoom the camera
 * opens at. The grade is drawn once for the map, so its edge is a width on the ground now.
 */
const GRADE_BLUR_CELLS = GRADE_BLUR_PX / (20 * 0.5)
/**
 * Daylight spilling into a dark room (`daylightSpill`): each nested band's alpha, nearest the
 * open edge first. Drawn deepest first, they stack to about 100 / 70 / 40 / 15 % of the
 * brighter side's grade over the room's own, and the blur below melts the steps into one fade.
 */
export const SPILL_ALPHAS = [1, 0.5, 0.29, 0.15] as const
/** The spill's blur, in cells: half a cell, so the four steps read as one soft falloff. */
export const SPILL_BLUR_CELLS = 0.5

/**
 * Lightmaps are smooth gradients, so they survive upscaling: every buffer renders at half
 * linear resolution and the composite sprite's linear filter stretches it back.
 */
const LIGHT_FBO_SCALE = 0.5

/**
 * The static buffers lie over the map, not the screen, at this many texels a cell: as sharp as
 * the half-resolution screen buffers at 96 px a cell. A map too big for that gets fewer, so its
 * long side stays at STATIC_MAX_TEXELS.
 */
const STATIC_TEXELS_PER_CELL = 48
const STATIC_MAX_TEXELS = 2048
/** Cells of margin round the map's frame that the static buffers cover too. */
const STATIC_PAD_CELLS = 2

/**
 * How long a light stays hot after its last change, ms. A light being dragged or carried is
 * drawn on the screen-space hot buffer, and baked into the static one once it has rested this long.
 */
export const HOT_MS = 400

/**
 * Where a buffer lies over the world: world (0, 0) lands at (`ox`, `oy`) in the buffer's own
 * units, a cell spans `tpu` of them, and the buffer is `width`×`height` units. The final pass
 * and the hot buffer are the camera's space at half scale; the static buffers lie over the map.
 */
interface Space {
  ox: number
  oy: number
  tpu: number
  width: number
  height: number
}

const spaceKey = (s: Space): string => `${s.ox}|${s.oy}|${s.tpu}|${s.width}|${s.height}`

/** The static buffers' space: the map's frame and its margin, whole cells, at the static density. */
function mapSpace(frame: WorldBounds): Space {
  const x0 = Math.floor(frame.minX) - STATIC_PAD_CELLS
  const y0 = Math.floor(frame.minY) - STATIC_PAD_CELLS
  const cw = Math.ceil(frame.maxX) + STATIC_PAD_CELLS - x0
  const ch = Math.ceil(frame.maxY) + STATIC_PAD_CELLS - y0
  const tpu = Math.min(STATIC_TEXELS_PER_CELL, STATIC_MAX_TEXELS / Math.max(cw, ch))
  return {
    ox: -x0 * tpu,
    oy: -y0 * tpu,
    tpu,
    width: Math.max(1, Math.round(cw * tpu)),
    height: Math.max(1, Math.round(ch * tpu)),
  }
}

/** The bulb glyph's on-screen box — the hit radius (`LIGHT_ICON_RADIUS_PX`) is its half-width. */
const ICON_SIZE_PX = LIGHT_ICON_RADIUS_PX * 2

/**
 * How much of the multiply the composite is allowed — the last 5% left un-multiplied keeps a
 * pitch-black grade off pure black. Shared by the live sprite and the export's.
 */
const COMPOSITE_ALPHA = 0.95

/** How dark a darkness source takes what is under it: near-black, not a hole. */
export const DARKNESS_ALPHA = 0.85

/** Radians of animation phase per second at speed 1. */
const ANIMATION_RATE = 2

/** A deterministic wobble in [-1, 1] for one light: three detuned sines, phase-seeded by its id. */
export function flickerNoise(id: string, t: number): number {
  let h = 2166136261
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619)
  const s = ((h >>> 0) % 1000) / 159.15
  return 0.5 * Math.sin(t * 7.3 + s) + 0.3 * Math.sin(t * 13.1 + s * 1.7) + 0.2 * Math.sin(t * 23.9 + s * 2.3)
}

/**
 * What an animation does to a light at time `t` (seconds): flicker shakes the intensity by
 * ±20 % and the reach by ±6 %, seeded per id; pulse breathes the intensity between 70 % and
 * 100 %. Steady when there is no animation. Deterministic under a freeze (t = 0).
 */
export function animationFactor(
  animation: LightAnimation | undefined,
  id: string,
  t: number,
): { intensity: number; radius: number } {
  if (!animation) return { intensity: 1, radius: 1 }
  const phase = t * ANIMATION_RATE * animation.speed
  if (animation.kind === 'pulse') return { intensity: 0.85 + 0.15 * Math.sin(phase), radius: 1 }
  const n = flickerNoise(id, phase)
  return { intensity: 1 + 0.2 * n, radius: 1 + 0.06 * n }
}

/** Whether a night-only light burns at this darkness. */
export function nightOnlyActive(light: Pick<LightChild, 'nightOnly'>, darkness: number): boolean {
  const w = light.nightOnly
  return !w || (darkness >= w.min && darkness <= w.max)
}

/** The sky before anyone installs one: noon, clear, nothing dark — the grade is the tint as authored. */
const NOON_FRAME: SkyFrame = {
  minutes: NOON,
  sun: { azimuth: 0, altitude: 0, intensity: 0, kind: null },
  skyColor: NEUTRAL,
  darkness: 0,
  penumbraScale: 1,
  nightSky: 'full-moon',
  weather: 'clear',
}

/** One light's pooled drawing: a Graphics in the light's own frame, rebuilt only when its shape changes. */
interface PoolEntry {
  g: Graphics
  gradient: FillGradient | null
  /** What the geometry was built from; a different key rebuilds it. */
  key: string
  /** A moving cone's mask: the wedge, built once per width and reach and turned every frame. */
  wedge: Graphics | null
  wedgeKey: string
}

/** What one composite run draws with. */
interface FrameInputs {
  sky: SkyFrame
  allLit: boolean
  /** Animation clock, seconds. */
  t: number
  /** Motion clock, seconds (`motionTime`): the wall clock every screen shares, 0 in the export. */
  mt: number
  regions: Regions
}

/** Counters for tests and the perf readout. */
export interface LightingStats {
  recomposites: number
  gradePasses: number
  lightPasses: number
  darkPasses: number
  finalPasses: number
  /** Content-mask passes (`setContent`): the world rendered for its coverage, then inverted onto white. */
  contentPasses: number
  /** Hot-buffer passes: the lights that move, animate or fade, drawn screen space (light and darkness each count). */
  hotPasses: number
  /** Duration of the last composite, ms. */
  compositeMs: number
  /** Whether the lights merge in half-float buffers, or add up in 8-bit ones. Settled at construction. */
  floatLights: boolean
}

/**
 * LightingRenderer — the lighting composite, four draws and no light cap:
 *
 *  1. **Grade mask** (`gradeRT`): the shown level's grade, with each room face filled with its
 *     own region grade (mood × hour × darkness, `regionGrade`), softened at the edges.
 *  2. **Light buffer** (`lightRT`): every active light's swept polygon with its radial gradient,
 *     added together, plus each glowing prop's own sprite as white; one blur over the sum (blur
 *     is linear, so one blur of the sum is the sum of the blurs).
 *  3. **Darkness mask** (`darkRT`): every darkness source's polygon and gradient, blurred.
 *  4. **Content mask** (`contentRT` → `paperRT`), once a host says what the content is
 *     (`setContent`): the world with everything but the map content muted, then its coverage
 *     laid black on white, so the paper buffer reads 1 - coverage.
 *  5. **Final** (`lightFBO`): grade + light, with the darkness mask laid over both in black at
 *     `DARKNESS_ALPHA` (what erasing both inputs does, without touching the buffer's alpha),
 *     and the paper buffer screened over the lot: `1 - coverage × (1 - light)`, the light
 *     where content was drawn and white where only the sheet is. The composite sprite
 *     multiplies it over the scene.
 *
 * Draws 1–4 lie over the map, not the screen (`mapSpace`: the map's frame at a fixed density,
 * resolution 1), and are redrawn only when their own inputs change; the camera is not one of
 * them. A pan or a zoom runs the final pass alone, which poses those buffers under the camera,
 * lays the level's grade round the frame, and white there once a content mask is set. The
 * lights that move, animate or fade (`hotSet`) are left out of the static light and darkness
 * buffers and drawn every time they change into a screen-space hot buffer at half resolution,
 * never denser than the static buffers, so a light looks the same either side of the switch.
 * The export (`renderInto`) is one space throughout, the export's own, as before.
 *
 * Every light's Graphics is pooled by id and drawn in world space under its buffer's pose: a
 * pass rebuilds no geometry and allocates nothing.
 *
 * Where the device can draw into half-float textures (`merge`), overlapping lights merge instead
 * of adding up (`shared/lightMerge`): the pooled lights are drawn as weights into a buffer
 * beside each light buffer, resolved and blurred into it, and the final pass lays the static and
 * the hot light over the grade through one mesh in place of their two sprites. Everything else,
 * and everything on a device that cannot, is as above.
 */
export class LightingRenderer {
  private engine: RenderEngine
  /** The final picture, screen space at half resolution: what the composite sprite multiplies. */
  private lightFBO: RenderTexture
  // ── The static buffers over the map, made on the first frame and remade when their size changes ──
  private staticSpace: Space | null = null
  private gradeRT: RenderTexture | null = null
  private lightRT: RenderTexture | null = null
  /** The static lights' weights, on the half-float path only. */
  private lightAccRT: RenderTexture | null = null
  /** Made on the first static darkness source. */
  private darkRT: RenderTexture | null = null
  // ── The hot buffers, screen space at half resolution, made on first use ──
  private hotRT: RenderTexture | null = null
  /** The hot lights' weights, on the half-float path only. */
  private hotAccRT: RenderTexture | null = null
  private hotDarkRT: RenderTexture | null = null
  private compositingSprite: Sprite
  private width: number
  private height: number
  /** The screen density the buffers were made at; they take it at creation and keep it. */
  private dpr: number
  /** The map's frame the static buffers cover (`setFrame`); the view's rect without one. */
  private frame: WorldBounds | null = null
  private iconMap = new Map<string, Sprite>()
  private iconsVisible = true
  /** Lights whose icon stays while the rest are hidden (`setIconsVisible`). */
  private iconExcept: ReadonlySet<string> = NO_IDS
  private lastSignature = ''
  private lastGradeKey = ''
  private lastLightKey = ''
  private lastDarkKey = ''
  private lastHotKey = ''
  /** Per light on show: what it last looked like, and when that last changed (`hotSet`). */
  private seen = new Map<string, { key: string; at: number }>()
  /** Presence weight per light id — see `advancePresence`. Empty until the first frame. */
  private presence = new Map<string, number>()
  private lastTickMs = 0
  private lastIconSignature = ''

  // ── The pooled scene the four draws render ──
  private gradeRoot = new Container()
  private gradeBg = new Graphics()
  private gradeFaces = new Graphics()
  private gradeFacesKey = ''
  /** The daylight spills: one part per dark room, its blurred bands held to the room's face. */
  private gradeSpill = new Container()
  private spillBlur = new BlurFilter({ strength: 0, quality: 4 })
  private spillFilters = [this.spillBlur]
  private lightRoot = new Container()
  private lightLayer = new Container()
  private glowLayer = new Container()
  /** The half-float path's passes; null where the lights add up in 8-bit buffers. */
  private merge: LightMergePass | null = null
  /** The glows' own root on the half-float path: they go on after the lights are merged and blurred. */
  private glowRoot: Container | null = null
  private darkRoot = new Container()
  private darkLayer = new Container()
  private finalRoot = new Container()
  /** The level's grade under the whole view: what shows round the map's frame. */
  private finalBg = new Graphics()
  private finalBgKey = ''
  private gradeSprite: Sprite
  private lightSprite: Sprite
  private hotSprite: Sprite
  private darkSprite: Sprite
  private hotDarkSprite: Sprite
  // ── The content mask (see `setContent`) ──
  private content: LightingContent | null = null
  /** The world's content over the map, at the static buffers' size; null until content is set. */
  private contentRT: RenderTexture | null = null
  /** 1 - coverage, at the static buffers' size; null until content is set. */
  private paperRT: RenderTexture | null = null
  private lastContentKey = ''
  private paperRoot = new Container()
  private paperBg = new Graphics()
  private contentSprite: Sprite
  private paperSprite: Sprite
  /** White round the map's frame, screened like the paper: no content is drawn out there. */
  private paperOutside = new Graphics()
  private outsideKey = ''
  /** The content pass's pose of the world over the map, held so the pass allocates nothing. */
  private contentTransform = new Matrix()
  private lightPool = new Map<string, PoolEntry>()
  private darkPool = new Map<string, PoolEntry>()
  private glowPool = new Map<string, Sprite>()
  private penumbra = new BlurFilter({ strength: 0, quality: 2 })
  private darkBlur = new BlurFilter({ strength: 0, quality: 2 })
  private gradeBlur = new BlurFilter({ strength: GRADE_BLUR_PX, quality: 2 })
  /** Turns a glowing prop's sprite white, keeping its alpha: the prop reads in its own colours. */
  private glowWhite = new ColorMatrixFilter()
  // Held once, so a recomposite assigns a filter list without allocating one.
  private penumbraFilters = [this.penumbra]
  private darkFilters = [this.darkBlur]

  /** The sky the composite is drawn under; null until a surface installs one. */
  private sky: SkyFrame | null = null
  /** The DM's "show me everything lit": every region lit, nothing dark, no darkness masks. */
  private allLit = false
  /** The shown level's grade at the last frame — what the fog's void colour and the background read. */
  private lastLevelGrade = '#ffffff'

  readonly stats: LightingStats = {
    recomposites: 0,
    gradePasses: 0,
    lightPasses: 0,
    darkPasses: 0,
    finalPasses: 0,
    contentPasses: 0,
    hotPasses: 0,
    compositeMs: 0,
    floatLights: false,
  }

  /**
   * The LightManager the last frame drew from. `renderInto` needs one and its callers (the
   * export, through the engine singleton) do not have one.
   */
  private lastLightManager: LightManager | null = null

  /**
   * Drop the composite memo so the next updateAndRender recomposes unconditionally (map load:
   * the first frames can be drawn from the store's pre-load default state).
   */
  invalidate(): void {
    this.lastSignature = ''
    this.lastGradeKey = ''
    this.lastLightKey = ''
    this.lastDarkKey = ''
    this.lastHotKey = ''
    this.lastContentKey = ''
  }

  constructor(engine: RenderEngine, width: number, height: number) {
    this.engine = engine
    this.width = width
    this.height = height
    this.dpr = engine.viewport().dpr
    const floatLights = engine.supportsFloatTargets?.() ?? false
    this.stats.floatLights = floatLights
    if (floatLights) this.merge = new LightMergePass(engine)

    const fw = Math.max(1, Math.ceil(width * LIGHT_FBO_SCALE))
    const fh = Math.max(1, Math.ceil(height * LIGHT_FBO_SCALE))
    this.lightFBO = engine.createRenderTexture(fw, fh)

    this.gradeRoot.label = 'gradeRoot'
    this.gradeBg.label = 'gradeBg'
    this.gradeFaces.label = 'gradeFaces'
    this.gradeFaces.filters = [this.gradeBlur]
    this.gradeSpill.label = 'gradeSpill'
    this.gradeRoot.addChild(this.gradeBg)
    this.gradeRoot.addChild(this.gradeFaces)
    this.gradeRoot.addChild(this.gradeSpill)

    this.lightRoot.label = 'lightRoot'
    this.lightLayer.label = 'lightLayer'
    this.glowLayer.label = 'glowLayer'
    this.lightRoot.addChild(this.lightLayer)
    if (this.merge) {
      this.glowRoot = new Container()
      this.glowRoot.label = 'glowRoot'
      this.glowRoot.addChild(this.glowLayer)
    } else {
      this.lightRoot.addChild(this.glowLayer)
    }
    // RGB to 1, alpha kept.
    this.glowWhite.matrix = [0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0]
    this.glowWhite.blendMode = 'add'
    this.glowLayer.filters = [this.glowWhite]
    this.penumbra.blendMode = 'add'

    // Rendered through a root of its own, like the light buffer: a render target's root is
    // drawn without its own transform, so the camera pose has to sit on a child.
    this.darkRoot.label = 'darkRoot'
    this.darkLayer.label = 'darkLayer'
    this.darkRoot.addChild(this.darkLayer)
    this.darkBlur.blendMode = 'add'

    this.finalRoot.label = 'finalRoot'
    this.finalBg.label = 'finalBg'
    this.gradeSprite = new Sprite()
    this.gradeSprite.label = 'gradeSprite'
    this.lightSprite = new Sprite()
    this.lightSprite.label = 'lightSprite'
    this.lightSprite.blendMode = 'add'
    this.hotSprite = new Sprite()
    this.hotSprite.label = 'hotSprite'
    this.hotSprite.blendMode = 'add'
    this.hotSprite.visible = false
    this.darkSprite = new Sprite()
    this.darkSprite.label = 'darkSprite'
    this.darkSprite.tint = 0x000000
    this.darkSprite.alpha = DARKNESS_ALPHA
    this.darkSprite.visible = false
    this.hotDarkSprite = new Sprite()
    this.hotDarkSprite.label = 'hotDarkSprite'
    this.hotDarkSprite.tint = 0x000000
    this.hotDarkSprite.alpha = DARKNESS_ALPHA
    this.hotDarkSprite.visible = false
    // Coverage black on white: a black tint keeps the content's alpha and nothing else.
    this.paperRoot.label = 'paperRoot'
    this.paperBg.label = 'paperBg'
    this.contentSprite = new Sprite()
    this.contentSprite.label = 'contentSprite'
    this.contentSprite.tint = 0x000000
    this.paperRoot.addChild(this.paperBg)
    this.paperRoot.addChild(this.contentSprite)
    // Screen: 1 - (1 - paper) × (1 - light) = light where content is, white where it is not.
    this.paperSprite = new Sprite()
    this.paperSprite.label = 'paperSprite'
    this.paperSprite.blendMode = 'screen'
    this.paperSprite.visible = false
    this.paperOutside.label = 'paperOutside'
    this.paperOutside.blendMode = 'screen'
    this.paperOutside.visible = false

    this.finalRoot.addChild(this.finalBg)
    this.finalRoot.addChild(this.gradeSprite)
    if (this.merge) {
      this.finalRoot.addChild(this.merge.joinMesh)
    } else {
      this.finalRoot.addChild(this.lightSprite)
      this.finalRoot.addChild(this.hotSprite)
    }
    this.finalRoot.addChild(this.darkSprite)
    this.finalRoot.addChild(this.hotDarkSprite)
    this.finalRoot.addChild(this.paperSprite)
    this.finalRoot.addChild(this.paperOutside)

    this.compositingSprite = new Sprite(this.lightFBO)
    this.compositingSprite.label = 'lightingComposite'
    this.compositingSprite.width = width
    this.compositingSprite.height = height
    this.compositingSprite.blendMode = 'multiply'
    this.compositingSprite.alpha = COMPOSITE_ALPHA

    engine.overlay().addChild(this.compositingSprite)
    // Read-only perf handle for the e2e lanes and the status bar (composite ms, pass counts).
    ;(globalThis as { __ggLighting?: LightingStats }).__ggLighting = this.stats
  }

  /** Screen-space mask holding the composite to a rect; made on first use (see `setClip`). */
  private clipMask: Graphics | null = null
  private clipKey = ''

  /**
   * Hold the composite to a screen-space rect, or lift the hold with `null`. A host that
   * lays the map on its own desk (`editorDesk`) clips the grade to the map's frame,
   * so the desk keeps its colour at any hour. Nothing passes a rect by default.
   */
  setClip(rect: { x: number; y: number; width: number; height: number } | null): void {
    if (!rect) {
      if (this.clipMask) {
        this.compositingSprite.mask = null
        this.engine.overlay().removeChild(this.clipMask)
        this.clipMask.destroy()
        this.clipMask = null
        this.clipKey = ''
      }
      return
    }
    if (!this.clipMask) {
      this.clipMask = new Graphics()
      this.clipMask.label = 'lightingClip'
      this.engine.overlay().addChild(this.clipMask)
      this.compositingSprite.mask = this.clipMask
    }
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`
    if (key === this.clipKey) return
    this.clipKey = key
    this.clipMask.clear()
    this.clipMask.rect(rect.x, rect.y, Math.max(0, rect.width), Math.max(0, rect.height))
    this.clipMask.fill(0xffffff)
  }

  /** Whether the live view shows the composite; see `setLiveComposite`. */
  private liveComposite = true

  /**
   * Show or skip the composite over the live view. A host that edits on an unlit sheet
   * (`editorDesk`) turns it off; `renderInto` (the export) still lights the file. On by default.
   */
  setLiveComposite(on: boolean): void {
    if (on === this.liveComposite) return
    this.liveComposite = on
    this.compositingSprite.visible = on
    this.invalidate()
  }

  /**
   * Say what the map content is, so the composite lights that and leaves the bare sheet alone
   * (`LightingContent`). Null lifts it: the composite then multiplies the whole view, as it
   * did before there was a content mask. The render loop sets it once.
   */
  setContent(content: LightingContent | null): void {
    this.content = content
    if (!content) this.dropContentBuffers()
    this.paperSprite.visible = content !== null
    this.invalidate()
  }

  /**
   * The map's frame (`computeMapFrame`), which the static buffers cover with a margin. The
   * render loop sets it every frame; a host that sets none gets the view's rect, which redraws
   * the static buffers on every pan, as every buffer was before.
   */
  setFrame(frame: WorldBounds | null): void {
    this.frame = frame
  }

  /**
   * The static buffers for `space`: kept while their size holds (a new origin or density only
   * redraws them, through the keys), remade when it does not. Resolution 1, so a change of the
   * screen's sharpness leaves them alone. The darkness buffer waits for a darkness source.
   */
  private ensureStatic(space: Space): void {
    const was = this.staticSpace
    if (!was || was.width !== space.width || was.height !== space.height || !this.gradeRT) {
      this.dropStatic()
      this.gradeRT = this.engine.createRenderTexture(space.width, space.height, 1)
      if (this.merge) {
        this.lightAccRT = this.floatBuffer(space.width, space.height)
        this.lightRT = this.floatBuffer(space.width, space.height)
      } else {
        this.lightRT = this.engine.createRenderTexture(space.width, space.height, 1)
      }
    }
    this.staticSpace = space
    if (this.content && !this.contentRT) {
      this.contentRT = this.engine.createRenderTexture(space.width, space.height, 1)
      this.paperRT = this.engine.createRenderTexture(space.width, space.height, 1)
    }
  }

  /**
   * A light buffer of the half-float path. Resolution 1 on screen too: the blur filter the hot
   * lights go through otherwise works at that, whatever its target's density.
   */
  private floatBuffer(width: number, height: number): RenderTexture {
    return this.engine.createRenderTexture(width, height, 1, 'rgba16float')
  }

  private dropStatic(): void {
    this.merge?.release()
    this.gradeRT?.destroy(true)
    this.lightRT?.destroy(true)
    this.lightAccRT?.destroy(true)
    this.darkRT?.destroy(true)
    this.gradeRT = null
    this.lightRT = null
    this.lightAccRT = null
    this.darkRT = null
    this.dropContentBuffers()
    this.staticSpace = null
    this.lastGradeKey = ''
    this.lastLightKey = ''
    this.lastDarkKey = ''
    this.lastContentKey = ''
  }

  private dropContentBuffers(): void {
    this.contentRT?.destroy(true)
    this.paperRT?.destroy(true)
    this.contentRT = null
    this.paperRT = null
  }

  /**
   * Editing affordance toggle — the session runner hides light icons; the editor keeps them
   * unless its View > Light icons is off. `except` names lights whose icon stays while the rest
   * are hidden (the editor's selected light).
   */
  setIconsVisible(visible: boolean, except: readonly string[] = []): void {
    this.iconsVisible = visible
    this.iconExcept = visible ? NO_IDS : new Set(except)
    // Turning them back on has to redraw whatever the guard below last saw.
    this.lastIconSignature = ''
    if (!visible) {
      for (const [id, icon] of this.iconMap) {
        if (this.iconExcept.has(id)) continue
        this.engine.overlay().removeChild(icon)
        icon.destroy()
        this.iconMap.delete(id)
      }
    }
  }

  /**
   * Updates the per-light bulb glyphs in the overlay. Runs every frame, guarded on a signature
   * (the icons are screen space, so the camera counts as much as the lights do).
   */
  private updateIcons(lightManager: LightManager, camX: number, camY: number, zoom: number): void {
    if (!this.iconsVisible && this.iconExcept.size === 0) return
    // With icons hidden, only the excepted lights keep theirs.
    const allLights = this.iconsVisible ? lightManager.getLights() : lightManager.getLights().filter((l) => this.iconExcept.has(l.id))

    const parts: (string | number)[] = [camX, camY, zoom]
    for (const l of allLights) {
      parts.push(l.id, l.position.x, l.position.y, l.color, l.visible !== false ? 1 : 0, l.darkness ? 1 : 0)
    }
    const signature = parts.join('|')
    if (signature === this.lastIconSignature) return
    this.lastIconSignature = signature

    const lightIds = new Set(allLights.map((l) => l.id))

    for (const [id, icon] of this.iconMap) {
      if (!lightIds.has(id)) {
        this.engine.overlay().removeChild(icon)
        icon.destroy()
        this.iconMap.delete(id)
      }
    }

    for (const light of allLights) {
      let icon = this.iconMap.get(light.id)
      if (!icon) {
        icon = new Sprite()
        icon.label = `light-icon-${light.id}`
        icon.anchor.set(0.5)
        this.engine.overlay().addChild(icon)
        this.iconMap.set(light.id, icon)
      }

      const on = light.visible !== false
      // The glyph is white with its halo baked in, so the on/off swap is a texture swap and
      // the light's own colour is a tint. A darkness source has no colour to show: ink.
      const texture = lucideTexture(on ? 'lightbulb' : 'lightbulb-off', ICON_SIZE_PX)
      if (icon.texture !== texture) icon.texture = texture
      const sp = this.engine.worldToScreen(light.position.x, light.position.y)
      icon.position.set(sp.x, sp.y)
      icon.width = ICON_SIZE_PX
      icon.height = ICON_SIZE_PX
      icon.tint = light.darkness ? 0x333333 : parseInt(light.color.replace('#', ''), 16)
      icon.alpha = on ? 0.9 : 0.4
    }
  }

  /**
   * The sky the composite is drawn under (replaces the old single grade colour). The renderer
   * composes the per-region grade mask from it itself. `allLit` is the DM's "show me
   * everything lit" view: every region lit and darkness 0 for the picture, no darkness masks;
   * night-only lights still follow the real sky.
   */
  setSky(frame: SkyFrame | null, opts: { allLit?: boolean } = {}): void {
    this.sky = frame
    this.allLit = opts.allLit === true
  }

  /** The shown level's grade as the last frame drew it — the fog's void and the background read this. */
  currentGrade(): string {
    return this.lastLevelGrade
  }

  /** Called each frame from renderLoop. */
  updateAndRender(
    lightManager: LightManager,
    camX: number,
    camY: number,
    zoom: number,
    ambientColor: string,
  ): void {
    // Before the guards below — an idle frame still says which manager is lighting the map.
    this.lastLightManager = lightManager
    this.updateIcons(lightManager, camX, camY, zoom)

    // Viewport first — it sizes the composite, and a resize has to reach the signature
    // below before the guard can decide the picture is unchanged. A density change alone
    // (the table lowering its sharpness) remakes the buffers the same way.
    const vp = this.engine.viewport()
    if (vp.width !== this.width || vp.height !== this.height || vp.dpr !== this.dpr) {
      this.resize(vp.width, vp.height, vp.dpr)
    }

    const inputs = this.inputsFor(lightManager, ambientColor, this.sky ?? NOON_FRAME, this.allLit)
    this.lastLevelGrade = this.levelGradeOf(inputs)

    // Every visible light, night-only ones filtered by the real sky's darkness. No cap: the
    // buffers cost the same however many lights there are, and the fog mask sweeps them all.
    const candidates = lightManager.getVisibleLights()
    const darkness = (this.sky ?? NOON_FRAME).darkness
    const active = candidates.filter((l) => nightOnlyActive(l, darkness))
    const now = performance.now()
    const dt = this.lastTickMs ? now - this.lastTickMs : 0
    this.lastTickMs = now
    // The first frame has nothing to fade from; reduced motion and a freeze ask for cuts.
    const fadeMs = this.presence.size === 0 || prefersReducedMotion() || isFrozen() ? 0 : LIGHT_FADE_MS
    this.presence = advancePresence(this.presence, new Set(active.map((l) => l.id)), dt, fadeMs)
    const weightOf = (id: string): number => this.presence.get(id) ?? 0
    const visibleLights = candidates.filter((l) => weightOf(l.id) > 0)

    // The grade composites always — a map's mood is not conditional on it owning a torch.
    this.compositingSprite.visible = this.liveComposite
    if (!this.liveComposite) return

    const glows = lightManager.getGlows()
    // A moving cone redraws every tick. A flicker or pulse on its own is a light standing still,
    // so it redraws on its own slower clock (AMBIENT_STEP_MS): every redraw here puts a whole
    // frame on the screen, and on a weak GPU sixty of those a second is the table's frame rate.
    const frozen = isFrozen()
    const moving = !frozen && visibleLights.some(isMoving)
    const ambient =
      !frozen && (visibleLights.some((l) => l.animation !== undefined) || glows.some((g) => g.animation !== undefined))
    const clock = moving ? now : ambient ? Math.floor(now / AMBIENT_STEP_MS) * AMBIENT_STEP_MS : undefined
    const stale = (id: string): number => lightManager.staleStamp(id)
    const hot = this.hotSet(visibleLights, stale, weightOf, now, frozen)
    const space = mapSpace(
      this.frame ?? { minX: camX, minY: camY, maxX: camX + this.width / zoom, maxY: camY + this.height / zoom },
    )
    // The static buffers' space and which lights are hot are inputs too: a light cooling down
    // changes nothing else, and has to be baked in.
    const signature = `${lightingSignature(
      camX,
      camY,
      zoom,
      this.width,
      this.height,
      this.gradeKeyOf(inputs),
      visibleLights,
      stale,
      weightOf,
      lightManager.getGlowKey(),
      clock,
      this.content?.revision() ?? '',
    )}|${spaceKey(space)}|${[...hot].join(',')}`
    if (signature === this.lastSignature) return
    this.lastSignature = signature

    const started = performance.now()
    const S = LIGHT_FBO_SCALE
    const cam: Space = {
      ox: -camX * zoom * S,
      oy: -camY * zoom * S,
      tpu: zoom * S,
      width: Math.max(1, Math.ceil(this.width * S)),
      height: Math.max(1, Math.ceil(this.height * S)),
    }
    this.compositeLive(lightManager, visibleLights, glows, inputs, weightOf, hot, frozen, clock, space, cam)
    this.stats.compositeMs = performance.now() - started
    this.stats.recomposites++
  }

  /**
   * The lights drawn on the hot buffer this frame: moving (`isMoving`), animated, fading in or
   * out, or changed in the last HOT_MS (dragged, carried, its polygon re-swept). A freeze stills
   * motion and animation, so those are static under it. A light seen for the first time is not
   * a change: it fades in, which makes it hot for as long as that takes.
   */
  private hotSet(
    lights: readonly LightChild[],
    stale: (id: string) => number,
    weightOf: (id: string) => number,
    now: number,
    frozen: boolean,
  ): Set<string> {
    const hot = new Set<string>()
    for (const l of lights) {
      const key = lightSetSignature([l], stale)
      let seen = this.seen.get(l.id)
      if (!seen) {
        seen = { key, at: -Infinity }
        this.seen.set(l.id, seen)
      } else if (seen.key !== key) {
        seen.key = key
        seen.at = now
      }
      const w = weightOf(l.id)
      if ((!frozen && (isMoving(l) || l.animation !== undefined)) || (w > 0 && w < 1) || now - seen.at < HOT_MS) hot.add(l.id)
    }
    if (this.seen.size > lights.length) {
      const live = new Set(lights.map((l) => l.id))
      for (const id of this.seen.keys()) if (!live.has(id)) this.seen.delete(id)
    }
    return hot
  }

  /**
   * One live recomposite. Each static buffer is redrawn when its own key moves; the hot buffers
   * whenever a hot light or an animated glow changes or the camera moves; the final pass always.
   */
  private compositeLive(
    lightManager: LightManager,
    visibleLights: readonly LightChild[],
    glows: readonly GlowProp[],
    inputs: FrameInputs,
    weightOf: (lightId: string) => number,
    hot: ReadonlySet<string>,
    frozen: boolean,
    clock: number | undefined,
    space: Space,
    cam: Space,
  ): void {
    this.ensureStatic(space)
    const stale = (id: string): number => lightManager.staleStamp(id)
    const softness = inputs.sky.penumbraScale
    const sk = spaceKey(space)
    const gradeKey = this.gradeKeyOf(inputs)

    const lit = visibleLights.filter((l) => !l.darkness)
    const dark = inputs.allLit ? [] : visibleLights.filter((l) => l.darkness)
    const liveIds = new Set(lightManager.getLights().map((l) => l.id))
    this.prune(this.lightPool, this.lightLayer, liveIds)
    this.prune(this.darkPool, this.darkLayer, liveIds)
    const staticLit = lit.filter((l) => !hot.has(l.id))
    const hotLit = lit.filter((l) => hot.has(l.id))
    const staticDark = dark.filter((l) => !hot.has(l.id))
    const hotDark = dark.filter((l) => hot.has(l.id))
    const hotGlow = (g: GlowProp): boolean => !frozen && g.animation !== undefined
    const staticGlows = new Set(glows.filter((g) => !hotGlow(g)).map((g) => g.prop.id))
    const hotGlows = new Set(glows.filter(hotGlow).map((g) => g.prop.id))

    // ── Static: grade, lights, darkness and content, over the map ──
    const gradeAt = `${gradeKey}|${sk}`
    if (gradeAt !== this.lastGradeKey) {
      this.lastGradeKey = gradeAt
      const blur = GRADE_BLUR_CELLS * space.tpu
      this.drawGrade(inputs, space, this.gradeRT!, blur, blurPasses(blur))
    }
    // A glow whose picture has not landed yet is not drawn; counted, so it is once it has.
    const ready = glows.filter((g) => (resolveTexture(g.prop.assetId)?.width ?? 0) > 1).length
    const lightKey = `${gradeAt}|${softness}|${lightSetSignature(staticLit, stale)}|${lightManager.getGlowKey()}|${[...staticGlows].join(',')}|${ready}`
    const hasHot = hotLit.length > 0 || hotDark.length > 0 || hotGlows.size > 0
    const hotSpace = this.hotSpaceOf(cam, space)
    const hotKey = hasHot
      ? `${spaceKey(hotSpace)}|${gradeKey}|${softness}|${lightSetSignature(hotLit, stale, weightOf)}|${lightSetSignature(hotDark, stale, weightOf)}|${[...hotGlows].join(',')}|${lightManager.getGlowKey()}|${ready}|${clock ?? ''}`
      : ''
    const drawStaticLight = lightKey !== this.lastLightKey
    const drawHot = hasHot && hotKey !== this.lastHotKey
    this.lastHotKey = hotKey

    let posed: ReadonlySet<string> = NO_IDS
    if (drawStaticLight || drawHot) {
      posed = this.poseLights(lightManager, lit, inputs, weightOf)
      this.syncGlows(glows, inputs.t)
    }
    if (drawStaticLight) {
      this.lastLightKey = lightKey
      this.drawLights(space, this.lightRT!, this.lightAccRT, posed, (id) => !hot.has(id), staticGlows, softness)
      this.stats.lightPasses++
    }

    const darkKey = staticDark.length > 0 ? `${sk}|${softness}|${lightSetSignature(staticDark, stale)}` : ''
    const drawStaticDark = darkKey !== '' && darkKey !== this.lastDarkKey
    this.lastDarkKey = darkKey
    let posedDark: ReadonlySet<string> = NO_IDS
    if (drawStaticDark || (drawHot && hotDark.length > 0)) posedDark = this.poseDark(lightManager, dark, inputs, weightOf)
    if (drawStaticDark) {
      this.darkRT ??= this.engine.createRenderTexture(space.width, space.height, 1)
      this.drawDark(space, this.darkRT, posedDark, (id) => !hot.has(id), softness)
      this.stats.darkPasses++
    }

    const content = this.content
    if (content && this.contentRT && this.paperRT) {
      const contentKey = `${sk}|${content.revision()}`
      if (contentKey !== this.lastContentKey) {
        this.lastContentKey = contentKey
        this.drawContent(content, space, this.contentRT, this.paperRT, false)
      }
    }

    // ── Hot: the lights that move, animate or fade, on screen ──
    if (drawHot) {
      const S = LIGHT_FBO_SCALE
      const fw = Math.max(1, Math.ceil(this.width * S))
      const fh = Math.max(1, Math.ceil(this.height * S))
      if (hotLit.length > 0 || hotGlows.size > 0) {
        if (this.merge) {
          this.hotAccRT ??= this.floatBuffer(fw, fh)
          this.hotRT ??= this.floatBuffer(fw, fh)
        } else {
          this.hotRT ??= this.engine.createRenderTexture(fw, fh)
        }
        this.drawLights(hotSpace, this.hotRT, this.hotAccRT, posed, (id) => hot.has(id), hotGlows, softness)
        this.stats.hotPasses++
      }
      if (hotDark.length > 0) {
        this.hotDarkRT ??= this.engine.createRenderTexture(fw, fh)
        this.drawDark(hotSpace, this.hotDarkRT, posedDark, (id) => hot.has(id), softness)
        this.stats.hotPasses++
      }
    }

    this.drawFinal(
      cam,
      this.lightFBO,
      {
        space,
        grade: this.gradeRT!,
        light: this.lightRT!,
        dark: staticDark.length > 0 ? this.darkRT : null,
        paper: content ? this.paperRT : null,
      },
      hasHot
        ? {
            space: hotSpace,
            light: hotLit.length > 0 || hotGlows.size > 0 ? this.hotRT : null,
            dark: hotDark.length > 0 ? this.hotDarkRT : null,
          }
        : null,
      this.levelGradeOf(inputs),
    )
  }

  /**
   * The hot buffers' space: the camera's, at half the screen's resolution as before, but never
   * denser than the static buffers. Zoomed in past them it covers more than the view, at their
   * density, and the final pass stretches it back.
   */
  private hotSpaceOf(cam: Space, stat: Space): Space {
    const k = Math.min(1, stat.tpu / (cam.tpu * this.dpr))
    return { ox: cam.ox * k, oy: cam.oy * k, tpu: cam.tpu * k, width: cam.width, height: cam.height }
  }

  /**
   * Draw the lighting composite over `target` for whatever transform the world container is
   * currently on, at `width`×`height` — the map export's path. Runs the same four draws into
   * throwaway buffers at resolution 1, under `frame` (the export dialog's hour, sky and
   * weather; the live sky when absent), every active light with no fade, and flicker/pulse at
   * their rest phase. The live buffers and their memo are left alone.
   *
   * A no-op before the first frame has drawn — see `lastLightManager` — unless `manager` is
   * handed in: the lights, walls, regions and glows of the layers the file draws, when those
   * are not the ones on show. Its polygons are not the live ones, so the pooled light geometry
   * is dropped before and after, never shared between the two.
   */
  renderInto(target: RenderTexture, zoom: number, width: number, height: number, frame?: SkyFrame, manager?: LightManager): void {
    const lightManager = manager ?? this.lastLightManager
    if (!lightManager) return
    const sky = frame ?? this.sky ?? NOON_FRAME

    const fw = Math.max(1, Math.ceil(width * LIGHT_FBO_SCALE))
    const fh = Math.max(1, Math.ceil(height * LIGHT_FBO_SCALE))
    // Resolution 1, like the target: the sprite below is sized in the target's own pixels.
    const fbo = this.engine.createRenderTexture(fw, fh, 1)
    const gradeRT = this.engine.createRenderTexture(fw, fh, 1)
    const lightRT = this.merge ? this.floatBuffer(fw, fh) : this.engine.createRenderTexture(fw, fh, 1)
    const lightAccRT = this.merge ? this.floatBuffer(fw, fh) : null
    const darkRT = this.engine.createRenderTexture(fw, fh, 1)
    // The file's own content mask: the world under the export transform, at half resolution.
    const contentRT = this.content ? this.engine.createRenderTexture(width, height, LIGHT_FBO_SCALE) : null
    const paperRT = this.content ? this.engine.createRenderTexture(fw, fh, 1) : null
    const swap = [
      this.gradeSprite.texture,
      this.lightSprite.texture,
      this.darkSprite.texture,
      this.contentSprite.texture,
      this.paperSprite.texture,
    ] as const

    const dropPools = () => {
      this.prune(this.lightPool, this.lightLayer, new Set())
      this.prune(this.darkPool, this.darkLayer, new Set())
    }
    try {
      if (manager) dropPools()
      const inputs: FrameInputs = { ...this.inputsFor(lightManager, '#ffffff', sky, false), t: 0, mt: 0 }
      const lights = lightManager.getVisibleLights().filter((l) => nightOnlyActive(l, sky.darkness))
      // One space throughout, the export's: every buffer, the content pass and the final share it.
      const o = this.engine.worldToScreen(0, 0)
      const space: Space = { ox: o.x * LIGHT_FBO_SCALE, oy: o.y * LIGHT_FBO_SCALE, tpu: zoom * LIGHT_FBO_SCALE, width: fw, height: fh }
      const softness = sky.penumbraScale
      const liveIds = new Set(lightManager.getLights().map((l) => l.id))
      this.prune(this.lightPool, this.lightLayer, liveIds)
      this.prune(this.darkPool, this.darkLayer, liveIds)
      this.drawGrade(inputs, space, gradeRT, GRADE_BLUR_PX, 2)
      const glows = lightManager.getGlows()
      const posed = this.poseLights(lightManager, lights.filter((l) => !l.darkness), inputs, () => 1)
      this.syncGlows(glows, inputs.t)
      this.drawLights(space, lightRT, lightAccRT, posed, () => true, new Set(glows.map((g) => g.prop.id)), softness)
      this.stats.lightPasses++
      const dark = lights.filter((l) => l.darkness)
      const posedDark = this.poseDark(lightManager, dark, inputs, () => 1)
      if (posedDark.size > 0) {
        this.drawDark(space, darkRT, posedDark, () => true, softness)
        this.stats.darkPasses++
      }
      if (this.content && contentRT && paperRT) this.drawContent(this.content, space, contentRT, paperRT, true)
      this.drawFinal(
        space,
        fbo,
        { space, grade: gradeRT, light: lightRT, dark: posedDark.size > 0 ? darkRT : null, paper: this.content ? paperRT : null },
        null,
        this.levelGradeOf(inputs),
      )

      const sprite = new Sprite(fbo)
      sprite.label = 'lightingCompositeExport'
      sprite.width = width
      sprite.height = height
      sprite.blendMode = 'multiply'
      sprite.alpha = COMPOSITE_ALPHA
      const holder = new Container()
      holder.addChild(sprite)
      // clear: false — the world is already in there, this multiplies over it.
      this.engine.renderToTexture(holder, target, false)
      sprite.destroy()
      holder.destroy()
    } finally {
      this.gradeSprite.texture = swap[0]
      this.lightSprite.texture = swap[1]
      this.darkSprite.texture = swap[2]
      this.contentSprite.texture = swap[3]
      this.paperSprite.texture = swap[4]
      this.merge?.release()
      fbo.destroy(true)
      gradeRT.destroy(true)
      lightRT.destroy(true)
      lightAccRT?.destroy(true)
      darkRT.destroy(true)
      contentRT?.destroy(true)
      paperRT?.destroy(true)
      if (manager) dropPools()
      // The live buffers were not touched: the static ones still hold the map, and every pass
      // poses the pooled geometry afresh. The final pass is run once more to put its sprites back.
      this.lastSignature = ''
    }
  }

  /** The regions and sky one composite draws with. A manager nobody fed regions to grades by `ambientColor`. */
  private inputsFor(lightManager: LightManager, ambientColor: string, sky: SkyFrame, allLit: boolean): FrameInputs {
    const set = lightManager.getRegions()
    const regions: Regions = set.key
      ? set
      : { level: { place: 'outdoor', tint: ambientColor }, rooms: [], key: `ambient:${ambientColor}` }
    return { sky, allLit, t: animationTime(performance.now()), mt: motionTime(), regions }
  }

  /** The sky and place a region is graded with — everything Outdoor, darkness 0, in the DM-lit view. */
  private gradeOf(region: RegionLight, inputs: FrameInputs): string {
    if (inputs.allLit) return regionGrade({ ...region, place: 'outdoor' }, litFrame(inputs.sky))
    return regionGrade(region, inputs.sky)
  }

  private levelGradeOf(inputs: FrameInputs): string {
    return this.gradeOf(inputs.regions.level, inputs)
  }

  private gradeKeyOf(inputs: FrameInputs): string {
    return `${inputs.regions.key}|${skyKey(inputs.sky)}|${inputs.allLit ? 1 : 0}`
  }

  /** The grade at a world point: the room face it is in, else the level's. */
  private gradeAt(x: number, y: number, inputs: FrameInputs): string {
    for (const room of inputs.regions.rooms) {
      if (pointInPoly(x, y, room.face)) return this.gradeOf(room.light, inputs)
    }
    return this.levelGradeOf(inputs)
  }

  /**
   * The daylight spills, in world space: per dark room, its bands in the brighter side's grade,
   * deepest first at the lowest alpha, blurred together, then held to the room's face by a mask
   * so the blur never carries light past a wall. Masks are new Graphics on every redraw, never
   * one redrawn in place (see `drawWallShadows` in shadowPass).
   */
  private drawSpills(inputs: FrameInputs): void {
    for (const part of [...this.gradeSpill.children]) {
      this.gradeSpill.removeChild(part)
      part.destroy({ children: true })
    }
    const spills = inputs.regions.spills ?? []
    if (spills.length === 0) return
    const faces = new Map(inputs.regions.rooms.map((r) => [r.id, r]))
    for (const spill of spills) {
      const room = faces.get(spill.roomId)
      if (!room || room.face.length < 3) continue
      const color = hexNum(this.gradeOf({ ...room.light, place: spill.from }, inputs))
      const g = new Graphics()
      g.label = 'spillBands'
      for (let k = spill.bands.length - 1; k >= 0; k--) {
        const rings = spill.bands[k]!
        if (rings.length === 0) continue
        for (const ring of rings) g.poly(ring.flat())
        g.fill({ color, alpha: SPILL_ALPHAS[k] ?? SPILL_ALPHAS[SPILL_ALPHAS.length - 1] })
      }
      const soft = new Container()
      soft.filters = this.spillFilters
      soft.addChild(g)
      const mask = new Graphics()
      mask.label = 'spillMask'
      mask.poly(room.face.flat())
      mask.fill({ color: 0xffffff })
      const part = new Container()
      part.label = 'spillPart'
      part.addChild(soft)
      part.addChild(mask)
      part.mask = mask
      this.gradeSpill.addChild(part)
    }
  }

  /** Puts a world-space container where `space` lies over the world, scaled into buffer units. */
  private poseWorld(c: Container, space: Space): void {
    c.position.set(space.ox, space.oy)
    c.scale.set(space.tpu)
  }

  /** The pooled entry for `id`, made on first use. */
  private entry(pool: Map<string, PoolEntry>, layer: Container, id: string): PoolEntry {
    let e = pool.get(id)
    if (!e) {
      const g = new Graphics()
      g.label = `light-${id}`
      g.blendMode = 'add'
      layer.addChild(g)
      e = { g, gradient: null, key: '', wedge: null, wedgeKey: '' }
      pool.set(id, e)
    }
    return e
  }

  /** Drops pooled entries whose light is gone from the map (not merely off this frame). */
  private prune(pool: Map<string, PoolEntry>, layer: Container, keep: ReadonlySet<string>): void {
    for (const [id, e] of pool) {
      if (keep.has(id)) continue
      layer.removeChild(e.g)
      e.g.destroy()
      e.gradient?.destroy()
      this.dropWedge(e, layer)
      pool.delete(id)
    }
  }

  private dropWedge(e: PoolEntry, layer: Container): void {
    if (!e.wedge) return
    e.g.mask = null
    layer.removeChild(e.wedge)
    e.wedge.destroy()
    e.wedge = null
    e.wedgeKey = ''
  }

  /**
   * A moving cone (`isMoving`): its geometry is the full circle, swept once, and this wedge
   * masks it to where the cone points at `mt`. The wedge is built once per width and reach
   * and only turned after that, so a moving light costs no sweep and no geometry per frame.
   * A light that stops moving drops its wedge.
   */
  private poseWedge(e: PoolEntry, layer: Container, light: LightChild, mt: number, scale: number): void {
    const cone = isMoving(light) ? coneAt(light, mt) : undefined
    if (!cone) {
      this.dropWedge(e, layer)
      return
    }
    if (!e.wedge) {
      e.wedge = new Graphics()
      e.wedge.label = `wedge-${light.id}`
      layer.addChild(e.wedge)
      e.g.mask = e.wedge
    }
    const key = `${cone.angle}|${light.radius}`
    if (e.wedgeKey !== key) {
      e.wedgeKey = key
      // Past the dim edge, so the flicker's ±6 % never shows the wedge's rim.
      const r = Math.max(1e-3, light.radius) * 1.25
      const half = (cone.angle / 2) * (Math.PI / 180)
      const steps = Math.max(2, Math.ceil(cone.angle / 6))
      const pts: number[] = [0, 0]
      for (let i = 0; i <= steps; i++) {
        const a = -half + (2 * half * i) / steps
        pts.push(Math.cos(a) * r, Math.sin(a) * r)
      }
      e.wedge.clear()
      e.wedge.poly(pts)
      e.wedge.fill(0xffffff)
    }
    e.wedge.position.set(light.position.x, light.position.y)
    e.wedge.rotation = (cone.direction * Math.PI) / 180
    e.wedge.scale.set(scale)
  }

  /**
   * (Re)builds one light's geometry in its own frame, centred on the light: the swept polygon
   * filled with a white radial gradient (full to the bright edge, then the falloff to the dim
   * edge). Colour and strength are a tint and an alpha set per frame, so a sky change or a
   * flicker never rebuilds this. `asWeight` draws the falloff as the merge's weight.
   */
  private build(e: PoolEntry, light: LightChild, verts: VisibilityVertex[], key: string, asWeight = false): void {
    if (e.key === key) return
    e.key = key
    e.gradient?.destroy()
    const radius = Math.max(1e-3, light.radius)
    const feather = Math.min(Math.max(0, light.featherRadius ?? 0), radius * 0.99)
    const featherOffset = feather / radius
    const stop = (a: number): string => `rgba(255,255,255,${a.toFixed(4)})`
    const colorStops: { offset: number; color: string }[] = [
      { offset: 0, color: stop(1) },
      { offset: featherOffset, color: stop(1) },
    ]
    const zone = 1 - featherOffset
    for (let i = 1; i <= FALLOFF_STOPS; i++) {
      const t = i / FALLOFF_STOPS
      const share = falloffAt(light.falloff, t)
      colorStops.push({ offset: featherOffset + zone * t, color: stop(asWeight ? mergeWeight(share) : share) })
    }
    e.gradient = new FillGradient({
      type: 'radial',
      center: { x: 0, y: 0 },
      innerRadius: 0,
      outerCenter: { x: 0, y: 0 },
      outerRadius: radius,
      textureSpace: 'global',
      colorStops,
    })
    const { x, y } = light.position
    e.g.clear()
    e.g.moveTo(verts[0]!.point[0] - x, verts[0]!.point[1] - y)
    for (let i = 1; i < verts.length; i++) e.g.lineTo(verts[i]!.point[0] - x, verts[i]!.point[1] - y)
    e.g.closePath()
    e.g.fill(e.gradient)
  }

  /**
   * The grade mask for `space`: the level's grade over the whole buffer, each room face in its
   * own grade with a soft edge of `blur` buffer units, and the daylight spills.
   */
  private drawGrade(inputs: FrameInputs, space: Space, target: RenderTexture, blur: number, quality: number): void {
    this.gradeBg.clear()
    this.gradeBg.rect(0, 0, space.width, space.height)
    this.gradeBg.fill({ color: hexNum(this.levelGradeOf(inputs)), alpha: 1 })
    const facesKey = this.gradeKeyOf(inputs)
    if (facesKey !== this.gradeFacesKey) {
      this.gradeFacesKey = facesKey
      this.gradeFaces.clear()
      for (const room of inputs.regions.rooms) {
        if (room.face.length < 3) continue
        this.gradeFaces.poly(room.face.flat())
        this.gradeFaces.fill({ color: hexNum(this.gradeOf(room.light, inputs)), alpha: 1 })
      }
      this.drawSpills(inputs)
    }
    this.poseWorld(this.gradeFaces, space)
    this.poseWorld(this.gradeSpill, space)
    this.gradeBlur.strength = blur
    this.gradeBlur.quality = quality
    this.spillBlur.strength = SPILL_BLUR_CELLS * space.tpu
    this.spillBlur.quality = blurPasses(this.spillBlur.strength)
    this.engine.renderToTexture(this.gradeRoot, target, true, 'live')
    this.stats.gradePasses++
  }

  /**
   * Builds and poses the pooled geometry of every lit light in `lit` — in world space, so the
   * same pose serves every buffer — and returns the ids posed (a light with no polygon has none).
   */
  private poseLights(
    lightManager: LightManager,
    lit: readonly LightChild[],
    inputs: FrameInputs,
    weightOf: (lightId: string) => number,
  ): Set<string> {
    const posed = new Set<string>()
    for (const light of lit) {
      const verts = lightManager.getOrComputePolygon(light)
      if (!verts || verts.length < 3) continue
      const e = this.entry(this.lightPool, this.lightLayer, light.id)
      this.build(e, light, verts, geometryKey(light, lightManager), this.merge !== null)
      const anim = animationFactor(light.animation, light.id, inputs.t)
      const grade = this.gradeAt(light.position.x, light.position.y, inputs)
      const [r, g, b] = gradedLight(light.color, grade)
      e.g.position.set(light.position.x, light.position.y)
      e.g.scale.set(anim.radius)
      this.poseWedge(e, this.lightLayer, light, inputs.mt, anim.radius)
      e.g.tint = (r << 16) | (g << 8) | b
      const strength = clamp01(light.intensity * headroom(grade) * easePresence(weightOf(light.id)) * anim.intensity)
      e.g.alpha = this.merge ? mergeWeight(strength) : strength
      posed.add(light.id)
    }
    return posed
  }

  /**
   * The penumbra for `space`: PENUMBRA_CELLS on the ground, capped in buffer units, with enough
   * passes that it is a gradient (T9: two left a wall's shadow edge in treads).
   */
  private penumbraFor(space: Space, softness: number): void {
    this.penumbra.strength = Math.min(PENUMBRA_MAX_PX * softness, PENUMBRA_CELLS * softness * space.tpu)
    this.penumbra.quality = blurPasses(this.penumbra.strength)
  }

  /**
   * One light pass into `target`: the posed lights `inPass` takes and the glows in `glowIds`, blurred once as a sum.
   * With `acc`, the half-float path: the lights drawn there as weights, merged into `target` and
   * blurred, then the glows laid on sharp, as they are without it.
   */
  private drawLights(
    space: Space,
    target: RenderTexture,
    acc: RenderTexture | null,
    posed: ReadonlySet<string>,
    inPass: (lightId: string) => boolean,
    glowIds: ReadonlySet<string>,
    softness: number,
  ): void {
    for (const [id, e] of this.lightPool) e.g.visible = posed.has(id) && inPass(id)
    for (const [id, sprite] of this.glowPool) sprite.visible = glowIds.has(id)
    this.poseWorld(this.lightLayer, space)
    this.poseWorld(this.glowLayer, space)
    this.penumbraFor(space, softness)
    if (this.merge && this.glowRoot && acc) {
      const { strength, quality } = this.penumbra
      this.lightLayer.filters = NO_FILTERS
      this.engine.renderToTexture(this.lightRoot, acc, true, 'live')
      this.merge.resolve(acc, target, space.width, space.height)
      if (strength >= 0.5) this.merge.blur(target, acc, space.width, space.height, strength, quality)
      if ([...this.glowPool.values()].some((sprite) => sprite.visible)) {
        this.engine.renderToTexture(this.glowRoot, target, false, 'live')
      }
      return
    }
    this.lightLayer.filters = this.penumbra.strength >= 0.5 ? this.penumbraFilters : NO_FILTERS
    this.engine.renderToTexture(this.lightRoot, target, true, 'live')
  }

  /** Builds and poses every darkness source's pooled geometry; returns the ids posed. */
  private poseDark(
    lightManager: LightManager,
    dark: readonly LightChild[],
    inputs: FrameInputs,
    weightOf: (lightId: string) => number,
  ): Set<string> {
    const posed = new Set<string>()
    for (const light of dark) {
      const verts = lightManager.getOrComputePolygon(light)
      if (!verts || verts.length < 3) continue
      const e = this.entry(this.darkPool, this.darkLayer, light.id)
      this.build(e, light, verts, geometryKey(light, lightManager))
      e.g.position.set(light.position.x, light.position.y)
      e.g.scale.set(1)
      this.poseWedge(e, this.darkLayer, light, inputs.mt, 1)
      e.g.tint = 0xffffff
      e.g.alpha = clamp01(light.intensity * easePresence(weightOf(light.id)))
      posed.add(light.id)
    }
    return posed
  }

  /** One darkness pass into `target`: the posed sources `inPass` takes, blurred like the light. */
  private drawDark(
    space: Space,
    target: RenderTexture,
    posed: ReadonlySet<string>,
    inPass: (lightId: string) => boolean,
    softness: number,
  ): void {
    for (const [id, e] of this.darkPool) e.g.visible = posed.has(id) && inPass(id)
    this.poseWorld(this.darkLayer, space)
    this.penumbraFor(space, softness)
    this.darkBlur.strength = this.penumbra.strength
    this.darkBlur.quality = this.penumbra.quality
    this.darkLayer.filters = this.darkBlur.strength >= 0.5 ? this.darkFilters : NO_FILTERS
    this.engine.renderToTexture(this.darkRoot, target, true, 'live')
  }

  /**
   * The content mask for `space`: the world with everything but the content muted, then its
   * coverage laid black on white. `viaCamera` is the export's way, the world through its own
   * transform at half resolution; otherwise the world is posed over the map for the pass.
   */
  private drawContent(
    content: LightingContent,
    space: Space,
    contentRT: RenderTexture,
    paperRT: RenderTexture,
    viaCamera: boolean,
  ): void {
    const restore = isolateContent(content)
    try {
      if (viaCamera) {
        this.engine.renderToTexture(content.root, contentRT, true)
      } else {
        this.contentTransform.set(space.tpu, 0, 0, space.tpu, space.ox, space.oy)
        this.engine.renderToTexture(content.root, contentRT, true, 'all', this.contentTransform)
      }
    } finally {
      restore()
    }
    this.contentSprite.texture = contentRT
    this.contentSprite.scale.set(viaCamera ? LIGHT_FBO_SCALE : 1)
    this.paperBg.clear()
    this.paperBg.rect(0, 0, space.width, space.height)
    this.paperBg.fill(0xffffff)
    this.engine.renderToTexture(this.paperRoot, paperRT, true, 'live')
    this.stats.contentPasses++
  }

  /**
   * The final pass into `target`, in `cam`'s space: the level's grade under it all, then the
   * static buffers posed where they lie, the hot ones over them, grade + light with the darkness
   * laid over both in black, and the paper screened over the lot — with white round the static
   * buffers, where no content is drawn. In the export `cam` is the static space itself, so each
   * buffer lands at the origin unscaled and nothing lies round it: the four draws as before.
   */
  private drawFinal(
    cam: Space,
    target: RenderTexture,
    stat: { space: Space; grade: RenderTexture; light: RenderTexture; dark: RenderTexture | null; paper: RenderTexture | null },
    hot: { space: Space; light: RenderTexture | null; dark: RenderTexture | null } | null,
    levelGrade: string,
  ): void {
    const around = cam !== stat.space
    const k = cam.tpu / stat.space.tpu
    const x = cam.ox - stat.space.ox * k
    const y = cam.oy - stat.space.oy * k
    const place = (sprite: Sprite, texture: RenderTexture, px: number, py: number, scale: number): void => {
      sprite.texture = texture
      sprite.position.set(px, py)
      sprite.scale.set(scale)
    }
    this.finalBg.visible = around
    if (around) {
      const key = `${levelGrade}|${cam.width}|${cam.height}`
      if (key !== this.finalBgKey) {
        this.finalBgKey = key
        this.finalBg.clear()
        this.finalBg.rect(0, 0, cam.width, cam.height)
        this.finalBg.fill({ color: hexNum(levelGrade), alpha: 1 })
      }
    }
    place(this.gradeSprite, stat.grade, x, y, k)
    if (!this.merge) place(this.lightSprite, stat.light, x, y, k)
    this.darkSprite.visible = stat.dark !== null
    if (stat.dark) place(this.darkSprite, stat.dark, x, y, k)
    this.paperSprite.visible = stat.paper !== null
    if (stat.paper) place(this.paperSprite, stat.paper, x, y, k)
    this.paperOutside.visible = around && stat.paper !== null
    if (this.paperOutside.visible) this.drawOutside(cam, x, y, stat.space.width * k, stat.space.height * k)

    const kh = hot ? cam.tpu / hot.space.tpu : 1
    if (this.merge) {
      this.merge.setJoin(
        cam.width,
        cam.height,
        { light: stat.light, grade: stat.grade, x, y, width: stat.space.width * k, height: stat.space.height * k },
        hot?.light
          ? {
              light: hot.light,
              x: cam.ox - hot.space.ox * kh,
              y: cam.oy - hot.space.oy * kh,
              width: hot.space.width * kh,
              height: hot.space.height * kh,
            }
          : null,
        rgb(levelGrade),
      )
    } else {
      this.hotSprite.visible = !!hot?.light
      if (hot?.light) place(this.hotSprite, hot.light, cam.ox - hot.space.ox * kh, cam.oy - hot.space.oy * kh, kh)
    }
    this.hotDarkSprite.visible = !!hot?.dark
    if (hot?.dark) place(this.hotDarkSprite, hot.dark, cam.ox - hot.space.ox * kh, cam.oy - hot.space.oy * kh, kh)

    this.engine.renderToTexture(this.finalRoot, target, true, 'live')
    this.stats.finalPasses++
  }

  /**
   * White over all of `cam` but the static buffers' rect (`x`, `y`, `w`, `h` in its units),
   * reaching one unit into it: the margin there holds no content, so the seam is white on white.
   */
  private drawOutside(cam: Space, x: number, y: number, w: number, h: number): void {
    const x0 = Math.max(0, x + 1)
    const y0 = Math.max(0, y + 1)
    const x1 = Math.min(cam.width, x + w - 1)
    const y1 = Math.min(cam.height, y + h - 1)
    const key = `${x0}|${y0}|${x1}|${y1}|${cam.width}|${cam.height}`
    if (key === this.outsideKey) return
    this.outsideKey = key
    const g = this.paperOutside
    g.clear()
    if (x1 <= x0 || y1 <= y0) {
      g.rect(0, 0, cam.width, cam.height)
    } else {
      if (y0 > 0) g.rect(0, 0, cam.width, y0)
      if (y1 < cam.height) g.rect(0, y1, cam.width, cam.height - y1)
      if (x0 > 0) g.rect(0, y0, x0, y1 - y0)
      if (x1 < cam.width) g.rect(x1, y0, cam.width - x1, y1 - y0)
    }
    g.fill(0xffffff)
  }

  /** One pooled white sprite per glowing prop, posed on the prop, alpha = strength (× its animation). */
  private syncGlows(glows: readonly GlowProp[], t: number): void {
    const keep = new Set<string>()
    for (const glow of glows) {
      const { prop } = glow
      const texture = resolveTexture(prop.assetId)
      if (!texture || texture.width <= 1) continue
      keep.add(prop.id)
      let sprite = this.glowPool.get(prop.id)
      if (!sprite) {
        sprite = new Sprite(texture)
        sprite.label = `glow-${prop.id}`
        sprite.anchor.set(0.5)
        this.glowLayer.addChild(sprite)
        this.glowPool.set(prop.id, sprite)
      }
      if (sprite.texture !== texture) sprite.texture = texture
      sprite.position.set(prop.position.x, prop.position.y)
      sprite.rotation = prop.rotation
      sprite.width = prop.width * prop.scale
      sprite.height = prop.height * prop.scale
      // The size setters keep the scale's sign, so a pooled sprite flipped last pass is
      // still flipped here: set the flip from the prop, never toggle it.
      sprite.scale.x = Math.abs(sprite.scale.x) * (prop.flipX ? -1 : 1)
      sprite.scale.y = Math.abs(sprite.scale.y) * (prop.flipY ? -1 : 1)
      sprite.alpha = clamp01(glow.strength * animationFactor(glow.animation, prop.id, t).intensity)
    }
    for (const [id, sprite] of this.glowPool) {
      if (keep.has(id)) continue
      this.glowLayer.removeChild(sprite)
      sprite.destroy()
      this.glowPool.delete(id)
    }
  }

  /** How many pooled display objects the light pass holds — constant while the light set is. */
  poolSize(): number {
    return this.lightPool.size + this.darkPool.size + this.glowPool.size
  }

  resize(width: number, height: number, dpr = this.engine.viewport().dpr): void {
    if (width === this.width && height === this.height && dpr === this.dpr) return

    this.width = width
    this.height = height
    this.dpr = dpr

    const fw = Math.max(1, Math.ceil(width * LIGHT_FBO_SCALE))
    const fh = Math.max(1, Math.ceil(height * LIGHT_FBO_SCALE))
    this.lightFBO.destroy(true)
    this.lightFBO = this.engine.createRenderTexture(fw, fh)
    this.compositingSprite.texture = this.lightFBO
    this.compositingSprite.width = width
    this.compositingSprite.height = height
    // The hot buffers are screen-sized and are made again on their next pass. The static ones
    // lie over the map at resolution 1: neither the screen's size nor its density touches them.
    this.merge?.release()
    this.hotRT?.destroy(true)
    this.hotRT = null
    this.hotAccRT?.destroy(true)
    this.hotAccRT = null
    this.hotDarkRT?.destroy(true)
    this.hotDarkRT = null
    this.lastHotKey = ''
    this.lastSignature = ''
  }

  destroy(): void {
    for (const icon of this.iconMap.values()) {
      this.engine.overlay().removeChild(icon)
      icon.destroy()
    }
    this.iconMap.clear()
    this.setClip(null)
    this.engine.overlay().removeChild(this.compositingSprite)
    this.compositingSprite.destroy()
    for (const e of [...this.lightPool.values(), ...this.darkPool.values()]) e.gradient?.destroy()
    this.lightPool.clear()
    this.darkPool.clear()
    this.glowPool.clear()
    this.penumbra.destroy()
    this.darkBlur.destroy()
    this.gradeBlur.destroy()
    this.spillBlur.destroy()
    this.glowWhite.destroy()
    this.merge?.release()
    this.lightFBO.destroy(true)
    this.hotRT?.destroy(true)
    this.hotAccRT?.destroy(true)
    this.hotDarkRT?.destroy(true)
    this.hotRT = null
    this.hotAccRT = null
    this.hotDarkRT = null
    this.dropStatic()
    this.content = null
    this.paperRoot.destroy({ children: true })
    this.gradeRoot.destroy({ children: true })
    this.lightRoot.destroy({ children: true })
    this.darkRoot.destroy({ children: true })
    this.finalRoot.destroy({ children: true })
    if (this.merge) {
      this.glowRoot?.destroy({ children: true })
      this.lightSprite.destroy()
      this.hotSprite.destroy()
      this.merge.destroy()
      this.merge = null
    }
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/** What a light's pooled geometry is built from: its polygon's staleness, reach and curve. */
function geometryKey(light: LightChild, lightManager: LightManager): string {
  return `${lightManager.staleStamp(light.id)}|${light.position.x}|${light.position.y}|${light.radius}|${light.featherRadius ?? 0}|${light.falloff}`
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v))

const NO_FILTERS: BlurFilter[] = []

/** How often a flicker or pulse on its own redraws the lighting: ten times a second. */
export const AMBIENT_STEP_MS = 100

const hexNum = (hex: string): number => {
  const [r, g, b] = rgb(hex)
  return (r << 16) | (g << 8) | b
}

/** Even-odd point in polygon. */
function pointInPoly(x: number, y: number, poly: readonly [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!
    const [xj, yj] = poly[j]!
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside
  }
  return inside
}
