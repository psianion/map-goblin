import type { DungeonLayer, DungeonStyle, ShapeChild } from '../store/types';
import type { CornerStyle, Room, RoomArea, RoomLook, WallSegment, WallType } from './types';
import { WALL_TYPE_OCCLUSION } from './occlusion';
import { roomIndexOf } from './roomIndex';
import { caveEdges, onCaveEdge } from './caveFloor';
import type { ResolvedDoor } from './wallResolve';
import { shapeRing } from './plateaus';

/*
 * How a wall looks: which texture set its stones come from, how they are tinted and how
 * thick the band is. One resolution for the renderer, node editing and the preset command,
 * so a pin written by one is read the same way by the others.
 */

export interface WallLook {
  /** Texture set of the stones. Empty or absent means no stones. */
  setId: string | undefined;
  tint: string;
  width: number;
  /** Which corner pieces its turns take. */
  corner: CornerStyle;
}

/**
 * What the renderers fall back to for a style key a layer may leave out. A preset that
 * pins drawn work writes these rather than `undefined`, which loses to nothing in a
 * spread, is dropped by JSON on save and so cannot hold anything.
 *
 * An empty texture set id means "no set", the same as the key being absent.
 */
export const STYLE_KEY_DEFAULTS: Readonly<Partial<DungeonStyle>> = {
  floorBleed: 0,
  wallTextureSetId: '',
  defaultTextureId: '',
};

/**
 * The `RoomLook` key a layer style key answers to, for the keys a level's look can
 * supply. The layer's own value wins; one it leaves unset falls through to its level.
 */
export const STYLE_TO_LOOK_KEY: Readonly<Partial<Record<keyof DungeonStyle, keyof RoomLook>>> = {
  defaultTextureId: 'floorTextureId',
  defaultTextureTint: 'floorTint',
  wallTextureSetId: 'wallTextureSetId',
  wallTextureTint: 'wallTextureTint',
  wallWidth: 'wallWidth',
};

/**
 * The value a style key paints with: the layer's; else, when the layer leaves it
 * unset, its level's look (pass the layer's `Level.look`); else the renderer's fallback.
 */
export function styleValueOrDefault<K extends keyof DungeonStyle>(
  style: DungeonStyle,
  key: K,
  levelLook?: RoomLook,
): DungeonStyle[K] {
  const v = style[key];
  if (v !== undefined) return v;
  const lookKey = STYLE_TO_LOOK_KEY[key];
  const fromLevel = lookKey && levelLook ? levelLook[lookKey] : undefined;
  return (fromLevel !== undefined ? fromLevel : STYLE_KEY_DEFAULTS[key]) as DungeonStyle[K];
}

/*
 * How a level's look meets a layer's style (the rule `lookScope.ts` resolves for the cards):
 *
 * - Keys a layer can leave unset — the floor texture (`defaultTextureId`), the floor tint
 *   (`defaultTextureTint`) and the wall set (`wallTextureSetId`) — take the layer's value
 *   when it has one (`undefined` is unset; `''` is a pin of "none"), else the level's.
 * - The wall tint and width are always present on a layer style, so a level could never
 *   be reached through them: there an explicit level pin wins over the layer's value (and
 *   over a floor's outline pin, which is the layer's value frozen by a preset).
 * - A room or area pin wins over both; that part is `edgeStyles`.
 * - A level floor texture paints the floors that have no texture of their own, on layers
 *   with no `defaultTextureId` (see `levelFloorTextureId`).
 */

/** The level's wall tint and width, the keys it pins over the layer's. Null when it pins neither. */
function levelWallPins(level: RoomLook | undefined): Partial<DungeonStyle> | null {
  if (!level) return null;
  let out: Partial<DungeonStyle> | null = null;
  if (level.wallTextureTint !== undefined) (out ??= {}).wallTextureTint = level.wallTextureTint;
  if (level.wallWidth !== undefined) (out ??= {}).wallWidth = level.wallWidth;
  return out;
}

const levelStyleMemo = new WeakMap<DungeonStyle, { level: RoomLook | undefined; out: DungeonStyle }>();

/**
 * The style a layer draws its walls with once its level's look is folded in: the
 * level's wall set where the layer leaves its own unset, the level's wall tint and
 * width where the level pins them. The layer's own style object when the level
 * changes nothing, and the same object for the same pair, so memo keys downstream
 * hold.
 */
export function levelStyle(style: DungeonStyle, level: RoomLook | undefined): DungeonStyle {
  if (!level) return style;
  const hit = levelStyleMemo.get(style);
  if (hit && hit.level === level) return hit.out;
  let out = style;
  const pins = levelWallPins(level);
  const set = style.wallTextureSetId === undefined ? level.wallTextureSetId : undefined;
  if (pins || set !== undefined) {
    out = { ...style, ...pins };
    if (set !== undefined) out.wallTextureSetId = set;
  }
  levelStyleMemo.set(style, { level, out });
  return out;
}

/**
 * The texture a floor with none of its own paints with: the level's floor texture,
 * on a layer that names no `defaultTextureId`. Undefined otherwise (the floor
 * paints its colour, as it always has).
 */
export function levelFloorTextureId(style: DungeonStyle, level: RoomLook | undefined): string | undefined {
  if (style.defaultTextureId !== undefined) return undefined;
  return level?.floorTextureId || undefined;
}

/** A standalone wall's band width: its own pin when it has one, else the layer's. */
export function wallWidthOf(wall: Pick<WallSegment, 'width'>, layerWidth: number): number {
  return typeof wall.width === 'number' && wall.width > 0 ? wall.width : layerWidth;
}

/** A standalone wall's look: each of its pins, else the layer's value. */
export function standaloneWallLook(wall: WallSegment, style: DungeonStyle): WallLook {
  return {
    setId: wall.textureSetId !== undefined ? wall.textureSetId || undefined : style.wallTextureSetId || undefined,
    tint: wall.textureTint ?? style.wallTextureTint,
    width: wallWidthOf(wall, style.wallWidth),
    corner: wall.cornerStyle ?? style.wallCornerStyle ?? 'sharp',
  };
}

/** The wall keys of a style, as a look. */
export function styleWallLook(style: DungeonStyle): WallLook {
  return {
    setId: style.wallTextureSetId || undefined,
    tint: style.wallTextureTint,
    width: style.wallWidth,
    corner: style.wallCornerStyle ?? 'sharp',
  };
}

/**
 * The style keys a ring of the outline is drawn with: the stones' set, tint and width, and
 * the colour of the grid lines over the floor inside it.
 */
const OUTLINE_KEYS = ['wallTextureSetId', 'wallTextureTint', 'wallWidth', 'wallColor'] as const;

/** A floor's outline pins; `noBand` is its edge band set to None. */
type Pins = Partial<DungeonStyle> & { noBand?: true };

/**
 * Which wall sets are cave bands. The pack catalogue answers (it registers itself, see
 * packCatalog.ts); shared code never reads the catalogue, so until then nothing is a band.
 */
let isBandSetId: (setId: string) => boolean = () => false;

export function setBandSetTest(test: (setId: string) => boolean): void {
  isBandSetId = test;
  ringMemo.clear();
}

function outlinePins(shape: ShapeChild): Pins | null {
  const o = shape.styleOverrides as Partial<DungeonStyle> | undefined;
  let out: Pins | null = null;
  for (const k of OUTLINE_KEYS) {
    if (o?.[k] === undefined) continue;
    out ??= {};
    (out as Record<string, unknown>)[k] = o[k];
  }
  // The floor's own edge band comes first, over the layer's and any preset pin.
  if (typeof shape.edgeBand === 'string') (out ??= {}).wallTextureSetId = shape.edgeBand;
  else if (shape.edgeBand === null) (out ??= {}).noBand = true;
  return out;
}

/**
 * The set a walled floor's own outline is drawn with on a layer drawing with `style` (its
 * level folded in, `levelStyle`): its edge band, else its pinned set, else the layer's; an
 * edge band of None takes a band away and leaves stone walls. '' for none.
 */
export function floorWallSet(shape: ShapeChild, style: DungeonStyle): string {
  const pins = outlinePins(shape);
  const set = (pins?.wallTextureSetId !== undefined ? pins.wallTextureSetId : style.wallTextureSetId) || '';
  return pins?.noBand && set && isBandSetId(set) ? '' : set;
}

const samePins = (a: Pins | null, b: Pins | null): boolean =>
  OUTLINE_KEYS.every((k) => (a?.[k] ?? null) === (b?.[k] ?? null)) && !!a?.noBand === !!b?.noBand;

/** Most vertices a ring is sampled at when working out which floor it belongs to. */
const RING_SAMPLES = 24;
const ON_EDGE = 1e-4;

function onOrInside(x: number, y: number, poly: readonly [number, number][], onEdge: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    // On the edge counts: a union's corners sit on the shapes' own boundaries.
    const dx = xj - xi;
    const dy = yj - yi;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - xi) * dx + (y - yi) * dy) / len2)) : 0;
    if (Math.hypot(x - (xi + dx * t), y - (yi + dy * t)) < onEdge) return true;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function bbox(poly: readonly [number, number][]): [number, number, number, number] {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of poly) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/**
 * The floor a ring of the merged outline belongs to: the shape most of the ring's vertices
 * sit on or inside, the earliest drawn on a tie. Null when none does. `onEdge` is how near
 * a shape's outline counts as on it: a ring that came out of a union is snapped to the
 * union's grid, so its caller passes that snap.
 */
export function ringOwner<T extends Pick<ShapeChild, 'contours'>>(
  ring: readonly [number, number][],
  shapes: readonly T[],
  onEdge: number = ON_EDGE,
): T | null {
  if (ring.length === 0) return null;
  const [rx0, ry0, rx1, ry1] = bbox(ring);
  const step = Math.max(1, Math.floor(ring.length / RING_SAMPLES));
  let best: T | null = null;
  let bestHits = 0;
  for (const shape of shapes) {
    const outer = shape.contours[0];
    if (!outer || outer.length < 3) continue;
    const [sx0, sy0, sx1, sy1] = bbox(outer);
    if (sx1 < rx0 - onEdge || sx0 > rx1 + onEdge || sy1 < ry0 - onEdge || sy0 > ry1 + onEdge) continue;
    let hits = 0;
    for (let i = 0; i < ring.length; i += step) if (onOrInside(ring[i][0], ring[i][1], outer, onEdge)) hits++;
    if (hits > bestHits) {
      best = shape;
      bestHits = hits;
    }
  }
  return best;
}

const ringMemo = new Map<string, { keys: readonly unknown[]; out: DungeonStyle[] }>();

/**
 * The style each ring of `layer.mergedFloor` draws with: the layer's, with the owning
 * floor's outline pins (stone set, tint and width, grid line colour) on top. A preset pins
 * those on the floors already drawn, so their outline keeps its look while the layer moves on.
 * `level` is the look of the layer's level, folded in by `levelStyle`'s rule; every caller
 * that draws or lays out the stones passes it, so they all agree.
 *
 * Without any outline pin on the layer, or with every floor pinned alike, no ring needs
 * placing and nothing is measured.
 */
export function ringStyles(layer: DungeonLayer, level?: RoomLook): DungeonStyle[] {
  const rings = layer.mergedFloor ?? [];
  const hit = ringMemo.get(layer.id);
  const keys = [rings, layer.children, layer.style, level] as const;
  if (hit && hit.keys.every((k, i) => k === keys[i])) return hit.out;

  const base = levelStyle(layer.style, level);
  // The level's tint and width beat a floor's outline pin too: that pin is only the
  // layer's own value, frozen onto drawn floors by a preset.
  const levelPins = levelWallPins(level);
  const pinned = ({ noBand, ...p }: Pins): DungeonStyle => {
    const style = { ...base, ...p, ...levelPins };
    // None takes the band away and leaves stone walls as they are.
    if (noBand && style.wallTextureSetId && isBandSetId(style.wallTextureSetId)) style.wallTextureSetId = '';
    return style;
  };
  // Walled floors only: the rings are the union's, which no ground piece is part of.
  const shapes = layer.children.filter((c): c is ShapeChild => c.childType === 'shape' && c.visible !== false && !c.ground);
  const pins = shapes.map(outlinePins);
  let out: DungeonStyle[];
  if (pins.every((p) => p === null)) {
    out = rings.map(() => base);
  } else if (pins.every((p) => samePins(p, pins[0]))) {
    const style = pinned(pins[0] ?? {});
    out = rings.map(() => style);
  } else {
    out = rings.map((ring) => {
      const owner = ringOwner(ring, shapes);
      const p = owner ? pins[shapes.indexOf(owner)] : null;
      return p ? pinned(p) : base;
    });
  }
  ringMemo.set(layer.id, { keys, out });
  return out;
}

/** The look ring `ring` of a layer's outline is drawn with (pass the layer's level look). */
export function ringLook(layer: DungeonLayer, ring: number, level?: RoomLook): WallLook {
  return styleWallLook(ringStyles(layer, level)[ring] ?? levelStyle(layer.style, level));
}

/**
 * The look of the wall a door sits in, resolved the way `renderNodeWalls` lays
 * it: a drawn wall's own pins, a floor ring's pins (a preset pins the floors it
 * found), else the layer's. Which kit the door is built from follows the set.
 */
export function doorWallLook(
  resolved: ResolvedDoor,
  style: DungeonStyle,
  ringStyles?: readonly DungeonStyle[],
  edgeStyles?: readonly (readonly DungeonStyle[] | null)[],
): WallLook {
  // A door the server placed on the full map carries that wall's look (`DoorChild.placed`).
  const placed = resolved.door.placed?.look;
  if (placed) return { setId: placed.setId, tint: placed.tint, width: placed.width, corner: placed.corner };
  const wall = resolved.wall;
  if (wall?.kind === 'standalone') return standaloneWallLook(wall, style);
  if (wall?.kind === 'floor' && wall.ring !== undefined) {
    const edge = wall.edge !== undefined ? edgeStyles?.[wall.ring]?.[wall.edge] : undefined;
    return styleWallLook(edge ?? ringStyles?.[wall.ring] ?? style);
  }
  // A door across a cave's opening into a walled floor: the look of the wall it stands in.
  if (wall?.doorLook) {
    const { ring, edge } = wall.doorLook;
    return styleWallLook(edgeStyles?.[ring]?.[edge] ?? ringStyles?.[ring] ?? style);
  }
  const look = styleWallLook(style);
  // A painted cave's wall: its rock's own width when its floors pin one.
  return { ...look, setId: wall?.textureSetId || look.setId, tint: wall?.textureTint ?? look.tint, width: wall?.bandWidth ?? look.width };
}

/* ── Per-edge styles: rooms, areas and floors that pin a wall look ─────────
 *
 * A room (or the area it sits in) may pin the wall keys of its look. Walls stay the
 * layer's — a room never owns one — so the pin is read edge by edge: an edge of the
 * floor outline draws with the look of the room on its floor side. Floors pinned unlike
 * one another (a passage with its own band between two chambers) are read the same way:
 * an edge draws with the floor it runs along. Where neither pins anything apart, which is
 * nearly every map, every ring answers null and the renderers take the per-ring path
 * exactly as before.
 */

/** The wall keys of a room's look, and the style keys they draw with (the same names). */
const ROOM_WALL_KEYS = ['wallTextureSetId', 'wallTextureTint', 'wallWidth'] as const;

/** How far inside the floor an edge's midpoint is probed for its room, in cells. */
export const EDGE_ROOM_NUDGE = 0.05;

const hasWallPin = (look: RoomLook | undefined): boolean =>
  !!look && ROOM_WALL_KEYS.some((k) => look[k] !== undefined);

/** Whether any room on the layer, or any area of it, pins a wall key. */
export function roomsPinWalls(layer: Pick<DungeonLayer, 'rooms' | 'areas'>): boolean {
  return (layer.rooms ?? []).some((r) => hasWallPin(r.look)) || (layer.areas ?? []).some((a) => hasWallPin(a.look));
}

/** The wall keys a room's own look or its area's pins, nearest first; null when neither pins any. */
export function roomWallPins(room: Room, areas: readonly RoomArea[] | undefined): Partial<DungeonStyle> | null {
  const area = room.areaId ? areas?.find((a) => a.id === room.areaId) : undefined;
  let out: Partial<DungeonStyle> | null = null;
  for (const k of ROOM_WALL_KEYS) {
    const v = room.look?.[k] ?? area?.look?.[k];
    if (v === undefined) continue;
    out ??= {};
    (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/**
 * The room whose floor an outline edge `a`→`b` bounds: the room at the edge's midpoint
 * nudged a hair to either side (the other side is off the floor, so at most one answers).
 */
export function edgeRoom(
  rooms: readonly Room[] | undefined,
  a: readonly [number, number],
  b: readonly [number, number],
): Room | null {
  if (!rooms?.length) return null;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return null;
  const nx = (-dy / len) * EDGE_ROOM_NUDGE;
  const ny = (dx / len) * EDGE_ROOM_NUDGE;
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const index = roomIndexOf(rooms);
  const room = index.roomAt(mx + nx, my + ny) ?? index.roomAt(mx - nx, my - ny);
  return room && !room.orphaned ? room : null;
}

const edgeMemo = new Map<string, { keys: readonly unknown[]; out: (DungeonStyle[] | null)[] }>();

/**
 * The style each edge of each ring of `layer.mergedFloor` draws with: for ring `i`, null
 * when every edge takes the ring's style (`ringStyles(layer)[i]`), else one style per edge
 * (edge `e` runs from vertex `e` to vertex `e + 1`, wrapping). Each edge takes, in order: the
 * wall keys its room or area pins; else, where floors are pinned unlike one another, the pins
 * of the floor whose own outline it lies on (the later floor where two do; the layer's for a
 * floor with none); else the ring's. An edge along a painted cave's outline takes no stone (the
 * cave's rock stands there). Edges that resolve alike share one style object, so a renderer
 * can batch runs by identity.
 */
export function edgeStyles(layer: DungeonLayer, level?: RoomLook): (DungeonStyle[] | null)[] {
  const rings = layer.mergedFloor ?? [];
  const keys = [rings, layer.children, layer.style, layer.rooms, layer.areas, level] as const;
  const hit = edgeMemo.get(layer.id);
  if (hit && hit.keys.every((k, i) => k === keys[i])) return hit.out;

  let out: (DungeonStyle[] | null)[];
  const pinning = roomsPinWalls(layer);
  // A stretch of ring that carries a painted cave's rock gets no stone from the floor the ring
  // belongs to (a hole carved through a cave and the floor under it): one edge there, the rock.
  const caves = caveEdges(layer);
  // Floors pinned unlike one another: each edge takes the floor whose own outline it runs along.
  const floors = floorsPinnedApart(layer, level);
  if (!pinning && caves.length === 0 && !floors) {
    out = rings.map(() => null);
  } else {
    const base = ringStyles(layer, level);
    const pinsOf = new Map<string, Partial<DungeonStyle> | null>();
    // One merged style per distinct (edge style, pin set), so equal edges are identical.
    const merged = new Map<DungeonStyle, Map<Partial<DungeonStyle>, DungeonStyle>>();
    out = rings.map((ring, i) => {
      const n = ring.length;
      if (n < 2) return null;
      const ringStyle = base[i] ?? levelStyle(layer.style, level);
      let styles: DungeonStyle[] | null = null;
      let rock: DungeonStyle | null = null;
      const own = floors ? floorStylesAlong(ring, floors, ringStyle) : null;
      if (own) styles = own;
      for (let e = 0; e < n; e++) {
        const [a, b] = [ring[e], ring[(e + 1) % n]];
        const edgeStyle = own?.[e] ?? ringStyle;
        if (caves.length > 0 && edgeStyle.wallTextureSetId && onCaveEdge([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], caves)) {
          rock ??= { ...ringStyle, wallTextureSetId: '' };
          styles ??= new Array<DungeonStyle>(n).fill(ringStyle);
          styles[e] = rock;
          continue;
        }
        if (!pinning) continue;
        const room = edgeRoom(layer.rooms, a, b);
        if (!room) continue;
        let pins = pinsOf.get(room.id);
        if (pins === undefined) pinsOf.set(room.id, (pins = roomWallPins(room, layer.areas)));
        if (!pins) continue;
        let byPins = merged.get(edgeStyle);
        if (!byPins) merged.set(edgeStyle, (byPins = new Map()));
        let style = byPins.get(pins);
        if (!style) byPins.set(pins, (style = { ...edgeStyle, ...pins }));
        styles ??= new Array<DungeonStyle>(n).fill(ringStyle);
        styles[e] = style;
      }
      return styles;
    });
  }
  edgeMemo.set(layer.id, { keys, out });
  return out;
}

/** A walled floor's own outline, flattened as the union is drawn from, and its box. */
interface OutlineFloor {
  shape: ShapeChild;
  rings: [number, number][][];
  box: [number, number, number, number];
}

/** An outline floor with the style its outline draws with: its pins over the layer's, or the layer's. */
interface PinnedFloor extends OutlineFloor {
  style: DungeonStyle;
}

/** How near a floor's own outline an edge's midpoint counts as on it, cells: the union rounds to hundredths. */
const ON_OUTLINE = 0.01;

/** The layer's visible walled floors. */
const walledShapes = (layer: DungeonLayer): ShapeChild[] =>
  layer.children.filter((c): c is ShapeChild => c.childType === 'shape' && c.visible !== false && !c.ground);

/** `shape`'s own outline, or null for one with no ring to draw. */
function outlineOf(shape: ShapeChild): OutlineFloor | null {
  const rings = shape.contours.map((_, i) => shapeRing(shape, i)).filter((r) => r.length >= 2);
  return rings.length === 0 ? null : { shape, rings, box: bbox(rings.flat()) };
}

/** Of `floors` (last drawn first), those whose box comes near `ring`'s. */
function floorsNear<T extends OutlineFloor>(floors: readonly T[], ring: readonly [number, number][]): T[] {
  const [rx0, ry0, rx1, ry1] = bbox(ring);
  return floors.filter((f) => f.box[2] >= rx0 - ON_OUTLINE && f.box[0] <= rx1 + ON_OUTLINE && f.box[3] >= ry0 - ON_OUTLINE && f.box[1] <= ry1 + ON_OUTLINE);
}

/** The floor an outline edge with midpoint `m` belongs to: the first of `floors` (last drawn first) whose own outline holds it. */
function floorOfEdge<T extends OutlineFloor>(floors: readonly T[], m: readonly [number, number]): T | undefined {
  return floors.find(
    (f) => m[0] >= f.box[0] - ON_OUTLINE && m[0] <= f.box[2] + ON_OUTLINE && m[1] >= f.box[1] - ON_OUTLINE && m[1] <= f.box[3] + ON_OUTLINE && onRings(m, f.rings),
  );
}

/**
 * The walled floor whose own outline holds point `m` of an outline edge, by the attribution
 * `edgeStyles` draws with (the later floor where two do), and the index of its contour that
 * holds it; null where no floor's outline does.
 */
export function floorOwningEdge(layer: DungeonLayer, m: readonly [number, number]): { shape: ShapeChild; contour: number } | null {
  const shapes = walledShapes(layer);
  for (let k = shapes.length - 1; k >= 0; k--) {
    const shape = shapes[k];
    for (let i = 0; i < shape.contours.length; i++) {
      const ring = shapeRing(shape, i);
      if (ring.length >= 2 && onRings(m, [ring])) return { shape, contour: i };
    }
  }
  return null;
}

/** The wall keys a pick on a floor card writes, as a room's look names them. */
export type FloorWallKey = 'wallTextureSetId' | 'wallWidth';

/**
 * The rooms on `layer` whose own look pins `key` and so draws over at least one edge of the
 * floor `floorId`'s own outline, by the attribution `edgeStyles` draws with (each outline edge
 * belongs to the later floor whose outline holds it; its room is `edgeRoom`'s). A pin that comes
 * from the room's area is not the room's own: such a room is not named. For a pick on that floor
 * to show, these rooms' pins of `key` go. Empty for a ground piece or a layer with no union.
 */
export function roomsOverridingFloor(layer: DungeonLayer, floorId: string, key: FloorWallKey): string[] {
  const pinning = (layer.rooms ?? []).some((r) => !r.orphaned && r.look?.[key] !== undefined);
  const rings = layer.mergedFloor ?? [];
  if (!pinning || rings.length === 0) return [];
  const floors: OutlineFloor[] = [];
  const shapes = walledShapes(layer);
  for (let k = shapes.length - 1; k >= 0; k--) {
    const f = outlineOf(shapes[k]);
    if (f) floors.push(f);
  }
  const own = floors.find((f) => f.shape.id === floorId);
  if (!own) return [];
  const out = new Set<string>();
  for (const ring of rings) {
    const n = ring.length;
    if (n < 2 || floorsNear([own], ring).length === 0) continue;
    const near = floorsNear(floors, ring);
    for (let e = 0; e < n; e++) {
      const a = ring[e];
      const b = ring[(e + 1) % n];
      if (floorOfEdge(near, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]) !== own) continue;
      const room = edgeRoom(layer.rooms, a, b);
      if (room && room.look?.[key] !== undefined) out.add(room.id);
    }
  }
  return [...out];
}

/**
 * The walled floors, last drawn first, each with the style its own outline draws with; null when
 * every floor draws its outline alike (no pins, or the same pins on all), which is nearly every
 * map: then nothing is measured.
 */
function floorsPinnedApart(layer: DungeonLayer, level: RoomLook | undefined): PinnedFloor[] | null {
  const shapes = walledShapes(layer);
  const pins = shapes.map(outlinePins);
  if (pins.every((p) => p === null) || pins.every((p) => samePins(p, pins[0]))) return null;
  const base = levelStyle(layer.style, level);
  const levelPins = levelWallPins(level);
  const out: PinnedFloor[] = [];
  for (let k = shapes.length - 1; k >= 0; k--) {
    const outline = outlineOf(shapes[k]);
    if (!outline) continue;
    const p = pins[k];
    let style = base;
    if (p) {
      const { noBand, ...keys } = p;
      style = { ...base, ...keys, ...levelPins };
      if (noBand && style.wallTextureSetId && isBandSetId(style.wallTextureSetId)) style.wallTextureSetId = '';
    }
    out.push({ ...outline, style });
  }
  return out;
}

/** Whether `p` lies on one of `rings`' edges, within ON_OUTLINE. */
function onRings(p: readonly [number, number], rings: readonly (readonly [number, number])[][]): boolean {
  for (const r of rings) {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [xi, yi] = r[i];
      const dx = r[j][0] - xi;
      const dy = r[j][1] - yi;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - xi) * dx + (p[1] - yi) * dy) / len2)) : 0;
      if (Math.hypot(p[0] - (xi + dx * t), p[1] - (yi + dy * t)) <= ON_OUTLINE) return true;
    }
  }
  return false;
}

const sameOutline = (a: DungeonStyle, b: DungeonStyle): boolean => OUTLINE_KEYS.every((k) => a[k] === b[k]);

/**
 * The style each edge of `ring` draws with by the floor whose own outline it lies on (the later
 * floor where two do): that floor's, as the ring's own style object where they draw alike; the
 * ring's where no floor's outline holds it. Null when every edge draws as the ring does.
 */
function floorStylesAlong(ring: readonly [number, number][], floors: readonly PinnedFloor[], ringStyle: DungeonStyle): DungeonStyle[] | null {
  const n = ring.length;
  const near = floorsNear(floors, ring);
  if (near.length === 0) return null;
  const looks = new Map<PinnedFloor, DungeonStyle>();
  let out: DungeonStyle[] | null = null;
  for (let e = 0; e < n; e++) {
    const a = ring[e];
    const b = ring[(e + 1) % n];
    const floor = floorOfEdge(near, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
    if (!floor) continue;
    let style = looks.get(floor);
    if (!style) looks.set(floor, (style = sameOutline(floor.style, ringStyle) ? ringStyle : floor.style));
    if (style === ringStyle) continue;
    out ??= new Array<DungeonStyle>(n).fill(ringStyle);
    out[e] = style;
  }
  return out;
}

/* ── Wall types ───────────────────────────────────────── */

/**
 * The three kinds of wall the engine tells apart. Lighting and sight read only whether a
 * wall blocks light, so of the five stored types, normal and ethereal behave alike, as do
 * terrain and invisible. Window stands alone: drawn as a wall, but light passes through.
 */
export type WallTypeGroup = 'solid' | 'window' | 'open';

export function wallTypeGroup(type: WallType): WallTypeGroup {
  if (type === 'window') return 'window';
  return WALL_TYPE_OCCLUSION[type]?.blocksLight === false ? 'open' : 'solid';
}

/** The stored type each group writes for a newly drawn wall. */
export const GROUP_WALL_TYPE: Record<WallTypeGroup, WallType> = {
  solid: 'normal',
  window: 'window',
  open: 'invisible',
};
