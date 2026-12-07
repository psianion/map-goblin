// The fog layer, on every seat. With fog on, the map frame is covered by the living cloud
// (`livingFog.ts`) except the ground cleared on the level shown: the cleared record is the mask,
// composited on the GPU (`tierPlan` + `tierCompositor`). Off, nothing is drawn at all.
//
// A player's seat draws it solid, over a flat black scrim that is the fail-dark backstop: if the
// shader never draws, fogged ground is still black, all but the band beside cleared ground that
// the cloud thins across. The DM's seat draws no cloud: it shows the
// exact cells, an even pale veil over each fogged one and a line along the grid where fogged
// meets cleared, so the DM reads cell for cell what the players hold without losing the map under
// it. "As players see it" (`asPlayers.ts`) draws the DM's seat solid instead.
//
// Where this sits is load-bearing. The engine composites lighting as a screen-space multiply
// *after* the world container, so the fog mounts above that composite and mirrors the camera:
// the lighting is composited beneath the fog, never recomputed for it.
//
// The two stencils the overlays above the map wear (`SIGHT_MASK` for the token chips and the
// turn ring, `SHOWN_MASK` for the door marks) are both the mask itself, carried by two sprites.
// They are labelled only where the fog is drawn solid: a wearer that finds no stencil draws
// unmasked, which is what a seat with fog off, or the DM's own view, wants.
//
// ponytail: pixi through @dnd/core, the same reach-through TokenRenderer documents.
import { Container, Graphics, Sprite } from 'pixi.js';
import type { Polygon } from '@dnd/core/src/geometry/GeometryEngine';
import type { Layer } from '@dnd/core/src/store/types';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { useStore } from '@dnd/core/src/store/store';
import { clearedOn, fogOn, getCell, lightSources, rebaseRegion, toBytes, type FogState, type RegionMask } from '@dnd/mechanics/fog';
import { SIZE_CELLS, type Token, type TokensState } from '@dnd/mechanics/tokens';
import { roomEditsOf, sceneTriggersOf, worldSkyOf, type LightEdit, type TriggersState } from '@dnd/mechanics/triggers';
import { timeBucket } from '@dnd/core/src/shared/world';
import { litFrame, skyFrame } from '@dnd/core/src/shared/sky';
import { levelGrade, regionGrade } from '@dnd/core/src/shared/regionGrade';
import { tableAllLit } from '@dnd/core/src/engine/worldOverride';
import { darkTest, layersOnLevel, onLevel } from '@dnd/core/src/shared/visionGate';
import { shownLevelId } from '@dnd/core/src/store/selectors';
import { isFrozen } from '@dnd/core/src/shared/freeze';
import { SHOWN_MASK, SIGHT_MASK, addScreenOverlay, mountWhenEngineReady } from '../../renderer/overlayLayer';
import { prefersReducedMotion } from '../../session/motion';
import { useSessionStore } from '../../session/store';
import { tokensOf } from '../tokens/TokenRenderer';
import { useAsPlayers } from './asPlayers';
import { cellOutline, cellRuns, fogFrame, sceneFog, type CellChain } from './fog';
import { placedLights } from './visionSight';
import { DEFAULT_FOG_LOOK, createLivingFog, fogPalette, type FogLook, type FogPool } from './livingFog';
import { effectiveFogLook } from './effectiveFogLook';
import { EDGE_WANDER, edgeBand, edgeBlurCells, ownClearing, tierPlan } from './tierPlan';
import { createTierCompositor } from './tierCompositor';
import { NO_WALLS, levelWallBands, type WallBands } from './wallBands';

/** The door marks' reveal beat, which `DoorRenderer` still plays. A play beat, not decoration. */
export const REVEAL_MS = 300;

/** How long a reveal takes on this machine. Reduced motion ⇒ a cut, per PRODUCT §A11y. */
export const revealDurationMs = (): number => (prefersReducedMotion() || isFrozen() ? 0 : REVEAL_MS);

/** Ease-out quart. No bounce, no elastic — the room settles, it does not spring. */
export const easeOutQuart = (t: number): number => 1 - (1 - t) ** 4;

/**
 * The floor under `subscribeFogScene`'s frame coalescing: a hidden tab never gets an animation
 * frame, and a seat that is not being looked at is still a seat being sent state.
 */
export const REBUILD_FLOOR_MS = 100;

/**
 * The DM's exact-cell view, over the lighting composite so it reads at night as by day. The veil
 * is a light cool grey, which lightens a dark map and greys a bright one; the line is a light core
 * on a dark halo, its widths in screen pixels so it stays one weight at any zoom.
 */
export const CELL_VIEW = { veil: 0xdfe3e8, veilAlpha: 0.56, halo: 0x1b1b1b, haloAlpha: 0.6, haloPx: 3.4, line: 0xffffff, linePx: 1.4 };

/** How much of the mist over a fading edge a scene keeps on the brightest sky, 0..1. */
export const MEMORY_WASH_FLOOR = 0.45;
/** The cloud's mist inside the fade band where cleared ground meets the cloud, on the darkest scene. */
export const MEMORY_MIST = 0.5;
/** How hard the grade composites — the same for every seat, and the editor's own value. */
export const GRADE_STRENGTH = 0.95;
/** How wide the edge reads, in cells, before the look's own `fade` takes over. */
export const FOG_FADE = 1.2;

/** How dark the scene reads, 0.45..1, off the sky's darkness: the cloud's palette and mist follow it. */
export const washDarkness = (skyDarkness: number): number => 0.45 + 0.55 * Math.min(1, Math.max(0, skyDarkness));

/** LightingRenderer's label for its full-screen multiply sprite (overlayLayer knows it too). */
const LIGHTING_COMPOSITE = 'lightingComposite';

/** How many times a second the drifting cloud is redrawn when nothing else on screen moves. */
export const DRIFT_FPS = 30;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface FogScene {
  sceneId: string | null;
  /** The scene's fog is on. Off, nothing is drawn on any seat. */
  on: boolean;
  isPlayer: boolean;
  /** Drawn solid: a player's seat, or the DM's "As players see it". Otherwise the exact cells. */
  solid: boolean;
  /** The map frame, while fog is on and a document is in hand; null draws nothing. */
  bounds: Bounds | null;
  /** The cleared cells of the level shown, on the frame's grid. */
  cleared?: RegionMask;
  /** This seat's own tokens' footprints on the shown level: always clear (default f). */
  own: Polygon[];
  /** How dark the scene reads (`washDarkness`): the cloud's palette and mist follow it. */
  darkness: number;
  /** The shown level's grade, as the lighting pass lands on it for this sky. */
  grade: string;
  /** The shown level's tint carrying the hour, darkness left out: the cloud palette's hue. */
  cloudTint: string;
  /** …and the coarsened clock it was composed at. */
  timeBucket: number;
  /** The cloud's look: the map's authored `fogLook` under the DM's live override. */
  look: FogLook;
  /** The lights that warm the cloud, on a dark level: only those this seat may know of. */
  pools: FogPool[];
  /** Part 1 — the walls and rock bands of the level shown, on a solid seat: compared by their key. */
  walls: WallBands;
}

/** The square a token covers, centred on it (tiny counts as one cell, as it snaps). */
export function footprintOf(token: Token): Polygon {
  const half = Math.max(1, SIZE_CELLS[token.size] ?? 1) / 2;
  return [
    [token.x - half, token.y - half],
    [token.x + half, token.y - half],
    [token.x + half, token.y + half],
    [token.x - half, token.y + half],
  ];
}

/**
 * Where a pool starts easing, as a share of its radius: every pool eases over the outer half and
 * is gone at the radius, so the glow comes in as the light goes out.
 */
export const POOL_EASE_START = 0.5;

/** The lights that glow the cloud warm: every placed light the table has on, and every carried one. */
export function nightPools(layers: readonly Layer[], tokens: readonly Token[], lightEdits: Record<string, LightEdit>): FogPool[] {
  const switches: Record<string, boolean> = {};
  for (const [id, edit] of Object.entries(lightEdits)) {
    if (edit.visible !== undefined) switches[id] = edit.visible;
  }
  return lightSources(placedLights(layers), tokens, switches)
    .filter((s) => !s.darkness)
    .map((s) => ({ x: s.x, y: s.y, inner: s.radius * POOL_EASE_START, outer: s.radius, warm: true }));
}

/**
 * The pools a solid seat may see glow: lights on cleared ground, and lights its own tokens carry.
 * A lamp under fog stays out, or its glow would tell where it stands.
 */
export function glowPools(pools: readonly FogPool[], cleared: RegionMask | undefined, own: readonly Polygon[]): FogPool[] {
  const onOwn = (x: number, y: number): boolean =>
    own.some((f) => x >= f[0]![0] && x <= f[2]![0] && y >= f[0]![1] && y <= f[2]![1]);
  return pools.filter(
    (p) => onOwn(p.x, p.y) || (cleared !== undefined && getCell(cleared, Math.floor(p.x - cleared.minX), Math.floor(p.y - cleared.minY))),
  );
}

/** The DM's exact-cell view, in world units: the rects the veil fills and the line's chains. */
export interface CellView {
  veil: Bounds[];
  outline: CellChain[];
}

/**
 * What the DM's own view draws for a scene: a veil over exactly the fogged cells of the level
 * shown, and the line along every edge where a fogged cell meets a cleared one. Nothing past the
 * frame, so the map's own edge is never lined. Empty on a solid seat, where the cloud is drawn.
 */
export function cellView(scene: Pick<FogScene, 'solid' | 'bounds' | 'cleared'>): CellView {
  const mask = scene.cleared;
  if (scene.solid || !scene.bounds || !mask) return { veil: [], outline: [] };
  const bytes = toBytes(mask.bits);
  const box = { col: 0, row: 0, cols: mask.cols, rows: mask.rows };
  const inFrame = (col: number, row: number): boolean => col >= 0 && row >= 0 && col < mask.cols && row < mask.rows;
  const clear = (col: number, row: number): boolean => {
    if (!inFrame(col, row)) return false;
    const bit = row * mask.cols + col;
    return (bytes[bit >>> 3]! & (1 << (bit & 7))) !== 0;
  };
  const { minX, minY } = mask;
  return {
    veil: cellRuns(box, (col, row) => !clear(col, row)).map(([col, row, n]) => ({
      minX: minX + col,
      minY: minY + row,
      maxX: minX + col + n,
      maxY: minY + row + 1,
    })),
    outline: cellOutline(box, clear, inFrame).map((chain) => ({
      closed: chain.closed,
      points: chain.points.map(([col, row]): [number, number] => [minX + col, minY + row]),
    })),
  };
}

/** Everything the fog draws from, read once per mutation. */
export function fogScene(): FogScene {
  const { session, you, mapData, loadedScene } = useSessionStore.getState();
  // The scene of the map in hand, not the live one: through a scene switch the outgoing map stays
  // on screen until the new one arrives, and it keeps its own fog (walk finding R2).
  const sceneId = loadedScene?.sceneId ?? session?.activeSceneId ?? null;
  const fog = sceneFog(session?.modules?.fog as FogState | undefined, sceneId);
  const on = fogOn(fog);
  const isPlayer = you?.role !== 'dm';
  const solid = isPlayer || useAsPlayers.getState().on;
  const triggers = session?.modules?.triggers as TriggersState | undefined;
  const scene = sceneId && triggers ? sceneTriggersOf(triggers, sceneId) : undefined;
  const core = useStore.getState();
  const mapSettings = core.mapSettings;
  // One sky for the referee, the picture and this cloud. Day until the join snapshot lands.
  const sky = triggers ? worldSkyOf(triggers, mapSettings, sceneId) : skyFrame({ ...mapSettings, time: 'day' });
  // The shown level: this seat's viewed level, which worldSync installs as `ui.activeLevelId`.
  // A map stored without levels has the one the server names `level-1`.
  const level = shownLevelId(core) || 'level-1';
  const levelLayers = layersOnLevel(core, core.layers, level);
  const levelObj = core.levels?.find((l) => l.id === level);
  const outdoorLook = { place: 'outdoor' as const, tint: mapSettings.ambientLight };
  const grade = tableAllLit() ? regionGrade(outdoorLook, litFrame(sky)) : levelGrade(mapSettings, levelObj, sky);
  const cloudTint = regionGrade(outdoorLook, tableAllLit() ? litFrame(sky) : { ...sky, darkness: 0 });
  const bounds = on && mapData ? fogFrame(mapData) : null;
  const cleared = bounds ? rebaseRegion(clearedOn(fog, level), bounds) : undefined;
  const tokens = tokensOf(session?.modules?.tokens as TokensState | undefined, sceneId).filter((t) => onLevel(core, t, level));
  const own = isPlayer && you ? tokens.filter((t) => t.ownerId === you.identityId).map(footprintOf) : [];
  // The glow only where something on the shown level is dark: daylight has none to show.
  const dark = scene ? darkTest(core, levelLayers, level, sky, roomEditsOf(scene)).any : false;
  const pools = dark && scene ? nightPools(levelLayers, tokens, scene.lightEdits) : [];
  return {
    sceneId,
    on,
    isPlayer,
    solid,
    bounds,
    cleared,
    own,
    darkness: washDarkness(sky.darkness),
    grade,
    cloudTint,
    timeBucket: timeBucket(sky.minutes),
    look: effectiveFogLook(mapSettings, fog),
    // The DM's own view draws no cloud, so no glow either: left empty, a carried torch walking
    // about the DM's map is not a change to anything this seat draws.
    pools: solid ? glowPools(pools, cleared, own) : [],
    // Only a solid seat cuts its cloud by them: the DM's own view draws none.
    walls: solid && bounds ? levelWallBands(levelLayers, core.levels ?? []) : NO_WALLS,
  };
}

/**
 * Fires with the scene when what the fog draws changes, and once on subscribe. The session store
 * fires on every ping and the core store on every camera nudge; slice identity tells those apart,
 * because both stores replace slices wholesale.
 *
 * Slice identity only says something *may* have changed: another seat's token stepping replaces
 * the whole tokens module, a carried torch rewrites `layers`. So once a frame the scene is worked
 * out again and compared by value with the one last drawn, and only a real difference (this
 * seat's own tokens, the record, the frame, the glow it may see, the look) rebuilds.
 *
 * Coalesced to the frame, with a timer floor under it (`REBUILD_FLOOR_MS`) since a hidden tab
 * never gets a frame. The first paint stays synchronous, and so does the one for each document
 * the engine loads: the mask has to exist before the map under it is drawn, or a player sees one
 * unmasked frame.
 */
export function subscribeFogScene(onChange: (scene: FogScene) => void): () => void {
  let last: unknown[] = [];
  /** The scene the last rebuild drew, by value. */
  let drawn = '';
  let queued = false;
  // The document the engine holds, and the load that put it there (`terrainSplats.rev` bumps on
  // every `loadFromFile`; a reveal folded in says so through `docShown`). A new document reaches
  // the session store a beat before GameRenderer loads it: until then the fog stays the one over
  // the map on screen, and the load rebuilds at once, before the engine draws a frame of the new
  // map (walk finding R2).
  let shownDoc = useSessionStore.getState().mapData;
  let shownRev = useStore.getState().terrainSplats.rev;

  const changed = (): boolean => {
    const { session, you, mapData } = useSessionStore.getState();
    const core = useStore.getState();
    const next = [
      you?.role,
      you?.identityId,
      session?.activeSceneId,
      session?.modules?.fog,
      session?.modules?.tokens,
      session?.modules?.triggers,
      mapData,
      core.layers,
      core.levels,
      core.ui.activeLevelId,
      core.mapSettings,
      useAsPlayers.getState().on,
    ];
    if (next.length === last.length && next.every((v, i) => v === last[i])) return false;
    last = next;
    return true;
  };

  // A rebuild that throws must not end the fog: it is logged, and the change detector forgets
  // what it saw, so the next store write of any kind rebuilds again. A loaded document always
  // rebuilds, whatever the scene compares as: the engine under the fog is a new one.
  const rebuild = (force: boolean): void => {
    try {
      const scene = fogScene();
      const key = JSON.stringify(scene);
      if (!force && key === drawn) return;
      drawn = key;
      onChange(scene);
    } catch (err) {
      console.error('[fog] rebuild failed', err);
      last = [];
      drawn = '';
    }
  };
  const flush = (): void => {
    if (!queued) return;
    queued = false;
    rebuild(false);
  };
  const check = (): void => {
    const rev = useStore.getState().terrainSplats.rev;
    const { mapData, docShown } = useSessionStore.getState();
    // A reveal folded into the open map bumps no rev: the engine says it holds the document.
    if (rev !== shownRev || (docShown === mapData && shownDoc !== mapData)) {
      shownRev = rev;
      shownDoc = mapData;
      if (!changed()) return;
      queued = false;
      rebuild(true);
      return;
    }
    if (mapData !== shownDoc) return;
    if (!changed() || queued) return;
    queued = true;
    requestAnimationFrame(flush);
    setTimeout(flush, REBUILD_FLOOR_MS);
  };

  const unsubSession = useSessionStore.subscribe(check);
  const unsubMap = useStore.subscribe(check);
  const unsubAsPlayers = useAsPlayers.subscribe(check);
  if (changed()) rebuild(true);
  return () => {
    queued = false;
    unsubSession();
    unsubMap();
    unsubAsPlayers();
  };
}

function mountPlayerFog(engine: RenderEngine, sceneGraph: SceneGraph): () => void {
  const layer = new Container();
  // The fail-dark backstop for a seat whose mask could not be composited: flat black, no holes.
  const scrim = new Graphics();
  const fog = createLivingFog(engine, { dense: 1, mist: MEMORY_MIST, rim: 0.75, fade: FOG_FADE / 2, oneTier: true });
  fog.setLook(DEFAULT_FOG_LOOK);
  // The mask, composited straight into the textures the cloud shader is bound to: a fresh
  // RenderTexture is a source the shader's bind never follows.
  const tiers = createTierCompositor(engine, fog.maskTextures);
  // The scrim with the mask's holes erased on the GPU, drawn under the cloud on a solid seat.
  const scrimSprite = new Sprite(tiers.scrim);
  scrimSprite.visible = false;
  // The two stencils, both the mask. Pixi takes a Sprite as an alpha mask; kept out of the build
  // from the first frame, since a white fill drawn as content would be one frame of the whole map.
  // And not renderable, the state Pixi itself puts a sprite in when something wears it: Pixi's
  // transform pass hands every visible, renderable view of a group that did not rebuild this
  // frame to its pipe, built or not, and a sprite no build drew has no batch to update. Left
  // renderable, the first camera move with nothing else changing on screen threw inside the
  // render, which stopped the ticker for good (the DM's seat, where nothing wears them).
  const sightSprite = new Sprite(tiers.mask);
  sightSprite.includeInBuild = false;
  sightSprite.renderable = false;
  const shownSprite = new Sprite(tiers.mask);
  shownSprite.includeInBuild = false;
  shownSprite.renderable = false;
  // …and their fail-dark twins for a seat with no composited mask: empty, so they hide everything.
  const sightMask = new Graphics();
  sightMask.includeInBuild = false;
  const shownMask = new Graphics();
  shownMask.includeInBuild = false;
  // The DM's exact-cell view, in place of the cloud on the DM's own seat.
  const veil = new Graphics();
  const outline = new Graphics();
  layer.addChild(scrim, scrimSprite, fog.mesh, veil, outline, sightMask, sightSprite, shownMask, shownSprite);
  layer.eventMode = 'none';
  addScreenOverlay(sceneGraph, layer, 'playerFog');

  /** Null on a table with no lighting engine — then there is no multiply to hold back. */
  const composite = (): Container | null =>
    (sceneGraph.overlayContainer.children.find((c) => c.label === LIGHTING_COMPOSITE) as Container | undefined) ?? null;

  const world = sceneGraph.worldContainer;
  /** The cover the composited mask stood for at the last rebuild (`shownAt`). */
  let liveCover: Bounds | null = null;
  let lastLookKey = '';
  let cleared = 0;
  let solid = false;
  /** The line's chains at the last rebuild, and the pixel size they were last stroked at. */
  let chains: CellChain[] = [];
  let strokedPx = 0;
  const strokeOutline = (worldPerPx: number): void => {
    strokedPx = worldPerPx;
    outline.clear();
    if (chains.length === 0) return;
    for (const pass of [
      { color: CELL_VIEW.halo, alpha: CELL_VIEW.haloAlpha, width: CELL_VIEW.haloPx * worldPerPx },
      { color: CELL_VIEW.line, alpha: 1, width: CELL_VIEW.linePx * worldPerPx },
    ]) {
      for (const chain of chains) {
        outline.poly(chain.points.flat(), chain.closed);
      }
      outline.stroke({ ...pass, join: 'miter', cap: 'butt' });
    }
  };

  // Read-only instruments for the e2e lanes (unguarded: nothing here a script on the page could
  // not already read), plus `maskAt`, dev only, which stalls the pipeline to read a texel back.
  const fogProbe = {
    rebuilds: 0,
    /** How long the last mask took to build. */
    lastRebuildMs: 0,
    /** How many cells the shown level's cleared record holds. */
    clearedCells: (): number => cleared,
    /** Drawn solid (a player, or "As players see it") rather than as the DM's exact cells. */
    solid: (): boolean => solid,
    /** Whether the cloud is drawn: not on the DM's own view, which shows the exact cells. */
    cloud: (): boolean => fog.mesh.visible,
    /** Whether a world point is shown on this seat: the mask's texel there. Null without a mask. */
    shownAt: (x: number, y: number): boolean | null => {
      const read = engine.renderer?.()?.extract;
      const c = liveCover;
      if (!c || !read) return null;
      const rt = tiers.mask;
      const tx = Math.floor(((x - c.minX) / (c.maxX - c.minX)) * rt.width);
      const ty = Math.floor(((y - c.minY) / (c.maxY - c.minY)) * rt.height);
      if (tx < 0 || ty < 0 || tx >= rt.width || ty >= rt.height) return false;
      const { pixels } = read.pixels(rt);
      return pixels[(ty * rt.width + tx) * 4 + 3]! > 128;
    },
    /** Where a world point is on this canvas right now, for a test driving the real pointer. */
    screenOf: (x: number, y: number): { x: number; y: number } => engine.worldToScreen(x, y),
    /** Dev only: the mask's own texel at a world point, RGBA as the cloud shader samples it. */
    maskAt: (x: number, y: number): number[] | null => {
      if (!import.meta.env.DEV) return null;
      const fit = fog.maskFit();
      const rt = fog.maskTextures.mask;
      const read = engine.renderer?.()?.extract;
      if (!fit || !read) return null;
      const { minX, minY, maxX, maxY } = fit.bounds;
      const tx = Math.floor(((x - minX) / (maxX - minX)) * rt.width);
      const ty = Math.floor(((y - minY) / (maxY - minY)) * rt.height);
      if (tx < 0 || ty < 0 || tx >= rt.width || ty >= rt.height) return null;
      const { pixels } = read.pixels(rt);
      const i = (ty * rt.width + tx) * 4;
      return [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!, pixels[i + 3]!];
    },
    /** Whether the fog is drawn on this canvas at all right now, and a way to force it off. */
    visible: (): boolean => layer.visible,
    setVisible: (v: boolean): void => {
      layer.visible = v;
    },
  };
  (window as Window & { __fogProbe?: typeof fogProbe }).__fogProbe = fogProbe;

  /**
   * What the composited mask was last built from — the frame, the record, this seat's own tokens,
   * the fade and the walls — and what that run answered. The mask is the costly part of a rebuild, and a
   * glow or a palette moving leaves it as it was.
   */
  let maskKey = '';
  let raster = false;
  let planCover: Bounds | null = null;

  const rebuild = (scene: FogScene): void => {
    const startedAt = performance.now();
    const showing = scene.bounds !== null;
    solid = scene.solid;
    layer.visible = showing;
    const lit = composite();
    if (lit) lit.alpha = GRADE_STRENGTH;

    // The walls by their key alone (`WallBands.toJSON`).
    const nextMaskKey = JSON.stringify([scene.bounds, scene.cleared, scene.own, scene.look.fade, scene.walls]);
    if (nextMaskKey !== maskKey) {
      // The scrim opens as far into the fog as the cloud thins, the wander included.
      const band = edgeBand(scene.look.fade) + EDGE_WANDER;
      const plan = tierPlan({ frame: scene.bounds, cleared: scene.cleared, own: scene.own, band, walls: scene.walls.bands });
      cleared = plan.cells;
      planCover = plan.cover;
      fog.setMaskBounds(plan.cover);
      // The frame the glow stays inside and the cover is cut at; set before `setLook`, whose soft
      // re-render reads the cover past the frame as shown.
      fog.setFrame(scene.bounds);
      const fit = fog.maskFit();
      raster = showing && fit !== null;
      // Run even when nothing can be composited, so no target keeps the previous rebuild's holes.
      tiers.run(raster ? plan : { cover: null, ops: [], cells: plan.cells }, { scale: fit?.scale ?? 1, fade: edgeBlurCells(scene.look.fade) });
      // Only once it is composited: a run that threw is run again by the next rebuild.
      maskKey = nextMaskKey;
    }
    scrim.clear();
    if (showing && !raster && scene.solid && planCover) {
      const { minX, minY, maxX, maxY } = planCover;
      scrim.rect(minX, minY, maxX - minX, maxY - minY).fill({ color: 0x000000, alpha: 1 });
    }
    const cover = raster ? planCover : null;
    liveCover = cover;
    scrimSprite.visible = raster && scene.solid;
    fog.mesh.visible = showing && scene.solid;
    const view = cellView(scene);
    veil.clear();
    for (const r of view.veil) veil.rect(r.minX, r.minY, r.maxX - r.minX, r.maxY - r.minY);
    if (view.veil.length > 0) veil.fill({ color: CELL_VIEW.veil, alpha: CELL_VIEW.veilAlpha });
    veil.visible = showing && !scene.solid;
    outline.visible = veil.visible;
    chains = view.outline;
    strokeOutline(strokedPx);
    if (cover) {
      for (const sprite of [scrimSprite, sightSprite, shownSprite]) {
        sprite.position.set(cover.minX, cover.minY);
        sprite.width = cover.maxX - cover.minX;
        sprite.height = cover.maxY - cover.minY;
      }
    }
    // The stencils, on a solid seat only, and one carrier of each label wherever fog is drawn:
    // a wearer that finds no stencil draws unmasked, and a chip in the fog is the one failure
    // direction fog may not have. The empty Graphics is the fallback, and hides everything.
    const stencil = showing && scene.solid;
    sightSprite.label = stencil && raster ? SIGHT_MASK : '';
    shownSprite.label = stencil && raster ? SHOWN_MASK : '';
    sightMask.label = stencil && !raster ? SIGHT_MASK : '';
    shownMask.label = stencil && !raster ? SHOWN_MASK : '';

    fog.setPalette(fogPalette(scene.cloudTint, scene.darkness));
    // `setLook` re-renders the soft mask, real GPU work, so only when the weather moved.
    const lookKey = JSON.stringify(scene.look);
    if (lookKey !== lastLookKey) {
      lastLookKey = lookKey;
      fog.setLook(scene.look);
    }
    fog.setMist(MEMORY_MIST * (MEMORY_WASH_FLOOR + (1 - MEMORY_WASH_FLOOR) * scene.darkness));
    fog.setPools(scene.pools);
    fog.setOwn(scene.own.map(ownClearing));
    // The cloud buffer is drawn from the look, the palette and the pools: before the next frame.
    if (fog.mesh.visible) fog.drawCloud(coverScreen(), false);
    // Palette, mist, pools: shader settings, which Pixi's change queues do not see.
    engine.requestRender('live');
    fogProbe.rebuilds += 1;
    fogProbe.lastRebuildMs = performance.now() - startedAt;
  };

  /**
   * The cover quad tracks the viewport, so the fog lies over map and void alike. Answers the
   * screen's own world rect, which the cloud buffer covers.
   */
  const coverScreen = (): Bounds => {
    const vp = engine.viewport();
    const tl = engine.screenToWorld(0, 0);
    const br = engine.screenToWorld(vp.width, vp.height);
    fog.cover({ minX: tl.x - 2, minY: tl.y - 2, maxX: br.x + 2, maxY: br.y + 2 });
    return { minX: tl.x, minY: tl.y, maxX: br.x, maxY: br.y };
  };

  // Per frame: mirror the camera (the layer lives in screen space, above the lighting composite)
  // and advance the cloud's clock. No geometry is touched.
  let driftShownAt = 0;
  const tick = (): void => {
    layer.position.copyFrom(world.position);
    layer.scale.copyFrom(world.scale);
    if (!layer.visible) return;
    const screen = coverScreen();
    // The line keeps its pixel width: re-stroked when the zoom moves, not every frame.
    const worldPerPx = (screen.maxX - screen.minX) / Math.max(1, engine.viewport().width);
    if (outline.visible && Math.abs(worldPerPx - strokedPx) > strokedPx * 0.01) strokeOutline(worldPerPx);
    // The clock is a shader setting Pixi's change queues do not see. The cloud drifts slowly, so
    // it is shown DRIFT_FPS times a second, and each of those frames is only the screen layers
    // over the kept map picture, never the map. Drawing the cloud buffer asks for that frame.
    let due = false;
    if (!prefersReducedMotion()) {
      fog.advance(ticker.deltaMS / 1000);
      const now = performance.now();
      if (now - driftShownAt >= 1000 / DRIFT_FPS) {
        driftShownAt = now;
        due = true;
      }
    }
    // A pan, a zoom, a resize or a resolution change redraws it at once, whatever the clock says.
    if (fog.mesh.visible) fog.drawCloud(screen, due);
  };

  const ticker = engine.ticker();
  ticker.add(tick);
  const unsubscribe = subscribeFogScene(rebuild);

  return () => {
    ticker.remove(tick);
    unsubscribe();
    delete (window as Window & { __fogProbe?: typeof fogProbe }).__fogProbe;
    // The engine may already be gone (GameRenderer unmounting first).
    try {
      const lit = composite();
      if (lit) lit.alpha = GRADE_STRENGTH;
      // Before the fog, which owns the two textures the compositor borrows.
      tiers.destroy();
      fog.destroy();
      if (!layer.destroyed) layer.destroy({ children: true });
    } catch {
      /* engine torn down first */
    }
  };
}

/** Call from an effect; the returned function is the effect's cleanup. */
export const mountPlayerFogWhenReady = (pollMs?: number): (() => void) => mountWhenEngineReady(mountPlayerFog, pollMs);
