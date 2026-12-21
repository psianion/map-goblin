// The node editor for a path: with the path picked and node mode on, a handle at every node
// and a smaller one at every midpoint, as floors have. Dragging a node moves it; dragging a
// midpoint inserts a node there and drags it, so the line gains a bend. Each drag is one
// undo step. Moving the whole path is the Select tool's ordinary move. Stairs drawn as a line
// are edited the same way, and Delete with the pointer on one of their nodes removes it; each of
// their steps also shows a tick on its front edge (dragged along the flight, that step grows and
// the next shrinks) and a round handle on its side (dragged across, that step alone widens or
// narrows). A spiral's nodes come from its own settings, so it shows only its steps' handles.

import type { Graphics } from 'pixi.js';
import { useStore } from '../store/store';
import { undoManager } from '../store/undoManager';
import { UpdateChildCommand } from '../store/commands';
import type { DungeonLayer, PathwayChild, StairwayChild } from '../store/types';
import type { Point } from '../types/geometry';
import { effectiveContours } from './tools/childTransform';
import { distanceToLine, pathwayLine } from '../shared/pathway';
import { alongFlight, inShownFlight, stairwayLine, STEP_EDGE_GAP, STEP_WIDTH_MAX, STEP_WIDTH_MIN, treadShown, type Flight } from '../shared/flights';
import { isLayerShown } from '../store/selectors';
import { stairwayFlightOn } from './stairs/resolvedFlight';
import { drawCutTick, drawInsertPuck, drawNodeHandle, strokeRopeDash } from './overlayDraw';

const PICK_PX = 10;

interface EditedPath {
  layerId: string;
  path: PathwayChild | StairwayChild;
}

/** The path in node mode: the one picked, with node mode on for it, editable. */
export function editedPath(): EditedPath | null {
  const s = useStore.getState();
  const id = s.tools.pathNodeEditId;
  if (!id || s.tools.activeTool !== 'select' || s.selection.selectedIds.length !== 1 || s.selection.selectedIds[0] !== id) return null;
  for (const l of s.layers) {
    if (l.type !== 'dungeon') continue;
    const c = (l as DungeonLayer).children.find((x) => x.id === id);
    if (!c) continue;
    if ((c.childType !== 'pathway' && c.childType !== 'stairway') || !c.visible || c.locked || l.locked || !l.visible) return null;
    return { layerId: l.id, path: c };
  }
  return null;
}

/** The path's nodes in world space, its transform folded in. */
export function pathNodes(p: Pick<PathwayChild, 'contours' | 'transform'>): [number, number][] {
  return (effectiveContours(p)[0] ?? []).map(([x, y]): [number, number] => [x, y]);
}

/** Where node `i`'s midpoint handle sits: halfway along the edge to the next node. */
const midpointOf = (nodes: readonly [number, number][], i: number): [number, number] => [
  (nodes[i][0] + nodes[i + 1][0]) / 2,
  (nodes[i][1] + nodes[i + 1][1]) / 2,
];

export type PathHit = { kind: 'node'; index: number } | { kind: 'mid'; index: number };

/** A node within `r` of `world`, else a midpoint; nodes win. */
export function pathHitAt(nodes: readonly [number, number][], world: Point, r: number): PathHit | null {
  const near = ([x, y]: [number, number]) => Math.hypot(world.x - x, world.y - y) <= r;
  for (let i = 0; i < nodes.length; i++) if (near(nodes[i])) return { kind: 'node', index: i };
  for (let i = 0; i < nodes.length - 1; i++) if (near(midpointOf(nodes, i))) return { kind: 'mid', index: i };
  return null;
}

/** The nodes with a midpoint's drag applied: a new node after `index`, at `at`. */
export function insertNode(nodes: readonly [number, number][], index: number, at: [number, number]): [number, number][] {
  const next = nodes.map((n): [number, number] => [n[0], n[1]]);
  next.splice(index + 1, 0, at);
  return next;
}

interface PathDrag {
  layerId: string;
  id: string;
  /** The node being dragged, in `nodes`. */
  index: number;
  nodes: [number, number][];
  before: Pick<PathwayChild, 'contours' | 'transform'>;
  label: string;
}

let drag: PathDrag | null = null;

export function isDraggingPath(): boolean {
  return drag !== null || stepDrag !== null;
}

function snapToGrid(point: Point): Point {
  const { snapEnabled, snapDivision } = useStore.getState().grid;
  if (!snapEnabled) return point;
  const interval = 1 / snapDivision;
  return { x: Math.round(point.x / interval) * interval, y: Math.round(point.y / interval) * interval };
}

const fields = (nodes: [number, number][]): Pick<PathwayChild, 'contours' | 'transform'> => ({ contours: [nodes], transform: undefined });

function livePath(layerId: string, id: string): PathwayChild | StairwayChild | undefined {
  const l = useStore.getState().layers.find((x) => x.id === layerId) as DungeonLayer | undefined;
  return l?.children.find((c): c is PathwayChild | StairwayChild => c.id === id && (c.childType === 'pathway' || c.childType === 'stairway'));
}

// ─── Single steps ───────────────────────────────────────────

/** A step's handles on the edited stairs: one on each inner front edge, one on each step's side. */
interface StepHandles {
  flight: Flight;
  /** `index` among the flight's inner step boundaries; at the middle of the edge, the edge running at `angle`. */
  edges: { index: number; at: Vec; angle: number }[];
  /** `index` of the step; at the middle of its left side. */
  sides: { index: number; at: Vec }[];
  /** The inner boundaries as fractions along the flight, high end first. */
  fractions: number[];
}

type Vec = [number, number];

/** The edited stairs' step handles, read off the flight as it is drawn: on the steps its level shows, numbered along the whole flight. */
function stepHandles(layerId: string, c: StairwayChild): StepHandles | null {
  const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.id === layerId && l.type === 'dungeon');
  const flight = layer ? stairwayFlightOn(layer, c) : null;
  if (!flight) return null;
  const mid = (a: Vec, b: Vec): Vec => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const edges: StepHandles['edges'] = [];
  const fractions: number[] = [];
  flight.treads.forEach((t, i) => {
    const next = flight.treads[i + 1];
    // An inner boundary: the next step starts where this one ends (no landing between).
    if (!next || Math.abs(next.from - t.to) > 1e-6) return;
    const [, , lr, ll] = t.corners;
    // A handle only between two shown steps: the cut's own edge moves no step that shows.
    if (treadShown(flight, t) && treadShown(flight, next)) edges.push({ index: fractions.length, at: mid(lr, ll), angle: Math.atan2(ll[1] - lr[1], ll[0] - lr[0]) });
    fractions.push(t.to / flight.length);
  });
  // On its left side; a spiral's on its outer rim whichever way it turns, where there is room to pull it.
  const from = (p: Vec): number => (c.spiral ? Math.hypot(p[0] - c.spiral.cx, p[1] - c.spiral.cy) : 0);
  const sides = flight.treads.flatMap((t, index) => {
    if (!treadShown(flight, t)) return [];
    const [l, r] = [mid(t.corners[0], t.corners[3]), mid(t.corners[1], t.corners[2])];
    return [{ index, at: from(r) > from(l) ? r : l }];
  });
  return { flight, edges, sides, fractions };
}

interface StepDrag {
  layerId: string;
  id: string;
  kind: 'edge' | 'side';
  index: number;
  fractions: number[];
  widths: number[];
  before: Pick<StairwayChild, 'stepEdges' | 'stepWidths'>;
}

let stepDrag: StepDrag | null = null;

/** A press on one of the edited stairs' step handles: its front edge, or its side. False on a miss. */
function pressStep(e: EditedPath, world: Point, r: number): boolean {
  if (e.path.childType !== 'stairway') return false;
  const handles = stepHandles(e.layerId, e.path);
  if (!handles) return false;
  const near = ([x, y]: Vec) => Math.hypot(world.x - x, world.y - y) <= r;
  const edge = handles.edges.find((h) => near(h.at));
  const side = edge ? undefined : handles.sides.find((h) => near(h.at));
  if (!edge && !side) return false;
  const c = e.path;
  const widths = handles.flight.treads.map((_, i) => c.stepWidths?.[i] ?? 0);
  stepDrag = {
    layerId: e.layerId,
    id: c.id,
    kind: edge ? 'edge' : 'side',
    index: (edge ?? side)!.index,
    fractions: handles.fractions,
    widths,
    before: structuredClone({ stepEdges: c.stepEdges, stepWidths: c.stepWidths }),
  };
  return true;
}

/** The held step handle at `world`: the edge slid along the flight, or the step widened about its line. */
function moveStepDrag(world: Point): void {
  const d = stepDrag!;
  const c = livePath(d.layerId, d.id);
  if (!c || c.childType !== 'stairway') return;
  const handles = stepHandles(d.layerId, c);
  if (!handles) return;
  if (d.kind === 'edge') {
    const fractions = [...d.fractions];
    // Held between its neighbours: an edge never passes the one before or after it.
    const gap = STEP_EDGE_GAP / handles.flight.length;
    const lo = (fractions[d.index - 1] ?? 0) + gap;
    const hi = (fractions[d.index + 1] ?? 1) - gap;
    fractions[d.index] = Math.max(lo, Math.min(hi, alongFlight(handles.flight, world.x, world.y) / handles.flight.length));
    useStore.getState().updateChild(d.layerId, d.id, { stepEdges: fractions });
    return;
  }
  const t = handles.flight.treads[d.index];
  if (!t) return;
  // Half the width is the pointer's distance from the step's own line, between its two edges' middles.
  const [hl, hr, lr, ll] = t.corners;
  const a: Vec = [(hl[0] + hr[0]) / 2, (hl[1] + hr[1]) / 2];
  const b: Vec = [(ll[0] + lr[0]) / 2, (ll[1] + lr[1]) / 2];
  const w = Math.min(STEP_WIDTH_MAX, Math.max(STEP_WIDTH_MIN, 2 * distanceToLine([a, b], world)));
  const widths = [...d.widths];
  widths[d.index] = Math.round(w * 20) / 20;
  useStore.getState().updateChild(d.layerId, d.id, { stepWidths: widths });
}

/** The step drag lands as one undo step; none when nothing changed. */
function endStepDrag(): void {
  const d = stepDrag!;
  stepDrag = null;
  const now = livePath(d.layerId, d.id);
  if (!now || now.childType !== 'stairway') return;
  const after = structuredClone({ stepEdges: now.stepEdges, stepWidths: now.stepWidths });
  useStore.getState().updateChild(d.layerId, d.id, d.before);
  if (JSON.stringify(after) === JSON.stringify(d.before)) return;
  undoManager.execute(new UpdateChildCommand(d.kind === 'edge' ? 'Move step edge' : 'Step width', d.layerId, d.id, d.before, after));
}

/**
 * A double-click on stairs drawn as a line, under the Select tool: that flight is picked and put
 * in node mode, whatever floor or wall lies under it. False where there is none.
 */
export function enterStairsNodeModeAt(world: Point): boolean {
  const s = useStore.getState();
  const layers = s.layers.filter((l): l is DungeonLayer => l.type === 'dungeon' && isLayerShown(s, l) && !l.locked).reverse();
  for (const layer of layers) {
    const ways = layer.children.filter((c): c is StairwayChild => c.childType === 'stairway' && c.visible !== false && !c.locked).reverse();
    const hit = ways.find((c) => {
      const f = stairwayFlightOn(layer, c);
      return f !== null && inShownFlight(f, world.x, world.y);
    });
    if (!hit) continue;
    s.setSelectedIds([hit.id]);
    useStore.setState((d) => {
      d.tools.pathNodeEditId = hit.id;
    });
    return true;
  }
  return false;
}

/** A press on the edited path: a node starts its drag, a midpoint inserts a node and drags it, a step handle moves that step. False on a miss. */
export function pressPath(world: Point, zoom: number): boolean {
  const e = editedPath();
  if (!e) return false;
  const r = PICK_PX / (zoom > 0 ? zoom : 1);
  // A spiral's nodes are made from its settings: only its steps' handles answer.
  const nodes = e.path.childType === 'stairway' && e.path.spiral ? [] : pathNodes(e.path);
  const hit = pathHitAt(nodes, world, r);
  if (!hit) return pressStep(e, world, r);
  const before = structuredClone({ contours: e.path.contours, transform: e.path.transform });
  const stairs = e.path.childType === 'stairway';
  if (hit.kind === 'mid') {
    drag = { layerId: e.layerId, id: e.path.id, index: hit.index + 1, nodes: insertNode(nodes, hit.index, midpointOf(nodes, hit.index)), before, label: stairs ? 'Add stairs node' : 'Add path node' };
  } else {
    drag = { layerId: e.layerId, id: e.path.id, index: hit.index, nodes, before, label: stairs ? 'Move stairs node' : 'Move path node' };
  }
  useStore.getState().updateChild(e.layerId, e.path.id, fields(drag.nodes));
  return true;
}

export function movePathDrag(world: Point): void {
  if (stepDrag) {
    moveStepDrag(world);
    return;
  }
  if (!drag || !livePath(drag.layerId, drag.id)) return;
  const at = snapToGrid(world);
  const nodes = drag.nodes.map((n): [number, number] => [n[0], n[1]]);
  nodes[drag.index] = [at.x, at.y];
  useStore.getState().updateChild(drag.layerId, drag.id, fields(nodes));
}

/** The drag lands as one undo step; none when nothing moved. */
export function endPathDrag(): void {
  if (stepDrag) {
    endStepDrag();
    return;
  }
  const d = drag;
  drag = null;
  const now = d && livePath(d.layerId, d.id);
  if (!d || !now) return;
  const after = structuredClone({ contours: now.contours, transform: now.transform });
  // The live preview is put back first, so the command's own execute is the one write.
  useStore.getState().updateChild(d.layerId, d.id, d.before);
  if (JSON.stringify(after) === JSON.stringify(d.before)) return;
  undoManager.execute(new UpdateChildCommand(d.label, d.layerId, d.id, d.before, after));
}

/** The node of the edited stairs under the pointer, for Delete. */
let hoveredNode: number | null = null;

/** Tracks the node of the edited stairs under the pointer. */
export function hoverPath(world: Point, zoom: number): void {
  const e = editedPath();
  const hit = e?.path.childType === 'stairway' ? pathHitAt(pathNodes(e.path), world, PICK_PX / (zoom > 0 ? zoom : 1)) : null;
  hoveredNode = hit?.kind === 'node' ? hit.index : null;
}

/** Delete with the pointer on a node of the edited stairs removes the node (a flight keeps two). True when taken. */
export function removeHoveredStairsNode(): boolean {
  const e = editedPath();
  if (!e || e.path.childType !== 'stairway' || hoveredNode === null) return false;
  const nodes = pathNodes(e.path);
  const index = hoveredNode;
  hoveredNode = null;
  if (index >= nodes.length) return false;
  if (nodes.length <= 2) return true;
  nodes.splice(index, 1);
  const before = structuredClone({ contours: e.path.contours, transform: e.path.transform });
  undoManager.execute(new UpdateChildCommand('Remove stairs node', e.layerId, e.path.id, before, fields(nodes)));
  return true;
}

export function cancelPathDrag(): void {
  const sd = stepDrag;
  stepDrag = null;
  if (sd && livePath(sd.layerId, sd.id)) useStore.getState().updateChild(sd.layerId, sd.id, sd.before);
  const d = drag;
  drag = null;
  if (d && livePath(d.layerId, d.id)) useStore.getState().updateChild(d.layerId, d.id, d.before);
}

// ─── Overlay ────────────────────────────────────────────────

let overlay: Graphics | null = null;
let lastSignature = '';

export function initPathNodeOverlay(graphics: Graphics): void {
  overlay = graphics;
  overlay.label = 'pathNodeOverlay';
  lastSignature = '';
}

/** The edited path's line, a midpoint handle on every edge and a handle on every node. */
export function renderPathNodeHandles(zoom: number): void {
  if (!overlay) return;
  const e = editedPath();
  const p = e?.path;
  const signature = p
    ? `${p.id}|${zoom.toFixed(3)}|${JSON.stringify([p.contours, p.transform, p.curve, p.childType === 'pathway' ? p.smoothness : [p.width, p.step, p.kit, p.spiral, p.stepEdges, p.stepWidths]])}`
    : '';
  if (signature === lastSignature) return;
  lastSignature = signature;
  overlay.clear();
  if (!e) return;
  const line = e.path.childType === 'pathway' ? pathwayLine(e.path) : stairwayLine(e.path);
  if (line.length >= 2) strokeRopeDash(overlay, line, false, zoom);
  // A spiral's nodes come from its settings: it shows its steps' handles alone.
  const spiral = e.path.childType === 'stairway' && !!e.path.spiral;
  const nodes = spiral ? [] : pathNodes(e.path);
  for (let i = 0; i < nodes.length - 1; i++) {
    const [mx, my] = midpointOf(nodes, i);
    drawInsertPuck(overlay, mx, my, zoom);
  }
  for (const [x, y] of nodes) drawNodeHandle(overlay, x, y, zoom, {});
  // Each step: a tick on its front edge, a round handle on its side.
  const steps = e.path.childType === 'stairway' ? stepHandles(e.layerId, e.path) : null;
  for (const h of steps?.edges ?? []) drawCutTick(overlay, h.at[0], h.at[1], h.angle, zoom);
  for (const h of steps?.sides ?? []) drawNodeHandle(overlay, h.at[0], h.at[1], zoom, { circle: true, hollow: true });
}
