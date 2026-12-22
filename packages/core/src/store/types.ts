export * from '../shared/types';
export * from '../shared/prep';
export * from '../shared/world';
export * from '../shared/fogLook';
import type {
  AnyChild,
  BaseGround,
  CrossingKind,
  WallSegment,
  WallEdits,
  WallType,
  WallDirection,
  CornerStyle,
  DoorChild,
  DoorStyle,
  LabelStyleId,
  Level,
  LightChild,
  Room,
  RoomArea,
  RoomLook,
  StairRails,
  ThresholdSegment,
} from '../shared/types';
import type { RoomKey, RoomNote, ScenePrep, TimeOfDay, TriggerDef } from '../shared/prep';
import type { LightPresetId } from './lightPresets';
import type { MapEnvironment } from '../shared/world';
import type { FogLook } from '../shared/fogLook';
import type { Polygon } from '../types/geometry';
import type { WaterBody, WaterLook } from '../shared/waterMask';
import type { MaterialPatch } from '../shared/materialPatch';
import type { WaterPreset } from '../shared/clearWater';

// ─── Map Settings ─────────────────────────────────────────

/** Per-map terrain paint state (splatmap metadata — bitmaps live in store.terrainSplats as binary). */
export interface TerrainData {
  /** Texture ids assigned to splat slots (up to 6). null = unassigned slot. */
  palette: (string | null)[];
  /** World-space AABB of painted terrain, for export bounds. null = nothing painted. */
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /** Global terrain show/hide. Absent = true. */
  visible?: boolean;
  /** Global terrain opacity, 0-1. Absent = 1. */
  opacity?: number;
  /** Soft blending between textures and onto the floor; off is the ragged edge. Absent = off. */
  smoothBlend?: boolean;
}

/** Sentinel activeLayerId for the pinned Terrain row — never a real layer id. */
export const TERRAIN_PANEL_ID = '__terrain__';

/**
 * `MapEnvironment` is the world half — environment type, time palette, natural light,
 * orientation, time mode (`shared/world.ts`). Every field of it is optional, so a map saved
 * before the world clock existed reads as an indoor map on the default palette and nothing
 * about it moves when the campaign's clock does.
 */
export interface MapSettings extends MapEnvironment {
  name: string;
  cellScale: { value: number; unit: string };
  /** The map's mood tint — the base of the grade, "this world in neutral daylight". */
  ambientLight: string;
  /**
   * A tint of its own per time of day, '#rrggbb', in place of `ambientLight` at that time. A
   * time with none, and every map made before these, uses `ambientLight`.
   */
  timeTints?: Partial<Record<TimeOfDay, string>>;
  /** Authored default for the living-fog cloud (D7). Absent ⇒ the shader's own
   * `DEFAULT_FOG_LOOK` (session/client/src/modules/fog/livingFog.ts) — matches every other
   * optional field here, a pre-fog save just reads as never having set one. */
  fogLook?: FogLook;
  /** Optional — absent on maps that never painted terrain (and on pre-terrain saves). */
  terrain?: TerrainData;
  /**
   * A minimum map frame the DM pinned, in cells, anchored at the origin. null/absent — the
   * normal state — measures the frame from content alone (`shared/mapBounds.computeMapFrame`).
   * Nothing clamps to it: drawing past a pinned edge grows the frame out on that side, so
   * the frame always encloses everything drawn.
   *
   * With `locked` it is the map's exact size instead: the frame is this rectangle and never
   * grows, tools stop at its edge, and nothing outside it is drawn, exported or picked. The
   * flag rides on the size so every reader that is handed the size reads the lock with it.
   * Absent on every map made before sized maps, and on every import.
   */
  fixedSize?: { width: number; height: number; locked?: true } | null;
  /**
   * The base ground: what every square of the frame is covered by, under everything drawn.
   * null/absent = none, as on every older map. A level may carry its own (`Level.ground`).
   */
  ground?: BaseGround | null;
  /**
   * 2 once `store/roomMigration.ts` has turned the map's rooms into anchored places
   * (and given it levels). Absent on every older file, which is what runs the migration.
   */
  roomsVersion?: 2;
  /** The room the table starts in by default; the publish dialog preselects it. */
  startingRoomId?: string;
  /**
   * Where the party starts when the table opens there, a point in cells. Optional and
   * unversioned: older readers keep it as an unknown key.
   */
  partyStart?: { x: number; y: number; levelId?: string };
  /** Cells of drop at which a plateau top hides from below; a plateau may override. */
  sightDropCells: number;
  /** The DM's crossing rules, picked by cliff edges and bridges. */
  crossingKinds: CrossingKind[];
  /**
   * The way slope faces point for a plateau saved without its own, degrees on screen (0 right,
   * 90 down). Absent = 60, lower right (`DEFAULT_FACE_DIRECTION`). It never follows the sun.
   * Read only: every new slope plateau stores its own direction.
   */
  faceDirection?: number;
}

/** The map's sight threshold and crossing kinds, as one patch (`setMapRules`). */
export type MapRules = Partial<Pick<MapSettings, 'sightDropCells' | 'crossingKinds'>>;

// ─── Grid ─────────────────────────────────────────────────
export interface GridConfig {
  visible: boolean;
  snapEnabled: boolean;
  snapDivision: 1 | 2 | 3 | 4 | 6 | 8;
}

// ─── Layer Children — re-exported from @/shared/types ─────

// ─── Layers ───────────────────────────────────────────────
export type LayerType = 'dungeon' | 'background' | 'image';

interface BaseLayer {
  id: string;
  name: string;
  type: LayerType;
  visible: boolean;
  locked: boolean;
  opacity: number;
  /**
   * The `Level` this layer belongs to. Every layer has one: a map opened without
   * levels gets a single level holding them all (roomMigration), and a layer added
   * with an id that names no level lands in the active one (`addLayer`).
   */
  levelId: string;
}

// WallSegment — re-exported from @/shared/types (wallType + direction replace blocksLight)

export interface SublayerVisibility {
  floor: boolean;
  grid: boolean;
  walls: boolean;
  /** Text labels; absent means shown (layers saved before the row existed). */
  labels?: boolean;
  /** Zone markers; absent means shown. */
  zones?: boolean;
}

export interface DungeonStyle {
  floorColor: string;
  wallColor: string;
  wallWidth: number;
  lineWidth: number;
  defaultTextureId?: string;
  /**
   * The tint new textured floors start with: the Floor colour last picked in the dock.
   * Absent, a new floor takes the tint of the last textured floor drawn (else white).
   */
  defaultTextureTint?: string;
  edgeTransitionWidth: number;
  showEdgeTransitions: boolean;
  wallTextureSetId?: string;
  wallTextureTint: string;
  /** Corner pieces for the layer's floor outlines and for drawn walls that pin none. Absent = sharp. */
  wallCornerStyle?: CornerStyle;
  /**
   * How far past the authored boundary the floor is PAINTED, in world units.
   * Render only — the boundary itself does not move, so sight, rooms, doors and
   * hit tests are untouched.
   *
   * For a wall drawn as scattered art rather than composed stones (a cave band),
   * the rock straddles the floor edge and hides whatever is under it. Painting
   * the floor to exactly the boundary means any sub-cell shortfall in that art
   * shows as a hairline of void between floor and rock. Letting the paint run on
   * underneath the rock removes the whole class of gap: the worst a shortfall can
   * then reveal is more floor.
   *
   * Undefined or 0 keeps the crisp authored edge, which is what a wall-texture-set
   * layer wants — there the floor edge IS the visible edge.
   */
  floorBleed?: number;
}

/**
 * A named set of children inside one dungeon layer. `merged` means the set
 * behaves as one atomic object (one panel row, always selected whole); a plain
 * group is a folder whose members stay individually editable.
 */
export interface ChildGroupInfo {
  id: string;
  name: string;
  merged?: boolean;
}

export interface DungeonLayer extends BaseLayer {
  type: 'dungeon';
  children: AnyChild[];
  /** Group metadata; membership lives on each child's `groupId`. */
  groups?: ChildGroupInfo[];
  standaloneWalls: WallSegment[];
  mergedFloor: Polygon[] | null;
  style: DungeonStyle;
  sublayerVisibility: SublayerVisibility;
  /**
   * The layer's rooms: authored places (id, name, number, anchor, look). Their faces
   * are derived from the geometry by `syncRooms` and stripped on save.
   */
  rooms?: Room[];
  /** Divider lines that cut room faces apart and block nothing. */
  thresholds?: ThresholdSegment[];
  /** Named groups of this layer's rooms; membership lives on `Room.areaId`. */
  areas?: RoomArea[];
  /**
   * Hand adjustments to the stones of floor-derived walls, keyed by ring index
   * within `mergedFloor`.
   *
   * Standalone walls carry their own edits on the WallSegment. A floor ring has
   * no such object — it is recomputed from the shapes every time — so its edits
   * live here. Keyed by `t` along the ring inside each WallEdits, so they
   * survive the ring being relaid after a vertex moves, the same way a
   * standalone wall's do.
   */
  floorWallEdits?: Record<string, WallEdits>;
  /** The Water brush's mask and look, drawn just above this layer's floors. Absent = dry. */
  water?: WaterBody;
  /** The Material brush's patches, drawn on this layer's floors, under its water. Absent = none. */
  materials?: MaterialPatch[];
  /**
   * Where the layer's painted caves stand open: the areas of the erase strokes that crossed
   * a cave's rock, as rings (outer rings and holes wound opposite ways). A cave edge in or
   * beside one carries no rock and is no wall (caveFloor.ts). Absent = closed all round.
   */
  caveOpenings?: Polygon[];
  /**
   * Where a pack-measured kit's rock was laid: one entry per floor ring or painted cave ring the
   * editor laid it round, and one per plateau cliff run laid with a measured kit of its own,
   * written after each rebuild. Light, sight and movement block along a wall's line instead of
   * along the drawn edge it was laid for (raycaster.ts). Absent = none.
   */
  rockLines?: RockLine[];
}

/** One ring's laid rock (`DungeonLayer.rockLines`). Coordinates in cells, to 2 decimals. */
export interface RockLine {
  /** `cliff`: a plateau cliff run's own rock, which never carries a wall. Absent: a wall's line. */
  kind?: 'cliff';
  /** The drawn outline the rock was laid for, as the walk was given it. */
  edge: [number, number][];
  closed: boolean;
  /** The rock's centre line, one open polyline per laid run; a ring laid whole is one run that ends where it starts. */
  runs: [number, number][][];
  /**
   * Half the rock's width across as it was laid, cells: its face lies this far either side of a
   * run (`clearGap`). Absent on a line saved before it was recorded, and on a cliff's.
   */
  half?: number;
}

export interface BackgroundLayer extends BaseLayer {
  type: 'background';
  backgroundColor: string;
  backgroundTexture: string | null;
  textureScale: number;
  textureTint: string;
  presetLock: boolean;
}

/**
 * A background image layer: a picture to trace over, at the bottom of its level, above the
 * map background. Never in a PNG export or a publish (shared/traceLayer.ts).
 */
export interface ImageLayer extends BaseLayer {
  type: 'image';
  /** The picture's key in `customImages`. */
  imageKey: string;
  /** The file it came from, as the sheet names it. */
  fileName: string;
  /** Map: stretched to the map frame. Original: at the battlemap scale, centred on the frame. */
  fit: 'map' | 'original';
  /**
   * Where Original puts the picture, in cells, instead of centring it at 70 px a cell: a
   * battlemap converted to a trace keeps the place and size it had. Absent before 3.9.
   */
  placement?: { x: number; y: number; width: number; height: number };
}

export type Layer = DungeonLayer | BackgroundLayer | ImageLayer;

// ─── Tools ────────────────────────────────────────────────
export interface LightDefaults {
  color: string;
  radius: number;
  featherRadius: number;
  intensity: number;
  falloff: 'linear' | 'quadratic';
  /** The preset tile last picked in the Lights dock (store/lightPresets.ts). Absent = none. */
  presetId?: LightPresetId;
  // The optional light fields the next light is placed with (see LightChild).
  cone?: LightChild['cone'];
  animation?: LightChild['animation'];
  throughWalls?: boolean;
  nightOnly?: LightChild['nightOnly'];
  darkness?: boolean;
  darkvisionSees?: boolean;
}

export type ToolType =
  | 'select'
  | 'pan'
  | 'rectangle'
  | 'polygon'
  | 'regularPolygon'
  | 'wall'
  | 'door'
  | 'light'
  | 'ruler'
  | 'scatterBrush'
  | 'terrain'
  | 'text'
  | 'zone'
  /** Draws a rectangle floor and the room on it in one gesture. */
  | 'roomRect'
  /** Draws a polygon floor and the room on it in one gesture. */
  | 'roomPolygon'
  /** Draws a threshold (or a wall) across a floor to split a room. */
  | 'divide'
  /** Marks a room by its outline over whatever floor is there: a dragged rectangle or clicked corners. */
  | 'outline'
  /** Draws a plateau: relief raised or sunk over floors or painted terrain. */
  | 'plateau'
  /** The brush, listing water textures first: paints water pieces on the active layer. */
  | 'water'
  /** The brush: paints floor pieces on the active layer ('terrain' and 'water' are the same tool). */
  | 'material'
  /** Draws a path: units laid along a line of clicked nodes. */
  | 'path';

export interface TerrainBrushSettings {
  /** Active palette slot index (0-5). */
  slot: number;
  /** Brush radius in world units (grid cells). */
  radius: number;
  /** Paint opacity/flow per stamp, 0-1. */
  strength: number;
  /** One pass lays the texture at full weight across the brush, whatever the speed and strength. */
  solid: boolean;
  /**
   * Brush tint colour. Like a light's colour, each stroke keeps the tint it
   * was painted with — changing this only affects strokes from here on.
   */
  tintColor: string;
  /** How strongly the tint colours the stroke, 0-1. 0 paints untinted. */
  tintOpacity: number;
}


/** The Water brush: its size, and the look a layer's first water takes. */
export interface WaterToolSettings extends WaterLook {
  /** Brush radius in cells. */
  radius: number;
}

/** The Material brush: what the next stroke paints. */
export interface MaterialToolSettings {
  /** The band set painted with ('GG_Cave_Ink'). */
  material: string;
  /** Brush radius in cells. */
  radius: number;
  smooth: boolean;
  border: boolean;
  /** A stroke paints real floor shapes (pinned to the material's fill and band) rather than a patch. */
  floor: boolean;
  /** A water patch's shore, as the patch stores it (`MaterialPatch.shore`). Absent = the dirt floor. */
  shore?: string;
  /** A water patch's shore width, cells. Absent = its default. */
  shoreWidth?: number;
  /** A water patch's pale shallow line. Absent = off. */
  shallowLine?: boolean;
  /** The height new patches take, cells (`MaterialPatch.height`). Absent = 0. */
  height?: number;
  /**
   * Erase's Rock on cut edge: on, an erase across a cave's rock re-forms the rock round the
   * cut; off (absent), the cut stays open (`DungeonLayer.caveOpenings`).
   */
  rockOnCut?: boolean;
  /** The texture the Terrain entry of the brush paints with. Absent = the first outdoor ground. */
  groundMaterial?: string;
  /** The preset the Water entry of the brush paints next. Absent = by the ground under the stroke (`startingWater`). */
  waterPreset?: WaterPreset;
  /**
   * Strength: the opacity a new piece takes, 0 to 1 (`ShapeChild.opacity`); erasing, how much
   * a pass takes off (below 1 it fades the piece instead of cutting it). Absent = 1.
   */
  strength?: number;
  /**
   * Feather: the share of the brush radius that fades, 0 to 1, painting and erasing alike.
   * 0 is a hard brush. Absent = 0.5 (`FEATHER_DEFAULT`).
   */
  feather?: number;
  /**
   * Paint over rooms: on, a stroke covers whatever is under it. Off (absent), a stroke that
   * starts outside the walled floors is cut to stay outside them, one that starts inside
   * stays inside.
   */
  overRooms?: boolean;
}

/** The three rail entries of the one brush: they differ only in the texture each remembers. */
export type BrushKind = 'material' | 'terrain' | 'water';

/** The Path tool: what the next path is drawn with. */
export interface PathToolSettings {
  /** The path unit, a pack-scoped id; null takes the first installed. */
  pieceId: string | null;
  width: number;
  smoothness: number;
  transitionIn: 'hard' | 'fade' | 'grow';
  transitionOut: 'hard' | 'fade' | 'shrink';
  blocksLight: boolean;
}

/** What the Plateau tool draws next. */
export interface PlateauToolSettings {
  /** Cells, whole, never 0. */
  height: number;
  edge: 'none' | 'slope' | 'cliff';
  /** A cliff's art, as the plateau stores it (`PlateauChild.edgeArt`). Absent = Cave rock. */
  edgeArt?: string;
  /** A painted border's width, cells (`PlateauChild.borderWidth`). Absent = its default. */
  borderWidth?: number;
  /** A slope's face texture, as the plateau stores it (`PlateauChild.faceArt`). Absent = Ground. */
  faceArt?: string;
  /** A slope's face direction, degrees (`PlateauChild.faceDir`). Absent = the map's stored one, else 60. */
  faceDir?: number;
  /** The top's texture, as the plateau stores it (`PlateauChild.topArt`). Absent = Ground. */
  topArt?: string;
  /** Click points (pen) or paint the area with a round brush. Absent = pen. */
  input?: 'pen' | 'brush';
  /** The brush's radius, cells. Absent = 1. */
  brushRadius?: number;
}

export interface ZoneToolSettings {
  mode: 'point' | 'circle' | 'rect';
}

/** What the next label placed by the label tool looks like. */
export interface LabelToolSettings {
  /** World units (grid cells). */
  fontSize: number;
  /** Null takes the active layer's wall colour, so a label matches the ink it sits beside. */
  color: string | null;
  /** The style tile picked in the Labels tab. Absent = Custom. */
  style?: LabelStyleId;
}

/** The Props tool: Stamp and Scatter share the library and these settings. */
export interface ScatterBrushSettings {
  /** Stamp: [the prop]. Scatter: the pool. */
  assetIds: string[];
  stampMode: boolean;
  /** Radians, [0, 2π). Wheel ±15°, right-click +90°, reset on a new pick. */
  stampRotation: number;
  /** 0.25..4. Alt+wheel ×/÷1.1; the dock Scale slider writes it. */
  stampScale: number;
  /** Mirror (F). */
  stampFlipX: boolean;
  /** The tint the next stamp is placed with, set before placing; white places untinted. */
  stampTint: string;
  /** Each stamp re-rolls the next ghost's variant within its family. */
  stampVary: boolean;
  /** 0.5..10. */
  brushRadius: number;
  /** Props per square cell inside the brush, 0.05..1.5. */
  density: number;
  minSpacing: number;
  /** Radians. */
  rotationRange: [number, number];
  scaleRange: [number, number];
  /** Up to 4; empty = untinted. */
  tints: string[];
  randomVariant: boolean;
  avoidOverlap: boolean;
  stayOnFloor: boolean;
  /** Re-roll writes a new one; the same seed replays a stroke exactly. */
  seed: number;
  /** New props go under the layer's existing props. */
  placeUnder: boolean;
  /** A light prop (its pack entry has `light`) comes with its light, attached. Absent = on. */
  addLight: boolean;
}

export interface ToolSettings {
  brushRadius: number;
  regularPolygon: { sides: number };
  wallType: WallType;
  wallDirection: WallDirection;
  /** A wall drawn to another's free end joins it (same set, type and width). Absent = on. */
  wallAutoJoin?: boolean;
  /** Clicked points, or a freehand stroke dragged out. Absent = points. */
  wallDraw?: 'points' | 'freehand';
  /** The width the Wall tool draws its next wall at, cells. Absent = the layer's. */
  wallWidth?: number;
  /** The wall set the Wall tool draws its next wall with, pinned on it. Absent = the layer's. */
  wallSet?: string;
  /** The tint the Wall tool draws its next wall with, pinned on it. Absent = the layer's. */
  wallTint?: string;
  continuousPlacement: boolean;
  lightDefaults: LightDefaults;
  scatterBrush: ScatterBrushSettings;
  doorStyle: DoorStyle;
  doorSecret: boolean;
  doorWidth: number;
  /** A free-standing door's angle, degrees: 0 runs along x, 90 along y. Doors on a wall take the wall's. */
  doorAngle: number;
  /** The Door panel's Freestanding: every click places a door free, never on a wall. Absent = off. */
  doorFreestanding?: boolean;
  /** The Style choice "Opening": new archways are plain openings (`DoorChild.bare`). Absent = off. */
  doorBare?: boolean;
  /** The kit new single and double doors are built from (`DoorChild.kit`). Absent = their wall's. */
  doorKit?: DoorChild['kit'];
  /** The Style choice "Stairs": a click on a plateau's or pit's edge lays a flight of stairs there. Absent = off. */
  doorStairs?: boolean;
  /** The kit new stairs are laid with (`StairSpan.kit`). Absent = the packs' default. */
  stairKit?: string;
  /** How the Stairs style lays a flight: on a raised edge, as a line of nodes, or as a spiral. Absent = edge. */
  stairShape?: 'edge' | 'line' | 'spiral';
  /** The step depth new stairs take, cells (`StairLook.step`). Absent = the kit's own. */
  stairStep?: number;
  /** The shade new stairs take, 0 to 1 (`StairLook.shade`). Absent = automatic. */
  stairShade?: number;
  /** How far along new stairs the shade reaches, 0 to 1 (`StairLook.shadeLength`). Absent = all of it. */
  stairShadeLength?: number;
  /** The step shadow new stairs take, 0 to 1 of a step (`StairLook.stepShadow`). Absent = the kit's painted size. */
  stairStepShadow?: number;
  /** How far round a new spiral turns, degrees. Absent = SPIRAL_SWEEP. */
  stairSpiralSweep?: number;
  /** A new spiral's inner radius, cells. Absent = a third of its outer radius, at least half a cell. */
  stairSpiralInner?: number;
  /** Where a new line or spiral of stairs leads. Absent = it stays on its level. */
  stairLeadsTo?: 'above' | 'below';
  /** The railings new stairs drawn as a line take (`StairwayChild.rails`). Absent = none. */
  stairRails?: StairRails;
  /** The floor blend new stairs drawn as a line take, steps (`StairwayChild.blend`). Absent = 1. */
  stairBlend?: number;
  /** New stairs drawn as a line on level ground go up from their first node (`StairwayChild.rises`). Absent = down. */
  stairRises?: boolean;
  /** How much of new stairs leading to another level shows on their own level, 0 to 1 (`StairwayChild.shown`). Absent = automatic. */
  stairShown?: number;
  /** The entrance piece new cave mouths are laid with, by its place among its kit's of that width. Absent = the first. */
  entranceVariant?: number;
  terrainBrush: TerrainBrushSettings;
  water: WaterToolSettings;
  material: MaterialToolSettings;
  path: PathToolSettings;
  zone: ZoneToolSettings;
  label: LabelToolSettings;
  /** The Floor panel's defaults for new floors. Absent: full opacity, the layer's band. */
  floorOpacity?: number;
  floorEdgeBand?: string | null;
  /** The height new floors take, cells (`ShapeChild.height`). Absent = 0. */
  floorHeight?: number;
  /**
   * The Floor panel's Walls: the wall set a new floor is walled with (pinned on it), or
   * null/absent for None, which draws a ground piece with no wall at all.
   */
  floorWalls?: string | null;
  /** The Floor tool's Clear water fill: the next floor is a clear water ground piece. Absent = a floor of its texture. */
  floorClearWater?: boolean;
  /** How many step rings new floors take (`ShapeChild.steps`). Absent or 0 = none. */
  floorSteps?: number;
  /** Each new floor's step width, cells. Absent = the steps' default. */
  floorStepWidth?: number;
  /** Absent on settings saved before the plateau tool: its defaults. */
  plateau?: PlateauToolSettings;
}

export interface ToolsSlice {
  activeTool: ToolType;
  eraseMode: boolean;
  /** Wall/path chains commit as Catmull-Rom curves through the clicked anchors. */
  curveMode: boolean;
  /**
   * The Terrain brush's Fill, armed by its button: the next map click floods the floor
   * there. 'miss' is armed still, after a click that found no floor.
   */
  terrainFill: 'off' | 'armed' | 'miss';
  /** The Floor panel's Mode: the floor tools draw floors, or carve the shape out of them. */
  floorMode: 'draw' | 'carve';
  settings: ToolSettings;
  /**
   * Wall whose composed sprite nodes are exposed for hand-editing (GitHub #19).
   * Null means nodes are hidden, which is the default — they are a finishing
   * tool, not something to trip over while drawing.
   */
  nodeEditWallId: string | null;
  /**
   * Primary selected node within that wall, keyed by spine position. Keyboard
   * adjustments act on this one.
   */
  selectedNodeT: number | null;
  /**
   * Every node in the selection, including the primary. Shift-click adds and
   * removes; dragging any of them moves the whole set by the same delta.
   * Empty exactly when `selectedNodeT` is null.
   */
  selectedNodeTs: number[];
  /**
   * Shape whose floor outline is exposed for vertex editing. Handles are drawn
   * on the MERGED outline this shape belongs to, not on the shape's own ring,
   * so a hallway made of several rectangles is edited as the one outline the
   * DM actually sees.
   */
  shapeNodeEditId: string | null;
  /** Vertex index within that outline currently selected. */
  selectedVertex: number | null;
  /** The picked path whose nodes are out for editing (node mode); null when none is. */
  pathNodeEditId: string | null;
}

// ─── Selection ───────────────────────────────────────────
export interface ChildClipboard {
  children: AnyChild[];
  /** Drawn walls copied with the doors that hang on them. Absent on an older clipboard. */
  walls?: { wall: WallSegment; doors: DoorChild[] }[];
}

export interface SelectionSlice {
  selectedIds: string[];
  hoveredId: string | null;
  /**
   * How many objects stand under the pointer while Select hovers (`crowdCount`): the hint offers
   * "4 here, right-click to pick" past one. Absent or 0 when nothing is counted.
   */
  hoverCount?: number;
  /**
   * The rock (a cliff's art, or a wall's set) of the edge the Door tool's Opening last hovered, when
   * an Opening there lays a cave-mouth piece: the dock's Kit tiles and Width follow it. Absent once
   * the pointer is on an edge that lays none.
   */
  hoverMouthKit?: string;
  clipboard: ChildClipboard | null;
  selectedRegion: [number, number][][] | null;
}

// ─── UI ───────────────────────────────────────────────────

/** Suggest's proposals for one layer. */
export interface RoomSuggestions {
  layerId: string;
  rooms: Room[];
  /**
   * The divide lines Suggest would add where a floor narrows. The ghosts were found with
   * these; taking one away finds them again from the lines left. Accepting adds them first.
   */
  divides?: ThresholdSegment[];
  /** Where the ghosts the DM took away stood: finding the ghosts again leaves these out. */
  rejected?: [number, number][];
}

export interface UISlice {
  activeLayerId: string;
  expandedLayerIds: string[];
  canUndo: boolean;
  canRedo: boolean;
  clipperReady: boolean;
  focusMode: 'auto' | 'manual' | 'fullscreen';
  /** Room whose boundary is drawn highlighted on the canvas (RoomPanel hover/select). */
  highlightedRoomId: string | null;
  /**
   * Layer-panel child-group expand overrides, keys "layerId:childType" —
   * deviations from the per-type default (see isChildGroupExpanded).
   * View state: not persisted, not undoable.
   */
  childGroupOverrides: string[];
  /** One-shot scroll-into-view marker for a layer-panel child row. */
  revealChildId: string | null;
  /**
   * Alt-click-eye "solo" state — not persisted, not undoable (same tier as
   * activeLayerId). A render-only override: it never writes a layer's own
   * `visible` flag. Consumers gate on `isLayerEffectivelyVisible` (see
   * store/selectors.ts) instead of reading `layer.visible` directly.
   */
  solo: { layerId: string } | null;
  /**
   * The time of day the Editor previews the map's light at — local, never persisted and never
   * sent anywhere. A map carries no time of its own; the campaign does, at the Table.
   */
  previewTime: TimeOfDay;
  /**
   * Whether the authored room/connector ink is drawn while neither authoring tool is
   * held (canvas/src/canvas/roomConnectorOverlay.ts). Same tier as `grid.visible`: a
   * view preference, not persisted, not undoable, never serialized — the DM turning
   * the loops off to look at their art is not an edit to the map.
   *
   * It governs the idle case only. The room and door tools force the ink back on
   * for as long as they are held, because drawing a room you cannot see is not a thing
   * anyone asked for.
   */
  roomOverlayVisible: boolean;
  /**
   * The level the editor is showing. `activeLayerId` always belongs to it: switching
   * level selects its first layer, selecting a layer switches to its level.
   */
  activeLevelId: string;
  /** What the room overlay writes on each room. Persisted as a view preference. */
  roomLabels: 'off' | 'numbers' | 'both';
  /**
   * Suggest's proposals, shown as ghosts until accepted or dismissed, with the layer
   * they were made on: accepting adds them there, whatever layer is active by then.
   * Never saved.
   */
  roomSuggestions: RoomSuggestions | null;
  /**
   * The room the Outline tool is drawing for (its card's Outline it): the next outline
   * becomes this room's instead of a new one. Cleared when the outline lands or the tool
   * goes. View state: never saved, never undoable.
   */
  outlineRoomId: string | null;
  /** Whether the rooms list sheet is open. Persisted as a view preference. */
  roomsSheetOpen: boolean;
  /** The room whose key the sheet is showing; null shows the list. */
  roomsSheetRoomId: string | null;
  /** What the Divide tool writes: a threshold, or a real wall. Persisted as a view preference. */
  dividerMode: 'threshold' | 'wall';
  /** Whether a drawn room gets stones round its floor. Persisted as a view preference. */
  roomWalls: 'with' | 'none';
  /**
   * A Divide stroke that cut one room's face in two, waiting for the split dialog to
   * say which half keeps the id. Set by the Divide tool, cleared by the dialog
   * (commit or cancel). View state: never saved, never undoable.
   */
  pendingSplit: PendingSplit | null;
  /**
   * Fade every overhead prop and let clicks reach what is under it. Persisted as a
   * view preference; never saved with the map.
   */
  seeUnderOverhead: boolean;
  /** Hide every label in the editor's view (the View menu). Never saved with the map; the table and exports keep them. */
  labelsHidden: boolean;
  /**
   * What a marquee picks: every kind, or only the active dock tab's kinds. Persisted as a
   * view preference; never saved with the map.
   */
  marqueeFilter: 'all' | 'tab';
  /** The props browser is replacing these props; null when it is not. View state. */
  propReplaceIds: string[] | null;
  /**
   * Another level drawn greyed under the one on show, at `opacity`, to line the two up.
   * View state: never saved, exported or published, and nothing on it can be picked.
   */
  compare: { levelId: string; opacity: number } | null;
}

/** A Divide cut across one room's face: the threshold and the two faces it makes, larger first. */
export interface PendingSplit {
  layerId: string;
  roomId: string;
  threshold: ThresholdSegment;
  halves: [[number, number][], [number, number][]];
}

// ─── Assets ───────────────────────────────────────────────
export interface AssetEntry {
  id: string;
  name: string;
  url: string;
  thumbnailUrl: string;
  cellWidth: number;
  cellHeight: number;
}

export interface AssetCategory {
  id: string;
  label: string;
  assets: AssetEntry[];
}

export interface AssetManifest {
  categories: AssetCategory[];
}

export interface AssetsSlice {
  manifest: AssetManifest | null;
  loadedCategories: string[];
  recentlyUsed: string[];
  /** Starred props, the DM's not the map's (persisted per browser like the recents). */
  favourites: string[];
  customImages: Record<string, string>;
}

// ─── Terrain splat bitmaps ───────────────────────────────
/**
 * PNG-encoded splat bitmaps, held as binary Blobs outside the serialized
 * document. Base64 for the .mapbuilder format is produced in the save worker
 * at save time — data URLs of the splats never exist on the main thread.
 */
export interface TerrainSplatsSlice {
  /** Index = splatmap (weights 0-1, tint layer 2). null = blank/never painted. */
  pngs: [Blob | null, Blob | null, Blob | null];
  /** Bumped on every write — change detection for autosave and the renderer. */
  rev: number;
}

// ─── Packs (Asset Pack Management) ───────────────────────
export interface PackSummary {
  packId: string;
  name: string;
  version: string;
  sizeBytes: number;
  bundled: boolean;
  installedAt: number;
}

export interface PackUpdateInfo {
  packId: string;
  currentVersion: string;
  availableVersion: string;
}

/**
 * An update the DM has started, and how it ended.
 *
 * One field rather than three (running / result / error) because those three states are
 * mutually exclusive and separate fields let them contradict — a stale success line
 * sitting under a failed retry. One pack updates at a time in this UI, so one slot holds.
 */
export interface PackUpdateState {
  packId: string;
  status: 'running' | 'done' | 'error';
  /** status 'done': what actually came down the wire, the point of the whole exercise. */
  changedFiles?: number;
  downloadedBytes?: number;
  version?: string;
  /** status 'error': what happened, in words a DM mid-session can act on. */
  message?: string;
}

export interface PacksSlice {
  installedPacks: PackSummary[];
  availableUpdates: PackUpdateInfo[];
  isChecking: boolean;
  /** Why the last update check got no answer (the index unreachable or erroring), or null. */
  updateCheckError: string | null;
  activeUpdate: PackUpdateState | null;
}

// ─── Maps (Multi-Map Persistence) ────────────────────────
export interface MapMeta {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  gridSize: { width: number; height: number };
  layerCount: number;
  /** A small JPEG of the map as of its last save, for its card. Absent until one is taken. */
  thumbnail?: Blob;
}

export interface MapsSlice {
  mapIndex: MapMeta[];
  activeMapId: string | null;
  isMapSwitching: boolean;

  loadMapIndex: () => Promise<void>;
  saveCurrentMap: () => Promise<void>;
  loadMap: (id: string) => Promise<void>;
  createNewMap: (name?: string) => Promise<string>;
  deleteMap: (id: string) => Promise<void>;
  renameMap: (id: string, name: string) => Promise<void>;
  duplicateMap: (id: string) => Promise<string>;
}

// ─── Command Pattern Types ────────────────────────────────
export interface Command {
  execute(): void;
  undo(): void;
  readonly label: string;
  /**
   * The command changes dungeon geometry, so rooms and door→room bindings are
   * no longer valid. `undoManager` re-derives both right after execute/undo,
   * which keeps the binding inside the same undo entry as the geometry.
   */
  readonly affectsRooms?: boolean;
  /**
   * Commands with the same key, executed within the undo manager's window of each other,
   * fold into one undo entry (a run of arrow nudges on one selection).
   */
  readonly coalesceKey?: string;
  /** Takes `next` (already executed) into this entry; false when it will not. */
  merge?(next: Command): boolean;
  /**
   * A layer or level step: its undo entry also restores the active layer and the level
   * on show (what was active before on undo, what was active at undo time on redo).
   */
  readonly restoresUi?: boolean;
}

// ─── Serialization ────────────────────────────────────────
export interface SerializedMapData {
  version: '2.0' | '3.0' | '3.1' | '3.2' | '3.3' | '3.4' | '3.5' | '3.6' | '3.7' | '3.8' | '3.9' | '3.10' | '3.11' | '3.12' | '3.13' | '3.14';
  mapSettings: MapSettings;
  grid: Pick<GridConfig, 'visible' | 'snapDivision'>;
  layers: Layer[];
  customImages: Record<string, string>;
  /**
   * DM-authored scene prep (triggers). Absent until the DM authors some — a
   * prep-less document leaves the server's stored prep untouched on republish,
   * while `{ triggers: [] }` explicitly clears it. Stripped from every
   * player-bound document by the session server.
   */
  prep?: ScenePrep;
  /**
   * The map's levels. Absent on files from before levels existed; the room migration
   * gives those one level holding every layer.
   */
  levels?: Level[];
  /**
   * The map's confining rectangle (shared/mapBounds.computeMapFrame), stamped on by the
   * session server when it redacts a document for a player: the fog has to cover the
   * *full* map's frame, and a player's layers no longer measure it. Absent on authored
   * files and on the DM's copy — both can measure their own.
   */
  frame?: { minX: number; minY: number; maxX: number; maxY: number } | null;
  /**
   * Ground in no walled floor, per level: the frame minus the walled floors, as rings (outer
   * rings and holes). Stamped on a player's copy by the session server once the seat knows
   * any outdoor cell. Absent on authored files and on the DM's copy.
   */
  openGround?: { levelId: string; rings: [number, number][][] }[];
  /**
   * Stamped by the session server when the client asks for `?images=external`:
   * the keys of the images it left out of `customImages`, each fetchable as
   * binary from `GET /api/maps/:sceneId/images/:key`. Never present in files.
   */
  imageKeys?: string[];
}

// ─── Top-Level Store ──────────────────────────────────────
export interface MapBuilderStore {
  mapSettings: MapSettings;
  grid: GridConfig;
  layers: Layer[];
  /** Named groups of layers, each with its own look. Never empty. */
  levels: Level[];
  tools: ToolsSlice;
  ui: UISlice;
  assets: AssetsSlice;
  selection: SelectionSlice;
  packs: PacksSlice;
  terrainSplats: TerrainSplatsSlice;

  // maps state
  mapIndex: MapMeta[];
  activeMapId: string | null;
  isMapSwitching: boolean;

  /** Scene prep for the open map. null until the DM authors some (see SerializedMapData.prep). */
  prep: ScenePrep | null;

  /**
   * Per-layer counter bumped when a pack texture a floor bake needed lands
   * after the bake ran (file import resolves textures after loadFromFile;
   * CDN install-by-need is slower still). Rides into the render key so the
   * bake re-runs. Session-local — never serialized into map files.
   */
  floorTextureEpochs: Record<string, number>;

  // mapSettings actions
  setMapName: (name: string) => void;
  setFixedSize: (size: MapSettings['fixedSize']) => void;
  setMapGround: (ground: MapSettings['ground']) => void;
  setCellScale: (scale: MapSettings['cellScale']) => void;
  setAmbientLight: (color: string) => void;
  /** One time of day's own tint; null takes it away, so the time uses `ambientLight` again. */
  setTimeTint: (time: TimeOfDay, color: string | null) => void;
  setFogLook: (look: FogLook | undefined) => void;
  setEnvironmentSettings: (patch: Partial<MapEnvironment>) => void;
  setMapRules: (patch: MapRules) => void;
  setTerrainData: (patch: Partial<TerrainData>) => void;
  setTerrainSplats: (pngs: [Blob | null, Blob | null, Blob | null]) => void;

  // grid actions
  setGridVisible: (visible: boolean) => void;
  setSnapEnabled: (enabled: boolean) => void;
  setSnapDivision: (division: GridConfig['snapDivision']) => void;

  // layer actions
  addLayer: (layer: Layer) => void;
  removeLayer: (id: string) => void;
  reorderLayers: (fromIndex: number, toIndex: number) => void;
  updateLayer: (id: string, patch: Partial<Layer>) => void;

  // child CRUD actions
  /** Appends the child, or inserts it at `index` (placing under, an undone delete). */
  addChild: (layerId: string, child: AnyChild, index?: number) => void;
  bumpFloorTextureEpoch: (layerId: string) => void;
  removeChild: (layerId: string, childId: string) => void;
  reorderChild: (layerId: string, fromIndex: number, toIndex: number) => void;
  /**
   * Reorders `children` to `ids`: unknown ids are ignored, and a child missing from
   * `ids` keeps its index. Z-order edits go through `ChildOrderCommand`.
   */
  setChildOrder: (layerId: string, ids: string[]) => void;
  updateChild: (layerId: string, childId: string, patch: Partial<AnyChild>) => void;
  recomputeMergedFloor: (layerId: string) => void;

  // wall actions (sublayer detail)
  /** Appends the wall, or inserts it at `index` (an undone delete going back where it was). */
  addWall: (layerId: string, wall: WallSegment, index?: number) => void;
  removeWall: (layerId: string, wallId: string) => void;
  updateWall: (layerId: string, wallId: string, updates: Partial<WallSegment>) => void;
  setFloorWallEdits: (layerId: string, ringKey: string, edits: WallEdits | undefined) => void;

  // room actions — raw writes; edits go through the room commands (store/commands.ts)
  setRooms: (layerId: string, rooms: Room[]) => void;
  /** Merges `patch` into one room; a key set to `undefined` is removed. */
  updateRoom: (layerId: string, roomId: string, patch: Partial<Room>) => void;
  setThresholds: (layerId: string, thresholds: ThresholdSegment[]) => void;
  setAreas: (layerId: string, areas: RoomArea[]) => void;

  // level actions — raw writes; edits go through the level commands
  /** Appends the level, or inserts it at `index`. */
  addLevel: (level: Level, index?: number) => void;
  removeLevel: (levelId: string) => void;
  updateLevel: (levelId: string, patch: { name?: string; look?: RoomLook; ground?: BaseGround | null; height?: number }) => void;
  setLayerLevel: (layerId: string, levelId: string) => void;
  /** Moves the level at `from` to `to` in the level order. */
  reorderLevel: (from: number, to: number) => void;

  // tool actions
  setActiveTool: (tool: ToolType) => void;
  setEraseMode: (enabled: boolean) => void;
  setTerrainFill: (fill: ToolsSlice['terrainFill']) => void;
  setFloorMode: (mode: ToolsSlice['floorMode']) => void;
  setCurveMode: (enabled: boolean) => void;
  updateToolSettings: (patch: Partial<ToolSettings>) => void;
  updateLightDefaults: (patch: Partial<LightDefaults>) => void;
  updateScatterBrushSettings: (patch: Partial<ScatterBrushSettings>) => void;
  updateTerrainBrushSettings: (patch: Partial<TerrainBrushSettings>) => void;
  setNodeEditWall: (wallId: string | null) => void;
  selectNode: (t: number | null) => void;
  toggleNodeSelection: (t: number) => void;
  setShapeNodeEdit: (shapeId: string | null) => void;
  selectVertex: (index: number | null) => void;

  // ui actions
  setActiveLayerId: (id: string) => void;
  toggleExpandedLayerId: (layerId: string) => void;
  setClipperReady: (ready: boolean) => void;
  setFocusMode: (mode: UISlice['focusMode']) => void;
  setHighlightedRoomId: (roomId: string | null) => void;
  toggleChildGroup: (key: string) => void;
  setRevealChildId: (id: string | null) => void;
  toggleSoloLayer: (id: string) => void;
  /** Drops solo bookkeeping without touching any layer's visibility. */
  clearSolo: () => void;
  setPreviewTime: (time: TimeOfDay) => void;
  setRoomOverlayVisible: (visible: boolean) => void;
  /** Shows a level; selects its first layer when the active one is elsewhere. */
  setActiveLevelId: (levelId: string) => void;
  setRoomLabels: (labels: UISlice['roomLabels']) => void;
  setRoomSuggestions: (suggestions: RoomSuggestions | null) => void;
  setRoomsSheetOpen: (open: boolean) => void;
  setRoomsSheetRoomId: (roomId: string | null) => void;
  setDividerMode: (mode: UISlice['dividerMode']) => void;
  setRoomWalls: (walls: UISlice['roomWalls']) => void;
  setPendingSplit: (split: PendingSplit | null) => void;
  setSeeUnderOverhead: (on: boolean) => void;
  setLabelsHidden: (hidden: boolean) => void;
  setMarqueeFilter: (filter: UISlice['marqueeFilter']) => void;
  setPropReplaceIds: (ids: string[] | null) => void;
  setCompare: (compare: UISlice['compare']) => void;

  // asset actions
  trackRecentUse: (assetId: string) => void;
  /** Stars a prop, or unstars it. */
  toggleFavourite: (assetId: string) => void;
  setManifest: (manifest: AssetManifest) => void;
  markCategoryLoaded: (categoryId: string) => void;
  addCustomImage: (id: string, base64: string) => void;
  removeCustomImage: (id: string) => void;

  // sublayer visibility actions
  setSublayerVisibility: (layerId: string, sublayer: keyof SublayerVisibility, visible: boolean) => void;

  // background actions
  setBackgroundTexture: (layerId: string, url: string | null) => void;
  setBackgroundLocked: (layerId: string, locked: boolean) => void;

  // selection actions
  setSelectedIds: (ids: string[]) => void;
  setHoveredId: (id: string | null) => void;
  setHoverCount: (n: number) => void;
  setHoverMouthKit: (kit: string | undefined) => void;
  setSelectedRegion: (region: [number, number][][] | null) => void;
  setClipboard: (clipboard: ChildClipboard | null) => void;

  // packs actions
  setInstalledPacks: (packs: PackSummary[]) => void;
  refreshInstalledPacks: () => void;
  installPackFromFile: (file: import('./packIO').PackFile) => Promise<import('./packIO').PackFileInstall>;
  setAvailableUpdates: (updates: PackUpdateInfo[]) => void;
  setIsChecking: (checking: boolean) => void;
  checkForPackUpdates: () => Promise<void>;
  installPack: (packId: string) => Promise<void>;
  updatePack: (packId: string) => Promise<void>;
  dismissUpdateResult: () => void;
  uninstallPack: (packId: string) => Promise<void>;

  // maps actions
  loadMapIndex: () => Promise<void>;
  saveCurrentMap: () => Promise<void>;
  loadMap: (id: string) => Promise<void>;
  createNewMap: (name?: string) => Promise<string>;
  deleteMap: (id: string) => Promise<void>;
  renameMap: (id: string, name: string) => Promise<void>;
  duplicateMap: (id: string) => Promise<string>;

  // prep actions
  upsertTrigger: (trigger: TriggerDef) => void;
  removeTrigger: (triggerId: string) => void;
  upsertNote: (note: RoomNote) => void;
  removeNote: (noteId: string) => void;
  setRoomKey: (roomId: string, key: RoomKey | null) => void;

  // bulk / serialization
  loadFromFile: (data: SerializedMapData, splatPngs?: [Blob | null, Blob | null, Blob | null]) => void;
  /** Rename pre-naming-era "Asset" children from the catalog (read-boundary shim). */
  applyAssetNameShim: () => void;
  normalizeChildGroups: () => void;
  getSerializableState: () => SerializedMapData;
  resetToDefault: () => void;
}
