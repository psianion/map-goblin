// The Floor tool: one tool over the rectangle, polygon and regular polygon engine tools.
// The dock's Shape row picks which of the three is in hand; Sides shows for Regular only.
// The panel's Mode draws floors or carves them out; Alt while drawing carves the one shape.
// With Clear water in hand it shows the Water brush's presets and shore settings, the same ones.

import { Hexagon, Pentagon, Square, SquareDashed } from 'lucide-react';
import { z } from 'zod';
import type { ToolType } from '@/store/types';
import { defineSetting, defineTool } from '@/editor/registry/define';
import type { DockColumnDef, EditorState, HintLine } from '@/editor/registry/types';
import { editCurve, editNodeMode, gridSnap, gridSnapStep } from '@/editor/registry/shared';
import { FLOOR_EDGE_OPTIONS, activeDungeonLayer, blendsFloorEdges, setFloorEdges } from './layerStyle';
import { FloorLook, FloorWater } from './LookColumn';
import { EdgeBandField, WallsField } from './FloorFields';
import { layerBandOf } from './floorModel';
import { GROUND_HEIGHT_MAX, GROUND_HEIGHT_MIN, GROUND_HEIGHT_STEP, groundHeightOf } from '@dnd/core/src/shared/plateaus';
import { layerHasCaves } from '@dnd/core/src/engine/tools/eraseShapes';
import { useStore } from '@/store/store';
import type { StepRings } from '@/store/types';
import { STEP_COUNT_MAX, STEP_WIDTH_DEFAULT, STEP_WIDTH_RANGE } from '@dnd/core/src/shared/stepRings';
import { materialShallowLine, materialShore, materialShoreWidth } from '@/editor/families/terrain/material';
import { editChildren } from './cardWrites';

export type FloorShape = 'rect' | 'polygon' | 'regular';

/** The engine tool each shape draws with, in the order the Shape row shows them. */
export const FLOOR_ENGINE: Record<FloorShape, ToolType> = {
  rect: 'rectangle',
  polygon: 'polygon',
  regular: 'regularPolygon',
};

const SHAPE_OF = new Map<ToolType, FloorShape>(
  (Object.entries(FLOOR_ENGINE) as [FloorShape, ToolType][]).map(([shape, tool]) => [tool, shape]),
);

/** The shape in hand: the floor engine tool that is active, else the first. */
export function floorShapeOf(state: Pick<EditorState, 'tools'>): FloorShape {
  return SHAPE_OF.get(state.tools.activeTool) ?? 'rect';
}

/**
 * Shape row. It follows the engine tool in hand rather than keeping a copy, so the R, P
 * and H keys and the row can never disagree.
 */
export const floorShape = defineSetting<FloorShape>({
  id: 'floor.shape',
  label: 'Shape',
  schema: z.enum(['rect', 'polygon', 'regular']),
  default: 'rect',
  home: 'dock',
  control: 'seg',
  section: 'Shape',
  // Keys are today's floor shortcuts; step 9 takes the final letters from the registry.
  options: [
    { value: 'rect', label: 'Rectangle', icon: Square, key: 'R' },
    { value: 'polygon', label: 'Polygon', icon: Pentagon, key: 'P' },
    { value: 'regular', label: 'Regular polygon', icon: Hexagon, key: 'H' },
  ],
  persist: false,
  bind: {
    read: floorShapeOf,
    write: (store, shape) => store.getState().setActiveTool(FLOOR_ENGINE[shape]),
  },
});

export const floorSides = defineSetting<number>({
  id: 'floor.sides',
  label: 'Sides',
  schema: z.number().int().min(3).max(32),
  default: 6,
  home: 'dock',
  control: 'stepper',
  section: 'Shape',
  range: { min: 3, max: 32, step: 1 },
  path: 'regularPolygon.sides',
  visibleWhen: (get) => get('floor.shape') === 'regular',
});

/**
 * Draw, or Carve out: the shape drawn comes off every floor under it on the active layer.
 * The floor tools' own mode, apart from the erase switch the brushes share.
 */
export const floorMode = defineSetting<'draw' | 'carve'>({
  id: 'floor.mode',
  label: 'Draw or carve',
  schema: z.enum(['draw', 'carve']),
  default: 'draw',
  home: 'panel',
  control: 'seg',
  section: 'Mode',
  options: [
    { value: 'draw', label: 'Draw' },
    { value: 'carve', label: 'Carve out' },
  ],
  persist: false,
  bind: {
    read: (s) => s.tools.floorMode,
    write: (store, v) => store.getState().setFloorMode(v),
  },
});

/** Carve out in hand on a layer with a painted cave or a cave-edged room: the carve may open its rock. */
const carvingCave = (s: EditorState): boolean => {
  const layer = activeDungeonLayer(s);
  return s.tools.floorMode === 'carve' && !!layer && layerHasCaves(layer);
};

/**
 * The brush's Rock on cut edge, in Carve out: off, a carve across a cave's rock or a cave-edged
 * room's edge leaves it open; on, the rock re-forms round the cut. One value with the brush's.
 */
export const floorRockOnCut = defineSetting<boolean>({
  id: 'floor.rockOnCut',
  label: 'Rock on cut edge',
  schema: z.boolean(),
  default: false,
  home: 'panel',
  control: 'switch',
  section: 'Mode',
  // Saved once, by the brush's own setting.
  persist: false,
  visibleWhen: () => carvingCave(useStore.getState()),
  bind: {
    read: (s) => s.tools.settings.material.rockOnCut === true,
    write: (store, on) =>
      store.setState((s) => {
        s.tools.settings.material.rockOnCut = on ? true : undefined;
      }),
  },
});

/**
 * Floor edges on the layer being drawn on, Sharp or Blend: the layer's own choice (also on the
 * Floor card, the Room card and the layer sheet), so it is not saved with the tool.
 */
export const floorBlend = defineSetting<boolean>({
  id: 'floor.blend',
  label: 'Floor edges',
  schema: z.boolean(),
  default: true,
  home: 'panel',
  control: 'seg',
  section: 'Edge',
  options: [...FLOOR_EDGE_OPTIONS],
  persist: false,
  bind: {
    read: (s) => blendsFloorEdges(activeDungeonLayer(s)),
    write: (store, blend) => {
      const layer = activeDungeonLayer(store.getState());
      if (layer) setFloorEdges(store.getState(), [layer.id], blend);
    },
  },
});

/** Clear water in hand has no walls and shows no steps: their controls are left out until a texture is picked. */
const noWaterInHand = () => !useStore.getState().tools.settings.floorClearWater;

/**
 * Walls: what a new floor is walled with. None, the default, draws a floor with no wall and
 * no room (a ground piece); a wall set draws a walled floor with that set pinned on it.
 * Walls are chosen, never automatic.
 */
export const floorWalls = defineSetting<string | null>({
  id: 'floor.walls',
  label: 'Walls',
  schema: z.string().nullable(),
  default: null,
  home: 'dock',
  control: 'custom',
  section: 'Walls',
  render: WallsField,
  visibleWhen: noWaterInHand,
  bind: {
    read: (s) => s.tools.settings.floorWalls ?? null,
    write: (store, v) =>
      store.setState((draft) => {
        draft.tools.settings.floorWalls = v || undefined;
      }),
  },
});

/**
 * The edge band new floors take. Unset, it reads as the active layer's band and new floors
 * follow their layer; picking another pins it on them, picking the layer's own unsets it.
 * Not saved in prefs: the value it reads depends on the layer in hand.
 */
export const floorEdgeBand = defineSetting<string | null>({
  id: 'floor.edgeBand',
  label: 'Edge band',
  schema: z.string().nullable(),
  default: null,
  home: 'panel',
  control: 'custom',
  section: 'Edge',
  render: EdgeBandField,
  persist: false,
  bind: {
    read: (s) => (s.tools.settings.floorEdgeBand !== undefined ? s.tools.settings.floorEdgeBand : layerBandOf(activeDungeonLayer(s))),
    write: (store, v) =>
      store.setState((draft) => {
        draft.tools.settings.floorEdgeBand = v === layerBandOf(activeDungeonLayer(draft)) ? undefined : v;
      }),
  },
});

/** The opacity new floors take: their fill and texture only. */
export const floorOpacity = defineSetting<number>({
  id: 'floor.opacity',
  label: 'Opacity',
  schema: z.number().min(0).max(1),
  default: 1,
  home: 'panel',
  control: 'slider',
  section: 'Defaults for new floors',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  bind: {
    read: (s) => s.tools.settings.floorOpacity ?? 1,
    write: (store, v) =>
      store.setState((draft) => {
        draft.tools.settings.floorOpacity = v;
      }),
  },
});

/** The height new floors take, cells, in half steps: in the dock, as the Elevation tool's is. */
export const floorHeight = defineSetting<number>({
  id: 'floor.height',
  label: 'Height',
  schema: z.number().min(GROUND_HEIGHT_MIN).max(GROUND_HEIGHT_MAX),
  default: 0,
  home: 'dock',
  control: 'stepper',
  section: 'Height',
  range: { min: GROUND_HEIGHT_MIN, max: GROUND_HEIGHT_MAX, step: GROUND_HEIGHT_STEP, unit: 'sq' },
  bind: {
    read: (s) => s.tools.settings.floorHeight ?? 0,
    write: (store, v) =>
      store.setState((draft) => {
        draft.tools.settings.floorHeight = groundHeightOf(v) || undefined;
      }),
  },
});

/** The floors picked on any layer: the dock's Steps read and change theirs, else set the next floor's. */
function pickedFloorIds(s: EditorState): string[] {
  const ids = new Set(s.selection.selectedIds);
  return s.layers.flatMap((l) => (l.type === 'dungeon' ? l.children.filter((c) => c.childType === 'shape' && ids.has(c.id)).map((c) => c.id) : []));
}

function firstPickedSteps(s: EditorState): StepRings | undefined {
  const [id] = pickedFloorIds(s);
  if (!id) return undefined;
  for (const l of s.layers) {
    if (l.type !== 'dungeon') continue;
    const c = l.children.find((x) => x.id === id);
    if (c?.childType === 'shape') return c.steps;
  }
  return undefined;
}

/**
 * Steps: rings drawn inside the floor's outline, rising toward the middle; paint only. Sets
 * the picked floors' steps, else the next floor's. 0 is none.
 */
export const floorSteps = defineSetting<number>({
  id: 'floor.steps',
  label: 'Steps',
  schema: z.number().int().min(0).max(STEP_COUNT_MAX),
  default: 0,
  home: 'dock',
  control: 'stepper',
  section: 'Steps',
  range: { min: 0, max: STEP_COUNT_MAX, step: 1 },
  visibleWhen: noWaterInHand,
  // It reads the picked floors' too, so it is not saved as the tool's own.
  persist: false,
  bind: {
    read: (s) => (pickedFloorIds(s).length > 0 ? (firstPickedSteps(s)?.count ?? 0) : (s.tools.settings.floorSteps ?? 0)),
    write: (store, n) => {
      const ids = pickedFloorIds(store.getState());
      if (ids.length > 0) {
        editChildren('Steps', ids, (c) => (c.childType === 'shape' ? { steps: n > 0 ? { ...(c.steps ?? {}), count: n } : undefined } : null));
        return;
      }
      store.setState((draft) => {
        draft.tools.settings.floorSteps = n > 0 ? n : undefined;
      });
    },
  },
});

/** Each step's width, cells: the picked floors', else the next floor's. Shown while there are steps. */
export const floorStepWidth = defineSetting<number>({
  id: 'floor.stepWidth',
  label: 'Step width',
  schema: z.number().min(STEP_WIDTH_RANGE.min).max(STEP_WIDTH_RANGE.max),
  default: STEP_WIDTH_DEFAULT,
  home: 'dock',
  control: 'stepper',
  section: 'Steps',
  range: { min: STEP_WIDTH_RANGE.min, max: STEP_WIDTH_RANGE.max, step: 0.25, unit: 'sq' },
  persist: false,
  visibleWhen: (get) => noWaterInHand() && (get('floor.steps') as number) > 0,
  bind: {
    read: (s) => (pickedFloorIds(s).length > 0 ? (firstPickedSteps(s)?.width ?? STEP_WIDTH_DEFAULT) : (s.tools.settings.floorStepWidth ?? STEP_WIDTH_DEFAULT)),
    write: (store, w) => {
      const ids = pickedFloorIds(store.getState());
      const width = w === STEP_WIDTH_DEFAULT ? undefined : w;
      if (ids.length > 0) {
        editChildren('Step width', ids, (c) => (c.childType === 'shape' && c.steps ? { steps: withStepWidth(c.steps, width) } : null));
        return;
      }
      store.setState((draft) => {
        draft.tools.settings.floorStepWidth = width;
      });
    },
  },
});

/** `steps` with their width set, or back on the default with none. */
function withStepWidth(steps: StepRings, width: number | undefined): StepRings {
  const next: StepRings = { ...steps, width };
  if (width === undefined) delete next.width;
  return next;
}

const k = (text: string) => ({ text, key: true });
const t = (text: string) => ({ text });

const FLOOR_HINTS: Record<FloorShape, HintLine> = {
  rect: { label: 'Floor', segments: [t('Drag a rectangle · '), k('Shift'), t(' square · '), k('Alt'), t(' carves · '), k('Esc'), t(' cancel')] },
  polygon: {
    label: 'Floor',
    segments: [t('Click points · '), k('Enter'), t(' close · '), k('Shift'), t(' 15° steps · '), k('Alt'), t(' carves · '), k('Esc'), t(' cancel')],
  },
  regular: { label: 'Floor', segments: [t('Drag from the centre out · '), k('Alt'), t(' carves · '), k('Esc'), t(' cancel')] },
};

const whileInDraw = [k('Alt'), t(' carves while in Draw')];

/**
 * Carve out in hand: what to draw, and that Alt is the fast path from Draw. `lead` opens the
 * line: "Carve out", or on a layer with caves what the carve does to their rock, as the brush says.
 */
const carveHints = (lead: string): Record<FloorShape, HintLine> => ({
  rect: { label: 'Floor', segments: [t(`${lead} · drag a rectangle · `), ...whileInDraw] },
  polygon: { label: 'Floor', segments: [t(`${lead} · click points · `), k('Enter'), t(' close · '), ...whileInDraw] },
  regular: { label: 'Floor', segments: [t(`${lead} · drag from the centre out · `), ...whileInDraw] },
});

function carveHint(s: EditorState): HintLine {
  const lead = !carvingCave(s) ? 'Carve out' : s.tools.settings.material.rockOnCut ? 'Carve the floor' : 'Erase across the rock to open the cave';
  return carveHints(lead)[floorShapeOf(s)];
}

/** Colour, the style presets, the texture strip and From library. */
export const floorLookColumn: DockColumnDef = { id: 'floor.look', caption: 'Look', render: FloorLook };

const floorWaterColumn: DockColumnDef = { id: 'floor.water', caption: 'Water', render: FloorWater };

export const floorTool = defineTool({
  id: 'floor',
  label: 'Floor',
  description: 'Rectangle, polygon, regular polygon',
  icon: SquareDashed,
  key: 'F',
  engine: [FLOOR_ENGINE.rect, FLOOR_ENGINE.polygon, FLOOR_ENGINE.regular],
  // Curve and Node mode share the Edit column, as on walls: Curve smooths a drawn
  // polygon and bends a dragged edge in node mode.
  settings: [floorShape, floorSides, floorWalls, editCurve, editNodeMode, floorHeight, floorSteps, floorStepWidth, floorMode, floorRockOnCut, gridSnap, gridSnapStep, floorEdgeBand, floorBlend, floorOpacity, materialShore, materialShoreWidth, materialShallowLine],
  dock: [floorLookColumn, floorWaterColumn],
  hint: (s) => (s.tools.floorMode === 'carve' ? carveHint(s) : FLOOR_HINTS[floorShapeOf(s)]),
});
