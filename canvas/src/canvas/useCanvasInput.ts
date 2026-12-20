import { useEffect, type RefObject } from 'react';
import type { RenderEngine } from '../engine/RenderEngine';
import type { ToolManager } from '../engine/tools/ToolManager';
import type { SnapIndicator } from './snapIndicator';
import type { DimensionHud } from './dimensionHud';
import type { Point } from '../types/geometry';
import { handleImageImport } from './importImage';
import { activeToolKeyRef, comboOf, handleShortcut } from '@/shortcuts/defaultShortcuts';
import { cursorWorldPosition } from './cursorPosition';
import { useStore } from '../store/store';
import { cancelZoomAnimationRef } from '@/editor/zoomToFitRef';
import { MIN_ZOOM, MAX_ZOOM } from '@/editor/zoomControl';
import { wallNodeAt } from '@/engine/wallNodeOverlay';
import { openCanvasMenuRef } from '@/editor/canvasMenuRef';
import { useShell } from '@/editor/shell/shellStore';
import { pickAt, pickInLayer, roomPickingEnabled, type PickHit } from '@dnd/core/src/engine/hitTest';
import { onMap } from '@dnd/core/src/engine/mapFrame';
import { notify } from '@dnd/ui/toast';
import { isLayerEffectivelyVisible } from '@dnd/core/src/store/selectors';
import type { DungeonLayer } from '@/store/types';
import {
  beginNodeDrag,
  nudgeWallNode,
  endNodeDrag,
  cancelNodeDrag,
  cutWallAt,
  isDraggingNode,
  toggleNodeEditAt,
  updateWallCutTick,
} from './wallNodeEdit';
import { canvasKeysAllowed } from '@/shortcuts/keyGuard';
import { outlineHitAt } from '@/engine/shapeNodeOverlay';
import { toggleFixtureAt } from './doubleClickToggle';
import {
  applyOutlineEdit,
  beginOutlineDrag,
  beginInsertDrag,
  updateOutlineDrag,
  endOutlineDrag,
  cancelOutlineDrag,
  isDraggingOutline,
  resolveOutline,
  toggleShapeNodeEditAt,
} from '@/engine/shapeNodeEdit';
import {
  cancelPlateauDrag,
  endPlateauDrag,
  hoverPlateau,
  isDraggingPlateau,
  movePlateauDrag,
  pressPlateau,
  togglePlateauPointAt,
} from '@dnd/core/src/engine/ringNodeEdit';
import { cancelPathDrag, endPathDrag, enterStairsNodeModeAt, hoverPath, isDraggingPath, movePathDrag, pressPath } from '@dnd/core/src/engine/pathNodeEdit';

type InputMiddleware = (point: Point) => Point;

const middlewareStack: InputMiddleware[] = [];
let _toolManager: ToolManager | null = null;
let _snapIndicator: SnapIndicator | null = null;

export function registerInputMiddleware(fn: InputMiddleware): () => void {
  middlewareStack.push(fn);
  return () => {
    const idx = middlewareStack.indexOf(fn);
    if (idx >= 0) middlewareStack.splice(idx, 1);
  };
}

/**
 * A canvas press offered to an overlay before any tool sees it, in canvas px. True
 * takes the press (the tools never hear of it): the room overlay's suggestion ✓ / ✕.
 */
type PressHandler = (sx: number, sy: number) => boolean;
const pressHandlers: PressHandler[] = [];

export function registerCanvasPressHandler(fn: PressHandler): () => void {
  pressHandlers.push(fn);
  return () => {
    const idx = pressHandlers.indexOf(fn);
    if (idx >= 0) pressHandlers.splice(idx, 1);
  };
}

export function setToolManager(manager: ToolManager | null): void {
  _toolManager = manager;
}

export function setSnapIndicator(indicator: SnapIndicator | null): void {
  _snapIndicator = indicator;
}

let _dimensionHud: DimensionHud | null = null;

export function setDimensionHud(hud: DimensionHud | null): void {
  _dimensionHud = hud;
}

function applyMiddleware(point: Point): Point {
  let p = point;
  for (const fn of middlewareStack) {
    p = fn(p);
  }
  return p;
}

/**
 * The point a tool is handed. The Props tool snaps by the footprint it is placing
 * (and reads Ctrl to invert that snap), so it takes the raw cursor: a cursor
 * already rounded to the grid would put a 1×1 on a cell corner.
 */
function toolPoint(world: Point): Point {
  return RAW_POINT_TOOLS.has(useStore.getState().tools.activeTool) ? world : applyMiddleware(world);
}

/**
 * Tools handed the raw cursor: the Props tool (above), and the Plateau tool, which snaps a
 * clicked point itself but must sample a freehand stroke unsnapped, or it would come out as
 * a staircase.
 */
const RAW_POINT_TOOLS = new Set(['scatterBrush', 'plateau']);

/**
 * The room a double-click lands on, where rooms pick: the topmost visible, unlocked
 * layer's pick, when that pick is a room (a prop or a wall standing in it wins).
 */
export function roomUnder(world: Point, zoom: number): { layerId: string; id: string; anchor: [number, number]; outlined: boolean } | null {
  if (!roomPickingEnabled()) return null;
  if (!onMap(world.x, world.y)) return null;
  const state = useStore.getState();
  for (let i = state.layers.length - 1; i >= 0; i--) {
    const l = state.layers[i];
    if (l.type !== 'dungeon' || l.locked || !isLayerEffectivelyVisible(state, l)) continue;
    const hit = pickInLayer(l as DungeonLayer, [world.x, world.y], { zoom });
    if (!hit) continue;
    return hit.kind === 'room' ? { layerId: l.id, id: hit.room.id, anchor: hit.room.anchor, outlined: (hit.room.boundary?.length ?? 0) >= 3 } : null;
  }
  return null;
}

/** Tools that place nothing on the grid: no snap cross-hair under the pointer. */
const NO_SNAP_CROSSHAIR = new Set(['select', 'pan', 'ruler']);

/** A selected object as a pick, for a right-click on the selection's gizmo or room badge. */
function selectionPick(id: string): PickHit | null {
  for (const l of useStore.getState().layers) {
    if (l.type !== 'dungeon') continue;
    const room = (l.rooms ?? []).find((r) => r.id === id);
    if (room) return { kind: 'room', id, layerId: l.id, room };
    const wall = (l.standaloneWalls ?? []).find((w) => w.id === id);
    if (wall) return { kind: 'wall', id, layerId: l.id, wall };
    const child = l.children.find((c) => c.id === id);
    if (child) return { kind: 'child', id, layerId: l.id, child };
  }
  return null;
}

function isTextInput(el: Element | null): boolean {
  if (!el) return false;
  // A synthetic event can target `document`, which has no tagName.
  const tag = el.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || (el as HTMLElement).isContentEditable;
}

export function useCanvasInput(
  containerRef: RefObject<HTMLDivElement | null>,
  engine: RenderEngine | null,
): void {
  useEffect(() => {
    const canvasEl = containerRef.current?.querySelector('canvas') as HTMLCanvasElement | null;
    if (!canvasEl || !engine) return;

    // ─── Pointer events ───────────────────────────────────────
    let isPanToolDragging = false;
    let panToolLastX = 0;
    let panToolLastY = 0;

    // Wall node handle drag — intercepted ahead of the tool manager, the same
    // way pan-tool dragging is below. Node editing is a mode on a selected wall
    // rather than its own tool, so there is no DrawingTool to route it through.
    /**
     * The nodes this gesture is moving — the whole selection when the stone
     * grabbed was part of one, otherwise just that stone. Captured on press so
     * the set cannot change under a drag in flight.
     */
    let draggingNodeTs: number[] = [];
    let nodeDragLast: Point | null = null;
    /** Where an outline vertex/edge drag began, for the edge-drag offset. */
    let outlineDragStart: Point | null = null;
    /** The pointer in wall node mode, for the cut tick when Alt goes down or up without a move. */
    let cutTickWorld: Point | null = null;

    /**
     * Push the dimension readout at the last known cursor. Called after every
     * input the tools see, not just moves: a chain commits on Enter or a
     * double-click and cancels on Escape, none of which move the pointer, and
     * the readout has to go away with the preview it was measuring.
     */
    const syncHud = (): void => {
      const active = _toolManager?.getActivePreview() ?? null;
      const world = cursorWorldPosition.current;
      if (!active || !world) {
        _dimensionHud?.hide();
        return;
      }
      // The canvas runs the full window width and the side panels float on
      // top of it, so the usable right edge is the panel's, not the canvas's.
      const panel = document.querySelector('[data-chrome="right"]');
      _dimensionHud?.update(
        active.toolType,
        active.preview,
        engine.worldToScreen(world.x, world.y),
        panel?.getBoundingClientRect().left ?? canvasEl.clientWidth,
      );
    };

    const onPointerDown = (e: PointerEvent) => {
      canvasEl.setPointerCapture(e.pointerId);

      // Tools see the left button only. The middle one pans (onMiddleDown below), and
      // button 2 is the contextmenu handler's. That fires after this click's pointerdown
      // AND mousedown, which matters: a menu opened here would be closed again by the
      // same click's trailing mousedown once the menu's own click-outside listener attaches.
      if (e.button !== 0) return;

      // Pan tool: left-click starts panning
      if (e.button === 0 && useStore.getState().tools.activeTool === 'pan') {
        isPanToolDragging = true;
        panToolLastX = e.clientX;
        panToolLastY = e.clientY;
        canvasEl.style.cursor = 'grabbing';
        return;
      }
      const rect0 = canvasEl.getBoundingClientRect();
      if (e.button === 0 && pressHandlers.some((h) => h(e.clientX - rect0.left, e.clientY - rect0.top))) return;
      const rawWorld = engine.screenToWorld(e.clientX - rect0.left, e.clientY - rect0.top);

      if (e.button === 0 && useStore.getState().tools.nodeEditWallId) {
        // Hit test the unsnapped point: handles are where they are, and the
        // grid snap would drag the pick off a node sitting between divisions.
        const hit = wallNodeAt(rawWorld, engine.stage().scale.x);
        if (hit) {
          // Shift picks stones for a group move; it never starts one, so the
          // selection can be built up without nudging anything.
          if (e.shiftKey) {
            useStore.getState().toggleNodeSelection(hit.t);
            return;
          }
          const picked = useStore.getState().tools.selectedNodeTs;
          const inGroup = picked.some((t) => Math.abs(t - hit.t) < 1e-9);
          // Grabbing a stone outside the selection replaces it, which is what
          // keeps single-stone editing exactly as it was.
          if (!inGroup) useStore.getState().selectNode(hit.t);
          draggingNodeTs = inGroup ? [...picked] : [hit.t];
          nodeDragLast = rawWorld;
          beginNodeDrag(draggingNodeTs);
          return;
        }
        // Alt+click on the wall's line, off every handle, cuts the wall there.
        if (e.altKey && cutWallAt(rawWorld, applyMiddleware(rawWorld), engine.stage().scale.x)) return;
        // Clicking away from any handle clears the selection but stays in mode.
        // Consume the click: falling through to the tools would object-select
        // the stone under the cursor, and the drag that follows a missed joint
        // grab would move or rotate it. Escape or double-click leaves the mode.
        useStore.getState().selectNode(null);
        return;
      }

      if (e.button === 0 && useStore.getState().tools.shapeNodeEditId) {
        // Unsnapped, same as wall nodes: handles sit where they sit, and the
        // grid would drag the pick off one that lies between divisions.
        const hit = outlineHitAt(rawWorld, engine.stage().scale.x);
        // A midpoint becomes a node and is dragged from there, one undo step.
        if (hit?.kind === 'insert') {
          if (beginInsertDrag(hit.index, hit.x, hit.y)) outlineDragStart = rawWorld;
          return;
        }
        if (hit?.kind === 'tangent') {
          useStore.getState().selectVertex(hit.index);
          if (beginOutlineDrag('tangents', hit.index, { which: hit.which })) {
            outlineDragStart = rawWorld;
            return;
          }
        }
        if (hit?.kind === 'vertex' || hit?.kind === 'edge') {
          useStore.getState().selectVertex(hit.kind === 'vertex' ? hit.index : null);
          // Alt is the curve modifier: on a vertex it drags out a symmetric
          // tangent pair, on an edge it bows the run toward the cursor. With the
          // Edit column's Curve on, an edge drag bows too, as on walls. Plain
          // drags keep meaning move.
          const bend = e.altKey || useStore.getState().tools.curveMode;
          const kind =
            hit.kind === 'vertex' ? (e.altKey ? 'tangents' : 'vertex') : bend ? 'bow' : 'edge';
          const opts =
            kind === 'tangents' ? { which: 'out' as const, forceMirror: true } : undefined;
          if (beginOutlineDrag(kind, hit.index, opts)) {
            outlineDragStart = rawWorld;
            return;
          }
        }
        // Same guard as wall-node mode above: a miss must not fall through to
        // the tools and turn into an object move on whatever sits underneath.
        useStore.getState().selectVertex(null);
        return;
      }

      // A selected plateau's ring handles (points, curve handles, insert), unsnapped like the
      // outline handles above. A miss falls through to the Select tool.
      if (e.button === 0 && pressPlateau(rawWorld, engine.stage().scale.x, { alt: e.altKey })) {
        return;
      }
      // A path in node mode: its node and midpoint handles. A miss falls through to Select.
      if (e.button === 0 && pressPath(rawWorld, engine.stage().scale.x)) {
        return;
      }

      const snapped = toolPoint(rawWorld);
      cursorWorldPosition.current = snapped;
      _toolManager?.onPointerDown(snapped, e, rawWorld);
      syncHud();
    };

    const onPointerMove = (e: PointerEvent) => {
      // Pan tool drag
      if (isPanToolDragging) {
        cancelZoomAnimationRef.current?.();
        const dx = e.clientX - panToolLastX;
        const dy = e.clientY - panToolLastY;
        panToolLastX = e.clientX;
        panToolLastY = e.clientY;
        const stage = engine.stage();
        stage.position.x += dx;
        stage.position.y += dy;
        _snapIndicator?.hide();
        return;
      }
      // A middle-button pan, or a right press, is not the tool's: no hover, no drag.
      if (e.buttons !== 0 && (e.buttons & 1) === 0) {
        _snapIndicator?.hide();
        return;
      }
      const rect = canvasEl.getBoundingClientRect();

      // Node handle drag — accumulate the delta as a nudge on that node.
      if (draggingNodeTs.length > 0 && nodeDragLast) {
        const w = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        // One delta for every picked stone, so a group keeps its shape.
        nudgeWallNode(draggingNodeTs, w.x - nodeDragLast.x, w.y - nodeDragLast.y, engine.stage().scale.x);
        nodeDragLast = w;
        return;
      }

      // In wall node mode, with Alt held, the tick where a click would cut the wall.
      cutTickWorld = useStore.getState().tools.nodeEditWallId ? engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top) : null;
      updateWallCutTick(cutTickWorld, cutTickWorld && applyMiddleware(cutTickWorld), engine.stage().scale.x, e.altKey);

      // Outline vertex/edge/tangent drag — the floor and its walls follow live.
      if (isDraggingOutline() && outlineDragStart) {
        const w = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
        updateOutlineDrag(
          w,
          { x: w.x - outlineDragStart.x, y: w.y - outlineDragStart.y },
          { alt: e.altKey, shift: e.shiftKey },
        );
        return;
      }

      if (isDraggingPlateau()) {
        movePlateauDrag(engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top));
        return;
      }
      if (isDraggingPath()) {
        movePathDrag(engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top));
        return;
      }
      if (useStore.getState().tools.activeTool === 'select') {
        hoverPlateau(engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top), engine.stage().scale.x);
        hoverPath(engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top), engine.stage().scale.x);
      }

      // Process coalesced events for smooth high-DPI/stylus input.
      // An empty list has to mean "just this move", same as the method being
      // missing: a pointer event that did not come from the real input stack
      // reports no coalesced history, and dropping it lost the move entirely —
      // tools that build their state on move (the scatter brush) then saw a
      // click with nothing behind it.
      const coalesced = e.getCoalescedEvents?.();
      const coalescedEvents = coalesced?.length ? coalesced : [e];
      for (const ce of coalescedEvents) {
        const world = engine.screenToWorld(ce.clientX - rect.left, ce.clientY - rect.top);
        const snapped = toolPoint(world);
        _toolManager?.onPointerMove(snapped, ce, world);
      }
      // Snap indicator + cursor use the final event only
      const world = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const snapped = toolPoint(world);
      cursorWorldPosition.current = snapped;
      // Select, Pan and Measure place nothing on the grid, so they show no snap cross-hair.
      if (NO_SNAP_CROSSHAIR.has(useStore.getState().tools.activeTool)) _snapIndicator?.hide();
      else _snapIndicator?.show(engine.worldToScreen(snapped.x, snapped.y));

      // Dimension readout while a drawing tool has a live preview.
      syncHud();

      // Update cursor for gizmo handle hover (non-pan tools only)
      if (useStore.getState().tools.activeTool !== 'pan') {
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const gizmoCursor = _toolManager?.getHoverCursor(sx, sy) ?? null;
        canvasEl.style.cursor = gizmoCursor ?? _toolManager?.getCursor() ?? 'default';
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      // The middle and right buttons' releases are not the tool's either.
      if (e.button !== 0) return;
      if (isPanToolDragging) {
        isPanToolDragging = false;
        canvasEl.style.cursor = 'grab';
        return;
      }
      if (draggingNodeTs.length > 0) {
        draggingNodeTs = [];
        nodeDragLast = null;
        endNodeDrag();
        return;
      }
      if (isDraggingOutline()) {
        outlineDragStart = null;
        endOutlineDrag();
        return;
      }
      if (isDraggingPlateau()) {
        endPlateauDrag();
        return;
      }
      if (isDraggingPath()) {
        endPathDrag();
        return;
      }
      const rect = canvasEl.getBoundingClientRect();
      const world = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      const snapped = toolPoint(world);
      cursorWorldPosition.current = snapped;
      _toolManager?.onPointerUp(snapped, e);
      syncHud();
    };

    // A touch or stylus gesture can be taken away mid-drag. Both node drags
    // write straight to the store, and the outline one also collapses its
    // contributing shapes for the preview — without this the layer is left in
    // that half-finished state with no undo entry that reaches it.
    const onPointerCancel = () => {
      if (draggingNodeTs.length > 0) {
        draggingNodeTs = [];
        nodeDragLast = null;
        cancelNodeDrag();
      }
      if (isDraggingOutline()) {
        outlineDragStart = null;
        cancelOutlineDrag();
      }
      if (isDraggingPlateau()) cancelPlateauDrag();
      if (isDraggingPath()) cancelPathDrag();
      // The tool manager never heard about this gesture ending — without this
      // an active drawing tool (chain, drag, freehand stroke) is left mid-flight,
      // and an unguarded onPointerUp downstream could commit it.
      _toolManager?.cancelActive();
      syncHud();
    };

    // Double-click with the select tool to expose nodes: a wall's sprite nodes
    // if the click landed on one, otherwise the floor outline's vertices.
    const onDoubleClick = (e: MouseEvent) => {
      if (useStore.getState().tools.activeTool !== 'select') return;
      const rect = canvasEl.getBoundingClientRect();
      const world = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      // On a selected plateau's point: sharp corner, or back to a smooth curve.
      if (togglePlateauPointAt(world, engine.stage().scale.x)) {
        e.preventDefault();
        return;
      }
      // In outline edit mode, double-click on an anchor toggles it between
      // corner and smooth; only a double-click elsewhere exits the mode.
      if (useStore.getState().tools.shapeNodeEditId) {
        const hit = outlineHitAt(world, engine.stage().scale.x);
        // A room's outline keeps straight sides: a double-click on its point does nothing.
        if (hit?.kind === 'vertex' && resolveOutline(useStore.getState().tools.shapeNodeEditId ?? '')?.roomId) {
          e.preventDefault();
          return;
        }
        if (hit?.kind === 'vertex') {
          useStore.getState().selectVertex(hit.index);
          applyOutlineEdit({ kind: 'toggleSmooth', index: hit.index }, 'Toggle smooth corner');
          e.preventDefault();
          return;
        }
      }
      // Lights and doors first: both are things you flip, not things you edit the nodes of,
      // and the fallthrough below would otherwise put a double-clicked light into outline edit.
      if (toggleFixtureAt(world, engine.stage().scale.x)) {
        e.preventDefault();
        return;
      }
      // Stairs drawn as a line open their own node mode, over any floor or wall under them.
      if (!isDraggingPath() && enterStairsNodeModeAt(world)) {
        e.preventDefault();
        return;
      }
      if (toggleNodeEditAt(world)) {
        e.preventDefault();
        return;
      }
      // A room is a place on a floor: double-clicking it edits the floor under its
      // anchor (the first edit merges touching floors; the room survives, being an anchor).
      if (!useStore.getState().tools.shapeNodeEditId) {
        const room = roomUnder(world, engine.stage().scale.x);
        if (room) {
          if (useStore.getState().ui.activeLayerId !== room.layerId) useStore.getState().setActiveLayerId(room.layerId);
          // A room drawn by its outline: its own points open, with the floor's handles.
          if (room.outlined) {
            useStore.getState().setShapeNodeEdit(room.id);
            e.preventDefault();
            return;
          }
          if (toggleShapeNodeEditAt({ x: room.anchor[0], y: room.anchor[1] })) {
            notify.subtle('Editing the floor under this room');
            e.preventDefault();
            return;
          }
        }
      }
      if (toggleShapeNodeEditAt(world)) e.preventDefault();
    };

    // Enter commits a chain, Escape cancels it, and a tool shortcut switches
    // away from it — all of them retire the preview the readout is measuring.
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') updateWallCutTick(cutTickWorld, cutTickWorld && applyMiddleware(cutTickWorld), engine.stage().scale.x, true);
      handleKeyDown(e);
      syncHud();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Alt') updateWallCutTick(null, null, engine.stage().scale.x, false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      // The map answers keys only from the page, the canvas and chrome marked for them,
      // never from a field, a menu, a dialog, a tree, a listbox or a sheet (keyGuard.ts),
      // on v1 and v2 alike. Escape for whatever is open above the map (a menu, a popover, a
      // sheet, a dialog) never gets here: the Escape stack takes it first.
      if (!canvasKeysAllowed(e)) return;

      // Escape mid-drag abandons the gesture and stays in edit mode. Leaving outright would
      // strand the half-dragged stone: the drag writes straight to the store, and
      // endNodeDrag can no longer resolve the run once edit mode is gone. Rolling an
      // outline drag back also undoes the collapse it performed for the preview.
      if (e.key === 'Escape' && isDraggingNode()) {
        draggingNodeTs = [];
        nodeDragLast = null;
        cancelNodeDrag();
        e.preventDefault();
        return;
      }
      if (e.key === 'Escape' && isDraggingOutline()) {
        outlineDragStart = null;
        cancelOutlineDrag();
        e.preventDefault();
        return;
      }

      // Everything else is the shortcut table's (defaultShortcuts.ts): the node-edit keys,
      // the keys the tool in hand owns, the suggestions bar, the dock and the verbs.
      if (handleShortcut(comboOf(e), e)) e.preventDefault();
    };

    // ─── Pan and zoom ─────────────────────────────────────────
    let isPanning = false;
    let lastPanX = 0;
    let lastPanY = 0;

    const onMiddleDown = (e: MouseEvent) => {
      if (e.button === 1) {
        isPanning = true;
        lastPanX = e.clientX;
        lastPanY = e.clientY;
        e.preventDefault();
      }
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!isPanning) return;
      cancelZoomAnimationRef.current?.();
      const dx = e.clientX - lastPanX;
      const dy = e.clientY - lastPanY;
      lastPanX = e.clientX;
      lastPanY = e.clientY;
      const stage = engine.stage();
      stage.position.x += dx;
      stage.position.y += dy;
      _snapIndicator?.hide();
    };

    const onMouseUp = (e: MouseEvent) => {
      if (e.button === 1) isPanning = false;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvasEl.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      // The tool gets the wheel first (the Props tool turns its stamp with it).
      // Ctrl+wheel always zooms, and a trackpad pinch arrives as one.
      if (!e.ctrlKey && _toolManager?.onWheel(e, engine.screenToWorld(mx, my))) return;
      // Shift+wheel arrives as deltaX on Windows.
      const delta = e.deltaY || e.deltaX;
      if (delta === 0) return;
      cancelZoomAnimationRef.current?.();
      const stage = engine.stage();

      const zoomFactor = delta < 0 ? 1.1 : 1 / 1.1;
      const oldZoom = stage.scale.x;
      const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, oldZoom * zoomFactor));

      stage.position.x = mx - (mx - stage.position.x) * (newZoom / oldZoom);
      stage.position.y = my - (my - stage.position.y) * (newZoom / oldZoom);
      stage.scale.set(newZoom);
    };

    // ─── Image drag-and-drop ──────────────────────────────────
    const onDragOver = (e: DragEvent) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      const file = e.dataTransfer?.files[0];
      if (file) await handleImageImport(file, engine);
    };

    // ─── Clipboard paste ──────────────────────────────────────
    const onPaste = async (e: ClipboardEvent) => {
      if (isTextInput(document.activeElement)) return;
      const item = Array.from(e.clipboardData?.items ?? []).find((i) =>
        i.type.startsWith('image/'),
      );
      if (!item) return;
      e.preventDefault();
      const file = item.getAsFile();
      if (file) await handleImageImport(file, engine);
    };

    // ─── Tool switch + base cursor ──────────────────────────
    // Immediately switch tool (and destroy gizmo) when activeTool changes in store,
    // then apply the new tool's base cursor. Gizmo-hover overrides happen in onPointerMove.
    // Without the switch, the SelectTool gizmo persists visually until the next pointer event.
    // The switch cancels the outgoing tool's chain, so the readout measuring it goes too.
    const applyActiveTool = (type: string): void => {
      _toolManager?.switchTool(type);
      syncHud();
      // The next move draws it again for a tool that snaps.
      _snapIndicator?.hide();
      canvasEl.style.cursor = type === 'pan' ? 'grab' : (_toolManager?.getCursor() ?? 'default');
    };
    applyActiveTool(useStore.getState().tools.activeTool);
    const unsubToolSwitch = useStore.subscribe(
      (s) => s.tools.activeTool,
      applyActiveTool,
    );

    const containerEl = containerRef.current;
    const onPointerLeave = () => {
      cutTickWorld = null;
      updateWallCutTick(null, null, engine.stage().scale.x, false);
      cursorWorldPosition.current = null;
      _dimensionHud?.hide();
      _snapIndicator?.hide();
    };

    // Right-click: offered to the active tool, then hit-test → adjust selection
    // → open our menu instead of the browser's. Runs on contextmenu (the last
    // event of the click) so nothing from the same click can close it.
    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      // While the Sky sheet holds the tool, the canvas only pans and zooms: no pick, no menu.
      if (useShell.getState().held !== null) return;
      const rect = canvasEl.getBoundingClientRect();
      const world = engine.screenToWorld(e.clientX - rect.left, e.clientY - rect.top);
      // The tool may take the right-click (the Props tool turns its stamp 90°).
      if (_toolManager?.onContextMenu(world, e)) return;
      const store = useStore.getState();
      // The pre-pick a left press makes first. A node edit takes the press: no menu.
      if (store.tools.nodeEditWallId || store.tools.shapeNodeEditId) return;
      const layers = store.layers.filter((l): l is DungeonLayer => l.type === 'dungeon');
      // A gizmo handle or a selected room's badge is the selection's, not whatever lies
      // under it. Otherwise the one pick a left click, a hover and a double-click make too,
      // at the raw point: the level on show, shown and unlocked layers only. An object
      // locked on its own still answers: its menu is where Unlock lives.
      const onSelection =
        store.selection.selectedIds.length > 0 &&
        _toolManager?.getHoverCursor(e.clientX - rect.left, e.clientY - rect.top) != null;
      const hit: PickHit | null = onSelection
        ? selectionPick(store.selection.selectedIds[0])
        : pickAt([world.x, world.y], { zoom: engine.stage().scale.x });
      if (hit) {
        // Select, then menu — clicking into a multi-selection keeps it, so
        // the menu can act on the group.
        if (!store.selection.selectedIds.includes(hit.id)) {
          store.setSelectedIds([hit.id]);
          store.setActiveLayerId(hit.layerId);
        }
        const selected = useStore.getState().selection.selectedIds;
        // A room keeps its own menu over a selection of rooms: Merge with… is one of
        // its verbs, and needs exactly the two rooms selected.
        const allRooms =
          hit.kind === 'room' &&
          selected.every((id) => layers.some((l) => (l.rooms ?? []).some((r) => r.id === id)));
        openCanvasMenuRef.current?.({
          x: e.clientX,
          y: e.clientY,
          world,
          target:
            hit.kind === 'room' && allRooms
              ? { kind: 'room', roomId: hit.id, layerId: hit.layerId }
              : selected.length > 1
                ? { kind: 'multi', count: selected.length }
                : hit.kind === 'wall'
                  ? { kind: 'wall', wallId: hit.id }
                  : // Stairs and cave mouths have no menu of their own: the map's, with Pick from here.
                    hit.kind === 'stairs' || hit.kind === 'entrance'
                    ? { kind: 'canvas' }
                    : { kind: 'child', childId: hit.id },
        });
      } else {
        openCanvasMenuRef.current?.({ x: e.clientX, y: e.clientY, world, target: { kind: 'canvas' } });
      }
    };

    canvasEl.addEventListener('contextmenu', onContextMenu);
    canvasEl.addEventListener('dblclick', onDoubleClick);
    canvasEl.addEventListener('pointerdown', onPointerDown);
    canvasEl.addEventListener('pointermove', onPointerMove);
    canvasEl.addEventListener('pointerup', onPointerUp);
    canvasEl.addEventListener('pointercancel', onPointerCancel);
    canvasEl.addEventListener('mousedown', onMiddleDown);
    canvasEl.addEventListener('mousemove', onMouseMove);
    canvasEl.addEventListener('mouseup', onMouseUp);
    canvasEl.addEventListener('wheel', onWheel, { passive: false });
    canvasEl.addEventListener('dragover', onDragOver);
    canvasEl.addEventListener('drop', onDrop as unknown as EventListener);
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('keyup', onKeyUp);
    document.addEventListener('paste', onPaste as unknown as EventListener);
    containerEl?.addEventListener('pointerleave', onPointerLeave);
    activeToolKeyRef.current = (e) => _toolManager?.onKeyDown(e) ?? false;

    return () => {
      activeToolKeyRef.current = null;
      unsubToolSwitch();
      canvasEl.style.cursor = '';
      canvasEl.removeEventListener('contextmenu', onContextMenu);
      canvasEl.removeEventListener('dblclick', onDoubleClick);
      canvasEl.removeEventListener('pointerdown', onPointerDown);
      canvasEl.removeEventListener('pointermove', onPointerMove);
      canvasEl.removeEventListener('pointerup', onPointerUp);
      canvasEl.removeEventListener('pointercancel', onPointerCancel);
      canvasEl.removeEventListener('mousedown', onMiddleDown);
      // Unmount mid-drag leaves the same half-finished state a cancel does.
      onPointerCancel();
      canvasEl.removeEventListener('mousemove', onMouseMove);
      canvasEl.removeEventListener('mouseup', onMouseUp);
      canvasEl.removeEventListener('wheel', onWheel);
      canvasEl.removeEventListener('dragover', onDragOver);
      canvasEl.removeEventListener('drop', onDrop as unknown as EventListener);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      document.removeEventListener('paste', onPaste as unknown as EventListener);
      containerEl?.removeEventListener('pointerleave', onPointerLeave);
    };
  }, [containerRef, engine]);
}
