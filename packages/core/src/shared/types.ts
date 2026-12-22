// src/shared/types.ts
// Pure data types — no Zustand or PixiJS dependencies.
// Consumed by both editor (src/store, src/engine) and future Game Runner.

import type { Environment } from './world';

// ---- Geometry ----
export interface Point {
  x: number;
  y: number;
}
export type Polygon = [number, number][];

// ---- Wall Types ----
export type WallType = 'normal' | 'terrain' | 'invisible' | 'ethereal' | 'window';

/**
 * Texture scale a freshly drawn shape starts at: 1, the art's own size (200px
 * per cell, so gg-demo's 1600px floor_small spans its authored 8x8 cells). It
 * was 4 while the retired dungeon-classic floors were in use; on the current
 * packs 4 blew every floor up past its authored size and parked the Scale
 * slider at its maximum.
 */
export const DEFAULT_TEXTURE_SCALE = 1;
export type WallDirection = 'both' | 'left' | 'right';

/** Which corner pieces a wall's turns are laid with. Absent everywhere: sharp. */
export type CornerStyle = 'rounded' | 'sharp';

/**
 * Manual adjustments to a wall's composed sprite nodes (GitHub #19).
 *
 * Auto-layout is deterministic, so nodes are derived rather than stored and an
 * untouched wall adds nothing to the save file. Only deviations persist.
 *
 * Every edit anchors on `t`, the node's parametric position along the spine,
 * never on an array index. Moving a wall vertex relays the whole run, and an
 * index-keyed edit would silently reattach to a different stone; a `t`-keyed
 * edit reattaches to the nearest node or lapses.
 */
export interface WallNodeEdit {
  /** Spine position, 0..1, of the node this edit attaches to. */
  t: number;
  /** Swap for a different piece. */
  pieceId?: string;
  /** Extra rotation on top of the spine tangent, radians. */
  rotate?: number;
  /**
   * Uniform size multiplier for this stone — both axes, so a hand-resized
   * stone reads as a bigger stone rather than a smeared one. Distinct from
   * `WallNode.scale`, which is the auto-fit length multiplier a run uses to
   * absorb its remainder and must stay on the spine axis alone.
   */
  scale?: number;
  /** World-space nudge off the spine, from dragging the node's handle. */
  dx?: number;
  dy?: number;
  /** Delete this node. */
  removed?: boolean;
}

/** Widen or tighten the seam between two adjacent nodes. */
export interface WallSpanEdit {
  /** Spine position of the node leading the seam. */
  t: number;
  /** Signed spine units. Negative pulls the two stones together. */
  gap: number;
}

/** A node the DM added by hand, on top of auto-layout. */
export interface WallNodeInsert {
  t: number;
  pieceId: string;
  rotate?: number;
  scale?: number;
}

/**
 * Hand adjustments to a run's composed stones, keyed by `t` along the spine.
 *
 * Lives here rather than beside the layout engine because a floor-derived wall
 * stores these on its layer, and the store must not reach into the engine.
 */
export interface WallEdits {
  nodeEdits?: WallNodeEdit[];
  spanEdits?: WallSpanEdit[];
  nodeInserts?: WallNodeInsert[];
}

export interface WallSegment extends WallEdits {
  id: string;
  points: [number, number][];
  wallType: WallType;
  direction: WallDirection;
  color: string;
  /**
   * Stroke width in cells. Absent, the normal state, means the layer's
   * `style.wallWidth`, so the Width control moves every wall on the layer at
   * once. Resolve with `wallWidthOf`. Set only when a preset pins drawn work.
   */
  width?: number;
  roughness: number;
  /**
   * Per-wall pins of the layer style the stone renderer reads. Absent — the
   * normal state — means "follow the layer".
   *
   * Written when a style preset is applied, so the preset picks the look of the
   * NEXT wall without repainting the ones already drawn. Same rule shape children
   * get through `styleOverrides`; walls need their own fields because a wall is
   * not a `LayerChild`.
   */
  textureSetId?: string;
  textureTint?: string;
  /** Rounded or sharp corner pieces at this wall's turns. Absent = the layer's `wallCornerStyle`. */
  cornerStyle?: CornerStyle;
  /**
   * Locked on its own: selectable (with a lock badge), never moved, turned, deleted, cut
   * or moved to another layer. Absent = false. The layer's lock is a separate switch.
   */
  locked?: boolean;
  /**
   * Shown. Absent = true. A hidden wall is drawn nowhere in the editor, the export or the
   * bot, and is never picked; the server still counts it, as it does a hidden layer's walls.
   */
  visible?: boolean;
}

// ---- Door Types ----
export type DoorStyle = 'single' | 'double' | 'portcullis' | 'archway' | 'portal';
export type DoorState = 'closed' | 'open' | 'locked';

// ---- Child Types ----
export type ChildType =
  | 'shape'
  | 'asset'
  | 'light'
  | 'door'
  | 'plateau'
  | 'text'
  | 'zone'
  | 'pathway'
  | 'stairway';

export interface LayerChild {
  id: string;
  name: string;
  childType: ChildType;
  visible: boolean;
  /**
   * Locked on its own, for every kind: selectable by click and marquee (with a lock badge),
   * never moved, turned, flipped, deleted, cut or moved to another layer. Absent = false.
   */
  locked?: boolean;
  /**
   * Membership in a `DungeonLayer.groups` entry. Grouping is metadata plus
   * selection fan-out — there is no group child — so every consumer that walks
   * `children` keeps working and only the panel and selection read this.
   */
  groupId?: string;
  /**
   * Per-shape style overrides. Omitted fields inherit from layer.style.
   * Typed as Record<string, unknown> to avoid circular dep with store/types.ts.
   * Cast to Partial<DungeonStyle> in engine/store consumer code.
   */
  styleOverrides?: Record<string, unknown>;
}

export interface ShapeChild extends LayerChild {
  childType: 'shape';
  shapeType: 'rectangle' | 'polygon' | 'regularPolygon' | 'path';
  contours: [number, number][][]; // index 0 = outer boundary, 1+ = holes
  /**
   * Optional curve tangents, indexed like `contours` (ring, then vertex).
   * Absent means every edge is straight — existing maps never carry this.
   * Consumers of geometry read the FLATTENED ring (shared/bezier.ts), never
   * this field; only authoring UI touches it.
   */
  tangents?: import('./bezier').RingTangents[];
  /** Retired: nothing ever drew rough edges. Kept optional so older saves still type-check. */
  roughnessEnabled?: boolean;
  roughnessAmplitude?: number;
  transform?: {
    translate: [number, number];
    rotate: number;
    scale: [number, number];
  };
  textureId?: string;
  /** Tile-size multiplier over the 200px-per-cell base (`PX_PER_GRID_CELL`). */
  textureScale: number;
  textureOffsetX: number;
  textureOffsetY: number;
  textureFillRotation: number;
  textureTint: string;
  /** The fill's and texture's alpha, 0 to 1; walls, band, props and lights keep theirs. Absent = 1. */
  opacity?: number;
  /**
   * The cave band round this floor: a band set id, or null for none (stone walls stay).
   * Absent = the layer's band.
   */
  edgeBand?: string | null;
  /**
   * A painted cave's own edge: the band set (`GG_Cave_Ink`) whose rock is laid round this
   * floor's outline, and whose wall runs along it, inside another floor or not, but not along
   * a stretch where it crosses into another floor (shared/caveFloor.ts). Such a floor pins no
   * stone of its own on the union's ring.
   */
  edgeMaterial?: string;
  /**
   * A painted border just inside this floor's own outline: the floor texture id it is laid
   * with. Paint only: it adds no wall and changes no room, and the floor's walls or band stay
   * as they are. Absent = none.
   */
  edgePaint?: string;
  /** The painted border's width, cells. Absent = 0.75. */
  edgePaintWidth?: number;
  /**
   * How high the floor stands, cells (whole or half, -10 to 10), over whatever plateau is
   * under it: what the table reads for a point on it, and a shadow off its outline. Never a
   * wall or a room. Absent = 0.
   */
  height?: number;
  /**
   * A wall-less piece: ground. Never part of the floor union, never a wall, never a room;
   * with `edgeMaterial` its rock rim is paint only. Absent = a walled floor, as every floor
   * drawn before the flag is.
   */
  ground?: boolean;
  /** How far the piece's edge blends into what is under it, cells. Absent or 0 = a crisp edge. */
  soft?: number;
  /** Soft erasing: where the fill fades out without the outline being cut. Absent = none. */
  fades?: PieceFade[];
  /**
   * A water piece's shore: a floor texture id laid as a band on the land side, or 'none'. On
   * clear water absent = no shore and 'default' = the outdoor dirt floor; on an older map's
   * texture water (converted to clear water as it opens) absent = the dirt floor.
   */
  shore?: string;
  /** The shore band's width, cells. Absent = 0.5. */
  shoreWidth?: number;
  /** A pale line just inside the water along its edge. Absent = off. */
  shallowLine?: boolean;
  /**
   * A brush patch from an older map that was painted on floors: drawn only where the layer's
   * walled floors are, as it was then. Nothing new carries it.
   */
  keptToFloors?: boolean;
  /**
   * Clear water: no texture of its own, a tint over the ground under it wherever that ground
   * lies below its level (shared/clearWater.ts). Always ground. Absent = not clear water.
   */
  clearWater?: ClearWater;
  /** Steps drawn as rings inside the outline (shared/stepRings.ts). Paint only. Absent = none. */
  steps?: StepRings;
}

/** Clear water: a tint over whatever lies under the piece, with a shaded rim and pale lines. */
export interface ClearWater {
  /** The colour everything under the water is multiplied by. Default '#4DBDFF'. */
  tint: string;
  /** How strongly the tint is applied, 0 to 1 (1 = the full multiply). Absent = 1. */
  depth?: number;
  /** The dark ramp just inside the outline: strength 0 to 1. Absent = 0.5; 0 = none. */
  rimShade?: number;
  /** The rim ramp's width, cells. Absent = 0.75. */
  rimWidth?: number;
  /** The pale surface lines' strength, 0 to 1. Absent = 0.2; 0 = no lines. */
  lines?: number;
  /** How far apart the lines sit: the net's cell size, cells. Absent = 2. */
  lineSize?: number;
  /** How soft and wide the lines are, 0 (thin, crisp) to 1 (wide, blurred). Absent = 0.6. */
  lineSoftness?: number;
  /** Picks a different net. Absent = 0. */
  lineSeed?: number;
  /** How see-through deep water is, 0..1. Absent = 1 (the pool look). */
  clarity?: number;
  /** The surface height, squares, on the same scale as ground heights. Absent = automatic. */
  level?: number;
}

/** Steps drawn as rings inside the outline, rising toward the middle. Paint only. */
export interface StepRings {
  /** How many steps, 1 to 12. */
  count: number;
  /** Each step's width, cells, 0.25 to 2. Absent = 0.5. */
  width?: number;
  /** The ink line on each step's edge, 0 to 1. Absent = 0.7. */
  line?: number;
  /** The soft shade each step casts on the one below, 0 to 1. Absent = 0.5. */
  shade?: number;
  /** How much each step up brightens the fill, 0 to 1. Absent = 0.3. */
  lift?: number;
}

/**
 * One soft erase on a piece (shared/pieceFades.ts): its fill fades out over the stroke's
 * area, from nothing at the stroke's outline to `depth` once `feather` cells in.
 */
export interface PieceFade {
  /** The erased area's outline (the stroke at the full brush radius), in the space of `contours`. */
  rings: [number, number][][];
  /** Cells from that outline inward over which the erase rises from nothing to `depth`. */
  feather: number;
  /** How much is erased past the feather, 0 to 1. Absent = 1. */
  depth?: number;
  /** Where the fade applies; absent = wherever the piece is. */
  within?: [number, number][][];
}

/**
 * The ground a map starts covered by, edge to edge of its frame: a floor texture, or a plain
 * colour. Not a child: never selected, never erased.
 */
export interface BaseGround {
  textureId?: string;
  /** '#rrggbb'; read when no texture is named. */
  color?: string;
}

/**
 * Relief drawn over floors or painted terrain: a ring raised (or sunk) by whole cells. Never
 * part of the floor union, walls, rooms or doors; walls come only from floors. Its parent is
 * the innermost plateau of the layer holding its centroid; its height is its own level.
 */
export interface PlateauChild extends LayerChild, RingGeometry {
  childType: 'plateau';
  /** Cells above the ground, wherever it is drawn. Negative = below the ground (a pit). */
  height: number;
  /** How the ring meets lower ground. */
  edge: 'none' | 'slope' | 'cliff';
  /**
   * What the cliff is laid with: `<set>:<family>` ledge art, or `paint` / `paint:<texture id>`
   * for a painted border (plateauKit.ts). Absent = the cave ink set's rock row.
   */
  edgeArt?: string;
  /**
   * Retired: a slope's width from before slopes drew a side face. Kept so older maps load;
   * nothing draws from it (a face is as deep as its drop says, `faceDepth`).
   */
  slopeWidth?: number;
  /**
   * A slope's face texture: the pack-scoped id of a floor tagged `face`. Absent = Ground: the
   * ledge shading only, over whatever is painted there.
   */
  faceArt?: string;
  /**
   * The way this plateau's slope faces point, degrees on screen (0 right, 90 down). Absent =
   * the map's `faceDirection`.
   */
  faceDir?: number;
  /**
   * The top's texture: the pack-scoped id of a floor, laid over the plateau's own outline as a
   * ground piece of it is. Absent = Ground: the top shows what is under it.
   */
  topArt?: string;
  /** A painted border's width, cells. Absent = 0.75. */
  borderWidth?: number;
  /**
   * Lines drawn on the cliff top, between a slope's ledge bands, or along a painted border.
   * Absent = on. (Not `contours`: those are the rings.)
   */
  contourLines?: boolean;
  /** Whether the top hides from below. Absent = the map's `sightDropCells` decides. */
  sightOverride?: 'hide' | 'show';
  /** Map crossing kind. Absent = the edge kind's default (cliff Climb, slope Difficult, none Free). */
  crossingId?: string;
  /** Flights of stairs down this plateau's edge, placed with the Door tool. Absent = none. */
  stairs?: StairSpan[];
  /** Cave mouths in this plateau's cliff, placed with the Door tool. Absent = none. */
  entrances?: CliffEntrance[];
}

/**
 * A cave mouth in a plateau's or pit's cliff: the stretch of one of its rings it covers, measured
 * as a stair span's is. Its cliff kit's entrance piece lies across it; a kit with none leaves a
 * plain gap. With a walled floor just behind it on the high side, its mouth is crossed freely,
 * hides nothing and opens that floor's wall; with none, it is art only and stands as the cliff.
 */
export interface CliffEntrance {
  id: string;
  /** The ring: 0 the outline, k the plateau's hole k. */
  ring: number;
  from: number;
  to: number;
  /** The entrance piece (`CaveKitPiece.key` of its plain art). Absent = the kit's first of this width. */
  piece?: string;
  /** The hollow, as lengths along the ring like `from` and `to`. Absent = the span's middle third. */
  mouth?: [number, number];
}

/** The dials a flight of stairs carries, on a plateau's edge or drawn as a line. Absent = automatic. */
export interface StairLook {
  /** The stair kit's id (assets/stairKits.ts). Absent = the default. */
  kit?: string;
  /** How deep one step is, cells. Absent = the kit's own. */
  step?: number;
  /** 0 to 1: how far the far end darkens (or, rising to the level above, lightens). Absent = from the height. */
  shade?: number;
  /** 0 to 1 of the flight, measured from the far end, that the shade reaches over. Absent = all of it. */
  shadeLength?: number;
  /** 0 to 1 of a step's depth that the shadow under each step's front line reaches. Absent = the kit's painted size. */
  stepShadow?: number;
}

/**
 * A flight of stairs on a plateau's edge: the stretch of one of its rings it covers, by length
 * along that ring as drawn (curves flattened, transform applied) from its first point, `from` <
 * `to`. The flight stands on the low ground, its top on the edge, `|drop|` cells long. Crossing
 * there is always free, and the edge hides nothing there.
 */
export interface StairSpan extends StairLook {
  id: string;
  /** The ring: 0 the outline, k the plateau's hole k. */
  ring: number;
  from: number;
  to: number;
  /** How far down from the edge it runs, cells. Absent = the drop. */
  length?: number;
}

/**
 * A flight of stairs drawn as a line with the Door tool: its nodes as one open ring
 * (`contours[0]`), as a path's are, so moving, turning and node editing work as for any ring
 * child (shared/flights.ts). It opens every raised edge it crosses as a span does; it never
 * makes or opens a wall.
 */
export interface StairwayChild extends LayerChild, RingGeometry, StairLook {
  childType: 'stairway';
  /** Cells across. */
  width: number;
  /** The line runs through its nodes as a spline. */
  curve: boolean;
  /** The level it leads to. Absent = it stays on this level. */
  toLevelId?: string;
  /** Its other end: a stairway on that level holding the same line and dials. */
  twinId?: string;
  /**
   * A spiral's own settings: its nodes are made from these (`spiralLine`, shared/flights.ts), never edited by
   * hand. Its line runs `inner + width / 2` from the centre; its outer edge is `inner + width`
   * out. Absent = a free line of nodes.
   */
  spiral?: StairSpiral;
  /**
   * The inner step boundaries, as fractions along the flight, high end first: present only once a
   * step's front edge has been moved by hand. While present, the number of steps is fixed.
   */
  stepEdges?: number[];
  /**
   * One width per step, cells, high end first; 0 for a step that takes the flight's width. Present
   * only once a step has been widened or narrowed by hand. While present, the number of steps is fixed.
   */
  stepWidths?: number[];
  /** Its railings, left and right of the line as drawn. Absent = none. */
  rails?: StairRails;
  /** How many steps from the start fade in from the floor, 0 to 3. Absent = 1. */
  blend?: number;
  /** On its own level over level ground: it goes up from its first node, not down. Absent = down. */
  rises?: boolean;
  /**
   * Leading to another level: how much of the flight this level shows, 0 to 1, measured from the
   * end on this level, never less than one step. This end's own (its twin has its own). Absent =
   * automatic: cut where it overlaps a flight going the other way on its level (`stairCuts.ts`).
   */
  shown?: number;
}

/** A spiral of stairs: its centre, its inner radius (cells), and where it starts and how far it turns (degrees, clockwise on screen; negative the other way, 15 to 360 either way). */
export interface StairSpiral {
  cx: number;
  cy: number;
  inner: number;
  start: number;
  sweep: number;
}

/** A stairway's railings: which sides have one, and how they look. */
export interface StairRails {
  left?: boolean;
  right?: boolean;
  /** The bar's thickness, cells; its posts scale with it. Absent = the bar as thick as painted. */
  width?: number;
  /** The stair kit whose bar and post it is laid with. Absent = the stairway's own kit's, else the packs' first. */
  style?: string;
}

/**
 * A path drawn with the Path tool: its nodes as one open ring (`contours[0]`, so moving,
 * turning and scaling it work as for any ring child), laid with a pack's path units along
 * the line (shared/pathway.ts). Not 'path': that child type is the retired Path tool's and
 * is dropped on load.
 */
export interface PathwayChild extends LayerChild, RingGeometry {
  childType: 'pathway';
  /** The path unit laid along it: a pack-scoped catalogue id (a wall set's 'path' piece). */
  pieceId: string;
  /** Cells across; scales the units. */
  width: number;
  /** 0 keeps the corners sharp, 1 rounds them fully. */
  smoothness: number;
  /** The line runs through its nodes as a spline. */
  curve: boolean;
  transitionIn: 'hard' | 'fade' | 'grow';
  transitionOut: 'hard' | 'fade' | 'shrink';
  /** The path's line blocks light, like a wall. */
  blocksLight: boolean;
}

/** Per-ring curve tangents — see shared/bezier.ts. */
export type { RingTangents, VertexTangents } from './bezier';

export interface AssetChild extends LayerChild {
  childType: 'asset';
  objectType: 'asset' | 'image';
  assetId: string;
  position: { x: number; y: number };
  rotation: number;
  scale: number;
  width: number;
  height: number;
  tint: string;
  flipX: boolean;
  flipY: boolean;
  // Every key below is optional and absent means its default (shared/propFields.ts
  // PROP_DEFAULTS), so maps saved before props had them load unchanged on 3.1.
  /** 0..1. Absent = 1. */
  opacity?: number;
  /** Drawn above tokens (editor and table), faded for a token standing under it. Absent = false. */
  overhead?: boolean;
  /** Tinted by the water it stands in (shared/waterMask.ts belowWaterTint); drawn as it is where dry. Absent = false. */
  belowWater?: boolean;
  /** Unclickable on the map; the layer panel and the Unlock menu still reach it. Absent = false. */
  locked?: boolean;
  /** Drops a sun/moon shadow. Absent = true. */
  castsShadow?: boolean;
  /**
   * How tall the prop stands, cells: its sun/moon shadow is as long as a caster that tall
   * throws. Absent = the shadow follows its art, as before. (Not `height`: that is its size.)
   */
  standHeight?: number;
  /** Blocks light and sight along the four edges of its footprint. Absent = false. */
  blocksLight?: boolean;
  /**
   * A round footprint's radius, cells at scale 1 (a rock pillar): it blocks round that ring
   * instead of its four edges, and blocks movement too. Absent = the square footprint.
   */
  footprintRadius?: number;
  /**
   * The painted outline it blocks along, from its pack entry's `footprint.poly`: one ring of at
   * most 12 points as shares of its width and height from its centre (x right, y down, before
   * flips and turning), so it follows any resize. It blocks light, sight and movement round
   * that ring instead of its four edges. A round footprint wins over it. Absent = no outline.
   */
  footprintPoly?: [number, number][];
  /** Stored for table movement, not read yet. Absent = false. */
  blocksMovement?: boolean;
  /** Its own sprite reads lit in the dark, never the cells around it. Absent = false. */
  glows?: boolean;
  /** How the glow burns while `glows` is on. Absent = strength 0.9, steady (`GLOW_DEFAULT`). */
  glow?: { strength: number; animation?: LightAnimation };
  /**
   * An imported picture's file name and its own pixel size, before any downscale for the
   * texture: what the Battlemap sheet names and the grid line-up measures against. Absent on
   * pack assets and on pictures imported before 3.9 (the texture's size stands in).
   */
  imageSource?: { fileName: string; width: number; height: number };
}

/** Flicker or pulse, on a light or a glowing prop. `speed` 0.25..4, 1 = the default pace. */
export interface LightAnimation {
  kind: 'flicker' | 'pulse';
  speed: number;
}

export interface LightChild extends LayerChild {
  childType: 'light';
  color: string;
  /** The dim edge, in cells: where the light ends. */
  radius: number;
  /** The bright edge, in cells: the full-strength core. Always `<= radius`. */
  featherRadius: number;
  intensity: number;
  falloff: 'linear' | 'quadratic';
  position: { x: number; y: number };
  /** Asset child id this light is glued to — moves with it, deleted with it. Authoring convenience only; absent on lights placed free-standing or on old saves. */
  attachedTo?: string;
  // Every key below is optional and absent means its default, so maps saved before them
  // load unchanged on 3.1.
  /** Degrees. Absent, or `angle >= 360`, is a full circle. `direction` 0 = east, clockwise. */
  cone?: { angle: number; direction: number };
  /** Absent = steady. */
  animation?: LightAnimation;
  /** Lights through walls instead of being cut by them. Absent = false. */
  throughWalls?: boolean;
  /** Burns only while `min <= darkness <= max` (the sky's 0..1 darkness). Absent = always. */
  nightOnly?: { min: number; max: number };
  /** A darkness source: subtracts light, blocks sight at its edge. `color` is ignored. Absent = false. */
  darkness?: boolean;
  /** Darkness sources only: darkvision sees through it. Absent = false. */
  darkvisionSees?: boolean;
  /** Whether the light starts on at the table. Absent = true. `visible` stays the editor's switch. */
  tableOn?: boolean;
  /**
   * Burning low while on: a third of the reach, 60 % of the strength, a deep red
   * (`shared/lightEmbers.ts`). The authored fields stay as they are. Kept while the light is
   * off, so switching it back on restores embers. Absent = full fire.
   */
  embers?: boolean;
  /** The light group's name: switching any light in it switches every one. Absent = no group. */
  group?: string;
  /** A cone that spins or sweeps (`shared/lightMotion.ts`); only a cone under 360° moves. Absent = still. */
  motion?: LightMotion;
}

/**
 * How a cone light moves. A spin turns a full circle from the cone's direction at `rpm` turns
 * a minute; a sweep runs between `from` and `to` (degrees, clockwise from `from`) and back at
 * `degPerSec`, easing at both edges. `since` (seconds on the motion clock) anchors the phase:
 * the moment the motion was set, so a beam starts where it pointed then instead of jumping.
 * Absent = anchored at 0 (maps saved before it).
 */
export type LightMotion =
  | { kind: 'spin'; rpm: number; clockwise: boolean; since?: number }
  | { kind: 'sweep'; from: number; to: number; degPerSec: number; since?: number };

/** A door's resolved placement, baked for a player's copy (see `DoorChild.placed`). */
export interface DoorPlacement {
  /** The wall the door resolved onto: a drawn wall's or a cave run's id, '' for a floor-ring edge. */
  wallId: string;
  /** Nothing in reach on the full map: the door is detached there too. Absent = false. */
  detached?: boolean;
  /** The look of that wall, which picks the door's kit, jambs, tint and depth. */
  look: { setId?: string; tint: string; width: number; corner: CornerStyle };
}

export interface DoorChild extends LayerChild {
  childType: 'door';
  /**
   * Standalone wall this door was placed on, or `''` when it is anchored to the
   * floor outline — floor rings are recomputed on every change, so they have no
   * id worth storing. Only a hint either way: `shared/wallResolve.ts` projects
   * the door onto a wall each resolve.
   */
  wallId: string;
  /** Authored intent. Where the door actually sits is resolved, not read from here. */
  position: [number, number];
  /** Authored intent — always re-derived from the resolved wall for rendering. */
  angle: number;
  width: number;
  style: DoorStyle;
  state: DoorState;
  isSecret: boolean;
  /**
   * How far the door stands open when its state is open, degrees: 0 to 180,
   * 180 being folded flat against the wall. Absent = 90.
   */
  openAngle?: number;
  /** Which edge of the opening a single door hangs on, along the wall. Absent = start. */
  hinge?: 'start' | 'end';
  /** Which side of the wall the door swings to: 1 or -1 (see `leafPoses`). Absent = 1. */
  swing?: 1 | -1;
  /**
   * Whether a kit door shows its hinge hardware. Absent = shown on stone and
   * wood, hidden on the cave (`doorShowsHinges`).
   */
  hinges?: boolean;
  /**
   * The jamb closing a cave wall either side of the opening, for every style:
   * 'fit' the fitted pair of rocks, 'one' a single rock, 'none' the bare band
   * end. Absent = 'fit'. Other walls close with their own end caps.
   */
  jamb?: 'fit' | 'one' | 'none';
  /**
   * The door kit a single or double door is built from, whatever its wall is:
   * 'stone' (Fieldstone), 'wood' (Palisade), 'cave' (Cave Ink), or a kit a pack declares,
   * by its id. Absent = the kit of the wall's own set, or no kit when that set has none.
   */
  kit?: 'stone' | 'wood' | 'cave' | (string & {});
  /**
   * Placed free rather than on a wall: the door stands on a piece of wall of its own, its
   * width, at its own angle (see `shared/freestandingDoor.ts`). Absent = false.
   */
  freestanding?: boolean;
  /**
   * A plain opening: an archway (the style stays `archway`, with its occlusion, room
   * binding and wall cut) of which nothing is drawn, so the wall or a cave's rock just
   * stops either side. Absent = false.
   */
  bare?: boolean;
  /**
   * An Opening in a wall whose rock is a kit with cave-mouth pieces: the one laid across it, by its
   * key. Absent = the kit's first of the opening's width. Ignored on any other wall.
   */
  piece?: string;
  /**
   * Table only, never in a file: where the referee resolved this door on the full map, baked into
   * a player's partial copy by the server. A player's copy lacks the walls, floors and rooms the
   * door's pose and look are read from, so a door carrying this is drawn exactly as given:
   * `position` and `angle` are the resolved pose, and no re-snap runs (`shared/wallResolve.ts`).
   */
  placed?: DoorPlacement;
  /** Pack portal texture ID — used when style is 'portal' */
  portalTextureId?: string;
  /** Room on one side of the wall. `null` = exterior, absent = not yet bound. */
  roomA?: string | null;
  /** Room on the other side of the wall. `null` = exterior, absent = not yet bound. */
  roomB?: string | null;
}

/** A rule for crossing an edge, named by the DM per map. */
export interface CrossingKind {
  id: string;
  name: string;
  note?: string;
  /** Refuse a player's move across it (Impassable). */
  blocks: boolean;
}

/**
 * A label drawn on the map — a room name, an area title, a note.
 *
 * Shaped like AssetChild on purpose: position, rotation, scale and a
 * width/height box. Hit testing, bounds and the selection gizmo then work on it
 * unchanged instead of each growing another case.
 */
export interface TextChild extends LayerChild {
  childType: 'text';
  text: string;
  position: { x: number; y: number };
  rotation: number;
  scale: number;
  /** Type size in world units (grid cells), before `scale`. */
  fontSize: number;
  color: string;
  /**
   * Estimated extent in world units, kept on the child so hit testing stays a
   * pure function of the data. Recomputed whenever text, size or backdrop changes.
   */
  width: number;
  height: number;
  /** The preset it was placed with (`shared/labelStyles`). Absent = Custom. */
  style?: LabelStyleId;
  /** Absent = regular. */
  weight?: 'bold';
  /** A contrasting outline round the letters, or a rounded plate behind them. Absent = none. */
  backdrop?: 'halo' | 'pill';
  /** How the lines of a multi-line label line up with each other. Absent = centre. */
  align?: 'left' | 'right';
  /** Shown to player seats at the table. Absent = DM-only. */
  players?: true;
  /**
   * The room or door the label follows: its text comes from the target's name or number and
   * its position is the target's anchor plus `offset`. `position` stays the stored truth;
   * core keeps the two in step (`store/boundLabels`).
   */
  bound?: LabelBinding;
  /** World units from the bound target's anchor to `position`. Only with `bound`. */
  offset?: [number, number];
}

/** The label presets; Custom is the absence of one. */
export type LabelStyleId = 'room-name' | 'door-tag' | 'gm-note' | 'number-pin' | 'callout';

/** What a bound label follows, by id. */
export type LabelBinding = { kind: 'room'; id: string } | { kind: 'door'; id: string };

/** Where a zone sits, in world units (grid cells). */
export type ZoneShape =
  | { kind: 'point'; position: Point }
  | { kind: 'circle'; position: Point; radius: number }
  | { kind: 'rect'; x: number; y: number; width: number; height: number };

/**
 * A DM-authored trigger anchor (scene prep). Zones exist so triggers never
 * reference derived room ids: the id here is a real uuid that survives
 * republish, and the server resolves a point zone to its containing room at
 * prep-load time.
 *
 * Zones are prep, not scenery: drawn only as an editor overlay, never rendered
 * on the game table, stripped from every player-bound document, invisible to
 * fog/lighting, and ignored by room detection.
 */
export interface ZoneChild extends LayerChild {
  childType: 'zone';
  shape: ZoneShape;
  /**
   * S3 token vision — an explore lock. Sight sweeping into this zone still *shows* the
   * party what is there, but it never auto-explores it: the curtained vault stays the DM's
   * to reveal by hand. Circle and rect zones only; a point zone has no area to lock.
   *
   * Absent reads as false, so old maps load unchanged and the schema stays 3.1. Server-side
   * by construction — zones are stripped from every player-bound document.
   */
  blocksAutoExplore?: boolean;
}

/**
 * Ring geometry, authored exactly the way `ShapeChild` authors it: contours,
 * optional curve tangents, an optional baked transform. Sharing the field names
 * is the point — `childTransform`'s rings kind, `hitTest`'s ring bounds and the
 * outline node editor all read these three and need no new branch shapes.
 */
export interface RingGeometry {
  /** index 0 = outer boundary, 1+ = holes. */
  contours: [number, number][][];
  /** Optional curve tangents, indexed like `contours` — see ShapeChild.tangents. */
  tangents?: import('./bezier').RingTangents[];
  transform?: {
    translate: [number, number];
    rotate: number;
    scale: [number, number];
  };
}

/**
 * Legacy: a room the DM drew as a ring child, before rooms became anchored
 * places. Nothing authors these any more and they are not part of `AnyChild`;
 * `store/roomMigration.ts` reads the ones an older file still carries and turns
 * each into a `Room` (anchor = a point inside its ring, same id) on open.
 */
export interface RoomChild extends Omit<LayerChild, 'childType'>, RingGeometry {
  childType: 'room';
}

/**
 * Legacy: the joint between two drawn rooms, a blob straddling both rings.
 * Connections between rooms were dropped with the drawn rooms; the migration
 * removes these on open, and only legacy readers that still meet an unmigrated
 * document (the session server's stored maps) look at them.
 */
export interface ConnectorChild extends Omit<LayerChild, 'childType'>, RingGeometry {
  childType: 'connector';
  kind: 'arch' | 'door';
  state: DoorState;
  isSecret: boolean;
  /** Door styling for `kind:'door'`. An arch is `'archway'` whatever this says. */
  style?: DoorStyle;
  /** Room on one side. `null` = no room there, absent = not yet bound. */
  roomA?: string | null;
  /** Room on the other side. `null` = no room there, absent = not yet bound. */
  roomB?: string | null;
}

export type AnyChild =
  | ShapeChild
  | AssetChild
  | LightChild
  | DoorChild
  | PlateauChild
  | TextChild
  | ZoneChild
  | PathwayChild
  | StairwayChild;

// ---- Room Types ----

/**
 * How a room, an area, a level (or later anything else in the look chain) wants
 * to look. Every key is optional and absent means "inherit from the scope
 * below": room → area → layer style → level → map defaults
 * (`shared/lookScope.ts` is the one resolver).
 *
 * `place` is how much sky light reaches the scope (Outdoor 100 %, Indoor 40 %,
 * Underground 0 %); `shared/regionGrade.ts` reads it.
 */
export interface RoomLook {
  floorTextureId?: string;
  floorTint?: string;
  wallTextureSetId?: string;
  wallTextureTint?: string;
  wallWidth?: number;
  place?: Environment;
}

/**
 * A place on the map. Rooms are authored, not detected: the DM owns the id, the
 * name, the number and a single `anchor` point, and the room's extent is the
 * face of (merged floor − walls − thresholds) that contains the anchor. That is
 * what lets the id survive any edit of the floor or the walls around it.
 *
 * The fields below the line are derived by `store/roomSync.ts` every time the
 * geometry settles and stripped on save, so a file only ever holds intent.
 */
export interface Room {
  /** Permanent: a uuid, or the `room-xxxx` hash a detected room had when its map was migrated. */
  id: string;
  name: string;
  /** Display number and list order. */
  number?: number;
  /** World units, inside the face. */
  anchor: [number, number];
  /** A hand-traced face, for rooms on image-only maps that have no floor to cut. */
  boundary?: [number, number][];
  areaId?: string;
  look?: RoomLook;
  /** Split lineage: the room this one was cut from. The server copies its fog at publish, then strips it. */
  derivedFrom?: string;
  /** Merge lineage: rooms folded into this one. The server ORs their fog at publish, then strips it. */
  mergedFrom?: string[];
  /**
   * Table only, never in a file: a room the player has not earned, sent with no name, number,
   * anchor or notes, only its face and look, because a floor they hold runs through it and must
   * draw as the referee's does. Never a revealed room and never part of the fog.
   */
  standIn?: true;

  // ---- derived at runtime, stripped on save ----
  /** The face the anchor sits in (or `boundary`). Read through `roomFace`. */
  face?: [number, number][];
  centroid?: [number, number];
  area?: number;
  isPathway?: boolean;
  /** The anchor lies on no face; `face` keeps the last one it had. */
  orphaned?: boolean;
  /** Door ids bound to this room. */
  doors?: string[];
}

/** The runtime-only keys of a `Room`, the ones a save strips. */
export const ROOM_RUNTIME_KEYS = ['face', 'centroid', 'area', 'isPathway', 'orphaned', 'doors'] as const;

/** A named group of rooms inside one layer, with its own look. */
export interface RoomArea {
  id: string;
  name: string;
  look?: RoomLook;
}

/** A named group of one or more layers, with its own look. Every layer belongs to exactly one. */
export interface Level {
  id: string;
  name: string;
  look?: RoomLook;
  /** This level's own base ground: null for none. Absent = the map's (`MapSettings.ground`). */
  ground?: BaseGround | null;
  /** How high its ground stands above the map's ground, cells. Absent = 0. */
  height?: number;
}

/**
 * A divider line that cuts room faces apart and blocks nothing: no sight, no
 * movement, no stones. The cheap way to split one open floor into two rooms.
 */
export interface ThresholdSegment {
  id: string;
  points: [number, number][];
}
