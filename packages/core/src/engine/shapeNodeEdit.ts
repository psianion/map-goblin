// Vertex editing for floor outlines.
//
// Handles are drawn on the selected floor's own ring, never on the merged
// outline: each floor keeps its own walls, bands and textures, so an edit
// writes that one floor's contours and leaves every neighbour it touches as it
// was. The neighbour's nodes show when the neighbour is selected.

import type { Point, Polygon } from '../types/geometry';
import type { DungeonLayer, ShapeChild, AnyChild } from '../store/types';
import type { RingGeometry } from '../shared/types';

import { useStore } from '../store/store';
import { isLayerEffectivelyVisible } from '../store/selectors';
import { undoManager } from '../store/undoManager';
import { UpdateChildCommand } from '../store/commands';
import { SetRoomBoundaryCommand } from '../store/roomCommands';
import { pointInPolygon } from './hitTest';
import { notify } from '../shared/notify';
import { pieceRings } from '../shared/pieces';
import { floorOwningEdge } from '../shared/wallLook';
import {
  edgeControls,
  edgeIsCurved,
  projectToCubic,
  ringHasCurves,
  smoothTangentsAt,
  splitCubic,
  type RingTangents,
  type Vec2,
  type VertexTangents,
} from '../shared/bezier';

function ringOf(shape: RingGeometry): Polygon {
  const t = shape.transform;
  if (!t) return shape.contours[0] ?? [];
  const cos = Math.cos(t.rotate);
  const sin = Math.sin(t.rotate);
  return (shape.contours[0] ?? []).map(([px, py]): [number, number] => {
    const sx = px * t.scale[0];
    const sy = py * t.scale[1];
    return [cos * sx - sin * sy + t.translate[0], sin * sx + cos * sy + t.translate[1]];
  });
}

/**
 * The shape's outer-ring tangents in the same space as `ringOf` — the optional
 * baked-in transform moves handle points exactly like ring points, or a
 * transformed shape's curves would bend toward where it used to stand.
 */
function ringTangentsOf(shape: RingGeometry): RingTangents | undefined {
  const raw = shape.tangents?.[0];
  if (!ringHasCurves(raw)) return undefined;
  const t = shape.transform;
  if (!t) return raw;
  const cos = Math.cos(t.rotate);
  const sin = Math.sin(t.rotate);
  const map = ([px, py]: Vec2): Vec2 => {
    const sx = px * t.scale[0];
    const sy = py * t.scale[1];
    return [cos * sx - sin * sy + t.translate[0], sin * sx + cos * sy + t.translate[1]];
  };
  return (raw ?? []).map((vt) =>
    vt
      ? {
          ...(vt.tin ? { tin: map(vt.tin) } : {}),
          ...(vt.tout ? { tout: map(vt.tout) } : {}),
        }
      : vt,
  );
}

export interface OutlineTarget {
  layer: DungeonLayer;
  /** The outer ring being edited, in world units. */
  outline: Polygon;
  /** The floor's own hole rings, written back unchanged beside an outer-ring edit. */
  holes: Polygon[];
  /** The one floor this outline is; empty for a room's own outline. */
  contributors: () => ShapeChild[];
  /**
   * Index into `holes` when the ring being edited is one of them rather than
   * the outer boundary. A hole's stones are wall the DM can see and grab just
   * like any other, so they have to be draggable — and dragging one edits that
   * hole while the outer ring stays put.
   */
  hole?: number;
  /**
   * Curve basis. Present when the outline is the floor's authored ring:
   * `outline` is then the authored anchors and this list carries their
   * tangents, empty for a ring with no curves yet. Absent for a stone drag,
   * which edits the flattened ring its stones stand on: curves on that floor
   * are flattened by the edit.
   */
  tangents?: RingTangents;
  /**
   * Set when the outline is a room's own (`Room.boundary`, drawn with the Outline tool), not
   * a floor's: the same handles move its points, and edits write the room, never a shape.
   */
  roomId?: string;
}

/** A room drawn by its outline, as an edit target: straight edges, no holes, no shapes. */
function resolveRoomOutline(roomId: string): OutlineTarget | null {
  for (const layer of useStore.getState().layers) {
    if (layer.type !== 'dungeon') continue;
    const room = layer.rooms?.find((r) => r.id === roomId);
    if (!room) continue;
    if (!room.boundary || room.boundary.length < 3) return null;
    return { layer, outline: room.boundary, holes: [], contributors: () => [], roomId };
  }
  return null;
}

/** Write a room's outline straight to the store: a drag's preview frames and its rewind. */
function setRoomBoundary(layerId: string, roomId: string, ring: Polygon): void {
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === layerId);
    const room = l && l.type === 'dungeon' ? l.rooms?.find((r) => r.id === roomId) : undefined;
    if (room) room.boundary = ring.map(([x, y]): [number, number] => [x, y]);
  });
}

/** The ring `target` actually edits: its outer boundary, or one of its holes. */
export function editedRing(target: OutlineTarget): Polygon {
  return target.hole === undefined ? target.outline : target.holes[target.hole];
}

/** The full contour list for a shape whose edited ring became `next`. */
function contoursWith(
  target: Pick<OutlineTarget, 'outline' | 'holes' | 'hole'>,
  next: Polygon,
): Polygon[] {
  return target.hole === undefined
    ? [next, ...target.holes]
    : [target.outline, ...target.holes.map((h, i) => (i === target.hole ? next : h))];
}

/**
 * The merged outline the given shape belongs to, plus everything needed to
 * write an edit back.
 */
export function resolveOutline(shapeId: string): OutlineTarget | null {
  const state = useStore.getState();
  const layer = state.layers.find(
    (l): l is DungeonLayer => l.type === 'dungeon' && l.children.some((c) => c.id === shapeId),
  );
  if (!layer) return resolveRoomOutline(shapeId);

  const shape = layer.children.find(
    (c): c is ShapeChild => c.id === shapeId && c.childType === 'shape',
  );
  if (!shape) return null;

  const own = ringOf(shape);
  if (own.length < 3) return null;
  // Every floor is edited as itself, joined to others or not: its own ring, its
  // own curves, its own holes.
  return {
    layer,
    outline: own,
    tangents: ringTangentsOf(shape) ?? [],
    holes: pieceRings(shape).slice(1),
    contributors: () => [shape],
  };
}

/** How near a merged ring's corner a stone's centre counts as standing on it, world units. */
const ON_CORNER = 0.01;

/**
 * The floor ring a stone at `p` on merged ring `poly` belongs to: the floor whose
 * own outline holds that stretch (the later floor where two do). Null for a
 * stone standing on a corner where two floors' outlines cross, which is
 * neither floor's own.
 */
function stoneOwner(
  layer: DungeonLayer,
  poly: Polygon,
  p: { x: number; y: number },
): { shape: ShapeChild; contour: number } | null {
  const n = poly.length;
  let best = -1;
  let bestD = Infinity;
  let bestT = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy;
    if (len2 < 1e-12) continue;
    const t = Math.max(0, Math.min(1, ((p.x - a[0]) * vx + (p.y - a[1]) * vy) / len2));
    const d = Math.hypot(p.x - (a[0] + vx * t), p.y - (a[1] + vy * t));
    if (d < bestD) {
      bestD = d;
      best = i;
      bestT = t;
    }
  }
  if (best < 0) return null;
  const mid = (i: number): [number, number] => {
    const a = poly[((i % n) + n) % n];
    const b = poly[(((i + 1) % n) + n) % n];
    return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  };
  const owner = floorOwningEdge(layer, mid(best));
  const a = poly[best];
  const b = poly[(best + 1) % n];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  // On a corner, the stretch on either side must be the same floor's.
  const corner = bestT * len <= ON_CORNER ? best - 1 : (1 - bestT) * len <= ON_CORNER ? best + 1 : null;
  if (corner === null) return owner;
  const other = floorOwningEdge(layer, mid(corner));
  if (!owner || !other || owner.shape !== other.shape || owner.contour !== other.contour) return null;
  return owner;
}

/** `shape`'s ring `contour` as a stone drag edits it: flattened, as its stones stand on it. */
function flatFloorTarget(layer: DungeonLayer, shape: ShapeChild, contour: number): OutlineTarget | null {
  const rings = pieceRings(shape);
  if ((rings[0]?.length ?? 0) < 3 || !rings[contour]) return null;
  return {
    layer,
    outline: rings[0],
    holes: rings.slice(1),
    contributors: () => [shape],
    ...(contour > 0 ? { hole: contour - 1 } : {}),
  };
}

/**
 * The floor a stone drag on ring `ring` of `mergedFloor` edits.
 *
 * A wall derived from a floor ring is identified by ring index — `floor:<index>`
 * — and has no shape id of its own to resolve from. The stones at `at` stand on
 * that ring; the one floor whose own outline holds them is edited, on its own
 * flattened ring or hole, and no other floor is touched. Null when the stones
 * lie on more than one floor's stretch, or one stands on a crossing corner.
 */
export function resolveRingOutline(
  layer: DungeonLayer,
  ring: number,
  at: readonly { x: number; y: number }[],
): OutlineTarget | null {
  const poly = layer.mergedFloor?.[ring];
  if (!poly || poly.length < 3 || at.length === 0) return null;
  let owner: { shape: ShapeChild; contour: number } | null = null;
  for (const p of at) {
    const o = stoneOwner(layer, poly, p);
    if (!o || (owner && (o.shape !== owner.shape || o.contour !== owner.contour))) return null;
    owner = o;
  }
  return owner && flatFloorTarget(layer, owner.shape, owner.contour);
}

/** Grid snap, matching what the drawing tools apply. */
function snap(v: number): number {
  const grid = useStore.getState().grid;
  if (!grid.snapEnabled) return v;
  const step = 1 / (grid.snapDivision || 1);
  return Math.round(v / step) * step;
}

export type OutlineEdit =
  | { kind: 'move'; index: number; x: number; y: number }
  | { kind: 'moveEdge'; index: number; dx: number; dy: number }
  | { kind: 'insert'; index: number; x: number; y: number }
  | { kind: 'delete'; index: number }
  | { kind: 'toggleSmooth'; index: number };

/** The outline that results from applying `edit`, or null if it is not legal. */
export function editedOutline(outline: Polygon, edit: OutlineEdit): Polygon | null {
  const pts = outline.map(([x, y]): [number, number] => [x, y]);
  switch (edit.kind) {
    case 'move':
      if (edit.index < 0 || edit.index >= pts.length) return null;
      pts[edit.index] = [snap(edit.x), snap(edit.y)];
      return pts;
    case 'moveEdge': {
      // The edge from index to index+1: both ends move together, so the run
      // stays parallel to where it started.
      const a = edit.index % pts.length;
      const b = (edit.index + 1) % pts.length;
      pts[a] = [snap(pts[a][0] + edit.dx), snap(pts[a][1] + edit.dy)];
      pts[b] = [snap(pts[b][0] + edit.dx), snap(pts[b][1] + edit.dy)];
      return pts;
    }
    case 'insert':
      pts.splice(edit.index + 1, 0, [snap(edit.x), snap(edit.y)]);
      return pts;
    case 'delete':
      // A ring needs three corners to still be a room.
      if (pts.length <= 3) return null;
      pts.splice(edit.index, 1);
      return pts;
    case 'toggleSmooth':
      // Meaningless without tangents; the curved variant below owns it.
      return null;
  }
}

// ─── Curved edits ───────────────────────────────────────────────────────────

/** A ring plus its per-vertex tangents, always index-aligned. */
export interface CurvedRing {
  ring: Polygon;
  tangents: RingTangents;
}

function padTangents(tangents: RingTangents | undefined, n: number): RingTangents {
  return Array.from({ length: n }, (_, i) => tangents?.[i] ?? null);
}

function shifted(
  vt: VertexTangents | null,
  dx: number,
  dy: number,
): VertexTangents | null {
  if (!vt || (!vt.tin && !vt.tout)) return vt;
  return {
    ...(vt.tin ? { tin: [vt.tin[0] + dx, vt.tin[1] + dy] as Vec2 } : {}),
    ...(vt.tout ? { tout: [vt.tout[0] + dx, vt.tout[1] + dy] as Vec2 } : {}),
  };
}

/** A split control that landed on its own anchor is no curve at all. */
function cleanControl(c: Vec2, anchor: Vec2): Vec2 | undefined {
  return Math.hypot(c[0] - anchor[0], c[1] - anchor[1]) < 1e-6 ? undefined : c;
}

function normalizeVertex(vt: VertexTangents): VertexTangents | null {
  return vt.tin || vt.tout ? vt : null;
}

/**
 * `editedOutline`, curve-aware: tangents ride every splice and every move, so
 * they never drift out of alignment with their anchors. Same null-on-illegal
 * contract.
 */
export function editedCurvedRing(
  ring: Polygon,
  tangents: RingTangents | undefined,
  edit: OutlineEdit,
): CurvedRing | null {
  const pts = ring.map(([x, y]): [number, number] => [x, y]);
  const tans = padTangents(tangents, pts.length);
  const n = pts.length;

  switch (edit.kind) {
    case 'move': {
      if (edit.index < 0 || edit.index >= n) return null;
      const [ox, oy] = pts[edit.index];
      const next: [number, number] = [snap(edit.x), snap(edit.y)];
      pts[edit.index] = next;
      // Handles travel with their anchor by the anchor's own (snapped) delta,
      // so the curve keeps its shape instead of bending toward the old spot.
      tans[edit.index] = shifted(tans[edit.index], next[0] - ox, next[1] - oy);
      return { ring: pts, tangents: tans };
    }
    case 'moveEdge': {
      const a = edit.index % n;
      const b = (edit.index + 1) % n;
      for (const i of [a, b]) {
        const [ox, oy] = pts[i];
        pts[i] = [snap(ox + edit.dx), snap(oy + edit.dy)];
        tans[i] = shifted(tans[i], pts[i][0] - ox, pts[i][1] - oy);
      }
      return { ring: pts, tangents: tans };
    }
    case 'insert': {
      const i = edit.index % n;
      const j = (i + 1) % n;
      if (!edgeIsCurved(tans[i], tans[j])) {
        pts.splice(i + 1, 0, [snap(edit.x), snap(edit.y)]);
        tans.splice(i + 1, 0, null);
        return { ring: pts, tangents: tans };
      }
      // Splitting the cubic keeps the drawn curve identical: the new anchor
      // lands ON it, unsnapped — the grid would kink the very line the DM is
      // trying to refine.
      const [c1, c2] = edgeControls(pts[i], pts[j], tans[i], tans[j]);
      const t = projectToCubic(pts[i], c1, c2, pts[j], [edit.x, edit.y]);
      if (t <= 0.001 || t >= 0.999) return null;
      const { left, right } = splitCubic(pts[i], c1, c2, pts[j], t);
      tans[i] = normalizeVertex({ ...tans[i], tout: cleanControl(left[1], left[0]) });
      tans[j] = normalizeVertex({ ...tans[j], tin: cleanControl(right[2], right[3]) });
      const s = left[3];
      pts.splice(i + 1, 0, [s[0], s[1]]);
      tans.splice(
        i + 1,
        0,
        normalizeVertex({
          tin: cleanControl(left[2], s),
          tout: cleanControl(right[1], s),
        }),
      );
      return { ring: pts, tangents: tans };
    }
    case 'delete': {
      if (n <= 3) return null;
      pts.splice(edit.index, 1);
      tans.splice(edit.index, 1);
      return { ring: pts, tangents: tans };
    }
    case 'toggleSmooth': {
      const i = edit.index;
      if (i < 0 || i >= n) return null;
      const vt = tans[i];
      if (vt && (vt.tin || vt.tout)) {
        tans[i] = null;
        return { ring: pts, tangents: tans };
      }
      const smooth = smoothTangentsAt(pts, i);
      if (!smooth) return null;
      tans[i] = smooth;
      return { ring: pts, tangents: tans };
    }
  }
}

/**
 * Write an edited outline back onto its one floor (or room). Returns the id of
 * what was written.
 */
export function commitOutline(
  target: OutlineTarget,
  next: Polygon,
  label: string,
  nextTangents?: RingTangents,
): string | null {
  const { layer } = target;
  if (target.roomId) {
    undoManager.execute(new SetRoomBoundaryCommand(layer.id, target.roomId, next, undefined, label));
    return target.roomId;
  }
  const contours = contoursWith(target, next);
  const only = target.contributors()[0];
  if (!only) return null;

  // Only an outer-ring edit on the authored basis carries curves forward; a
  // stone drag rewrites the ring as flattened points, and stale tangents on
  // those would bend the wrong edges entirely.
  const ringT =
    target.hole === undefined && nextTangents && ringHasCurves(nextTangents)
      ? nextTangents
      : undefined;
  if (target.tangents === undefined && only.tangents?.some((rt) => ringHasCurves(rt))) {
    notify.info('Curved edges were flattened into straight segments');
  }

  undoManager.execute(
    new UpdateChildCommand(
      label,
      layer.id,
      only.id,
      {
        contours: only.contours,
        tangents: only.tangents,
        transform: only.transform,
      } as Partial<AnyChild>,
      {
        contours,
        tangents: ringT ? [ringT] : undefined,
        transform: undefined,
      } as Partial<AnyChild>,
    ),
  );
  return only.id;
}

/** Distance from a point to a closed ring's edge, in world units. */
function distToRing(p: [number, number], ring: Polygon): number {
  let best = Infinity;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const len2 = vx * vx + vy * vy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + vx * t), p[1] - (a[1] + vy * t)));
  }
  return best;
}

/**
 * Toggle vertex editing for whatever floor is under `world`.
 * Returns true when it took the click.
 *
 * `near` widens the pick to a floor whose edge passes within that many world
 * units of the point: a cave layer's rock straddles the edge and reaches into
 * the void, so a double-click on the rock is the outline's to take even when it
 * lands just outside the floor.
 */
export function toggleShapeNodeEditAt(world: Point, near = 0): boolean {
  const state = useStore.getState();
  if (state.tools.shapeNodeEditId) {
    state.setShapeNodeEdit(null);
    return true;
  }
  const layer = state.layers.find(
    (l): l is DungeonLayer =>
      l.type === 'dungeon' && !l.locked && l.id === state.ui.activeLayerId && isLayerEffectivelyVisible(state, l),
  );
  if (!layer) return false;
  // Topmost first, matching how selection picks.
  for (let i = layer.children.length - 1; i >= 0; i--) {
    const c = layer.children[i];
    if (c.childType !== 'shape' || !c.visible) continue;
    if (pointInPolygon([world.x, world.y], ringOf(c))) {
      state.setShapeNodeEdit(c.id);
      return true;
    }
  }
  if (near > 0) {
    let best: { id: string; d: number } | null = null;
    for (const c of layer.children) {
      if (c.childType !== 'shape' || !c.visible) continue;
      const d = distToRing([world.x, world.y], ringOf(c));
      if (d <= near && (!best || d < best.d)) best = { id: c.id, d };
    }
    if (best) {
      state.setShapeNodeEdit(best.id);
      return true;
    }
  }
  return false;
}

export function exitShapeNodeEdit(): void {
  useStore.getState().setShapeNodeEdit(null);
}

// ─── Dragging ───────────────────────────────────────────────────────────────
//
// A drag previews live — the floor and its walls follow the cursor. The session
// keeps the layer's children as they were, rewinds to them on release, and
// replays the whole thing through one command. Without the rewind every
// previewed frame would land on the undo stack.

interface DragSession {
  layerId: string;
  beforeChildren: AnyChild[];
  /**
   * The shape edit mode points at. Null for a stone drag on a floor ring,
   * which is addressed by `floorRing` and never puts the layer into
   * shape-node-edit mode at all.
   */
  originalShapeId: string | null;
  /** The floor and contour a stone drag edits. */
  floorRing: { id: string; contour: number } | null;
  /** The edited ring at the moment the drag began; every frame re-derives it. */
  base: Polygon;
  /** `base`'s tangents, padded to its length. All null on a flattened basis. */
  baseTangents: RingTangents;
  /** True when `base` is an authored ring whose curves survive the commit. */
  authored: boolean;
  /** The rest of the shape, so a preview frame can write whole contours. */
  rings: Pick<OutlineTarget, 'outline' | 'holes' | 'hole'>;
  kind: 'vertex' | 'edge' | 'group' | 'tangents' | 'bow';
  index: number;
  /** Vertices a group drag displaces together. */
  indices: number[];
  /** Side of the anchor a tangent drag grabbed. */
  which: 'in' | 'out' | null;
  /** Keep the tangent pair mirrored; Alt mid-drag breaks it for the gesture. */
  mirror: boolean;
  /**
   * The pull-out gesture (Alt-drag from an anchor) holds Alt for its whole
   * life — Alt IS its trigger — so the alt-breaks-the-mirror rule must not
   * apply to it, or the pair it exists to create un-mirrors on the first
   * pointermove. Only a grab of an existing handle tip can break the pair.
   */
  mirrorLocked: boolean;
  /** Shape carrying the outline during the preview. */
  ownerId: string;
  latest: CurvedRing | null;
  /** Begun on a midpoint: `base` already holds the new node, which commits even unmoved. */
  inserted: boolean;
  /** A room's outline being dragged, and the outline it had: previews and the rewind write the room. */
  room?: { id: string; before: Polygon };
}

let drag: DragSession | null = null;

function setChildren(layerId: string, children: AnyChild[]): void {
  useStore.setState((s) => {
    const l = s.layers.find((la) => la.id === layerId);
    if (l && l.type === 'dungeon') l.children = structuredClone(children);
  });
}

export function isDraggingOutline(): boolean {
  return drag !== null;
}

/**
 * Start dragging a vertex, an edge, a tangent handle, or a bow gesture.
 * Returns false if there is nothing to drag.
 */
export function beginOutlineDrag(
  kind: 'vertex' | 'edge' | 'tangents' | 'bow',
  index: number,
  opts?: { which?: 'in' | 'out'; forceMirror?: boolean },
): boolean {
  const shapeId = useStore.getState().tools.shapeNodeEditId;
  if (!shapeId) return false;
  const target = resolveOutline(shapeId);
  if (!target) return false;

  // A tangent pair stays mirrored while it IS a mirror — matching what the DM
  // sees — and when the gesture is creating one from scratch (Alt-drag out of
  // an anchor). A pair already broken stays broken.
  let mirror = opts?.forceMirror ?? false;
  if (kind === 'tangents' && !mirror) {
    const vt = target.tangents?.[index];
    if (!vt || (!vt.tin && !vt.tout)) mirror = true;
    else if (vt.tin && vt.tout) {
      const p = target.outline[index];
      mirror =
        Math.hypot(vt.tin[0] + vt.tout[0] - 2 * p[0], vt.tin[1] + vt.tout[1] - 2 * p[1]) < 1e-6;
    }
  }

  return startDrag(target, {
    shapeId,
    floorRing: null,
    base: target.outline,
    kind,
    index,
    indices: [],
    which: opts?.which ?? null,
    mirror,
    mirrorLocked: opts?.forceMirror === true,
  });
}

/**
 * Drag a midpoint: a node is inserted on edge `index` at (x, y), on the curve when the
 * edge is curved, and dragged from there. Insert and move are one undo step; a click
 * without a drag still inserts.
 */
export function beginInsertDrag(index: number, x: number, y: number): boolean {
  const shapeId = useStore.getState().tools.shapeNodeEditId;
  if (!shapeId) return false;
  const target = resolveOutline(shapeId);
  if (!target) return false;
  const inserted = editedCurvedRing(target.outline, target.tangents, { kind: 'insert', index, x, y });
  if (!inserted) return false;
  const at = index + 1;
  if (
    !startDrag(target, {
      shapeId,
      floorRing: null,
      base: inserted.ring,
      baseTangents: inserted.tangents,
      kind: 'vertex',
      index: at,
      indices: [],
      which: null,
      mirror: false,
      mirrorLocked: false,
    })
  ) {
    return false;
  }
  drag!.inserted = true;
  // The new node shows at once, before the pointer moves.
  preview(inserted);
  useStore.getState().selectVertex(at);
  return true;
}

/**
 * Start a drag that displaces a set of outline vertices together.
 *
 * `base` is the outline the caller wants edited, which for a stone drag has
 * anchor vertices in it that `target.outline` does not — see `planRingDrag`.
 * Materialising them costs nothing until the drag actually moves something,
 * because a gesture that ends where it began commits no outline at all.
 */
export function beginGroupOutlineDrag(
  target: OutlineTarget,
  base: Polygon,
  indices: number[],
): boolean {
  const floor = target.contributors()[0];
  if (indices.length === 0 || !floor) return false;
  return startDrag(target, {
    shapeId: null,
    floorRing: { id: floor.id, contour: target.hole === undefined ? 0 : target.hole + 1 },
    base,
    kind: 'group',
    index: indices[0],
    indices,
    which: null,
    mirror: false,
    mirrorLocked: false,
  });
}

function startDrag(
  target: OutlineTarget,
  session: Pick<
    DragSession,
    'floorRing' | 'kind' | 'index' | 'indices' | 'which' | 'mirror' | 'mirrorLocked'
  > & {
    shapeId: string | null;
    base: Polygon;
    /** Tangents index-aligned with `base` when it is not the target's own ring (an insert). */
    baseTangents?: RingTangents;
  },
): boolean {
  if (target.roomId) {
    drag = {
      layerId: target.layer.id,
      beforeChildren: [],
      originalShapeId: session.shapeId,
      floorRing: null,
      base: session.base.map(([x, y]): [number, number] => [x, y]),
      baseTangents: session.baseTangents ?? padTangents(undefined, session.base.length),
      authored: false,
      rings: { outline: target.outline, holes: [], hole: undefined },
      kind: session.kind,
      index: session.index,
      indices: session.indices,
      which: session.which,
      mirror: session.mirror,
      mirrorLocked: session.mirrorLocked,
      ownerId: target.roomId,
      latest: null,
      inserted: false,
      room: { id: target.roomId, before: target.outline.map(([x, y]): [number, number] => [x, y]) },
    };
    return true;
  }
  const beforeChildren = structuredClone(target.layer.children) as AnyChild[];
  const ownerId = target.contributors()[0]?.id;
  if (!ownerId) return false;

  drag = {
    layerId: target.layer.id,
    beforeChildren,
    originalShapeId: session.shapeId,
    floorRing: session.floorRing,
    base: session.base.map(([x, y]): [number, number] => [x, y]),
    // A group drag's base has anchor vertices the authored ring never had, so
    // its tangent slots are all null by construction (resolveRingOutline never
    // hands out the authored basis).
    baseTangents: session.baseTangents ?? padTangents(target.tangents, session.base.length),
    authored: target.tangents !== undefined,
    rings: { outline: target.outline, holes: target.holes, hole: target.hole },
    kind: session.kind,
    index: session.index,
    indices: session.indices,
    which: session.which,
    mirror: session.mirror,
    mirrorLocked: session.mirrorLocked,
    ownerId,
    latest: null,
    inserted: false,
  };
  return true;
}

/**
 * Preview the drag.
 *
 * @param world Cursor position, for a vertex drag.
 * @param delta Offset from where the drag started, for an edge drag.
 */
export function updateOutlineDrag(
  world: Point,
  delta: Point,
  opts?: { alt?: boolean; shift?: boolean },
): void {
  if (!drag) return;
  if (opts?.alt && drag.kind === 'tangents' && !drag.mirrorLocked) drag.mirror = false;
  // Shift drags straight: a node or an edge keeps to the axis it has moved furthest along.
  if (opts?.shift && (drag.kind === 'vertex' || drag.kind === 'edge')) {
    if (Math.abs(delta.x) >= Math.abs(delta.y)) delta = { x: delta.x, y: 0 };
    else delta = { x: 0, y: delta.y };
    if (drag.kind === 'vertex') {
      const [ox, oy] = drag.base[drag.index];
      world = { x: delta.y === 0 ? world.x : ox, y: delta.x === 0 ? world.y : oy };
    }
  }

  let next: CurvedRing | null;
  switch (drag.kind) {
    case 'group': {
      // Unsnapped on purpose: the anchors sit wherever the stones happened to
      // stand, so snapping them to the grid would shear the bulge sideways.
      const moved = new Set(drag.indices);
      next = {
        ring: drag.base.map(([x, y], i): [number, number] =>
          moved.has(i) ? [x + delta.x, y + delta.y] : [x, y],
        ),
        tangents: drag.baseTangents,
      };
      break;
    }
    case 'vertex':
      next = editedCurvedRing(drag.base, drag.baseTangents, {
        kind: 'move',
        index: drag.index,
        x: world.x,
        y: world.y,
      });
      break;
    case 'edge':
      next = editedCurvedRing(drag.base, drag.baseTangents, {
        kind: 'moveEdge',
        index: drag.index,
        dx: delta.x,
        dy: delta.y,
      });
      break;
    case 'tangents': {
      // Handles are freeform: snapping them to the grid would quantise the
      // curve the DM is shaping by eye.
      const i = drag.index;
      const p = drag.base[i];
      const grabbed: Vec2 = [world.x, world.y];
      const vt: VertexTangents = { ...drag.baseTangents[i] };
      if (drag.which === 'in') vt.tin = grabbed;
      else vt.tout = grabbed;
      if (drag.mirror) {
        const mirrored: Vec2 = [2 * p[0] - grabbed[0], 2 * p[1] - grabbed[1]];
        if (drag.which === 'in') vt.tout = mirrored;
        else vt.tin = mirrored;
      }
      const tans = [...drag.baseTangents];
      tans[i] = normalizeVertex(vt);
      next = { ring: drag.base, tangents: tans };
      break;
    }
    case 'bow': {
      // Displacing both controls by 4/3·delta moves the curve's midpoint by
      // exactly delta, so a straight edge's belly tracks the cursor 1:1.
      const i = drag.index;
      const j = (i + 1) % drag.base.length;
      const a = drag.base[i];
      const b = drag.base[j];
      const cx = (delta.x * 4) / 3;
      const cy = (delta.y * 4) / 3;
      const baseOut = drag.baseTangents[i]?.tout ?? [
        a[0] + (b[0] - a[0]) / 3,
        a[1] + (b[1] - a[1]) / 3,
      ];
      const baseIn = drag.baseTangents[j]?.tin ?? [
        b[0] - (b[0] - a[0]) / 3,
        b[1] - (b[1] - a[1]) / 3,
      ];
      const tans = [...drag.baseTangents];
      tans[i] = normalizeVertex({
        ...tans[i],
        tout: [baseOut[0] + cx, baseOut[1] + cy],
      });
      tans[j] = normalizeVertex({
        ...tans[j],
        tin: [baseIn[0] + cx, baseIn[1] + cy],
      });
      next = { ring: drag.base, tangents: tans };
      break;
    }
  }
  if (!next) return;
  preview(next);
}

/** Write a preview frame of the drag onto the shape carrying it. */
function preview(next: CurvedRing): void {
  if (!drag) return;
  drag.latest = next;
  if (drag.room) {
    setRoomBoundary(drag.layerId, drag.room.id, next.ring);
    return;
  }
  useStore.getState().updateChild(drag.layerId, drag.ownerId, {
    contours: contoursWith(drag.rings, next.ring),
    // An unauthored basis (a stone drag) writes flattened
    // points; the owner's old tangents describe a ring that no longer exists
    // and must not survive into the preview.
    tangents:
      drag.rings.hole === undefined && ringHasCurves(next.tangents)
        ? [next.tangents]
        : undefined,
  } as Partial<AnyChild>);
}

/** Rewind the preview and, if anything actually moved, replay it as one command. */
export function endOutlineDrag(): void {
  const session = drag;
  drag = null;
  if (!session) return;

  const final = session.latest;
  if (session.room) setRoomBoundary(session.layerId, session.room.id, session.room.before);
  else setChildren(session.layerId, session.beforeChildren);

  const unmoved =
    !final || (samePolygon(final.ring, session.base) && sameTangents(final.tangents, session.baseTangents));
  // A midpoint clicked, not dragged, still adds its node.
  if (unmoved && !session.inserted) return;
  const committed = unmoved ? { ring: session.base, tangents: session.baseTangents } : final!;

  const target = reresolve(session);
  if (!target) return;
  const label = session.inserted
    ? 'Add vertex'
    : session.kind === 'group'
      ? 'Move wall'
      : session.kind === 'edge'
        ? 'Move edge'
        : session.kind === 'tangents'
          ? 'Bend curve'
          : session.kind === 'bow'
            ? 'Bend edge'
            : 'Move vertex';
  commitOutline(target, committed.ring, label, committed.tangents);
}

/** The target again, after the rewind put the original children back. */
function reresolve(session: DragSession): OutlineTarget | null {
  if (session.originalShapeId) return resolveOutline(session.originalShapeId);
  const layer = useStore
    .getState()
    .layers.find((l): l is DungeonLayer => l.type === 'dungeon' && l.id === session.layerId);
  const ring = session.floorRing;
  const floor = ring && layer?.children.find((c): c is ShapeChild => c.id === ring.id && c.childType === 'shape');
  if (!layer || !ring || !floor) return null;
  return flatFloorTarget(layer, floor, ring.contour);
}

export function cancelOutlineDrag(): void {
  const session = drag;
  drag = null;
  if (!session) return;
  if (session.room) setRoomBoundary(session.layerId, session.room.id, session.room.before);
  else setChildren(session.layerId, session.beforeChildren);
}

function samePolygon(a: Polygon, b: Polygon): boolean {
  if (a.length !== b.length) return false;
  return a.every((p, i) => Math.abs(p[0] - b[i][0]) < 1e-9 && Math.abs(p[1] - b[i][1]) < 1e-9);
}

function sameVec(a: Vec2 | undefined, b: Vec2 | undefined): boolean {
  if (!a || !b) return !a && !b;
  return Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9;
}

function sameTangents(a: RingTangents, b: RingTangents): boolean {
  if (a.length !== b.length) return false;
  return a.every((vt, i) => {
    const other = b[i];
    return sameVec(vt?.tin, other?.tin) && sameVec(vt?.tout, other?.tout);
  });
}

/** Apply an edit to whichever outline is in edit mode. */
export function applyOutlineEdit(edit: OutlineEdit, label: string): void {
  const state = useStore.getState();
  const shapeId = state.tools.shapeNodeEditId;
  if (!shapeId) return;
  const target = resolveOutline(shapeId);
  if (!target) return;
  const next = editedCurvedRing(target.outline, target.tangents, edit);
  if (!next) {
    // The one refusal a user actually runs into: deleting below three corners.
    // Refusing silently read as "delete is broken".
    if (edit.kind === 'delete') notify.warning('A room needs at least three corners');
    return;
  }
  commitOutline(target, next.ring, label, next.tangents);
}
