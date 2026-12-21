import { Container, Graphics } from 'pixi.js';
import type { Point } from '../../types/geometry';
import { isDoubleClick, type DrawingTool, type PreviewShape } from './DrawingTool';
import type { DoorChild, DungeonLayer, WallSegment } from '../../store/types';
import type { DoorStyle } from '../../shared/types';
import { nextAuthoredName } from '../../shared/authoredName';
import { projectPointOntoLineSegment, snapToNearestWall, type WallSnapResult } from '../../shared/wallSnap';
import { floorEdgeOpenSpans, mouthBridges, MOUTH_REACH } from '../../shared/caveFloor';
import { nearestMouthWidth, wallMouths, wallMouthWidths } from '../../assets/caveWallKit';
import { isMeasuredBandSet } from '../../assets/packCatalog';
import { clearGap, ROCK_FACE_REACH } from '../../shared/rockLines';
import {
  doorWallId,
  polylineLength,
  projectDoorOnto,
  resolveDoors,
  resolveWalls,
  seamBridgeWall,
  type ResolvedWall,
} from '../../shared/wallResolve';
import { renderResolvedDoor } from '../doorRenderer';
import { isKitStyle } from '../../assets/doorKits';
import { freePiece } from '../../shared/freestandingDoor';
import { isOpening, minDoorWidth, spanBetweenWalls, type DoorSpan } from '../../shared/doorSpan';
import { edgeStyles, ringStyles, wallWidthOf } from '../../shared/wallLook';
import { layerDrawStyle, layerLevelLook, wallSetOf } from '../levelLook';
import { bindDoorToRooms } from '../../shared/roomBinding';
import { DOOR_MIN_HIT_RADIUS as MIN_HIT_RADIUS } from '../hitTest';
import {
  AddChildCommand,
  AddWallCommand,
  CompositeCommand,
  UpdateChildCommand,
  createChildRemovalCommand,
} from '../../store/commands';
import { undoManager } from '../../store/undoManager';
import { useStore } from '../../store/store';
import { findDoorway, isOwnPiece, overDoorway } from '../../shared/doorwaySeal';
import { doorwayEditCommand, ownPieceMoveCommand, revertDoorwayLive, writeDoorwayLive } from '../../store/doorwayCommands';
import { notify } from '../../shared/notify';
import { blockedLayerReason, noEditableLayerMessage, resolveEditableLayer } from './layerGuard';
import { entranceAt, entranceFootprint, entranceSpanAt, stairSpanAt, stairsAt, type StairPlan } from '../../shared/stairPlace';
import type { CliffEntrance, PlateauChild, StairSpan } from '../../shared/types';
import { entrancePick, entranceSelectionId, stairsPick, stairsSelectionId } from '../../store/selectionResolve';
import { kitStep, stairKitFor, stepPiece } from '../../assets/stairKits';
import { drawStairs, entranceVariants, entranceWidths, withMouth } from '../plateauRenderer';
import { floorFlightLength, inShownFlight, spanFlight, spiralFromDrag, spiralNodes, SPIRAL_SWEEP, stairwayShape, type Flight } from '../../shared/flights';
import { stairFlights, stairwaysOf } from '../../shared/plateaus';
import { drawFlightGhost } from '../stairs/stairRenderer';
import { stairwayFlightOn } from '../stairs/resolvedFlight';
import { levelToward } from '../../store/stairwayCommands';
import { copyTargetLayer } from '../../store/levelLayers';
import { levelOf } from '../../shared/lookScope';
import type { StairLook, StairSpiral, StairwayChild } from '../../shared/types';
import { previewMarks, previewSentence, type DoorRefusal, type PreviewMarks } from './doorPreview';
import { blockingLinesOf } from '../lighting/raycaster';
import { JOIN_REACH } from '../../shared/doorwayJoins';


/**
 * H7: a fixed world-unit threshold giving ~1.5 grid cells of snap range. World
 * coords are 1 unit = 1 grid cell, so it holds at any zoom. Placement snapping
 * and drag re-anchoring share it — a door lands where it would be dragged to.
 */
const SNAP_THRESHOLD = 1.5;

/**
 * A pointer this near a wall is on it: the door runs along it before anything else is tried.
 * The raw pointer also counts as on a wall anywhere over its drawn width, if that is wider.
 */
const ON_WALL_REACH = 0.25;

/**
 * How near any wall a placement click has to be to hang the door along it once no span
 * was found. Far less than `SNAP_THRESHOLD`: in a corridor every cell lies within 1.5
 * cells of a wall, so at that reach a door could only ever run along a corridor.
 */
const ALONG_REACH = 0.5;

/** How far from a cave's edge its rock reaches, cells: a click on the rock hangs the door along the edge. */
const CAVE_ROCK_REACH = 0.6;

/** The widest gap a door spans by itself, cells, whatever the Width setting: the Width's own top (4). */
const MIN_SPAN = 4;

/**
 * Where a placement click puts its door, in order: across a cave's opening or an erased
 * mouth the pointer is over; else along the wall the raw (unsnapped) pointer is over, within
 * the larger of `ON_WALL_REACH` and half the wall's drawn width, at the snapped point's place
 * along it; else along a wall the snapped point is on (`ON_WALL_REACH`); else across the gap between two walls (`spanBetweenWalls`, as wide
 * as the gap, up to the larger of `MIN_SPAN` and the Width setting); else along any wall
 * within `ALONG_REACH`; else along a drawn wall within `SNAP_THRESHOLD`; else free on open
 * floor. "Along" only takes a wall long enough for the style's narrowest door: a shorter
 * one (one edge of a curved floor ring) falls through to the next step. With the Door
 * panel's Freestanding on, always free: the door stands wherever it is placed.
 */
type Placement =
  | { kind: 'along'; snap: WallSnapResult }
  | { kind: 'span'; span: DoorSpan }
  | { kind: 'bridge'; wall: ResolvedWall }
  | { kind: 'free' };

function placementAt(point: Point, walls: ResolvedWall[], layer: DungeonLayer, raw: Point = point): Placement {
  const settings = useStore.getState().tools.settings;
  if (settings.doorFreestanding) return { kind: 'free' };
  const at: [number, number] = [point.x, point.y];
  const style = settings.doorStyle ?? 'single';
  // Over a cave's opening into another floor, the door stands on the line across it, from one
  // wall end exactly to the other, as a door saved there resolves.
  const bridge = seamBridgeWall(layer, at, '');
  if (bridge) {
    const width = polylineLength(bridge.points);
    if (width >= minDoorWidth(style, settings.doorBare) - WIDTH_EPSILON && width <= Math.max(MIN_SPAN, settings.doorWidth || 1)) return { kind: 'bridge', wall: bridge };
  }
  // Over an erased mouth, the door stands across it, edge to edge.
  const mouth = mouthSpanAt(at, layer, walls, minDoorWidth(style, settings.doorBare), Math.max(MIN_SPAN, settings.doorWidth || 1));
  if (mouth) return { kind: 'span', span: mouth };
  const holds = walls.filter((w) => polylineLength(w.points) >= minDoorWidth(style, settings.doorBare) - WIDTH_EPSILON);
  const along = (list: ResolvedWall[], reach: number): Placement | null => {
    const snap = snapToNearestWall(at, list, reach);
    return snap ? { kind: 'along', snap } : null;
  };
  // The raw pointer over a wall's drawn body is on that wall, however far the grid snap moved
  // it: the door runs along the wall nearest the pointer, stepping with the snapped point.
  const rawAt: [number, number] = [raw.x, raw.y];
  let over: { wall: ResolvedWall; distance: number } | null = null;
  for (const w of holds) {
    // A floor edge's drawn width is its ring's or room's, not the resolved wall's own field.
    const hit = snapToNearestWall(rawAt, [w], Math.max(ON_WALL_REACH, wallWidthOf(wallSetOf(w, layer), layer.style.wallWidth) / 2));
    if (hit && (!over || hit.distance < over.distance)) over = { wall: w, distance: hit.distance };
  }
  const overSnap = over && snapToNearestWall(at, [over.wall], Infinity);
  if (overSnap) return { kind: 'along', snap: overSnap };
  // A cave's rock lies out from its edge, so a click on the rock is a click on that wall.
  const onWall = along(holds, ON_WALL_REACH) ?? along(holds.filter((w) => w.kind === 'cave'), CAVE_ROCK_REACH);
  if (onWall) return onWall;
  const maxSpan = Math.max(MIN_SPAN, settings.doorWidth || 1);
  const span = spanBetweenWalls(at, walls, style, maxSpan, (w) => wallWidthOf(w, layer.style.wallWidth), settings.doorBare);
  if (span) return { kind: 'span', span };
  return along(holds, ALONG_REACH) ?? along(holds.filter((w) => w.kind === 'standalone'), SNAP_THRESHOLD) ?? { kind: 'free' };
}

/**
 * The door across the erased mouth nearest `at` (`mouthBridges`), when `at` lies within
 * MOUTH_REACH of the line across it and the mouth is as wide as the style allows, no wider
 * than `maxSpan`: from the mouth's one edge to the other, so it fills the gap the rock left.
 * Its wall is the one its first edge stops, whose look it takes.
 */
function mouthSpanAt(at: [number, number], layer: DungeonLayer, walls: ResolvedWall[], min: number, maxSpan: number): DoorSpan | null {
  let best: { d: number; a: [number, number]; b: [number, number] } | null = null;
  for (const [a, b] of mouthBridges(layer)) {
    const v: [number, number] = [b[0] - a[0], b[1] - a[1]];
    const L2 = v[0] * v[0] + v[1] * v[1];
    if (L2 < 1e-12) continue;
    const t = Math.max(0, Math.min(1, ((at[0] - a[0]) * v[0] + (at[1] - a[1]) * v[1]) / L2));
    const d = Math.hypot(at[0] - a[0] - v[0] * t, at[1] - a[1] - v[1] * t);
    if (d <= MOUTH_REACH && (!best || d < best.d)) best = { d, a, b };
  }
  if (!best) return null;
  const { a, b } = best;
  const width = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (width < min - WIDTH_EPSILON || width > maxSpan) return null;
  // The wall the mouth's first edge stops: the solid one nearest it.
  let wallA: ResolvedWall | null = null;
  let near = Infinity;
  for (const w of walls) {
    for (let i = 0; i + 1 < w.points.length; i++) {
      const p = projectPointOntoLineSegment(a, w.points[i], w.points[i + 1]);
      if (p.distance < near - 1e-9 && !overMouth(w, layer)) {
        near = p.distance;
        wallA = w;
      }
    }
  }
  if (!wallA) return null;
  return { centre: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], angle: Math.atan2(b[1] - a[1], b[0] - a[0]), width, wallA };
}

/** A floor edge lying wholly in an erased region: no wall the rock stops at. */
function overMouth(w: ResolvedWall, layer: DungeonLayer): boolean {
  if (w.kind !== 'floor') return false;
  const spans = floorEdgeOpenSpans(w.points[0], w.points[1], layer.caveOpenings);
  return spans.some(([t0, t1]) => t0 < 1e-9 && t1 > 1 - 1e-9);
}

/**
 * A door across a gap in a measured kit's rock (`span`), carried or cut back at each end to the
 * rock's face (`clearGap`): where its line first meets a saved rock line (the rock's centre, a
 * whole ring's or a stretch's) within ROCK_FACE_REACH of the drawn edge, less half the rock's
 * width as that line was laid. So its frame meets the rock, which may stand in over the drawn edge
 * or out from it. As given at an end where no rock line is found, or whose wall is not a measured
 * kit's rock (a stone wall with rock behind it). `faces`: whether both ends met the rock's face.
 */
export function toRockFaces(span: DoorSpan, layer: DungeonLayer): DoorSpan & { faces: boolean } {
  const far = span.width / 2 + ROCK_FACE_REACH;
  const reach = (wall: ResolvedWall): number | null => (isMeasuredBandSet(wallSetOf(wall, layer).textureSetId) ? far : null);
  const [back, ahead] = clearGap(layer, span.centre, span.angle, [reach(span.wallA), reach(span.wallB ?? span.wallA)]);
  if (back === null && ahead === null) return { ...span, faces: false };
  const u: [number, number] = [Math.cos(span.angle), Math.sin(span.angle)];
  const c = span.centre;
  const a = back ?? span.width / 2;
  const b = ahead ?? span.width / 2;
  const mid = (b - a) / 2;
  return { ...span, centre: [c[0] + u[0] * mid, c[1] + u[1] * mid], width: a + b, faces: back !== null && ahead !== null };
}

/**
 * A door `width` wide in the clear gap `cut` (`toRockFaces`) of `span`, the gap between its walls,
 * kept so both ends of its piece join those walls (within `JOIN_REACH` of the span's ends): the
 * least move off the gap's centre that does, widened the least that does where the walls stand
 * further apart than the width and two reaches, never past the clear gap.
 */
export function joinedBetween(span: DoorSpan, cut: DoorSpan, width: number): { centre: [number, number]; width: number } {
  const u: [number, number] = [Math.cos(span.angle), Math.sin(span.angle)];
  const o = span.centre;
  // Along u from the span's centre: its walls at ±h, the clear gap from a to b about m.
  const h = span.width / 2;
  const m = (cut.centre[0] - o[0]) * u[0] + (cut.centre[1] - o[1]) * u[1];
  const [a, b] = [m - cut.width / 2, m + cut.width / 2];
  // A hair inside the reach, so an end the reach away still joins.
  const reach = JOIN_REACH - 1e-9;
  const w = Math.min(cut.width, Math.max(width, 2 * h - 2 * reach));
  const lo = Math.max(a + w / 2, h - reach - w / 2);
  const hi = Math.min(b - w / 2, -h + reach + w / 2);
  const c = lo <= hi ? Math.min(hi, Math.max(lo, m)) : m;
  return { centre: [o[0] + u[0] * c, o[1] + u[1] * c], width: w };
}

/**
 * How far the pointer must travel before a press counts as a drag rather than a
 * click. Well inside `DOUBLE_CLICK_SLOP` so a slightly wobbly double-click still
 * cycles instead of committing a one-pixel move.
 * ponytail: no shared drag-slop constant exists yet; hoist if a second tool needs one.
 */
const DRAG_SLOP = 0.15;

/**
 * Slack on the width-vs-wall-length compare. A door exactly as wide as its wall
 * is the widest a door can honestly be — without this a door sized to the wall
 * it is being placed on would reject itself on float noise.
 */
const WIDTH_EPSILON = 1e-6;

/** Ghost alpha and the tint that says "this click will do nothing". */
const GHOST_ALPHA = 0.5;
const INVALID_TINT = 0xcc3344;

/**
 * The placement preview's marks (`previewMarks`), in screen pixels at every zoom: the line a
 * 4 px ink casing under a 2 px white core, a joined end a white dot with an ink ring, an open end
 * a hollow ink ring with a white inner line. The wall past a door on a wall is fainter. The line
 * under the door's span lies under its art (at DOOR_ART_ALPHA); the joins and the end marks go
 * over the art, so a leaf or a kit's jambs never hide them.
 */
const MARK_INK = 0x2b2420;
const MARK_CASING_PX = 4;
const MARK_CORE_PX = 2;
const MARK_END_PX = 4;
const MARK_PAST_ALPHA = 0.45;
const DOOR_ART_ALPHA = 0.85;

/** `pts` in `g` as a mark's line: the ink casing, then the white core, `px` world units a pixel. */
function markRun(g: Graphics, pts: [number, number][], px: number, alpha: number): void {
  for (const [color, width] of [[MARK_INK, MARK_CASING_PX], [0xffffff, MARK_CORE_PX]] as const) {
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke({ color, width: width * px, alpha, cap: 'round', join: 'round' });
  }
}

/** The marks under the door's art at `zoom` (screen pixels per cell): the wall past it, and the line. */
function drawLineMarks(marks: PreviewMarks, zoom: number): Graphics {
  const px = 1 / zoom;
  const g = new Graphics();
  for (const past of marks.past) markRun(g, past, px, MARK_PAST_ALPHA);
  markRun(g, marks.line, px, 1);
  return g;
}

/** The marks over the door's art at `zoom`: each join, from an end of the piece to its wall, and each end. */
function drawEndMarks(marks: PreviewMarks, zoom: number): Graphics {
  const px = 1 / zoom;
  const g = new Graphics();
  for (const join of marks.joins) markRun(g, join, px, 1);
  const r = MARK_END_PX * px;
  for (const { at, joined } of marks.ends) {
    if (joined) {
      g.circle(at[0], at[1], r).fill({ color: 0xffffff }).stroke({ color: MARK_INK, width: 1.5 * px });
    } else {
      g.circle(at[0], at[1], r).stroke({ color: MARK_INK, width: 3 * px });
      g.circle(at[0], at[1], r).stroke({ color: 0xffffff, width: 1 * px });
    }
  }
  return g;
}

/** The status bar's sentence for the door a click would place, while the pointer is over it. */
let hoverLine: string | null = null;
const hoverListeners = new Set<() => void>();

/** What the Door tool's placement preview says on the status bar, or null when it shows none. */
export function doorHoverLine(): string | null {
  return hoverLine;
}

/** Called whenever `doorHoverLine()` changes. Returns the unsubscribe. */
export function subscribeDoorHoverLine(fn: () => void): () => void {
  hoverListeners.add(fn);
  return () => hoverListeners.delete(fn);
}

function setHoverLine(next: string | null): void {
  if (hoverLine === next) return;
  hoverLine = next;
  for (const fn of hoverListeners) fn();
}

/**
 * World-unit step the ghost's rebuild key quantizes to. Keyed on the *snapped*
 * door rather than the cursor: sliding along a wall inside a quarter cell, or
 * moving perpendicular to one at all, changes nothing that is drawn.
 */
const GHOST_QUANTIZE = 0.25;

/**
 * The door styles a DM can place and pick, in the order both pickers show them.
 *
 * One list because there are two pickers — the tool popover and the door
 * properties panel. Written out separately, the panel kept only the first two,
 * so a placed portcullis or archway could not be recognised in the panel or
 * changed into anything else afterwards.
 *
 * `portal` is deliberately absent: it draws from a pack texture rather than a
 * glyph, so it is not one of the shapes there is any point offering in a list.
 */
export const PLACEABLE_DOOR_STYLES: readonly DoorStyle[] = [
  'single',
  'double',
  'portcullis',
  'archway',
];

/** A free-standing door's angle, degrees, as the dock and the card take it: 0 to 180 in 5° steps. */
export const DOOR_ANGLE_STEP = 5;

/** A typed angle held to 0–180 and its step. 180 is 0 the other way round, so it reads 0. */
export function doorAngleValue(deg: number): number {
  const v = Math.round(Math.min(180, Math.max(0, deg)) / DOOR_ANGLE_STEP) * DOOR_ANGLE_STEP;
  return v === 180 ? 0 : v;
}

/** "Turn 90°": a quarter turn on, wrapping inside a half turn (a door reads the same both ways). */
export function turnDoorAngle(deg: number): number {
  return (((Math.round(deg) + 90) % 180) + 180) % 180;
}

/** Title-cased style — the picker label, and the stem of a new door's name. */
export function doorStyleLabel(style: DoorStyle): string {
  return style.charAt(0).toUpperCase() + style.slice(1);
}

export { minDoorWidth };

/**
 * The width a door of this style may actually have in an opening this long.
 *
 * Clamps both ways. The style sets the floor — a double needs room for two
 * leaves. The host wall sets the ceiling: placement fits the door to a wall
 * shorter than the Width asked for, and switching the style of a door already
 * on the map must not be able to make it wider than its opening. Going
 * double→single on a long wall keeps the extra width: a wide single is legal,
 * just unusual.
 *
 * A wall too short even for the style's minimum keeps the minimum — there is no
 * legal width to be had there, and going narrower only trades one invalid door
 * for another. Pass `Infinity` for a detached door, which has no opening to fit. `bare`
 * is whether the door is an Opening, which may be one cell (`minDoorWidth`).
 */
export function clampDoorWidth(width: number, style: DoorStyle, wallLength: number, bare = false): number {
  return Math.max(minDoorWidth(style, bare), Math.min(width, wallLength));
}

export { nextAuthoredName };

/**
 * What a new door of `style` takes from the tool beyond its style: the dock's kit for a
 * style a kit builds, and the plain opening for an archway placed as "Opening".
 */
function newDoorLook(style: DoorStyle): Pick<DoorChild, 'kit' | 'bare'> {
  const { doorKit, doorBare } = useStore.getState().tools.settings;
  return {
    ...(doorKit && isKitStyle(style) ? { kit: doorKit } : {}),
    ...(doorBare && style === 'archway' ? { bare: true } : {}),
  };
}

/**
 * The kit new stairs on `plateau` are laid with: the dock's pick, Stone taken as the stone kit of
 * the plateau's cliff colour at the moment they are laid. Absent = the packs' default.
 */
function newStairKit(plateau: PlateauChild): string | undefined {
  const pick = useStore.getState().tools.settings.stairKit;
  return pick ? (stairKitFor(pick, plateau.edgeArt)?.id ?? undefined) : undefined;
}

/** `plateau`'s stairs with `span` in place of the one of its id (or added), none left = absent. */
function withSpan(plateau: PlateauChild, span: StairSpan | null, without?: string): StairSpan[] | undefined {
  const kept = (plateau.stairs ?? []).filter((s) => s.id !== (span?.id ?? without));
  const next = span ? [...kept, span] : kept;
  return next.length > 0 ? next : undefined;
}

/** `plateau`'s cave mouths with `span` in place of the one of its id (or added), none left = absent. */
export function withEntrance(plateau: PlateauChild, span: CliffEntrance | null, without?: string): CliffEntrance[] | undefined {
  const kept = (plateau.entrances ?? []).filter((s) => s.id !== (span?.id ?? without));
  const next = span ? [...kept, span] : kept;
  return next.length > 0 ? next : undefined;
}

/**
 * How wide a cave mouth in `plateau`'s cliff is made when `asked` cells are: the nearest width its
 * kit has entrance pieces for (the wider on a tie), any whole width for a kit with none.
 */
export function entranceWidth(plateau: Pick<PlateauChild, 'edgeArt'>, asked: number): number {
  const widths = entranceWidths(plateau.edgeArt);
  if (widths.length === 0) return Math.max(1, Math.round(asked));
  return widths.reduce((best, w) => (Math.abs(w - asked) <= Math.abs(best - asked) ? w : best));
}

/** What a click would place, and whether it would be allowed to. */
interface DoorPlan {
  /** Transient — the commit fills in the id, the name and the room binding. */
  door: DoorChild;
  wall: ResolvedWall;
  valid: boolean;
  /** Why the click would place nothing; null when it would place the door. */
  refused: DoorRefusal | null;
  /** Where `placementAt` put the door. */
  placement: Placement['kind'];
  /** A free-standing door's own piece of wall, placed with it (its id filled in on commit). */
  piece?: WallSegment;
}

/**
 * Nearest door within its own half-width of the point, or null.
 *
 * Hit-tests the *resolved* position, not the authored one: a floor door or a
 * door on a node-edited wall draws where it resolves, so that is where it has to
 * be clickable. Detached doors resolve to their authored position, which is
 * where their broken-bar marker draws — they stay pickable too.
 */
function doorAt(point: Point, layer: DungeonLayer): DoorChild | null {
  let best: DoorChild | null = null;
  let bestDist = Infinity;
  for (const r of resolveDoors(layer, resolveWalls(layer))) {
    // Hit-testing keeps the full wall set — an existing door resolves wherever
    // it resolves. Only *snapping* filters (see doorSnapWalls).
    const dist = Math.hypot(r.position[0] - point.x, r.position[1] - point.y);
    if (dist <= Math.max(r.door.width / 2, MIN_HIT_RADIUS) && dist < bestDist) {
      bestDist = dist;
      best = r.door;
    }
  }
  return best;
}

/** The fields a drag rewrites — snapshotted for undo and for Escape. */
type DoorAnchor = Pick<DoorChild, 'wallId' | 'position' | 'angle' | 'roomA' | 'roomB'>;

function anchorOf(door: DoorChild): DoorAnchor {
  return {
    wallId: door.wallId,
    position: [...door.position],
    angle: door.angle,
    roomA: door.roomA,
    roomB: door.roomB,
  };
}

/** Walls a door can hang on: every resolved wall, standalone and floor ring alike. */
function doorSnapWalls(layer: DungeonLayer): ResolvedWall[] {
  return resolveWalls(layer);
}

function activeDungeonLayer(): DungeonLayer | undefined {
  const store = useStore.getState();
  return store.layers.find(
    (l): l is DungeonLayer => l.id === store.ui.activeLayerId && l.type === 'dungeon',
  );
}

// ─── Stairs drawn as a line ──────────────────────────────

/** The smallest a spiral may be dragged out, cells from its centre. */
const SPIRAL_MIN = 1;
/** The foot handle's radius and how near it a press takes it, screen pixels. */
const FOOT_HANDLE_PX = 6;
const FOOT_PICK_PX = 10;
/** The shortest a flight's length may be dragged to, cells. */
const FOOT_MIN = 0.5;

/** The dials new stairs take from the dock: its kit (for stairs on `plateau`, Stone in its cliff's colour), step and shade. */
function newStairLook(plateau?: PlateauChild): StairLook {
  const s = useStore.getState().tools.settings;
  const kit = plateau ? newStairKit(plateau) : s.stairKit ? (stairKitFor(s.stairKit, undefined)?.id ?? undefined) : undefined;
  return {
    ...(kit && { kit }),
    ...(s.stairStep !== undefined && { step: s.stairStep }),
    ...(s.stairShade !== undefined && { shade: s.stairShade }),
    ...(s.stairShadeLength !== undefined && { shadeLength: s.stairShadeLength }),
    ...(s.stairStepShadow !== undefined && { stepShadow: s.stairStepShadow }),
  };
}

/** What new stairs drawn as a line take from the panel beyond their look: railings, floor blend, the way up and, leading to another level, how much of them shows. */
function newStairwayLook(): Pick<StairwayChild, 'rails' | 'blend' | 'rises' | 'shown'> {
  const s = useStore.getState().tools.settings;
  return {
    ...((s.stairRails?.left || s.stairRails?.right) && { rails: { ...s.stairRails } }),
    ...(s.stairBlend !== undefined && { blend: s.stairBlend }),
    ...(s.stairRises && !s.stairLeadsTo && { rises: true }),
    ...(s.stairShown !== undefined && s.stairLeadsTo && { shown: s.stairShown }),
  };
}

/** The topmost visible stairway on `layer` whose steps hold `p`: the steps its level shows. */
function stairwayAt(layer: DungeonLayer, p: Point): StairwayChild | null {
  const ways = stairwaysOf(layer.children);
  for (let i = ways.length - 1; i >= 0; i--) {
    const flight = stairwayFlightOn(layer, ways[i]);
    if (flight && inShownFlight(flight, p.x, p.y)) return ways[i];
  }
  return null;
}


/** The kit a flight is drawn with when it is cut a step at a time; null draws it as ink. */
const steppedKit = (kitId: string | undefined, cliffArt?: string) => {
  const kit = stairKitFor(kitId, cliffArt);
  return kit && stepPiece(kit) ? kit : null;
};

/** The picked flight, if one is: a span by its selection id, or a stairway child. */
function pickedFlightOn(layer: DungeonLayer): { kind: 'span'; plateau: PlateauChild; span: StairSpan; flight: Flight } | { kind: 'way'; child: StairwayChild; flight: Flight } | null {
  const store = useStore.getState();
  const ids = store.selection.selectedIds;
  if (ids.length !== 1) return null;
  const pick = stairsPick(store, ids[0]);
  if (pick && pick.layer.id === layer.id) {
    const placed = stairFlights(layer).find((f) => f.plateau.id === pick.plateau.id && f.span.id === pick.span.id);
    const kit = stairKitFor(pick.span.kit, pick.plateau.edgeArt);
    const flight = placed && spanFlight(placed, pick.span, kitStep(kit));
    return flight ? { kind: 'span', plateau: pick.plateau, span: pick.span, flight } : null;
  }
  const child = layer.children.find((c): c is StairwayChild => c.id === ids[0] && c.childType === 'stairway');
  const flight = child && child.visible && !child.locked ? stairwayFlightOn(layer, child) : null;
  return child && flight ? { kind: 'way', child, flight } : null;
}

/** A flight's foot: the low end of its line. */
const footOf = (f: Flight): [number, number] => f.line[f.line.length - 1];

export class DoorTool implements DrawingTool {
  readonly type = 'door' as const;
  readonly cursor = 'crosshair';
  // No editsActiveLayer: DR10 requires single-click door *selection* to keep
  // working on a locked layer (the properties panel keys off it), which the
  // manager's blanket pointerDown guard can't distinguish from placement or a
  // drag. This tool enforces the split itself — see onPointerDown.
  snapResult: WallSnapResult | null = null;
  /** Door under the cursor — the Delete target when nothing is selected. */
  hoveredDoorId: string | null = null;

  private lastClick: { point: Point; time: number } | null = null;
  /** Door under a held pointer, and where the press started. */
  private pressedDoorId: string | null = null;
  private pressPoint: Point | null = null;
  /** Set once the press passes `DRAG_SLOP`; holds what to put back on Escape/undo. */
  private dragFrom: DoorAnchor | null = null;
  /** The layer as the slide found it, and the last point slid to inside the door's doorway. */
  private dragLayerFrom: DungeonLayer | null = null;
  private sealAt: [number, number] | null = null;
  /** How far a door on its own piece has been dragged, with the piece, from where the slide found it. */
  private pieceShift: [number, number] | null = null;
  /** Holds the placement ghost. Owned here, parented to the shared preview layer. */
  private ghost: Container;
  /** What the ghost currently shows, quantized; null when it is empty. */
  private ghostKey: string | null = null;

  /** The leaf a placement press will commit on release. */
  private pendingLeaf: DoorPlan | null = null;
  /** Layer the placement press started on — see RectangleTool for why. */
  private placeLayerId: string | null = null;
  /** Stairs under the cursor with the Stairs style: the Delete target when nothing is picked. */
  private hoveredStairs: string | null = null;
  /** Stairs under a held pointer: where the press started, and the plateau's stairs before any slide. */
  private stairsPress: { layerId: string; plateauId: string; span: StairSpan; before: StairSpan[] | undefined; point: Point; moved: boolean } | null = null;
  /** A cave mouth under the cursor: the Delete target when nothing is picked. */
  private hoveredEntrance: string | null = null;
  /** A cave mouth under a held pointer: where the press started, and the plateau's mouths before any slide. */
  private entrancePress: { layerId: string; plateauId: string; span: CliffEntrance; before: CliffEntrance[] | undefined; point: Point; moved: boolean } | null = null;
  /** The Stairs style's Line shape: the nodes clicked so far. */
  private stairNodes: [number, number][] = [];
  /** The Spiral shape: a spiral being dragged out from its centre. */
  private spiralPress: { layerId: string; centre: Point; at: Point } | null = null;
  /** The picked flight's foot handle held: what is changed, and what it was. */
  private footPress:
    | { layerId: string; kind: 'span'; plateauId: string; spanId: string; before: StairSpan[] | undefined; moved: boolean }
    | { layerId: string; kind: 'way'; childId: string; before: Pick<StairwayChild, 'contours' | 'transform'>; node: number; moved: boolean }
    | null = null;
  /** The picked flight's foot handle. */
  private footHandle: Graphics;

  constructor(previewContainer: Container) {
    this.ghost = new Container();
    this.ghost.label = 'doorGhost';
    this.ghost.alpha = GHOST_ALPHA;
    previewContainer.addChild(this.ghost);
    this.footHandle = new Graphics();
    this.footHandle.label = 'stairsFootHandle';
    previewContainer.addChild(this.footHandle);
  }

  onPointerDown(point: Point, _event?: PointerEvent, raw?: Point): void {
    const store = useStore.getState();
    const activeLayerId = store.ui.activeLayerId;
    const activeLayer = activeDungeonLayer();
    if (!activeLayer) {
      notify.warning(noEditableLayerMessage());
      return;
    }
    // blockedLayerReason folds solo into "hidden" (isLayerEffectivelyVisible),
    // where the raw activeLayer.visible check this replaced did not — soloing
    // another layer left this one clickable even though the panel and canvas
    // both show it hidden. Locked is handled specially: it still permits the
    // single-click select branch below (DR10), so only hidden blocks here.
    const reason = blockedLayerReason(activeLayer);
    if (reason === 'Layer is hidden') {
      // Nothing to inspect if the layer isn't drawn — a door tool with a
      // hidden layer active has nothing on screen to click.
      notify.warning(reason);
      return;
    }
    const locked = reason === 'Layer is locked';

    // A cave mouth under the pointer is picked whatever the style, unless a door stands there.
    const at = raw ?? point;
    const mouth = entranceAt(activeLayer, [at.x, at.y]);
    if (mouth && !doorAt(at, activeLayer)) {
      store.setSelectedIds([entranceSelectionId(mouth.plateau.id, mouth.span.id)]);
      if (!locked) this.entrancePress = { layerId: activeLayer.id, plateauId: mouth.plateau.id, span: mouth.span, before: mouth.plateau.entrances, point, moved: false };
      return;
    }

    if (store.tools.settings.doorStairs) {
      this.stairsDown(activeLayer, raw ?? point, point, locked);
      return;
    }

    // A placed door is found under the pointer itself: one on a freehand cave wall
    // sits off the grid, where the snapped point can miss it.
    const hit = doorAt(raw ?? point, activeLayer);
    // Stairs under the pointer are picked whatever the style: no door lands on them.
    if (!hit && stairsAt(activeLayer, [(raw ?? point).x, (raw ?? point).y])) {
      this.stairsDown(activeLayer, raw ?? point, point, locked);
      return;
    }
    if (hit) {
      // Second click of a double flips the state; the first already selected the
      // door, and selection is idempotent, so nothing fires twice.
      if (isDoubleClick(this.lastClick, point, Date.now())) {
        if (locked) {
          notify.warning('Layer is locked');
          return;
        }
        this.lastClick = null;
        this.pressedDoorId = null;
        this.pressPoint = null;
        // A permanent opening has no state to flip (L8): occlusion always treats
        // one as open, and its panel hides the row a flip would write to.
        if (hit.style === 'archway') return;
        // Locking is the card's State field alone. A locked door draws as a shut
        // one, so say why it did not open.
        if (hit.state === 'locked') {
          notify.info('Locked — unlock it in the door card');
          return;
        }
        undoManager.execute(
          new UpdateChildCommand(
            'Toggle door',
            activeLayerId,
            hit.id,
            { state: hit.state },
            { state: hit.state === 'open' ? 'closed' : 'open' },
          ),
        );
        return;
      }
      // Single click selects — the properties panel keys off the selection, so a
      // door can now be inspected without being mutated (DR10). This has to work
      // on a locked layer too: DR10's whole point is that inspecting a door is
      // not editing it, so a lock — which exists to stop edits — must not stop it.
      // Press/drag tracking still arms here even when locked: the press is a
      // select either way, and onPointerMove is what tells select and
      // drag-start apart (the DRAG_SLOP crossing) — that is where a locked
      // layer has to refuse and say so, not here.
      store.setSelectedIds([hit.id]);
      this.lastClick = { point, time: Date.now() };
      this.pressedDoorId = hit.id;
      this.pressPoint = point;
      return;
    }

    if (locked) {
      notify.warning('Layer is locked');
      return;
    }

    store.setSelectedIds([]);

    // The Opening style on a cliff edge makes a cave mouth there, before any wall along it is opened.
    if (this.placeEntrance(activeLayer, point)) return;

    // The ghost the pointer has been showing *is* the placement — same snap at
    // the same point, so what was previewed is exactly what lands, invalidity
    // included.
    const allWalls = doorSnapWalls(activeLayer);
    // Snapped from the press itself rather than trusting a hover to have
    // happened.
    // `cancel()` clears the snap and `ToolManager.switchTool` cancels the tool it
    // is leaving, so the snap is null every time the door tool is activated —
    // and activating it opens the tool popover over the canvas, so the press
    // that dismisses the popover is routinely the first pointer event this tool
    // sees. With nothing to plan from, that press placed nothing and said
    // nothing: two identical clicks were needed for one door. Touch never
    // hovers at all, so it could not place a door by any number of taps.
    // The leaf the ghost has been promising lands on release: along a wall, across a
    // gap, or free on a piece of its own.
    this.pendingLeaf = this.planAt(activeLayer, point, allWalls, raw);
    if (!this.pendingLeaf) {
      this.clearGhost();
      return;
    }
    this.placeLayerId = activeLayerId;
  }

  /**
   * A press with the Stairs style: on stairs it picks them (and may slide them along their edge);
   * on a plateau's or pit's edge it lays a flight there, as wide as the dock's Width, picked.
   */
  private stairsDown(layer: DungeonLayer, raw: Point, point: Point, locked: boolean): void {
    const store = useStore.getState();
    const shape = store.tools.settings.stairShape ?? 'edge';
    // A line being drawn takes every click as its next node.
    if (shape === 'line' && this.stairNodes.length > 0 && !locked) {
      this.lineClick(layer, point);
      return;
    }
    // The picked flight's foot handle drags its length.
    if (!locked && this.pressFoot(layer, raw)) return;
    const way = stairwayAt(layer, raw);
    if (way) {
      store.setSelectedIds([way.id]);
      return;
    }
    const hit = stairsAt(layer, [raw.x, raw.y]);
    if (hit) {
      store.setSelectedIds([stairsSelectionId(hit.plateau.id, hit.span.id)]);
      if (!locked) this.stairsPress = { layerId: layer.id, plateauId: hit.plateau.id, span: hit.span, before: hit.plateau.stairs, point, moved: false };
      return;
    }
    if (locked) {
      notify.warning('Layer is locked');
      return;
    }
    if (shape === 'line') {
      store.setSelectedIds([]);
      this.lineClick(layer, point);
      return;
    }
    if (shape === 'spiral') {
      store.setSelectedIds([]);
      this.spiralPress = { layerId: layer.id, centre: point, at: point };
      return;
    }
    const plan = stairSpanAt(layer, [point.x, point.y], store.tools.settings.doorWidth || 1);
    if (!plan || !plan.valid) {
      if (plan?.why) notify.warning(plan.why);
      store.setSelectedIds([]);
      return;
    }
    const span: StairSpan = { id: crypto.randomUUID(), ...plan.span, ...newStairLook(plan.plateau) };
    undoManager.execute(new UpdateChildCommand('Place stairs', layer.id, plan.plateau.id, { stairs: plan.plateau.stairs }, { stairs: withSpan(plan.plateau, span) }));
    this.clearGhost();
    useStore.getState().setSelectedIds([stairsSelectionId(plan.plateau.id, span.id)]);
  }

  /** A click with the Line shape: the next node, or with a double-click the line ends. */
  private lineClick(layer: DungeonLayer, point: Point): void {
    const now = Date.now();
    if (this.stairNodes.length > 0 && isDoubleClick(this.lastClick, point, now)) {
      this.lastClick = null;
      this.finishLine(layer);
      return;
    }
    this.lastClick = { point, time: now };
    const last = this.stairNodes[this.stairNodes.length - 1];
    if (last && Math.hypot(last[0] - point.x, last[1] - point.y) < 1e-6) return;
    this.stairNodes.push([point.x, point.y]);
  }

  /**
   * The Line shape's flight lands: its nodes as clicked; a single node makes a straight flight down
   * the screen, as long as the height between the floors it links (at least two cells), else two.
   */
  private finishLine(layer: DungeonLayer): void {
    const nodes = this.stairNodes;
    this.stairNodes = [];
    this.clearGhost();
    if (nodes.length === 0) return;
    if (nodes.length === 1) {
      const to = this.leadsToLevel(layer);
      const length = to ? floorFlightLength(useStore.getState().levels, levelOf(useStore.getState().levels, layer).id, to) : 2;
      nodes.push([nodes[0][0], nodes[0][1] + length]);
    }
    this.placeStairway(layer, nodes, false);
  }

  /** The level the dock's Leads to names from `layer`'s level, if there is one that way. */
  private leadsToLevel(layer: DungeonLayer): string | null {
    const state = useStore.getState();
    const way = state.tools.settings.stairLeadsTo;
    return way ? (levelToward(state, levelOf(state.levels, layer).id, way)?.id ?? null) : null;
  }

  /** The stairway the dock would draw along `nodes` (or as the spiral `round` says), not yet placed. */
  private draftStairway(layer: DungeonLayer, nodes: [number, number][], curve: boolean, round?: { spiral: StairSpiral; width: number }): StairwayChild {
    const n = layer.children.filter((c) => c.childType === 'stairway').length;
    return {
      id: crypto.randomUUID(),
      name: n === 0 ? 'Stairs' : `Stairs ${n + 1}`,
      childType: 'stairway',
      visible: true,
      // A spiral's nodes are made from its settings, never set by hand.
      contours: [(round ? spiralNodes(round.spiral, round.width) : nodes).map(([x, y]): [number, number] => [x, y])],
      width: round ? round.width : useStore.getState().tools.settings.doorWidth || 1,
      curve: round ? true : curve,
      ...(round && { spiral: round.spiral }),
      ...newStairLook(),
      ...newStairwayLook(),
    };
  }

  /** The spiral a drag from `centre` to `edge` makes, by the dock's Sweep and Inner radius. */
  private spiralDraft(centre: Point, edge: Point): { spiral: StairSpiral; width: number } {
    const s = useStore.getState().tools.settings;
    return spiralFromDrag([centre.x, centre.y], [edge.x, edge.y], s.stairSpiralSweep ?? SPIRAL_SWEEP, s.stairSpiralInner);
  }

  /**
   * A stairway lands on `layer`, picked, one undo step. Led to another level, it names its twin
   * there and the store makes it on the layer a copy would land on (stairTwins.ts). Leads to goes
   * back to Same for the next flight.
   */
  private placeStairway(layer: DungeonLayer, nodes: [number, number][], curve: boolean, round?: { spiral: StairSpiral; width: number }): void {
    const child = this.draftStairway(layer, nodes, curve, round);
    const to = this.leadsToLevel(layer);
    if (useStore.getState().tools.settings.stairLeadsTo && !to) notify.info('No level that way: the stairs stay on this level');
    if (to) {
      if (copyTargetLayer(useStore.getState(), layer.id, to)) {
        child.toLevelId = to;
        child.twinId = crypto.randomUUID();
      } else notify.info('That level has no unlocked layer: the stairs stay on this level');
    }
    // How much shows is for stairs between levels only.
    if (!child.toLevelId) delete child.shown;
    undoManager.execute(new AddChildCommand('Draw stairs', layer.id, child));
    useStore.getState().setSelectedIds([child.id]);
    if (useStore.getState().tools.settings.stairLeadsTo) useStore.getState().updateToolSettings({ stairLeadsTo: undefined });
  }

  /** The ghost of a stairway the Line or Spiral shape would draw along `nodes` (or as `round` says). */
  private updateWayGhost(layer: DungeonLayer, nodes: [number, number][], curve: boolean, round?: { spiral: StairSpiral; width: number }): void {
    const key = `way:${JSON.stringify(round ?? nodes)}:${curve}`;
    if (key === this.ghostKey) return;
    this.clearGhost();
    if (!round && nodes.length < 2) return;
    const draft = this.draftStairway(layer, nodes, curve, round);
    const flight = stairwayFlightOn(layer, draft, true);
    if (!flight) return;
    this.ghostKey = key;
    this.ghost.alpha = GHOST_ALPHA;
    this.ghost.tint = 0xffffff;
    drawFlightGhost(this.ghost, flight, steppedKit(draft.kit));
  }

  /** A press on the picked flight's foot handle: its length follows the pointer. False on a miss. */
  private pressFoot(layer: DungeonLayer, raw: Point): boolean {
    const picked = pickedFlightOn(layer);
    if (!picked) return false;
    const zoom = this.ghost.parent?.parent?.scale.x || 1;
    const [fx, fy] = footOf(picked.flight);
    // Never further than half a cell out, however far the map is zoomed out.
    if (Math.hypot(raw.x - fx, raw.y - fy) > Math.min(FOOT_PICK_PX / zoom, 0.5)) return false;
    if (picked.kind === 'span') {
      this.footPress = { layerId: layer.id, kind: 'span', plateauId: picked.plateau.id, spanId: picked.span.id, before: picked.plateau.stairs, moved: false };
    } else {
      // The foot is whichever drawn end the flight's low end is.
      const nodes = picked.child.contours[0] ?? [];
      const drawn = stairwayShape(picked.child)?.line ?? [];
      const lastDrawn = drawn[drawn.length - 1];
      const node = lastDrawn && Math.hypot(lastDrawn[0] - fx, lastDrawn[1] - fy) < 1e-6 ? nodes.length - 1 : 0;
      this.footPress = { layerId: layer.id, kind: 'way', childId: picked.child.id, before: structuredClone({ contours: picked.child.contours, transform: picked.child.transform }), node, moved: false };
    }
    return true;
  }

  /** The held foot handle at `point`: a span's length, or a stairway's end node slid along its last stretch. */
  private footDrag(layer: DungeonLayer, point: Point): void {
    const press = this.footPress!;
    press.moved = true;
    if (press.kind === 'span') {
      const plateau = layer.children.find((c): c is PlateauChild => c.id === press.plateauId && c.childType === 'plateau');
      const placed = plateau && stairFlights(layer).find((f) => f.plateau.id === press.plateauId && f.span.id === press.spanId);
      if (!plateau || !placed) return;
      const [a, b] = placed.top;
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const length = Math.max(FOOT_MIN, Math.round(((point.x - mid[0]) * placed.down[0] + (point.y - mid[1]) * placed.down[1]) * 4) / 4);
      const spans = (plateau.stairs ?? []).map((s) => (s.id === press.spanId ? { ...s, length } : s));
      useStore.getState().updateChild(layer.id, plateau.id, { stairs: spans });
      return;
    }
    const nodes = (press.before.contours[0] ?? []).map(([x, y]): [number, number] => [x, y]);
    if (press.before.transform || nodes.length < 2) return;
    const i = press.node;
    const j = i === 0 ? 1 : i - 1;
    const len = Math.hypot(nodes[i][0] - nodes[j][0], nodes[i][1] - nodes[j][1]) || 1;
    const dir: [number, number] = [(nodes[i][0] - nodes[j][0]) / len, (nodes[i][1] - nodes[j][1]) / len];
    const along = Math.max(FOOT_MIN, (point.x - nodes[j][0]) * dir[0] + (point.y - nodes[j][1]) * dir[1]);
    nodes[i] = [nodes[j][0] + dir[0] * along, nodes[j][1] + dir[1] * along];
    useStore.getState().updateChild(layer.id, press.childId, { contours: [nodes] });
  }

  /** The foot handle let go: put back, then replayed as one undo step. */
  private footRelease(): void {
    const press = this.footPress!;
    this.footPress = null;
    if (!press.moved) return;
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.id === press.layerId && l.type === 'dungeon');
    if (!layer) return;
    if (press.kind === 'span') {
      const after = layer.children.find((c): c is PlateauChild => c.id === press.plateauId && c.childType === 'plateau')?.stairs;
      useStore.getState().updateChild(layer.id, press.plateauId, { stairs: press.before });
      undoManager.execute(new UpdateChildCommand('Stairs length', layer.id, press.plateauId, { stairs: press.before }, { stairs: after }));
      return;
    }
    const now = layer.children.find((c): c is StairwayChild => c.id === press.childId && c.childType === 'stairway');
    if (!now) return;
    const after = structuredClone({ contours: now.contours, transform: now.transform });
    useStore.getState().updateChild(layer.id, press.childId, press.before);
    undoManager.execute(new UpdateChildCommand('Stairs length', layer.id, press.childId, press.before, after));
  }

  /** The foot handle of the picked flight, at its low end; nothing with no flight picked. */
  private drawFootHandle(layer: DungeonLayer): void {
    const g = this.footHandle;
    g.clear();
    const picked = layer.locked ? null : pickedFlightOn(layer);
    if (!picked) return;
    const zoom = this.ghost.parent?.parent?.scale.x || 1;
    const [x, y] = footOf(picked.flight);
    g.circle(x, y, FOOT_HANDLE_PX / zoom).fill({ color: 0xffffff }).stroke({ color: MARK_INK, width: MARK_CORE_PX / zoom });
  }

  /** A held press on stairs, past the drag slop: the flight slides along the edge under the pointer, keeping its width. */
  private stairsSlide(layer: DungeonLayer, point: Point): void {
    const press = this.stairsPress!;
    if (!press.moved && Math.hypot(point.x - press.point.x, point.y - press.point.y) <= DRAG_SLOP) return;
    if (layer.locked) {
      notify.warning('Layer is locked');
      this.stairsPress = null;
      return;
    }
    press.moved = true;
    const plan = stairSpanAt(layer, [point.x, point.y], press.span.to - press.span.from, press.span.id);
    if (!plan || !plan.valid || plan.plateau.id !== press.plateauId) return;
    const plateau = layer.children.find((c): c is PlateauChild => c.id === press.plateauId && c.childType === 'plateau');
    if (!plateau) return;
    useStore.getState().updateChild(layer.id, plateau.id, { stairs: withSpan(plateau, { ...press.span, ...plan.span }) });
  }

  /** The release of a stairs slide: put back, then replayed as one undo step. */
  private stairsRelease(): void {
    const press = this.stairsPress!;
    this.stairsPress = null;
    if (!press.moved) return;
    const pick = stairsPick(useStore.getState(), stairsSelectionId(press.plateauId, press.span.id));
    if (!pick) return;
    const after = pick.plateau.stairs;
    useStore.getState().updateChild(press.layerId, press.plateauId, { stairs: press.before });
    undoManager.execute(new UpdateChildCommand('Move stairs', press.layerId, press.plateauId, { stairs: press.before }, { stairs: after }));
  }

  /** The ghost of the flight a click would lay with the Stairs style, red where it may not. */
  private updateStairsGhost(layer: DungeonLayer, point: Point): void {
    const plan: StairPlan | null = this.hoveredStairs || layer.locked ? null : stairSpanAt(layer, [point.x, point.y], useStore.getState().tools.settings.doorWidth || 1);
    if (!plan?.flight) {
      this.clearGhost();
      return;
    }
    const look = newStairLook(plan.plateau);
    const key = ['stairs', plan.plateau.id, plan.span.ring, plan.span.from, plan.span.to, JSON.stringify(look), plan.valid].join(':');
    if (key === this.ghostKey) return;
    this.clearGhost();
    this.ghostKey = key;
    this.ghost.alpha = GHOST_ALPHA;
    this.ghost.tint = plan.valid ? 0xffffff : INVALID_TINT;
    // A kit cut a step at a time shows the flight as it will be drawn; one laid whole, its pieces.
    const kit = steppedKit(look.kit, plan.plateau.edgeArt);
    const flight = kit || !stairKitFor(look.kit, plan.plateau.edgeArt) ? spanFlight(plan.flight, look, kitStep(kit)) : null;
    if (flight) drawFlightGhost(this.ghost, flight, kit);
    else drawStairs(this.ghost, [{ ...plan.flight, span: { ...plan.flight.span, ...(look.kit && { kit: look.kit }) } }]);
  }

  /** Whether the Door tool's style is Opening: a bare archway, not Stairs. */
  private openingStyle(): boolean {
    const s = useStore.getState().tools.settings;
    return !s.doorStairs && s.doorBare === true && (s.doorStyle ?? 'single') === 'archway';
  }

  /** The cave mouth a click with the Opening style would make at `point`, or null off every cliff edge. */
  private entrancePlan(layer: DungeonLayer, point: Point) {
    if (!this.openingStyle()) return null;
    const asked = useStore.getState().tools.settings.doorWidth || 1;
    return entranceSpanAt(layer, [point.x, point.y], (p) => entranceWidth(p, asked));
  }

  /**
   * A press with the Opening style on a cliff edge: a cave mouth there, its piece the dock's pick
   * among the kit's of that width, picked. True when the press was on a cliff edge (taken, laid or
   * not); false where it falls to the walls as an Opening.
   */
  private placeEntrance(layer: DungeonLayer, point: Point): boolean {
    const plan = this.entrancePlan(layer, point);
    if (!plan) return false;
    if (!plan.valid) return true;
    const variants = entranceVariants(plan.plateau.edgeArt, plan.span.to - plan.span.from);
    const pick = variants[useStore.getState().tools.settings.entranceVariant ?? 0] ?? variants[0];
    const span = withMouth(layer, plan.plateau, { id: crypto.randomUUID(), ...plan.span, ...(pick && { piece: pick.key }) });
    undoManager.execute(new UpdateChildCommand('Place cave mouth', layer.id, plan.plateau.id, { entrances: plan.plateau.entrances }, { entrances: withEntrance(plan.plateau, span) }));
    this.clearGhost();
    useStore.getState().setSelectedIds([entranceSelectionId(plan.plateau.id, span.id)]);
    return true;
  }

  /** A held press on a cave mouth, past the drag slop: it slides along its edge under the pointer, keeping its width. */
  private entranceSlide(layer: DungeonLayer, point: Point): void {
    const press = this.entrancePress!;
    if (!press.moved && Math.hypot(point.x - press.point.x, point.y - press.point.y) <= DRAG_SLOP) return;
    if (layer.locked) {
      notify.warning('Layer is locked');
      this.entrancePress = null;
      return;
    }
    press.moved = true;
    const width = press.span.to - press.span.from;
    const plan = entranceSpanAt(layer, [point.x, point.y], () => width, press.span.id);
    if (!plan || !plan.valid || plan.plateau.id !== press.plateauId) return;
    const plateau = layer.children.find((c): c is PlateauChild => c.id === press.plateauId && c.childType === 'plateau');
    if (!plateau) return;
    useStore.getState().updateChild(layer.id, plateau.id, { entrances: withEntrance(plateau, withMouth(layer, plateau, { ...press.span, ...plan.span })) });
  }

  /** The release of a cave mouth's slide: put back, then replayed as one undo step. */
  private entranceRelease(): void {
    const press = this.entrancePress!;
    this.entrancePress = null;
    if (!press.moved) return;
    const pick = entrancePick(useStore.getState(), entranceSelectionId(press.plateauId, press.span.id));
    if (!pick) return;
    const after = pick.plateau.entrances;
    useStore.getState().updateChild(press.layerId, press.plateauId, { entrances: press.before });
    undoManager.execute(new UpdateChildCommand('Move cave mouth', press.layerId, press.plateauId, { entrances: press.before }, { entrances: after }));
  }

  /** The outline of the cave mouth a click with the Opening style would make, red where it may not. True while there is one. */
  private updateEntranceGhost(layer: DungeonLayer, point: Point): boolean {
    const plan = layer.locked ? null : this.entrancePlan(layer, point);
    if (!plan) return false;
    const art = plan.plateau.edgeArt;
    this.hoverMouth(art && entranceWidths(art).length > 0 ? art : undefined);
    if (!plan.info) {
      this.clearGhost();
      return true;
    }
    const key = ['entrance', plan.plateau.id, plan.span.ring, plan.span.from, plan.span.to, plan.valid].join(':');
    if (key === this.ghostKey) return true;
    this.clearGhost();
    this.ghostKey = key;
    this.ghost.alpha = GHOST_ALPHA;
    this.ghost.tint = plan.valid ? 0xffffff : INVALID_TINT;
    this.ghost.addChild(new Graphics().poly(entranceFootprint(plan.info).flat(), true).fill({ color: 0x2b2420, alpha: 0.35 }).stroke({ color: 0x2b2420, width: 0.06, alpha: 0.9 }));
    return true;
  }

  /**
   * Tells the dock the rock of the edge under the pointer where an Opening there lays a mouth piece
   * (`selection.hoverMouthKit`); an edge that lays none clears it, and open floor leaves it, so the
   * dock still shows the last edge when the pointer goes to it.
   */
  private hoverMouth(kit: string | undefined): void {
    const store = useStore.getState();
    if (store.selection.hoverMouthKit !== kit) store.setHoverMouthKit(kit);
  }

  /** The release of a placement press that stayed a click: the leaf the ghost showed. */
  private commitLeafPlacement(plan: DoorPlan, layerId: string): void {
    const layer = resolveEditableLayer(layerId);
    if (!layer || !plan.valid) return;

    const door: DoorChild = {
      ...plan.door,
      id: crypto.randomUUID(),
      // L6: auto-named by style — "Portcullis 1", "Archway 2".
      name: nextAuthoredName(layer.children, isOpening(plan.door) ? 'Opening' : doorStyleLabel(plan.door.style)),
    };
    const piece = plan.piece ? { ...plan.piece, id: crypto.randomUUID() } : null;
    if (piece) door.wallId = piece.id;
    const walls = doorSnapWalls(layer);
    if (piece) walls.push({ ...piece, kind: 'standalone' });

    // Bind to the rooms either side of the wall now, so lighting/fog see the
    // topology immediately instead of waiting for the next room re-detection.
    Object.assign(door, bindDoorToRooms(door, walls, layer.rooms ?? []));

    // A free-standing door and its piece are one step: one undo takes both.
    undoManager.execute(
      piece
        ? new CompositeCommand('Place door', [
            new AddWallCommand('Place door', layer.id, piece),
            new AddChildCommand('Place door', layer.id, door),
          ])
        : new AddChildCommand('Place door', layer.id, door),
    );
    // The real door draws now, so the ghost of it would only double the ink.
    this.clearGhost();
    // Width is a panel field, not a canvas handle (DD6), so a fresh door has to
    // arrive selected or there is no way to size it without hunting the layer list.
    useStore.getState().setSelectedIds([door.id]);
  }

  /**
   * What a click at `point` would place, by `placementAt`'s order. One source for
   * the ghost and the commit — the preview is the placement, rendered early.
   */
  private planAt(layer: DungeonLayer, point: Point, walls: ResolvedWall[], raw?: Point): DoorPlan | null {
    const placement = placementAt(point, walls, layer, raw);
    this.snapResult = placement.kind === 'along' ? placement.snap : null;
    const plan = this.placementPlan(layer, point, walls, placement);
    return plan && { ...plan, placement: placement.kind };
  }

  private placementPlan(layer: DungeonLayer, point: Point, walls: ResolvedWall[], placement: Placement): Omit<DoorPlan, 'placement'> | null {
    if (placement.kind === 'along') return this.plan(layer, walls);
    if (placement.kind === 'bridge') return this.bridgePlan(placement.wall);
    if (placement.kind === 'span') {
      // The door matches the walls it joins: the near wall's set and tint, as it draws, and meets their rock's face.
      const pins = wallSetOf(placement.span.wallA, layer);
      const span = toRockFaces(placement.span, layer);
      if (!span.faces) return this.freePlan(layer, { x: span.centre[0], y: span.centre[1] }, span.angle, span.width, pins);
      // Between two rock faces it keeps the Width setting, no less than the style's least and no
      // more than the gap, centred in it: the rock closes in on it (doorRock.ts).
      const settings = useStore.getState().tools.settings;
      const set = Math.min(span.width, Math.max(settings.doorWidth || 1, minDoorWidth(settings.doorStyle ?? 'single', settings.doorBare)));
      const at = joinedBetween(placement.span, span, set);
      return this.freePlan(layer, { x: at.centre[0], y: at.centre[1] }, span.angle, at.width, pins);
    }
    return this.freePlan(layer, point);
  }

  /**
   * The door a click at the current snap would place, with the width it would
   * get and whether it would be allowed.
   */
  private plan(layer: DungeonLayer, walls: ResolvedWall[]): Omit<DoorPlan, 'placement'> | null {
    const snap = this.snapResult;
    if (!snap) return null;
    const wall = walls.find((w) => w.id === snap.wallId);
    if (!wall) return null;

    const settings = useStore.getState().tools.settings;
    const wallLength = polylineLength(wall.points);
    const style = settings.doorStyle ?? 'single';
    // An Opening in rock whose kit has mouth pieces is as wide as one of them, laid with the dock's pick.
    const mouthWidths = this.openingStyle() ? wallMouthWidths(wallSetOf(wall, layer).textureSetId) : [];
    const mouthWidth = nearestMouthWidth(mouthWidths, settings.doorWidth || 1);
    const mouths = mouthWidths.length > 0 ? wallMouths(wallSetOf(wall, layer).textureSetId, mouthWidth) : [];
    const mouth = mouths[settings.entranceVariant ?? 0] ?? mouths[0];
    const draft: DoorChild = {
      id: '',
      name: '',
      childType: 'door',
      visible: true,
      // Floor-ring and material ids are derived per resolve, so storing one would
      // rot on the next union. Position + projection is the whole anchor for those.
      wallId: doorWallId(wall),
      position: snap.position,
      angle: snap.angle,
      // The width the DM asked for, fitted to the wall: a shorter wall takes a
      // narrower door. Only a wall shorter than the style's minimum is left too
      // short, and `refusal`'s width-vs-wall check previews that red. A mouth keeps its width.
      width: mouthWidths.length > 0 ? mouthWidth : clampDoorWidth(settings.doorWidth || 1, style, wallLength, settings.doorBare),
      style,
      state: 'closed',
      isSecret: settings.doorSecret ?? false,
      ...newDoorLook(style),
      ...(mouth && { piece: mouth.key }),
    };

    // Anchor it the way a render will, so a door as wide as its wall — hence
    // clamped to t = 0.5 — arrives centred on the opening with no centring maths
    // of its own.
    const placed = projectDoorOnto(draft, wall, snap.position);
    draft.position = placed.position;
    draft.angle = placed.angle;

    const refused = this.refusal(draft, wall, wallLength, layer, walls);
    return { door: draft, wall, valid: refused === null, refused };
  }

  /**
   * A door across a cave's opening into another floor: saved on the floor outline, with no wall
   * of its own, as wide as the opening and centred on the line across it (`seamBridgeWall`),
   * which it resolves onto. So it cuts nothing of the walls either side.
   */
  private bridgePlan(wall: ResolvedWall): Omit<DoorPlan, 'placement'> {
    const settings = useStore.getState().tools.settings;
    const style = settings.doorStyle ?? 'single';
    const [a, b] = [wall.points[0], wall.points[wall.points.length - 1]];
    const door: DoorChild = {
      id: '',
      name: '',
      childType: 'door',
      visible: true,
      wallId: doorWallId(wall),
      position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      angle: Math.atan2(b[1] - a[1], b[0] - a[0]),
      width: polylineLength(wall.points),
      style,
      state: 'closed',
      isSecret: settings.doorSecret ?? false,
      ...newDoorLook(style),
    };
    return { door, wall, valid: true, refused: null };
  }

  /**
   * A free-standing door at `point`: a piece of wall exactly the door's width, centred on
   * the point at the tool's angle (`doorAngle`, degrees), drawn as the Wall tool draws (the
   * layer's colour and width), with the door on it. The point is already grid-snapped when
   * snap is on, as every tool's is. A door spanning a gap passes its own angle (radians),
   * width and the set and tint pins of the wall it starts from.
   */
  private freePlan(
    layer: DungeonLayer,
    point: Point,
    spanAngle?: number,
    spanWidth?: number,
    pins: Pick<WallSegment, 'textureSetId' | 'textureTint'> = {},
  ): Omit<DoorPlan, 'placement'> {
    const settings = useStore.getState().tools.settings;
    const style = settings.doorStyle ?? 'single';
    const width = spanWidth ?? Math.max(settings.doorWidth || 1, minDoorWidth(style, settings.doorBare));
    const angle = spanAngle ?? ((settings.doorAngle ?? 0) * Math.PI) / 180;
    const piece = freePiece([point.x, point.y], angle, width, {
      wallType: settings.wallType,
      direction: settings.wallDirection,
      color: layer.style.wallColor,
    });
    if (pins.textureSetId) piece.textureSetId = pins.textureSetId;
    if (pins.textureTint) piece.textureTint = pins.textureTint;
    const door: DoorChild = {
      id: '',
      name: '',
      childType: 'door',
      visible: true,
      wallId: '',
      position: [point.x, point.y],
      angle,
      width,
      style,
      state: 'closed',
      isSecret: settings.doorSecret ?? false,
      freestanding: true,
      ...newDoorLook(style),
    };
    return { door, wall: { ...piece, kind: 'standalone' }, valid: true, refused: null, piece };
  }

  /** M8 (too wide for its wall) and overlap, the two rules a click is silent about: which one refuses it, or null. */
  private refusal(
    door: DoorChild,
    wall: ResolvedWall,
    wallLength: number,
    layer: DungeonLayer,
    walls: ResolvedWall[],
  ): DoorRefusal | null {
    if (door.width > wallLength + WIDTH_EPSILON) return 'tooWide';

    // Overlap is checked against the doors that currently *resolve* onto this
    // wall — a floor door stores no wall id, so its anchor is only known once
    // resolved.
    // M9: Euclidean centre distance is a simplification. It is accurate enough
    // for doors along a single wall; exact edge cases would want a parametric
    // interval check.
    for (const existing of resolveDoors(layer, walls)) {
      if (existing.wall?.id !== wall.id) continue;
      const dist = Math.hypot(
        existing.position[0] - door.position[0],
        existing.position[1] - door.position[1],
      );
      if (dist < (existing.door.width + door.width) / 2) return 'overlap';
    }
    return null;
  }

  /**
   * Draws what the click would place, in the art it would place it in — through
   * `renderResolvedDoor`, the same path the committed door takes, with the same
   * styles (the level's look, and the ring and edge pins of a floor wall). Red
   * says the click will do nothing and why it is refusing (the door overlaps one
   * already there, or its wall is shorter than the style's narrowest door).
   * Under the art, the marks (`previewMarks`): the line the door will close and
   * which of its ends join a wall; the status bar says what kind of door it is.
   *
   * ponytail: no subscription to the tool settings — a style or width change
   * shows on the next pointer move. Add one if the panel ever needs to redraw
   * the ghost with the cursor parked.
   */
  private updateGhost(layer: DungeonLayer, point: Point, raw?: Point): void {
    // Over a placed door the click selects rather than places, and during a
    // slide the door itself is tracking the cursor: either way a placement
    // ghost would be a lie. Open floor shows the free-standing door.
    const walls = this.hoveredDoorId || this.dragFrom || layer.locked ? null : doorSnapWalls(layer);
    const plan = walls && this.planAt(layer, point, walls, raw);
    if (!walls || !plan) {
      this.clearGhost();
      return;
    }
    // On a wall (not open floor, nor across a gap) the dock follows the wall's rock.
    if (this.openingStyle() && !plan.piece) {
      const setId = wallSetOf(plan.wall, layer).textureSetId;
      this.hoverMouth(wallMouthWidths(setId).length > 0 ? setId : undefined);
    }

    const { door } = plan;
    // Only a door on its own piece is joined to anything: one along a wall needs no lines.
    const marks = previewMarks(plan, plan.piece ? blockingLinesOf(layer) : []);
    // The preview sits in the camera's world container: its scale is the zoom.
    const zoom = this.ghost.parent?.parent?.scale.x || 1;
    const key = [
      Math.round(door.position[0] / GHOST_QUANTIZE),
      Math.round(door.position[1] / GHOST_QUANTIZE),
      door.angle.toFixed(3),
      door.width,
      door.style,
      door.kit,
      door.isSecret,
      plan.valid,
      plan.wall.id,
      plan.wall.textureSetId,
      marks.kind,
      marks.refused,
      marks.ends[0].joined,
      marks.ends[1].joined,
      zoom.toFixed(3),
    ].join(':');
    if (key === this.ghostKey) return;

    this.clearGhost();
    this.ghostKey = key;
    this.ghost.alpha = 1;
    this.ghost.tint = plan.valid ? 0xffffff : INVALID_TINT;
    this.ghost.addChild(drawLineMarks(marks, zoom));
    const art = new Container();
    art.alpha = DOOR_ART_ALPHA;
    this.ghost.addChild(art);
    this.ghost.addChild(drawEndMarks(marks, zoom));
    setHoverLine(previewSentence(marks));
    const level = layerLevelLook(layer);
    renderResolvedDoor(
      art,
      // A plain opening draws nothing once placed; its ghost is the arch, so the click has a preview.
      { door: isOpening(door) ? { ...door, bare: false } : door, wall: plan.wall, t: 0.5, position: door.position, angle: door.angle, detached: false },
      layerDrawStyle(layer),
      ringStyles(layer, level),
      edgeStyles(layer, level),
    );
  }

  private clearGhost(): void {
    setHoverLine(null);
    if (this.ghostKey === null) return;
    for (const child of this.ghost.removeChildren()) child.destroy();
    this.ghostKey = null;
  }

  onPointerMove(point: Point, _event?: PointerEvent, raw?: Point): void {
    const activeLayer = activeDungeonLayer();
    if (!activeLayer) return;

    if (this.stairsPress) {
      this.stairsSlide(activeLayer, point);
      return;
    }
    if (this.entrancePress) {
      this.entranceSlide(activeLayer, point);
      return;
    }
    if (this.footPress) {
      this.footDrag(activeLayer, point);
      this.drawFootHandle(activeLayer);
      return;
    }
    if (this.spiralPress) {
      this.spiralPress.at = point;
      const { centre } = this.spiralPress;
      const reach = Math.hypot(point.x - centre.x, point.y - centre.y);
      if (reach >= SPIRAL_MIN) this.updateWayGhost(activeLayer, [], true, this.spiralDraft(centre, point));
      else this.clearGhost();
      return;
    }
    if (this.stairNodes.length > 0) {
      this.updateWayGhost(activeLayer, [...this.stairNodes, [point.x, point.y]], false);
      return;
    }
    const mouth = entranceAt(activeLayer, [(raw ?? point).x, (raw ?? point).y]);
    this.hoveredEntrance = mouth ? entranceSelectionId(mouth.plateau.id, mouth.span.id) : null;
    const over = stairsAt(activeLayer, [(raw ?? point).x, (raw ?? point).y]);
    this.hoveredStairs = over ? stairsSelectionId(over.plateau.id, over.span.id) : null;
    if (useStore.getState().tools.settings.doorStairs) {
      this.hoveredDoorId = null;
      this.drawFootHandle(activeLayer);
      if ((useStore.getState().tools.settings.stairShape ?? 'edge') === 'edge') this.updateStairsGhost(activeLayer, point);
      else this.clearGhost();
      return;
    }
    this.footHandle.clear();

    if (this.pressedDoorId && this.pressPoint) {
      const moved = Math.hypot(point.x - this.pressPoint.x, point.y - this.pressPoint.y);
      if (this.dragFrom || moved > DRAG_SLOP) {
        if (activeLayer.locked) {
          // The press crossed from "select" into "drag" — the moment a locked
          // layer actually has to refuse. Stop tracking so this doesn't warn
          // again on every subsequent move frame of the same gesture.
          notify.warning('Layer is locked');
          this.pressedDoorId = null;
          this.pressPoint = null;
          return;
        }
        this.clearGhost();
        this.slideTo(point, activeLayer);
        return;
      }
    }

    // A placement press holds the leaf it will commit; the ghost stays where it was pressed.
    if (this.pendingLeaf) return;

    this.hoveredDoorId = doorAt(raw ?? point, activeLayer)?.id ?? null;
    // Over stairs or a cave mouth a click picks them: no door ghost there.
    if (!this.hoveredDoorId && (this.hoveredStairs || this.hoveredEntrance)) {
      this.clearGhost();
      return;
    }
    this.hoveredStairs = null;
    this.hoveredEntrance = null;

    // On a cliff edge the Opening style shows the cave mouth a click would make.
    if (!this.hoveredDoorId && this.updateEntranceGhost(activeLayer, point)) return;
    this.updateGhost(activeLayer, point, raw);
  }

  /**
   * Live-slides the pressed door to the pointer. Writes straight to the store so
   * the door tracks the cursor; `onPointerUp` rewinds and replays through the
   * command, which is how one gesture becomes one undo entry (as SelectTool does).
   */
  private slideTo(point: Point, layer: DungeonLayer): void {
    const door = layer.children.find(
      (c): c is DoorChild => c.id === this.pressedDoorId && c.childType === 'door',
    );
    if (!door) return;

    // A door in a doorway (its own short piece between collinear walls) slides along
    // it with the walls following, so the opening stays the door's width wherever it
    // stops. Off that run it is re-anchored as any door is, and the walls go back.
    this.dragLayerFrom ??= layer;
    const from = this.dragLayerFrom;
    const doorway = findDoorway(from, door.id);
    // A door on its own piece, in no doorway, moves with the piece, keeping its angle and
    // width: it is never re-anchored by a drag. Each tick is written from where the slide started.
    if (!doorway && this.pressPoint && isOwnPiece(from, door.id)) {
      this.dragFrom ??= anchorOf(door);
      this.pieceShift = [point.x - this.pressPoint.x, point.y - this.pressPoint.y];
      revertDoorwayLive(from, door.id);
      ownPieceMoveCommand('Move door', from, door.id, this.pieceShift)?.execute();
      return;
    }
    if (doorway && overDoorway(doorway, [point.x, point.y], SNAP_THRESHOLD)) {
      this.dragFrom ??= anchorOf(door);
      this.sealAt = [point.x, point.y];
      writeDoorwayLive(from, door.id, {}, { at: this.sealAt });
      return;
    }
    if (this.sealAt) {
      revertDoorwayLive(from, door.id);
      this.sealAt = null;
    }

    const walls = doorSnapWalls(layer);
    // The nearest wall within snap range wins, so dragging past a corner
    // re-anchors to the wall the pointer has crossed to. Out of range nothing
    // moves — a door cannot be dragged off the walls.
    const snap = snapToNearestWall([point.x, point.y], walls, SNAP_THRESHOLD);
    const wall = snap && walls.find((w) => w.id === snap.wallId);
    if (!wall) return;

    this.dragFrom ??= anchorOf(door);
    // Projection + end clamp come from the resolver, so the committed position is
    // exactly the one the next render resolves to.
    const placed = projectDoorOnto(door, wall, [point.x, point.y]);
    const next: DoorAnchor = {
      wallId: doorWallId(wall),
      position: placed.position,
      angle: placed.angle,
      ...bindDoorToRooms(
        { ...door, position: placed.position, angle: placed.angle, wallId: wall.id },
        walls,
        layer.rooms ?? [],
      ),
    };
    useStore.getState().updateChild(layer.id, door.id, next);
  }

  onPointerUp(_point?: Point): void {
    if (this.stairsPress) {
      this.stairsRelease();
      return;
    }
    if (this.footPress) {
      this.footRelease();
      return;
    }
    if (this.spiralPress) {
      const { layerId, centre, at } = this.spiralPress;
      this.spiralPress = null;
      this.clearGhost();
      const layer = activeDungeonLayer();
      if (!layer || layer.id !== layerId || Math.hypot(at.x - centre.x, at.y - centre.y) < SPIRAL_MIN) return;
      this.placeStairway(layer, [], true, this.spiralDraft(centre, at));
      return;
    }
    if (this.entrancePress) {
      this.entranceRelease();
      return;
    }
    if (this.pendingLeaf) {
      const leaf = this.pendingLeaf;
      const layerId = this.placeLayerId;
      this.pendingLeaf = null;
      this.placeLayerId = null;
      if (layerId) this.commitLeafPlacement(leaf, layerId);
      return;
    }

    const from = this.dragFrom;
    const doorId = this.pressedDoorId;
    const layerFrom = this.dragLayerFrom;
    const sealAt = this.sealAt;
    const pieceShift = this.pieceShift;
    this.pressedDoorId = null;
    this.pressPoint = null;
    this.dragFrom = null;
    this.dragLayerFrom = null;
    this.sealAt = null;
    this.pieceShift = null;
    if (!from || !doorId) return;

    // A door moved with its own piece: both, as one undo entry.
    if (layerFrom && pieceShift) {
      revertDoorwayLive(layerFrom, doorId);
      const cmd = ownPieceMoveCommand('Move door', layerFrom, doorId, pieceShift);
      if (cmd) undoManager.execute(cmd);
      return;
    }

    // A slide inside the doorway: the door and the walls it moved, as one undo entry.
    if (layerFrom && sealAt) {
      revertDoorwayLive(layerFrom, doorId);
      const cmd = doorwayEditCommand('Move door', layerFrom, doorId, {}, {}, { at: sealAt });
      if (cmd) undoManager.execute(cmd);
      return;
    }

    const layer = activeDungeonLayer();
    const moved = layer?.children.find(
      (c): c is DoorChild => c.id === doorId && c.childType === 'door',
    );
    if (!layer || !moved) return;

    const to = anchorOf(moved);
    // Rewind the live preview, then replay it as a command so undo has a clean
    // before/after and the whole slide costs exactly one press of undo.
    useStore.getState().updateChild(layer.id, doorId, from);
    undoManager.execute(new UpdateChildCommand('Move door', layer.id, doorId, from, to));
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      this.cancel();
      return;
    }
    // Enter ends a line of stairs being drawn.
    if (event.key === 'Enter' && this.stairNodes.length > 0) {
      const layer = activeDungeonLayer();
      if (layer) this.finishLine(layer);
      else this.stairNodes = [];
      return;
    }
    if (event.key !== 'Delete' && event.key !== 'Backspace') return;
    const store = useStore.getState();
    const layer = activeDungeonLayer();
    if (!layer) return;
    // A picked stairway comes off the layer, its other end with it.
    const way = store.selection.selectedIds.length === 1 ? layer.children.find((c): c is StairwayChild => c.id === store.selection.selectedIds[0] && c.childType === 'stairway') : undefined;
    if (way) {
      const reason = blockedLayerReason(layer);
      if (reason) {
        notify.warning(reason);
        return;
      }
      undoManager.execute(createChildRemovalCommand(layer.id, way.id, 'Delete stairs'));
      store.setSelectedIds([]);
      this.footHandle.clear();
      return;
    }
    // Picked stairs, else the stairs under the cursor: the flight comes off its plateau's edge.
    const stairsId = store.selection.selectedIds.find((id) => id.startsWith('stairs:')) ?? this.hoveredStairs;
    const stairs = stairsId ? stairsPick(store, stairsId) : null;
    if (stairs && stairs.layer.id === layer.id) {
      const reason = blockedLayerReason(layer);
      if (reason) {
        notify.warning(reason);
        return;
      }
      undoManager.execute(new UpdateChildCommand('Delete stairs', layer.id, stairs.plateau.id, { stairs: stairs.plateau.stairs }, { stairs: withSpan(stairs.plateau, null, stairs.span.id) }));
      store.setSelectedIds([]);
      this.hoveredStairs = null;
      return;
    }
    // A picked cave mouth, else the one under the cursor: the cliff closes again.
    const mouthId = store.selection.selectedIds.find((id) => id.startsWith('entrance:')) ?? this.hoveredEntrance;
    const mouth = mouthId ? entrancePick(store, mouthId) : null;
    if (mouth && mouth.layer.id === layer.id) {
      const reason = blockedLayerReason(layer);
      if (reason) {
        notify.warning(reason);
        return;
      }
      undoManager.execute(new UpdateChildCommand('Delete cave mouth', layer.id, mouth.plateau.id, { entrances: mouth.plateau.entrances }, { entrances: withEntrance(mouth.plateau, null, mouth.span.id) }));
      store.setSelectedIds([]);
      this.hoveredEntrance = null;
      return;
    }
    // Delete removes the selection; hover stays the target when nothing is
    // selected, which is how the tool worked before it could select.
    const selected = store.selection.selectedIds.find((id) =>
      layer.children.some((c) => c.id === id && c.childType === 'door'),
    );
    const target = selected ?? this.hoveredDoorId;
    if (!target) return;
    // Hover is set by an unguarded onPointerMove and the keydown listener is
    // document-level, so neither path already checked the layer — do it here,
    // right before the mutation.
    const reason = blockedLayerReason(layer);
    if (reason) {
      notify.warning(reason);
      return;
    }
    // A door on its own piece takes the piece with it (createChildRemovalCommand).
    undoManager.execute(createChildRemovalCommand(layer.id, target, 'Delete door'));
    if (selected) store.setSelectedIds([]);
    this.hoveredDoorId = null;
  }

  getPreview(): PreviewShape | null {
    // Retired: the shared blue line said "a door of some width goes roughly
    // here". The ghost draws the door itself, at the width that will commit, so
    // a second preview under it would only be a worse one.
    return null;
  }

  /** A placed door is draggable, so say so before the user finds out by accident. */
  getHoverCursor(): string | null {
    if (this.dragFrom || this.stairsPress?.moved || this.entrancePress?.moved || this.footPress?.moved) return 'grabbing';
    return this.hoveredDoorId || this.hoveredStairs || this.hoveredEntrance ? 'move' : null;
  }

  cancel(): void {
    // Escape mid-slide puts the door back where it was picked up; the tool exit
    // that Escape also means then has nothing half-applied behind it.
    const layer = this.dragFrom ? activeDungeonLayer() : undefined;
    // Escape mid-slide puts stairs back where they were picked up too.
    if (this.stairsPress?.moved) useStore.getState().updateChild(this.stairsPress.layerId, this.stairsPress.plateauId, { stairs: this.stairsPress.before });
    this.stairsPress = null;
    this.hoveredStairs = null;
    // And a cave mouth.
    if (this.entrancePress?.moved) useStore.getState().updateChild(this.entrancePress.layerId, this.entrancePress.plateauId, { entrances: this.entrancePress.before });
    this.entrancePress = null;
    this.hoveredEntrance = null;
    // A line or spiral of stairs being drawn is dropped; a foot handle mid-drag goes back.
    const foot = this.footPress;
    if (foot?.moved) {
      if (foot.kind === 'span') useStore.getState().updateChild(foot.layerId, foot.plateauId, { stairs: foot.before });
      else useStore.getState().updateChild(foot.layerId, foot.childId, foot.before);
    }
    this.footPress = null;
    this.stairNodes = [];
    this.spiralPress = null;
    this.footHandle.clear();
    if (this.dragLayerFrom && (this.sealAt || this.pieceShift) && this.pressedDoorId) {
      revertDoorwayLive(this.dragLayerFrom, this.pressedDoorId);
    } else if (layer && this.dragFrom && this.pressedDoorId) {
      useStore.getState().updateChild(layer.id, this.pressedDoorId, this.dragFrom);
    }
    this.dragLayerFrom = null;
    this.sealAt = null;
    this.pieceShift = null;
    this.dragFrom = null;
    this.pressedDoorId = null;
    this.pressPoint = null;
    this.lastClick = null;
    this.snapResult = null;
    this.hoveredDoorId = null;
    this.pendingLeaf = null;
    this.placeLayerId = null;
    // `ToolManager.switchTool` cancels the outgoing tool, so this is also the
    // tool-exit clear — the ghost must not outlive the door tool being active.
    this.clearGhost();
  }

  isActive(): boolean {
    return (
      this.dragFrom !== null ||
      this.pendingLeaf !== null ||
      this.stairsPress?.moved === true ||
      this.entrancePress?.moved === true ||
      this.footPress?.moved === true ||
      this.spiralPress !== null ||
      this.stairNodes.length > 0
    );
  }
}
