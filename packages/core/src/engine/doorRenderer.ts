import { Container, Graphics, NineSliceSprite, Rectangle, Sprite, Texture } from 'pixi.js';
import type { DoorChild } from '../shared/types';
import { isOpening } from '../shared/doorSpan';
import type { ResolvedDoor } from '../shared/wallResolve';
import type { DungeonStyle } from '../store/types';
import { resolveTexture } from '../assets/textureLoader';
import { GRID_CELL_PX, bandScale, bandSetArt, getCatalogEntry, getWallPieces, isBandSet } from '../assets/packCatalog';
import {
  CAVE_PORT,
  cavePortBars,
  cavePortKey,
  doorKitFor,
  doorKitKey,
  doorKitOf,
  doorShowsHinges,
  isKitStyle,
  kitAt,
  kitWallSet,
  leafPoses,
  leafSlices,
  wallRockDepth,
  wholeDoorFrame,
  wholeDoorScale,
  type CavePortPiece,
  type DoorFrameArt,
  type DoorJamb,
  type DoorKit,
  type LeafPiece,
  type LeafPose,
} from '../assets/doorKits';
import { getAssetPackManager } from './assetPackInstance';
import { doorWallLook } from '../shared/wallLook';

/** Lives in shared/wallLook.ts so the table's server can resolve a door's look; re-exported for callers. */
export { doorWallLook };
import { referenceBandPx } from './wallNodeRenderer';

/**
 * Draw every resolved door. Position and angle come from the resolver — the
 * copies on the child are authored intent, and a door on a floor-ring edge has
 * no wall of its own to re-derive them from (H1 used to do that here, off the
 * hinted standalone wall only; the resolver now does it for both wall kinds,
 * per-segment rather than end-to-end, so this is the single source).
 */
export function renderDoors(
  container: Container,
  doors: ResolvedDoor[],
  style: DungeonStyle,
  _gridCellSize: number,
  /** The style each floor ring draws with (see `ringStyles`), so a door on a pinned ring takes that ring's kit. */
  ringStyles?: readonly DungeonStyle[],
  /** Per-edge styles (see `edgeStyles`): a door on an edge a room pins takes that edge's kit. */
  edgeStyles?: readonly (readonly DungeonStyle[] | null)[],
): void {
  // H3: Door graphics are cleaned up by rebuildDungeonLayer which clears the
  // entire walls sublayer before calling renderTexturedWalls + renderDoors.
  // Do NOT clear the container here — it contains wall texture sprites too.

  for (const resolved of doors) {
    renderResolvedDoor(container, resolved, style, ringStyles, edgeStyles);
  }
}

/**
 * One door's art into `container`. Split out of `renderDoors` so the door tool's
 * placement ghost draws through the same path a committed door does — a preview
 * that reimplemented the glyph dispatch would drift from it on the first style
 * that changed. Callers wanting a ghost tint or fade set them on the container
 * they pass, not here.
 */
export function renderResolvedDoor(
  container: Container,
  resolved: ResolvedDoor,
  style: DungeonStyle,
  ringStyles?: readonly DungeonStyle[],
  edgeStyles?: readonly (readonly DungeonStyle[] | null)[],
): void {
  const { door, position, angle: wallAngle } = resolved;
  if (!door.visible) return;
  // A plain opening is the gap it cuts and nothing else (the editor's door marks show it): in
  // cave rock the rock's own ends close it, as at a carved mouth. Only an archway is an Opening:
  // any other door saved with the flag draws as its style.
  if (isOpening(door) && !resolved.detached) return;

  // Fresh Graphics per door to avoid PixiJS v8 path accumulation
  const g = new Graphics();

  const cx = position[0];
  const cy = position[1];
  const halfWidth = door.width / 2;

  if (resolved.detached) {
    renderDetachedMarker(g, cx, cy, wallAngle, halfWidth);
    container.addChild(g);
    return;
  }

  // Door art carries its own state: closed art and open art are different
  // drawings. Locked used to be painted on top in red and every door wore a
  // coloured status dot, which meant the map was scattered with editor
  // symbology that no player-facing view wants. Locked now reads from the
  // selection's properties panel instead of from the art. Secret keeps a mark —
  // one badge, not a status dot on every door — because a DM who cannot see
  // their own secret doors while authoring cannot place them well.
  const wallColor = parseInt(style.wallColor.replace('#', ''), 16);

  // A portal carries its own authored texture, so it never consults the door
  // pack. Every other style tries the pack first and falls back to its glyph.
  if (door.style === 'portal' && door.portalTextureId) {
    renderPortalSprite(container, door, position, wallAngle);
    g.destroy();
    return;
  }

  // The band the door has to sit in. A standalone wall may carry its own width;
  // a floor-ring edge has none of its own, so the style's is the wall's. Same
  // rule `renderNodeWalls` uses to scale the stones, so the door is thick enough
  // to fill the hole they left.
  const wallWidth = resolved.wall?.width || style.wallWidth;

  // A wall that belongs to a door kit builds its own door first; the
  // `door-<style>-<state>` entries below are for every other wall.
  const drewSprite =
    renderKitDoor(container, resolved, style, ringStyles, edgeStyles) ||
    renderCaveDoorway(container, resolved, style, ringStyles, edgeStyles) ||
    renderDoorSprite(container, door, position, wallAngle, wallWidth);
  if (!drewSprite) {
    if (door.style === 'archway') {
      renderArchway(g, cx, cy, wallAngle, halfWidth, wallColor);
    } else if (door.style === 'portcullis') {
      renderPortcullis(g, cx, cy, wallAngle, halfWidth, wallColor, door.state);
    } else if (door.style === 'double') {
      renderDoubleDoor(g, cx, cy, wallAngle, halfWidth, wallColor, door.state);
    } else {
      renderSingleDoor(g, cx, cy, wallAngle, halfWidth, wallColor, door.state);
    }
  }

  // The art says what the door is; this says the players have not found it. It
  // goes on top of whichever art was drawn, sprite or glyph, so the badge is
  // the only thing that marks a door secret and it marks every style the same
  // way (PRODUCT principle 3).
  if (door.isSecret) renderSecretBadge(g, cx, cy, halfWidth);

  if (drewSprite && !door.isSecret) {
    g.destroy();
  } else {
    container.addChild(g);
  }
}

/**
 * Pack that door sprites are looked up in. The full set of entry IDs a pack
 * must provide to replace the glyphs — this list is the contract, nothing else
 * is consulted:
 *
 *   door-single-closed     door-single-open
 *   door-double-closed     door-double-open
 *   door-portcullis-closed door-portcullis-open
 *   door-archway-open
 *
 * No `door-archway-closed`: an archway is a permanent opening (occlusion always
 * treats it as passable), so a closed archway — which the store does allow —
 * still renders as the open art. Locked needs no art: it is not drawn at all,
 * it reads from the properties panel. Secret needs none either — it reuses
 * whatever its state maps to, at full strength, and wears the badge on top.
 * Portals are excluded; they carry an authored `portalTextureId` instead.
 *
 * No installed pack ships these yet, so `doorSpriteTexture` returns null and
 * every door falls back to the Graphics glyphs below. Dropping the entries into
 * any pack manifest is the whole switch-over — nothing else here changes.
 * (`getTextureOrNull`, not `resolveTexture`: a miss must be a quiet null, not a
 * magenta placeholder plastered over the map.)
 *
 * Every installed pack is searched — any pack may carry door art (gg-demo and
 * gg-forge both will, eventually); first hit wins.
 */
function doorSpriteTexture(localKey: string): { entryId: string; tex: Texture } | null {
  const manager = getAssetPackManager();
  for (const pack of manager.getInstalledPacks()) {
    const entryId = `${pack.packId}:${localKey}`;
    const tex = manager.getTextureOrNull(entryId);
    if (tex && tex.width > 1) return { entryId, tex };
    if (getCatalogEntry(entryId)) doorArtMissed = true;
  }
  return null;
}

/**
 * Set when a door drew without art a pack declares because its file had not decoded
 * yet; subscribeToStore redraws the doors once textures land.
 */
let doorArtMissed = false;

/** Whether a door missed declared art since the last call; clears the flag. */
export function takeDoorArtMissed(): boolean {
  const missed = doorArtMissed;
  doorArtMissed = false;
  return missed;
}

/** Where an entry's paint actually is, and which way round it was drawn. */
export interface DoorSpriteMeta {
  /** Opaque content rect, as fractions of the texture's own canvas. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Extra rotation that puts the content's long axis along the wall. */
  rotate?: number;
}

/**
 * The opaque content of each door entry.
 *
 * Door art is authored on a padded grid cell — a single door is 45px of paint in
 * a 200px square — so measuring the sprite by its texture is measuring mostly
 * nothing. Fitting the *canvas* to the door's width is what made a default-width
 * door render as a hairline: the paint was a fifth of what was being scaled.
 *
 * Fractions, not pixels, so the table still holds if a pack ships the same art
 * at a different resolution. It lives here rather than in the manifest because
 * the pack's `ManifestEntry` has no content-rect field to put it in.
 *
 * An entry with no row here is used whole, which is right for art that was
 * authored tight and is no worse than the alternative for art that was not.
 */
const SPRITE_META: Record<string, DoorSpriteMeta> = {
  // gg-demo ships door-single-closed and door-double-closed as alpha-trimmed art
  // (the intake pipeline trims to the opaque box), so those use the whole canvas —
  // no row needed. The rows below describe art no pack ships yet; they carry the
  // old padded-canvas measurements and must be re-measured when that art lands.
  // 400x200, 281x81 at (60,59).
  'door-single-open': { x: 0.15, y: 0.295, w: 0.7025, h: 0.405 },
  // 600x200, 481x81 at (60,59).
  'door-double-open': { x: 0.1, y: 0.295, w: 481 / 600, h: 0.405 },
  // 400x200, 400x54 at (0,73).
  'door-portcullis-closed': { x: 0, y: 0.365, w: 1, h: 0.27 },
  // 200x400, 27x212 at (87,94). Authored as an upright 1x2 arch, so its paint is
  // a vertical sliver — quarter-turned here so the 212px side runs along the wall.
  'door-archway-open': { x: 0.435, y: 0.235, w: 0.135, h: 0.53, rotate: Math.PI / 2 },
};

const WHOLE_CANVAS: DoorSpriteMeta = { x: 0, y: 0, w: 1, h: 1 };

export interface DoorSpriteFit {
  /** Sub-frame of the texture canvas holding the paint, in px. */
  frame: { x: number; y: number; w: number; h: number };
  scaleX: number;
  scaleY: number;
  rotate: number;
}

/**
 * Trimmed frame and per-axis scale for one door sprite. Pure, so the two rules
 * that were wrong are checkable without a GPU:
 *
 * - along the wall the sprite spans exactly `doorWidth`, measured on the paint
 *   rather than on the canvas it was authored in;
 * - across the wall it is never thinner than the wall it plugs. A uniform scale
 *   tied thickness to width, so narrowing a door thinned it toward nothing;
 *   here width and thickness are independent and thickness has a floor. It may
 *   still come out thicker, when the art's own proportions at that length ask
 *   for it — a wide door is allowed to look like a wide door.
 */
export function doorSpriteFit(
  entryId: string,
  texW: number,
  texH: number,
  doorWidth: number,
  wallWidth: number,
): DoorSpriteFit {
  const meta = SPRITE_META[entryId] ?? WHOLE_CANVAS;
  const frame = { x: meta.x * texW, y: meta.y * texH, w: meta.w * texW, h: meta.h * texH };
  const rotate = meta.rotate ?? 0;
  // Only the quarter turn in the table exists, and it swaps the axes.
  const turned = rotate !== 0;
  const alongPx = turned ? frame.h : frame.w;
  const acrossPx = turned ? frame.w : frame.h;
  const along = alongPx > 0 ? doorWidth / alongPx : 0;
  const across = acrossPx > 0 ? Math.max(wallWidth / acrossPx, along) : along;
  return {
    frame,
    scaleX: turned ? across : along,
    scaleY: turned ? along : across,
    rotate,
  };
}

/**
 * Trimmed views of the pack's door textures, keyed by full entry id — same
 * lifetime and same swap-on-pack-reinstall caveat as `textureLoader`'s.
 */
const trimmedCache = new Map<string, Texture>();

function trimmed(entryId: string, tex: Texture, frame: DoorSpriteFit['frame']): Texture {
  const cached = trimmedCache.get(entryId);
  if (cached) return cached;
  // Offset by the texture's own frame: an entry packed into an atlas is already
  // a window onto a larger source, and the content rect is relative to that
  // window, not to the atlas.
  const base = tex.frame ?? { x: 0, y: 0 };
  const sub = new Texture({
    source: tex.source,
    frame: new Rectangle(base.x + frame.x, base.y + frame.y, frame.w, frame.h),
  });
  trimmedCache.set(entryId, sub);
  return sub;
}

function renderDoorSprite(
  container: Container,
  door: DoorChild,
  position: [number, number],
  wallAngle: number,
  wallWidth: number,
): boolean {
  const spriteState =
    door.style === 'archway' || door.state === 'open' ? 'open' : 'closed';
  const hit = doorSpriteTexture(`door-${door.style}-${spriteState}`);
  if (!hit) return false;
  const { entryId, tex } = hit;

  const fit = doorSpriteFit(
    `door-${door.style}-${spriteState}`, tex.width, tex.height, door.width, wallWidth,
  );

  const sprite = new Sprite(trimmed(entryId, tex, fit.frame));
  sprite.anchor.set(0.5);
  sprite.position.set(position[0], position[1]);
  sprite.rotation = wallAngle + fit.rotate;
  sprite.scale.set(fit.scaleX, fit.scaleY);
  container.addChild(sprite);
  return true;
}

/** World-unit overlap between neighbouring leaf slices, so filtering never opens a seam. */
const SLICE_SEAM = 0.003;
/** The leaf's drop shadow: black at this alpha, this far down-right in world units. */
const LEAF_SHADOW_ALPHA = 0.32;
const LEAF_SHADOW_OFFSET: [number, number] = [0.05, 0.06];
const LEAF_PIECES: LeafPiece[] = ['hinge', 'tile-a', 'tile-b', 'latch'];
/**
 * How far into a whole-leaf frame post its two painted ends reach across the wall, cells: its ink
 * outline and bevel. They keep this size; the post's middle stretches to the wall's depth, so
 * the outline is as thick on the faces as along the sides at any wall width.
 */
const POST_END = 0.04;
/**
 * The same for a whole leaf's two long edges, cells: its ink outline. Everything of the leaf's
 * tile outside its painted body (the hinge knuckles at its hinge end among it) keeps its painted
 * size too, so a thicker leaf is more of its middle, not a wider outline.
 */
const LEAF_END = 0.025;

/** Each post's stretch of a frame's tile, cut to its painted depth, by frame entry and side. */
const postCache = new Map<string, { src: Texture; tex: Texture }>();

/**
 * Post `s` (-1 the start side, 1 the end side) of `frame`, cut from its one-cell tile `tile`: the
 * post's own stretch on its side of the tile's centre, its painted depth across the middle.
 */
function postTexture(frame: DoorFrameArt, tile: Texture, s: -1 | 1): Texture {
  const key = `${frame.entryId}:${s}`;
  const hit = postCache.get(key);
  if (hit && hit.src === tile) return hit.tex;
  const perCell = tile.height;
  const [inner, outer] = frame.post;
  const mid = tile.width / 2;
  const base = tile.frame ?? { x: 0, y: 0 };
  const x0 = s < 0 ? mid - outer * perCell : mid + inner * perCell;
  const deep = frame.depth * perCell;
  const tex = new Texture({
    source: tile.source,
    frame: new Rectangle(base.x + x0, base.y + (perCell - deep) / 2, (outer - inner) * perCell, deep),
  });
  postCache.set(key, { src: tile, tex });
  return tex;
}

/**
 * A single or double door built from its wall kit (assets/doorKits.ts): jambs
 * closing the wall either side, then each leaf posed at the door's open angle.
 *
 * The kit is the door's own pick (`door.kit`) when it has one, else its wall's.
 * False when neither names a kit or the kit's slices are not installed,
 * so the caller falls back to the style's sprite or glyph exactly as before.
 */
function renderKitDoor(
  container: Container,
  resolved: ResolvedDoor,
  style: DungeonStyle,
  ringStyles?: readonly DungeonStyle[],
  edgeStyles?: readonly (readonly DungeonStyle[] | null)[],
): boolean {
  const { door, position, angle } = resolved;
  if (!isKitStyle(door.style)) return false;
  const look = doorWallLook(resolved, style, ringStyles, edgeStyles);
  // The door's own pick wins over its wall's kit; absent, the wall decides.
  const wallKit = doorKitFor(look.setId);
  const kit = doorKitOf(door, look.setId);
  if (!kit) return false;
  // A pack's painted leaf is drawn whole, in its own frame.
  if (kit.whole) return renderWholeDoor(container, resolved, kit, kit.whole, look.width, wallKit, look.setId);
  // A kit closes the opening with its own set's end caps, whatever the wall is.
  const setId = kit === wallKit && look.setId ? look.setId : kitWallSet(kit);

  const slices = new Map<LeafPiece, Texture>();
  for (const piece of LEAF_PIECES) {
    const hit = doorSpriteTexture(doorKitKey(kit, piece));
    if (!hit) return false;
    slices.set(piece, hit.tex);
  }
  // A door hung without hardware swaps in the bare hinge cap, when the pack has it.
  if (!doorShowsHinges(door, kit)) {
    const plain = doorSpriteTexture(doorKitKey(kit, 'hinge-plain'));
    if (plain) slices.set('hinge', plain.tex);
  }

  // Floor-ring and room edges resolve with a placeholder width of 1, but their
  // stones are laid at the ring's (or layer's) width, so that is the wall the
  // door is in.
  const wallWidth = look.width;
  // A cave's rock is laid untinted (caveBandRenderer), so the jambs in it are too:
  // the layer's wall tint belongs to its stone walls.
  const wallTint = wallKit?.id === 'cave' ? 0xffffff : hexColor(look.tint ?? '#ffffff');

  // A kit's own jamb closes cave rock, so in a cave wall it is the size the rock is laid at.
  const jambScale = wallKit?.id === 'cave' ? bandScale(wallWidth) : 1;
  renderKitJambs(container, kit, setId, position, angle, door.width, wallWidth, wallTint, jambScale, door.jamb);
  const leafTint = hexColor(kit.tint);
  // A cave leaf is as deep as the rock it hangs in.
  const laid = kitAt(kit, wallWidth);
  for (const pose of leafPoses(door, position, angle, kit, wallWidth, wallKit)) {
    container.addChild(buildLeaf(pose, laid, slices, 0x000000, LEAF_SHADOW_ALPHA, LEAF_SHADOW_OFFSET));
    container.addChild(buildLeaf(pose, laid, slices, leafTint, 1, [0, 0]));
  }
  return true;
}

function hexColor(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}

/** A pack entry's texture by its full id; null, and the art marked missed, until it has decoded. */
function entryTexture(entryId: string): Texture | null {
  const tex = getAssetPackManager().getTextureOrNull(entryId);
  if (tex && tex.width > 1) return tex;
  if (getCatalogEntry(entryId)) doorArtMissed = true;
  return null;
}

/**
 * A pack's whole-leaf door (`DoorKit.whole`): its frame's two posts first, each cut from the
 * frame's tile with its inner face on an edge of the opening and the rest of it in the wall or
 * rock beside, so the wall's cut end stops on its outer face (`doorPostDepth`); then each leaf, the
 * whole painted tile along the leaf's length (hinge at the hinge end), on its drop shadow. A post
 * keeps its painted width along the wall and reaches across it as deep as the wall's art (its
 * width, `wholeDoorScale`), its two painted ends kept and its middle stretched; the leaf thickens
 * by the same k, its outline kept and its body's middle stretched. False when the leaf's art is not
 * in, so the caller falls back as it does for a kit whose slices are not installed.
 */
function renderWholeDoor(
  container: Container,
  resolved: ResolvedDoor,
  kit: DoorKit,
  art: NonNullable<DoorKit['whole']>,
  wallWidth: number,
  wallKit: DoorKit | null,
  wallSetId: string | undefined,
): boolean {
  const { door, position, angle } = resolved;
  const leaf = entryTexture(art.leaf);
  if (!leaf) return false;
  const frame = wholeDoorFrame(art, door.width);
  const k = wholeDoorScale(frame, wallSetId, { width: wallWidth, isBand: isBandSet }, resolved.detached);
  const frameTex = frame ? entryTexture(frame.entryId) : null;
  const dir: [number, number] = [Math.cos(angle), Math.sin(angle)];
  if (frame && frameTex) {
    // A frame's tile is one cell deep; the post is drawn in its pixels, then scaled to cells.
    const perCell = frameTex.height;
    const end = POST_END * perCell;
    for (const s of [-1, 1] as const) {
      const sprite = new NineSliceSprite({
        texture: postTexture(frame, frameTex, s),
        leftWidth: 0,
        rightWidth: 0,
        topHeight: end,
        bottomHeight: end,
      });
      sprite.anchor.set(s < 0 ? 1 : 0, 0.5);
      sprite.width = (frame.post[1] - frame.post[0]) * perCell;
      sprite.height = frame.depth * k * perCell;
      sprite.scale.set(1 / perCell);
      const edge = (s * door.width) / 2;
      sprite.position.set(position[0] + dir[0] * edge, position[1] + dir[1] * edge);
      sprite.rotation = angle;
      container.addChild(sprite);
    }
  }
  // A whole leaf fills the opening post to post; a double's two meet in the middle.
  const length = door.style === 'double' ? door.width / 2 : door.width;
  // The leaf's tile is one cell deep, its paint (the kit's thickness) across the middle of it.
  // Only that body's middle stretches, by k: its outline and all else on the tile keep their size.
  const perCell = leaf.height;
  const body = kit.thickness * perCell;
  const rim = (perCell - body) / 2 + LEAF_END * perCell;
  // Hung by its thickness as laid, so the hinge and the shut leaf sit right in the wall.
  for (const pose of leafPoses(door, position, angle, { ...kit, thickness: kit.thickness * k }, wallWidth, wallKit)) {
    for (const shadow of [true, false]) {
      const sprite = new NineSliceSprite({ texture: leaf, leftWidth: 0, rightWidth: 0, topHeight: rim, bottomHeight: rim });
      // The art's hinge is at its right end: that end on the hinge.
      sprite.anchor.set(1, 0.5);
      sprite.width = leaf.width;
      sprite.height = perCell + body * (k - 1);
      const [ox, oy] = shadow ? LEAF_SHADOW_OFFSET : [0, 0];
      sprite.position.set(pose.origin[0] + ox, pose.origin[1] + oy);
      sprite.rotation = pose.rotation;
      sprite.scale.set(-length / leaf.width, (pose.flip ? -1 : 1) / perCell);
      if (shadow) {
        sprite.tint = 0x000000;
        sprite.alpha = LEAF_SHADOW_ALPHA;
      }
      container.addChild(sprite);
    }
  }
  return true;
}

function buildLeaf(
  pose: LeafPose,
  kit: DoorKit,
  slices: Map<LeafPiece, Texture>,
  tint: number,
  alpha: number,
  offset: [number, number],
): Container {
  const leaf = new Container();
  leaf.position.set(pose.origin[0] + offset[0], pose.origin[1] + offset[1]);
  leaf.rotation = pose.rotation;
  if (pose.flip) leaf.scale.y = -1;
  leaf.alpha = alpha;
  for (const s of leafSlices(kit, pose.length)) {
    const sprite = new Sprite(slices.get(s.piece)!);
    sprite.anchor.set(0, 0.5);
    sprite.position.set(s.x - SLICE_SEAM, 0);
    sprite.width = s.length + 2 * SLICE_SEAM;
    sprite.height = kit.sliceCells;
    sprite.tint = tint;
    leaf.addChild(sprite);
  }
  return leaf;
}

/**
 * Close the wall either side of the opening, as deep as the wall is.
 *
 * Composed walls are cut flush at the opening (withoutDoorGaps), which leaves a
 * raw edge; the set's own end cap is laid over the last stretch of each side,
 * its finished face on the opening's edge, scaled to the wall's width the way
 * the layout scales it at a free end. A kit with its own jamb (the cave) draws
 * that at each edge instead, mirrored on the far side: the fitted pair of rocks,
 * one rock, or none, as the door's `jamb` says.
 */
function renderKitJambs(
  container: Container,
  kit: DoorKit,
  setId: string,
  position: [number, number],
  angle: number,
  width: number,
  wallWidth: number,
  tint: number,
  jambScale: number,
  jamb: DoorJamb = 'fit',
): void {
  const dir: [number, number] = [Math.cos(angle), Math.sin(angle)];
  const half = width / 2;
  const edges: { at: [number, number]; into: 1 | -1 }[] = [
    { at: [position[0] - dir[0] * half, position[1] - dir[1] * half], into: 1 },
    { at: [position[0] + dir[0] * half, position[1] + dir[1] * half], into: -1 },
  ];

  if (kit.jamb.kind === 'ending') {
    const ending = getWallPieces(setId, 'ending')[0];
    // An end cap with a content rect arrives trimmed, and capPx measures the
    // padded tile; none ships one, so a set that did would just go without.
    if (!ending || ending.contentRect) return;
    const tex = resolveTexture(ending.id);
    if (tex.width <= 1) {
      doorArtMissed = true;
      return;
    }
    const perPx = wallWidth / referenceBandPx(setId);
    const cap = kit.jamb.capPx * perPx;
    for (const { at, into } of edges) {
      const sprite = new Sprite(tex);
      sprite.anchor.set(0.5);
      // Centre `cap` back from the edge, pointing into the opening: the stone
      // then runs from inside the wall out to a finished face on the edge.
      sprite.position.set(at[0] - dir[0] * into * cap, at[1] - dir[1] * into * cap);
      sprite.rotation = into > 0 ? angle : angle + Math.PI;
      sprite.scale.set(
        (perPx * ending.naturalWidth) / tex.width,
        (perPx * ending.naturalHeight) / tex.height,
      );
      sprite.tint = tint;
      container.addChild(sprite);
    }
    return;
  }

  if (jamb === 'none' || kit.jamb.kind !== 'art') return;
  // A pack from before the one-rock jamb has the fitted pair only.
  const hit = (jamb === 'one' ? doorSpriteTexture(doorKitKey(kit, 'jamb-one')) : null) ?? doorSpriteTexture(doorKitKey(kit, 'jamb'));
  if (!hit) return;
  const j = kit.jamb;
  for (const { at, into } of edges) {
    const sprite = new Sprite(hit.tex);
    sprite.anchor.set(j.originX / j.w, j.originY / j.h);
    sprite.position.set(at[0], at[1]);
    sprite.rotation = angle;
    sprite.width = j.w * jambScale;
    sprite.height = j.h * jambScale;
    if (into < 0) sprite.scale.x = -sprite.scale.x;
    sprite.tint = tint;
    container.addChild(sprite);
  }
}

/**
 * A portcullis or archway in a cave wall, in the door kit's ink: a
 * portcullis's iron gate (its floor slot and sockets when raised), or an
 * archway's rock carried across overhead, see-through; then the jambs either
 * side, as the door's `jamb` says.
 *
 * False when the wall is not a cave's or a portcullis's pieces are not
 * installed, so the caller falls back to the sprite or glyph as before.
 */
function renderCaveDoorway(
  container: Container,
  resolved: ResolvedDoor,
  style: DungeonStyle,
  ringStyles?: readonly DungeonStyle[],
  edgeStyles?: readonly (readonly DungeonStyle[] | null)[],
): boolean {
  const { door, position, angle } = resolved;
  if (door.style !== 'portcullis' && door.style !== 'archway') return false;
  const look = doorWallLook(resolved, style, ringStyles, edgeStyles);
  const kit = doorKitFor(look.setId);
  if (kit?.hang !== 'band' || !look.setId) return false;
  const s = bandScale(look.width);
  if (door.style === 'portcullis') {
    const rock = wallRockDepth(look.width, kit);
    if (!renderCavePortcullis(container, position, angle, door.width, rock, s, door.state !== 'open')) return false;
  } else {
    renderRockOverhead(container, look.setId, position, angle, door.width, s);
  }
  renderKitJambs(container, kit, look.setId, position, angle, door.width, look.width, 0xffffff, s, door.jamb);
  return true;
}

/**
 * The cave portcullis, along the wall line. Down: a thin iron beam run past both
 * edges under the jambs, with square bar ends spaced along it, on a drop shadow
 * like a leaf's. Raised: only the dashed slot it drops into and a socket per bar.
 * The beam and slot are 0.5-cell tiles, as many as come closest, sharing the run.
 */
function renderCavePortcullis(
  container: Container,
  position: [number, number],
  angle: number,
  width: number,
  rock: number,
  s: number,
  down: boolean,
): boolean {
  const pieces: CavePortPiece[] = down ? ['beam', 'bar-a', 'bar-b'] : ['slot', 'socket'];
  const tex = new Map<CavePortPiece, Texture>();
  for (const p of pieces) {
    const hit = doorSpriteTexture(cavePortKey(p));
    if (!hit) return false;
    tex.set(p, hit.tex);
  }
  const bars = cavePortBars(width, rock);
  const barAt = (i: number) => -width / 2 + ((i + 0.5) * width) / bars.count;

  const gate = (tint: number, alpha: number, offset: [number, number]): Container => {
    const c = new Container();
    c.position.set(position[0] + offset[0], position[1] + offset[1]);
    c.rotation = angle;
    c.alpha = alpha;
    const run = (piece: CavePortPiece, from: number, length: number, height: number) => {
      const n = Math.max(1, Math.round(length / (CAVE_PORT.tile * s)));
      for (let i = 0; i < n; i++) {
        const sprite = new Sprite(tex.get(piece)!);
        sprite.anchor.set(0, 0.5);
        sprite.position.set(from + (i * length) / n - SLICE_SEAM, 0);
        sprite.width = length / n + 2 * SLICE_SEAM;
        sprite.height = height;
        sprite.tint = tint;
        c.addChild(sprite);
      }
    };
    const dot = (piece: CavePortPiece, x: number, side: number) => {
      const sprite = new Sprite(tex.get(piece)!);
      sprite.anchor.set(0.5);
      sprite.position.set(x, 0);
      sprite.width = side;
      sprite.height = side;
      sprite.tint = tint;
      c.addChild(sprite);
    };
    if (down) {
      // Past each edge by a little, so its cut ends sit under the jambs.
      run('beam', -width / 2 - 0.04, width + 0.08, CAVE_PORT.beamCanvas * s);
      const side = (CAVE_PORT.barCanvas * bars.side) / CAVE_PORT.bar;
      for (let i = 0; i < bars.count; i++) dot(i % 2 ? 'bar-b' : 'bar-a', barAt(i), side);
    } else {
      run('slot', -width / 2, width, CAVE_PORT.slotCanvas * s);
      const side = (CAVE_PORT.socketCanvas * bars.side) / CAVE_PORT.bar;
      for (let i = 0; i < bars.count; i++) dot('socket', barAt(i), side);
    }
    return c;
  };
  if (down) container.addChild(gate(0x000000, LEAF_SHADOW_ALPHA, LEAF_SHADOW_OFFSET));
  container.addChild(gate(0xffffff, 1, [0, 0]));
  return true;
}

/** The band's straight pieces, in the order they are laid across an archway. */
const OVERHEAD_RUN = ['wall_short_2x6', 'wall_short_2x4', 'wall_short_2x6', 'wall_short_2x2'];
/** How strongly an archway's rock shows over its gap: enough to read as overhead, not as wall. */
const OVERHEAD_ALPHA = 0.42;

/**
 * An archway's rock: the band's own straight pieces laid along the wall line
 * across the gap, at the size the rock is laid at, cut at the opening's edges
 * and see-through, so the gap reads as a passage under the rock.
 */
function renderRockOverhead(
  container: Container,
  setId: string,
  position: [number, number],
  angle: number,
  width: number,
  s: number,
): void {
  const art = bandSetArt(setId);
  const arch = new Container();
  arch.position.set(position[0], position[1]);
  arch.rotation = angle;
  arch.alpha = OVERHEAD_ALPHA;
  const rock = new Container();
  // Started a way back from the edge, so a joint does not land on it.
  let x = -width / 2 - 1.3 * s;
  for (let i = 0; x < width / 2; i++) {
    const entry = art.get(OVERHEAD_RUN[i % OVERHEAD_RUN.length]);
    if (!entry) return;
    const tex = resolveTexture(entry.id);
    if (tex.width <= 1) {
      doorArtMissed = true;
      return;
    }
    // Pieces stand upright on their canvas; a quarter turn lays their length along the wall.
    const length = (entry.naturalHeight / GRID_CELL_PX) * s;
    const sprite = new Sprite(tex);
    const cr = entry.contentRect;
    if (cr) sprite.anchor.set((entry.naturalWidth / 2 - cr.x) / cr.w, (entry.naturalHeight / 2 - cr.y) / cr.h);
    else sprite.anchor.set(0.5);
    sprite.position.set(x + length / 2, 0);
    sprite.rotation = Math.PI / 2;
    const k = (((cr ? cr.w : entry.naturalWidth) / tex.width) * s) / GRID_CELL_PX;
    sprite.scale.set(k);
    rock.addChild(sprite);
    x += length;
  }
  const mask = new Graphics().rect(-width / 2, -2 * s - 1, width, 4 * s + 2).fill(0xffffff);
  rock.mask = mask;
  arch.addChild(mask, rock);
  container.addChild(arch);
}

// Stroke width proportional to wall — thin enough to read as a symbol, not a filled shape.
// 1 world unit = 1 grid cell. Typical wallWidth = 0.4–0.5. Door glyphs use ~15% of that.
const GLYPH_STROKE = 0.06;

// L1: Fixed glyph color for open-state arcs — avoids near-black on light floors
const OPEN_ARC_COLOR = 0x555555;

function renderSingleDoor(
  g: Graphics, cx: number, cy: number, angle: number,
  halfWidth: number, color: number, state: string,
): void {
  if (state === 'open') {
    // L4: Quarter-circle (90°) arc showing door swing — pivot at hinge end
    const pivotX = cx - Math.cos(angle) * halfWidth;
    const pivotY = cy - Math.sin(angle) * halfWidth;
    const arcRadius = halfWidth * 2;
    const perpAngle = angle + Math.PI / 2;
    const startX = pivotX + Math.cos(perpAngle) * arcRadius;
    const startY = pivotY + Math.sin(perpAngle) * arcRadius;
    g.moveTo(startX, startY);
    // L4: Full 90° arc (Math.PI/2) instead of 45° (Math.PI/4)
    g.arc(pivotX, pivotY, arcRadius, perpAngle, perpAngle - Math.PI / 2, true);
    // L1: Use fixed glyph color, not potentially-dark wallColor
    g.stroke({ color: OPEN_ARC_COLOR, width: GLYPH_STROKE, alpha: 0.7 });
  } else {
    // Closed: thin rectangle flush with wall. Floored so a width-1 door does
    // not anti-alias into invisibility at editor zoom, leaving only the state
    // dot to read as "a purple circle on the wall".
    const perpAngle = angle + Math.PI / 2;
    const thickness = Math.max(halfWidth * 0.12, 0.09);
    const x1 = cx - Math.cos(angle) * halfWidth;
    const y1 = cy - Math.sin(angle) * halfWidth;
    const x2 = cx + Math.cos(angle) * halfWidth;
    const y2 = cy + Math.sin(angle) * halfWidth;
    // Draw a thin filled rectangle along the wall
    g.moveTo(x1 - Math.cos(perpAngle) * thickness, y1 - Math.sin(perpAngle) * thickness);
    g.lineTo(x2 - Math.cos(perpAngle) * thickness, y2 - Math.sin(perpAngle) * thickness);
    g.lineTo(x2 + Math.cos(perpAngle) * thickness, y2 + Math.sin(perpAngle) * thickness);
    g.lineTo(x1 + Math.cos(perpAngle) * thickness, y1 + Math.sin(perpAngle) * thickness);
    g.closePath();
    g.fill({ color, alpha: 0.8 });
  }
}

// Detached marker: a door whose wall or floor was deleted out from under it.
// Grey reads as "inert", but grey alone would be one more state colour, so the
// shape carries the meaning: the bar is broken in the middle and ringed. That
// silhouette matches no other door glyph (solid bar, arc, two bars, faint line,
// two caps, portcullis bars), so it survives greyscale and low zoom.
const DETACHED_COLOR = 0x8a8a8a;

function renderDetachedMarker(
  g: Graphics, cx: number, cy: number, angle: number, halfWidth: number,
): void {
  // Two stubs along the door axis with a gap where the wall should have been.
  const stub = halfWidth * 0.45;
  for (const sign of [-1, 1]) {
    const ex = cx + Math.cos(angle) * halfWidth * sign;
    const ey = cy + Math.sin(angle) * halfWidth * sign;
    g.moveTo(ex, ey);
    g.lineTo(ex - Math.cos(angle) * stub * sign, ey - Math.sin(angle) * stub * sign);
  }
  g.stroke({ color: DETACHED_COLOR, width: GLYPH_STROKE, alpha: 0.9 });
  // Hollow ring in the gap — the badge, not a filled state dot.
  g.circle(cx, cy, halfWidth * 0.3);
  g.stroke({ color: DETACHED_COLOR, width: GLYPH_STROKE * 0.8, alpha: 0.9 });
}

/**
 * Warm amber, the accent the table's DM seat marks a secret with. Kept off the
 * saturated primaries the art guide rules out, and off every other glyph colour
 * here (wall, `OPEN_ARC_COLOR`, `DETACHED_COLOR`) so it reads as a badge rather
 * than as part of the door.
 */
const SECRET_COLOR = 0xe0b252;

/**
 * The badge that says "there is more here than the map shows".
 *
 * A four-point star, the same mark the table's DM seat draws, so one glance
 * means the same thing whether the DM is authoring or running. Struck on the
 * world axes rather than the wall's, which keeps it reading as chrome laid over
 * the art instead of a part of the door that happens to be lit differently.
 *
 * This is the whole of what "secret" looks like now. The editor used to fade
 * secret art to 0.35 alpha, and a secret closed single door threw its art away
 * for a faint dashed line — so a secret door was hard to find on the DM's own
 * map and impossible to tell from a plain one at a glance. That is fog
 * semantics, and the editor is not a fog view: the art now reads at full
 * strength and this sits on top of it (PRODUCT principle 3).
 */
function renderSecretBadge(g: Graphics, cx: number, cy: number, halfWidth: number): void {
  // Near-constant: a badge is chrome, so it should not grow with the door it
  // marks, but a pinprick on a one-cell door would not read either.
  const s = Math.min(halfWidth * 0.45, 0.26);
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    g.moveTo(cx - dx * s, cy - dy * s);
    g.lineTo(cx + dx * s, cy + dy * s);
  }
  g.stroke({ color: SECRET_COLOR, width: GLYPH_STROKE * 0.9, cap: 'round' });
}

function renderDoubleDoor(
  g: Graphics, cx: number, cy: number, angle: number,
  halfWidth: number, color: number, state: string,
): void {
  if (state === 'open') {
    // Two mirrored quarter-circle arcs
    const perpAngle = angle + Math.PI / 2;
    // Left leaf — hinge at left end, swings perpendicular
    const lPivotX = cx - Math.cos(angle) * halfWidth;
    const lPivotY = cy - Math.sin(angle) * halfWidth;
    const lStartX = lPivotX + Math.cos(perpAngle) * halfWidth;
    const lStartY = lPivotY + Math.sin(perpAngle) * halfWidth;
    g.moveTo(lStartX, lStartY);
    g.arc(lPivotX, lPivotY, halfWidth, perpAngle, angle, true);
    // L1: Use fixed glyph color for open arcs
    g.stroke({ color: OPEN_ARC_COLOR, width: GLYPH_STROKE, alpha: 0.7 });
    // Right leaf — hinge at right end, swings opposite
    const rPivotX = cx + Math.cos(angle) * halfWidth;
    const rPivotY = cy + Math.sin(angle) * halfWidth;
    const rEndAngle = perpAngle + Math.PI;
    const rStartX = rPivotX + Math.cos(rEndAngle) * halfWidth;
    const rStartY = rPivotY + Math.sin(rEndAngle) * halfWidth;
    g.moveTo(rStartX, rStartY);
    g.arc(rPivotX, rPivotY, halfWidth, rEndAngle, angle + Math.PI, true);
    // L1: Use fixed glyph color for open arcs
    g.stroke({ color: OPEN_ARC_COLOR, width: GLYPH_STROKE, alpha: 0.7 });
  } else {
    // Two thin rectangles side by side, thickness floored like the single door
    const perpAngle = angle + Math.PI / 2;
    const thickness = Math.max(halfWidth * 0.12, 0.09);
    // M5: Increase gap so two door leaves are visually distinct (was 0.05, now 0.15)
    const gap = halfWidth * 0.15;
    for (const sign of [-1, 1]) {
      const startX = cx + (sign < 0 ? -Math.cos(angle) * halfWidth : Math.cos(angle) * gap);
      const startY = cy + (sign < 0 ? -Math.sin(angle) * halfWidth : Math.sin(angle) * gap);
      const endX = cx + (sign < 0 ? -Math.cos(angle) * gap : Math.cos(angle) * halfWidth);
      const endY = cy + (sign < 0 ? -Math.sin(angle) * gap : Math.sin(angle) * halfWidth);
      g.moveTo(startX - Math.cos(perpAngle) * thickness, startY - Math.sin(perpAngle) * thickness);
      g.lineTo(endX - Math.cos(perpAngle) * thickness, endY - Math.sin(perpAngle) * thickness);
      g.lineTo(endX + Math.cos(perpAngle) * thickness, endY + Math.sin(perpAngle) * thickness);
      g.lineTo(startX + Math.cos(perpAngle) * thickness, startY + Math.sin(perpAngle) * thickness);
      g.closePath();
      g.fill({ color, alpha: 0.8 });
    }
  }
}

function renderPortcullis(
  g: Graphics, cx: number, cy: number, angle: number,
  halfWidth: number, _color: number, state: string,
): void {
  const barCount = 5;
  const perpAngle = angle + Math.PI / 2;
  // M2: Increase bar length from 0.35 to 0.5 for better visibility
  const barLength = halfWidth * 0.5;
  // L5: Open-state shift uses perpendicular which doesn't mean "up" on diagonals.
  // This is acceptable for V1 — a proper fix would require screen-space "up" direction.
  const yShift = state === 'open' ? -halfWidth * 0.4 : 0;
  for (let i = 0; i < barCount; i++) {
    const t = (i / (barCount - 1)) * 2 - 1; // -1 to +1
    const bx = cx + Math.cos(angle) * halfWidth * t;
    const by = cy + Math.sin(angle) * halfWidth * t;
    g.moveTo(
      bx + Math.cos(perpAngle) * barLength + Math.cos(perpAngle) * yShift,
      by + Math.sin(perpAngle) * barLength + Math.sin(perpAngle) * yShift,
    );
    g.lineTo(
      bx - Math.cos(perpAngle) * barLength + Math.cos(perpAngle) * yShift,
      by - Math.sin(perpAngle) * barLength + Math.sin(perpAngle) * yShift,
    );
  }
  g.stroke({ color: 0x666666, width: GLYPH_STROKE * 0.8 });
  // Horizontal crossbar
  const crossY = yShift;
  g.moveTo(
    cx - Math.cos(angle) * halfWidth + Math.cos(perpAngle) * crossY,
    cy - Math.sin(angle) * halfWidth + Math.sin(perpAngle) * crossY,
  );
  g.lineTo(
    cx + Math.cos(angle) * halfWidth + Math.cos(perpAngle) * crossY,
    cy + Math.sin(angle) * halfWidth + Math.sin(perpAngle) * crossY,
  );
  g.stroke({ color: 0x666666, width: GLYPH_STROKE * 0.6 });
}

function renderArchway(
  g: Graphics, cx: number, cy: number, angle: number,
  halfWidth: number, color: number,
): void {
  const perpAngle = angle + Math.PI / 2;
  // M6: Increase cap size from 0.25 to 0.35 for visibility at low zoom
  const capSize = halfWidth * 0.35;
  for (const sign of [-1, 1]) {
    const ex = cx + Math.cos(angle) * halfWidth * sign;
    const ey = cy + Math.sin(angle) * halfWidth * sign;
    g.moveTo(ex - Math.cos(perpAngle) * capSize, ey - Math.sin(perpAngle) * capSize);
    g.lineTo(ex + Math.cos(perpAngle) * capSize, ey + Math.sin(perpAngle) * capSize);
  }
  g.stroke({ color, width: GLYPH_STROKE * 1.2 });
}

/**
 * Render a portal door as a sprite from a pack texture.
 * Portal sprites are positioned at the door location and rotated to match the wall angle.
 * Supports open/closed state via alpha (open = semi-transparent).
 */
function renderPortalSprite(
  container: Container,
  door: DoorChild,
  position: [number, number],
  wallAngle: number,
): void {
  if (!door.portalTextureId) return;

  const tex = resolveTexture(door.portalTextureId);
  if (tex.width === 0) return;
  if (tex.width <= 1 && getCatalogEntry(door.portalTextureId)) doorArtMissed = true;

  const sprite = new Sprite(tex);
  sprite.anchor.set(0.5);
  sprite.position.set(position[0], position[1]);
  sprite.rotation = wallAngle;

  // Scale sprite to match door width
  const scale = door.width / tex.width;
  sprite.scale.set(scale);

  // Open portals are semi-transparent
  sprite.alpha = door.state === 'open' ? 0.5 : 1.0;

  container.addChild(sprite);
}
