// Door kits: what a door is built from when its wall belongs to a kit that has
// doors (Fieldstone, Palisade, Cave Ink), or when the door picks a kit itself
// (`DoorChild.kit`).
//
// A door leaf is never one picture fitted to the opening. It is slices laid end
// to end: a hinge cap, plank tiles and a latch cap (GG_Door_Kits in gg-forge,
// drawn by forge/door-kits.mjs). The caps keep their length; a wider door gets
// more tiles, so the planks lengthen while the hinge and handle stay the size
// they were drawn. A stone or wood leaf's thickness is fixed too: a door is as
// thick as a door whatever the wall is doing, and what follows the wall is the
// jamb, which always fills the wall's full depth. The cave is the exception: its
// leaf is as deep as the band's rock and is sized with it (`kitAt`), and it
// swings about the jamb rock's centre rather than the jamb's face. A pack's
// painted door (`whole`) follows the wall's depth: in a composed wall its frame's
// posts reach exactly across the wall (`wholeDoorScale`) while keeping their
// painted width along it (`doorPostDepth`), and its leaf thickens with the wall
// in the art's own proportion; in cave rock and free-standing it keeps its
// painted size.
//
// Everything here is cells and radians, and pure, so the geometry is testable
// without a GPU; doorRenderer.ts turns it into sprites.

import type { DoorChild } from '../shared/types';
import { BAND_DRAWN_WIDTH, bandScale, getDoorKitEntries } from './packCatalog';

/** The kits built in, drawn as slices. A pack may declare more (`packDoorKits`), by their own ids. */
export type BuiltInDoorKitId = 'stone' | 'wood' | 'cave';
export type DoorKitId = NonNullable<DoorChild['kit']>;
export type LeafPiece = 'hinge' | 'tile-a' | 'tile-b' | 'latch';

/** The cave rock's depth, stone and ink, at bandScale 1, cells: what a cave leaf and its jambs are drawn to. */
export const CAVE_ROCK = 0.7;
/** How far the cave jamb rock's centre sits behind the opening's edge, as a share of the rock's depth. */
const CAVE_JAMB_CENTRE = 0.17;

/** Which jamb closes a cave wall either side of an opening (`DoorChild.jamb`). */
export type DoorJamb = NonNullable<DoorChild['jamb']>;

export interface DoorKit {
  id: DoorKitId;
  /** Leaf thickness, cells. */
  thickness: number;
  hingeLength: number;
  latchLength: number;
  /** A tile's drawn length; placed tiles share the leftover and land near it. */
  tileLength: number;
  /** Height of every leaf slice's canvas, cells. The leaf is centred across it. */
  sliceCells: number;
  /**
   * How the leaf hangs. `pin`: it turns about its hinge corner, which rides the
   * jamb's face (`hingeDepth`). `band`: the cave's, drawn at bandScale 1 and sized
   * with the wall (`kitAt`), turning about the jamb rock's centre (`bandHingeEnd`).
   */
  hang: 'pin' | 'band' | 'whole';
  /** A pack's kit (`whole`, see `packDoorKits`): its name, and the entries of its leaf and frames. */
  label?: string;
  whole?: WholeDoorArt;
  /** Multiplied into the grey-master leaf, the way a wall tint is. */
  tint: string;
  /**
   * How the cut ends of the wall are closed either side of the opening.
   * `ending`: the wall set's own end cap, the piece a wall wears at a free end,
   * `capPx` being how far its stone reaches past the tile's centre.
   * `art`: the kit's own jamb (`doorkit-<id>-jamb`), drawn for the opening's
   * start edge with the edge at (originX, originY) on a w x h cell canvas.
   */
  jamb: { kind: 'ending'; capPx: number } | { kind: 'art'; w: number; h: number; originX: number; originY: number } | { kind: 'posts' };
}

/** A frame a pack ships: its entry, and its posts' inner and outer faces out from the tile's centre, cells. */
export interface DoorFrameArt {
  entryId: string;
  post: [number, number];
  /** How deep its posts are painted across the one-cell tile, cells: the entry's measure, else `POST_PAINT`. */
  depth: number;
}

/**
 * A pack's whole-leaf door: the leaf, one tile painted along its width with the hinge at its
 * right end, and the frames closing an opening of one cell (`frame`) or two (`double`), each
 * laid as its two posts, one on each edge of the opening.
 */
export interface WholeDoorArt {
  leaf: string;
  frame?: DoorFrameArt;
  double?: DoorFrameArt;
}

/** A whole-leaf door's frame for an opening `width` wide: the double one past a cell and a half, where the pack ships it. */
export function wholeDoorFrame(art: WholeDoorArt, width: number): DoorFrameArt | undefined {
  return (width > 1.5 ? art.double : art.frame) ?? art.frame ?? art.double;
}

/** How far across its one-cell tile a whole-leaf frame's post is painted, cells, where its entry does not measure it. */
export const POST_PAINT = 0.35;

/** The wall a door stands in, as its depth needs it: its width, and the test for a band set (cave rock). */
export interface DoorWallDepth {
  width: number;
  /** packCatalog's `isBandSet`, passed in: packCatalog reaches this module through the pack manager. */
  isBand: (setId: string) => boolean;
}

/**
 * How much a pack's whole-leaf door's posts are stretched across its wall, so the posts of `frame`
 * (the frame the door uses, `wholeDoorFrame`) are as deep as the wall: the wall's width over the
 * frame's painted depth in a composed wall (a wall set that is not a band set); 1, its painted
 * size, in cave rock, free-standing, where no width is given, or with no frame. The posts' depth
 * across the wall and the leaf's thickness follow it; the posts' width along the wall stays as
 * painted (`doorPostDepth`).
 */
export function wholeDoorScale(frame: DoorFrameArt | undefined, wallSetId: string | undefined, wall: DoorWallDepth | undefined, detached = false): number {
  if (!frame || detached || !wall?.width || !wallSetId || wall.isBand(wallSetId)) return 1;
  return wall.width / frame.depth;
}

/**
 * How far a whole-leaf door's frame post stands out past each edge of its opening, cells: its
 * frame's post, outer face less inner, as painted, whatever the wall's width. None for a door
 * built any other way, or with no frame.
 */
export function doorPostDepth(door: Pick<DoorChild, 'style' | 'kit' | 'width'>, wallSetId: string | undefined): number {
  const kit = doorKitOf(door, wallSetId);
  const frame = kit?.whole ? wholeDoorFrame(kit.whole, door.width) : undefined;
  return frame ? frame.post[1] - frame.post[0] : 0;
}

const KITS: Record<BuiltInDoorKitId, DoorKit> = {
  stone: {
    id: 'stone', thickness: 0.17, hingeLength: 0.16, latchLength: 0.16, tileLength: 0.5, sliceCells: 0.4, hang: 'pin',
    tint: '#8e6844', jamb: { kind: 'ending', capPx: 46 },
  },
  wood: {
    id: 'wood', thickness: 0.15, hingeLength: 0.16, latchLength: 0.16, tileLength: 0.5, sliceCells: 0.4, hang: 'pin',
    tint: '#ad885c', jamb: { kind: 'ending', capPx: 46 },
  },
  cave: {
    // At bandScale 1. The caps grew with the leaf; the tiles keep their length, so
    // the leaf's edges wave as the old 0.24-deep leaf's did.
    id: 'cave', thickness: CAVE_ROCK, hingeLength: 0.525, latchLength: 0.525, tileLength: 0.5,
    sliceCells: 0.4 * (CAVE_ROCK / 0.24), hang: 'band',
    tint: '#ffffff', jamb: { kind: 'art', w: 0.44, h: 0.8, originX: 0.35, originY: 0.4 },
  },
};

const KIT_BY_WALL_SET: Record<string, BuiltInDoorKitId> = {
  GG_Fieldstone: 'stone',
  GG_Palisade: 'wood',
  GG_Cave_Ink: 'cave',
};

/** The leaf's paint across a whole-leaf tile, cells, where its entry does not measure it: what the leaf is hung by as `pin` hangs it. */
const WHOLE_LEAF_THICKNESS = 0.25;

const packKitsMemo = new WeakMap<object, { kits: DoorKit[]; byWall: Map<string, DoorKit> }>();

/**
 * The door kits the installed packs declare: every kit named by an entry's `door` measure, with a
 * leaf, built `whole`, and the default door of the wall sets its pieces list. Kept per catalog.
 */
function packKits(): { kits: DoorKit[]; byWall: Map<string, DoorKit> } {
  const { entries, stamp } = getDoorKitEntries();
  const hit = packKitsMemo.get(stamp);
  if (hit) return hit;
  const byId = new Map<string, { label: string; art: Partial<WholeDoorArt>; walls: Set<string>; thickness: number }>();
  for (const e of entries) {
    const d = e.door!;
    if (Object.prototype.hasOwnProperty.call(KITS, d.kit)) continue;
    let k = byId.get(d.kit);
    if (!k) byId.set(d.kit, (k = { label: d.label, art: {}, walls: new Set(), thickness: WHOLE_LEAF_THICKNESS }));
    for (const w of d.walls ?? []) k.walls.add(w);
    if (d.part === 'leaf') {
      if (!k.art.leaf) {
        k.art.leaf = e.id;
        k.thickness = d.depth ?? WHOLE_LEAF_THICKNESS;
      }
    } else if (d.post) k.art[d.part === 'frame' ? 'frame' : 'double'] ??= { entryId: e.id, post: d.post, depth: d.depth ?? POST_PAINT };
  }
  const kits: DoorKit[] = [];
  const byWall = new Map<string, DoorKit>();
  for (const [id, k] of byId) {
    if (!k.art.leaf) continue;
    const kit: DoorKit = {
      id, label: k.label, thickness: k.thickness, hingeLength: 0, latchLength: 0, tileLength: 1, sliceCells: 1, hang: 'whole',
      tint: '#ffffff', jamb: { kind: 'posts' }, whole: k.art as WholeDoorArt,
    };
    kits.push(kit);
    for (const w of k.walls) if (!byWall.has(w)) byWall.set(w, kit);
  }
  const value = { kits, byWall };
  packKitsMemo.set(stamp, value);
  return value;
}

/** The door kits the installed packs declare, in pack order. */
export function packDoorKits(): readonly DoorKit[] {
  return packKits().kits;
}

/** The door kit for a wall set, or null when the set has no doors of its own: a pack's kit for it first, else the built-in one. */
export function doorKitFor(wallSetId: string | undefined): DoorKit | null {
  if (!wallSetId) return null;
  const pack = packKits().byWall.get(wallSetId);
  if (pack) return pack;
  const id = KIT_BY_WALL_SET[wallSetId];
  return id ? KITS[id] : null;
}

/** The built-in kits a door can be built from, in the order a picker offers them. */
export const DOOR_KIT_IDS: readonly BuiltInDoorKitId[] = ['stone', 'wood', 'cave'];

/** Every kit a door can be built from: the built-in ones, then the packs'. */
export function doorKitIds(): string[] {
  return [...DOOR_KIT_IDS, ...packDoorKits().map((k) => k.id)];
}

/** A kit by its id, built in or a pack's; null for an id this build or the installed packs do not know. */
export function doorKitById(id: string | undefined): DoorKit | null {
  if (!id) return null;
  if (Object.prototype.hasOwnProperty.call(KITS, id)) return KITS[id as BuiltInDoorKitId];
  return packDoorKits().find((k) => k.id === id) ?? null;
}

/**
 * The kit a door is built from: its own pick when it has one, else its wall's.
 * Null when neither names a kit, or the style is not one a kit builds.
 */
export function doorKitOf(
  door: Pick<DoorChild, 'style' | 'kit'>,
  wallSetId: string | undefined,
): DoorKit | null {
  if (!isKitStyle(door.style)) return null;
  return doorKitById(door.kit) ?? doorKitFor(wallSetId);
}

/**
 * The wall set a kit was drawn for. A stone or wood kit closes the opening with
 * that set's own end cap, so a kit picked for a wall of another set still wears
 * its own jambs.
 */
export function kitWallSet(kit: DoorKit): string {
  for (const [set, id] of Object.entries(KIT_BY_WALL_SET)) if (id === kit.id) return set;
  for (const [set, k] of packKits().byWall) if (k === kit) return set;
  return '';
}

/** The pack entry (local key) holding one slice of a kit, or one of its jambs. */
export function doorKitKey(kit: DoorKit, piece: LeafPiece | 'hinge-plain' | 'jamb' | 'jamb-one'): string {
  return `doorkit-${kit.id}-${piece}`;
}

/** A cave portcullis piece (forge door-kit-art.js `drawCavePort`). */
export type CavePortPiece = 'beam' | 'bar-a' | 'bar-b' | 'socket' | 'slot';

/** The pack entry (local key) of a cave portcullis piece. */
export function cavePortKey(piece: CavePortPiece): string {
  return `doorkit-cave-port-${piece}`;
}

/**
 * Cave portcullis sizes at bandScale 1, cells: the beam and slot tiles' length,
 * each piece's canvas height (beam, slot) or side (bar, socket), and the side of
 * a bar end's own paint on its canvas.
 */
export const CAVE_PORT = { tile: 0.5, beamCanvas: 0.24, slotCanvas: 0.06, bar: 0.22, barCanvas: 0.32, socketCanvas: 0.12 };

/** A cave portcullis's bar ends: their side, as laid in rock `rock` deep, and how many fill `width`. */
export function cavePortBars(width: number, rock: number): { side: number; count: number } {
  const side = Math.min(CAVE_PORT.bar, Math.max(0.08, 0.42 * rock));
  return { side, count: Math.max(2, Math.round(width / (2.4 * side))) };
}

/**
 * The kit as it is laid in a wall `wallWidth` wide: a band kit's leaf, caps and
 * slice canvas scaled to the rock (bandScale), its tiles kept at their length;
 * any other kit as it is.
 */
export function kitAt(kit: DoorKit, wallWidth: number): DoorKit {
  if (kit.hang !== 'band') return kit;
  const s = bandScale(wallWidth);
  return {
    ...kit,
    thickness: kit.thickness * s,
    hingeLength: kit.hingeLength * s,
    latchLength: kit.latchLength * s,
    sliceCells: kit.sliceCells * s,
  };
}

/** Whether a kit door shows its hinge hardware: its own choice, else shown on stone and wood, hidden on the cave. */
export function doorShowsHinges(door: Pick<DoorChild, 'hinges'>, kit: DoorKit | null): boolean {
  return door.hinges ?? kit?.hang !== 'band';
}

/** Door styles a kit builds. The rest keep their own art or glyphs. */
export function isKitStyle(style: DoorChild['style']): boolean {
  return style === 'single' || style === 'double';
}

export interface LeafSlice {
  piece: LeafPiece;
  /** Start along the leaf, from the hinge end. */
  x: number;
  length: number;
}

/**
 * The slices of one leaf `length` long, hinge end first.
 *
 * Caps at their drawn length, then as many tiles as come closest to their drawn
 * length, at least one, sharing the leftover between them, never with the caps.
 * Tiles alternate A, B so a long door does not repeat one board.
 */
export function leafSlices(kit: DoorKit, length: number): LeafSlice[] {
  const middle = Math.max(0.05, length - kit.hingeLength - kit.latchLength);
  const n = Math.max(1, Math.round(middle / kit.tileLength));
  const tile = middle / n;
  const out: LeafSlice[] = [{ piece: 'hinge', x: 0, length: kit.hingeLength }];
  for (let i = 0; i < n; i++) {
    out.push({ piece: i % 2 ? 'tile-b' : 'tile-a', x: kit.hingeLength + i * tile, length: tile });
  }
  out.push({ piece: 'latch', x: kit.hingeLength + middle, length: kit.latchLength });
  return out;
}

/**
 * How far the wall's face stands off its centre line beside the opening.
 * Composed walls are as deep as the layer says, and so is the cave band: its
 * rock is laid at the size that covers the width (bandScale), down to the
 * kit's smallest.
 *
 * `wallKit` is the kit of the wall itself, and that is what decides the depth:
 * a stone door picked for a cave wall still folds flat against the rock, and a
 * cave door in a stone wall against the stones. It defaults to the door's kit.
 */
export function wallHalfDepth(kit: DoorKit, wallWidth: number, wallKit: DoorKit | null = kit): number {
  return wallKit?.id === 'cave' ? (BAND_DRAWN_WIDTH / 2) * bandScale(wallWidth) : wallWidth / 2;
}

/**
 * How far the hinge pin stands off the wall's centre line, toward the swing
 * side, with the leaf turned `open` radians.
 *
 * The pin is the leaf's hinge-end corner on its swing face, and it rides the
 * jamb's face (the opening's edge): there when shut, so the leaf turns about
 * its own corner and stays against the jamb as it opens; out at the wall face
 * at 180 degrees, so the folded leaf lies flat on it. In between it eases along
 * the jamb (half a cosine), so the leaf never leaves the jamb at any angle.
 *
 * A pin fixed halfway between those two lines (the first cut) carried the hinge
 * end in an arc away from the jamb. On a thin composed wall that was a sliver,
 * but the cave's jamb rock was 0.6 deep, and its open leaf floated a quarter of
 * a cell clear of the rock and well out into the room.
 */
/**
 * Where a band kit's leaf has its hinge end, on its own centre line, at `open`
 * radians: `[along, across]` from the opening's edge, `along` into the opening
 * (negative is back into the wall) and `across` toward the swing side.
 *
 * Shut, it is on the edge on the wall line. Square, the leaf stands centred on
 * the jamb rock with its end at the wall face, so it is mostly behind the rock
 * and reaches a third of the rock's depth into the doorway. Folded flat at 180,
 * it lies on the wall face. Between those it eases (smoothstep), so it never
 * jumps. `rock` is the wall's rock depth and `thickness` the leaf's, both as laid.
 */
export function bandHingeEnd(rock: number, thickness: number, open: number): [number, number] {
  const jc = CAVE_JAMB_CENTRE * rock;
  const u = open / (Math.PI / 2);
  const stops: [number, number][] = [[0, 0], [-jc, rock / 2], [-jc - thickness / 2, rock / 2 + thickness / 2]];
  const [a, b] = u <= 1 ? [stops[0], stops[1]] : [stops[1], stops[2]];
  const t = Math.min(1, Math.max(0, u <= 1 ? u : u - 1));
  const e = t * t * (3 - 2 * t);
  return [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
}

/** The rock a band kit's leaf hangs in: the cave's as laid, or a composed wall's full width. */
export function wallRockDepth(wallWidth: number, wallKit: DoorKit | null): number {
  return wallKit?.hang === 'band' ? CAVE_ROCK * bandScale(wallWidth) : wallWidth;
}

export function hingeDepth(
  kit: DoorKit,
  wallWidth: number,
  open: number,
  wallKit: DoorKit | null = kit,
): number {
  const shut = kit.thickness / 2;
  const flat = Math.max(shut, wallHalfDepth(kit, wallWidth, wallKit));
  return shut + ((flat - shut) * (1 - Math.cos(open))) / 2;
}

/** Default opening, degrees, for a door saved before the angle was settable. */
export const DEFAULT_OPEN_ANGLE = 90;
export const MAX_OPEN_ANGLE = 180;

/** How far a door stands open right now, degrees: its set angle when open, else shut. */
export function doorOpenAngle(door: Pick<DoorChild, 'state' | 'openAngle'>): number {
  if (door.state !== 'open') return 0;
  const a = door.openAngle ?? DEFAULT_OPEN_ANGLE;
  return Math.min(Math.max(0, a), MAX_OPEN_ANGLE);
}

export interface LeafPose {
  /** World point of the leaf's hinge end on its own centre line. */
  origin: [number, number];
  /** Rotation of the leaf's length axis. */
  rotation: number;
  /** Mirrored across its length, so a far-side leaf shows its hinge the same way round. */
  flip: boolean;
  length: number;
}

/**
 * Every leaf of a kit door, posed.
 *
 * `position`/`angle` are the resolved centre of the opening and the wall's
 * direction. A single door hangs on the opening's start edge, or its end edge
 * when `hinge` is `'end'`; a double hangs one leaf on each. `swing` picks the
 * side of the wall it opens toward: +1 is the wall direction turned a quarter
 * clockwise on screen. `wallKit` is the wall's own kit (see `wallHalfDepth`).
 */
export function leafPoses(
  door: Pick<DoorChild, 'width' | 'style' | 'state' | 'openAngle' | 'hinge' | 'swing'>,
  position: [number, number],
  angle: number,
  kit: DoorKit,
  wallWidth: number,
  wallKit: DoorKit | null = kit,
): LeafPose[] {
  const dir: [number, number] = [Math.cos(angle), Math.sin(angle)];
  const nrm: [number, number] = [-dir[1], dir[0]];
  const side = door.swing === -1 ? -1 : 1;
  const open = (doorOpenAngle(door) * Math.PI) / 180;
  const band = kit.hang === 'band';
  const depth = band ? 0 : hingeDepth(kit, wallWidth, open, wallKit);
  const [bandAlong, bandAcross] = band
    ? bandHingeEnd(wallRockDepth(wallWidth, wallKit), kitAt(kit, wallWidth).thickness, open)
    : [0, 0];
  const half = door.width / 2;

  const leaves: { atEnd: boolean; length: number }[] =
    door.style === 'double'
      ? [
          { atEnd: false, length: (door.width - 0.03) / 2 },
          { atEnd: true, length: (door.width - 0.03) / 2 },
        ]
      : [{ atEnd: door.hinge === 'end', length: door.width - 0.02 }];

  return leaves.map(({ atEnd, length }) => {
    const s = atEnd ? 1 : -1;
    const edge: [number, number] = [position[0] + dir[0] * half * s, position[1] + dir[1] * half * s];
    // A start-edge leaf lies along +dir and turns toward the swing side; an
    // end-edge leaf lies along -dir and turns the other way to reach it.
    const rotation = atEnd ? angle + Math.PI - side * open : angle + side * open;
    if (band) {
      // Into the opening is +dir from the start edge, -dir from the end edge.
      const into = -s;
      const origin: [number, number] = [
        edge[0] + dir[0] * into * bandAlong + nrm[0] * side * bandAcross,
        edge[1] + dir[1] * into * bandAlong + nrm[1] * side * bandAcross,
      ];
      return { origin, rotation, flip: atEnd, length };
    }
    // On the jamb's face, the opening's edge line, `depth` toward the swing side.
    const pin: [number, number] = [edge[0] + nrm[0] * side * depth, edge[1] + nrm[1] * side * depth];
    // The leaf's centre line sits half a thickness back from the pin, across the
    // leaf's own axis, on the side that puts it on the wall's centre line when shut.
    const back = ((atEnd ? 1 : -1) * side * kit.thickness) / 2;
    const origin: [number, number] = [
      pin[0] - Math.sin(rotation) * back,
      pin[1] + Math.cos(rotation) * back,
    ];
    return { origin, rotation, flip: atEnd, length };
  });
}
