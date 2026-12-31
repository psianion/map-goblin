// The floor card (frame D): Size, Layer, Walls (a brush piece's own Rock instead) with their width and Height, then Look (Colour with Reset, Texture with
// Change, Tint, Opacity, the Fill fold), then Edge (Edge band, a painted border's texture and
// width, and the layer's Floor edges). Colour shows for floors
// without a texture, Tint and Fill for textured ones: each row only where it changes something.
// Clear water has its own Water rows instead (its preset tiles, colour, Clarity, level with its
// Auto switch, depth, rim and lines, then its shore, shore width and shallow line), and any
// floor its Steps.

import { z } from 'zod';
import { selectLayerForChild } from '@/store/selectors';
import { createMoveToLayerCommand } from '@dnd/core/src/store/propEdits';
import { getChildBounds } from '@dnd/core/src/engine/hitTest';
import { hasLiveTexture } from '@dnd/core/src/assets/packCatalog';
import { layerDrawStyle } from '@dnd/core/src/engine/levelLook';
import { wallWidthPin } from '@dnd/core/src/shared/caveFloor';
import { WALL_WIDTH_RANGE, cardWallWidth } from './wallLook';
import { undoManager } from '@/store/undoManager';
import type { DungeonLayer, DungeonStyle, ShapeChild } from '@/store/types';
import { defineCard, defineCardField } from '@/editor/registry/define';
import { floorColorOf, degToRad, TEXTURE_SCALE_RANGE } from '@/editor/models/selectionModel';
import { editChildren, editKey } from './cardWrites';
import { FLOOR_EDGE_OPTIONS, blendsFloorEdges, setFloorEdges } from './layerStyle';
import { FLOOR_VERBS, openOutlineNodes } from './verbs';
import { drawnWallSetOf, edgeBandOf, fillOf, pickedFloors, roomPinsOver, state, unpinnedBandOf, wallSetOf, type FillValue } from './floorModel';
import { ColourField, EdgePaintField, FillField, FloorEdgeField, LayerField, PAINTED_EDGE, PLAIN_WALLS as LAYER_WALLS, RockField, TextureField, WallsField } from './FloorFields';
import { ShoreField } from '@/editor/families/terrain/MaterialsColumn';
import { applyWaterPreset } from '@/editor/families/terrain/materialPick';
import { WaterPresetField } from '@/editor/WaterPresets';
import { defaultShoreId, SHORE_NONE } from '@dnd/core/src/assets/materialKit';
import { SHORE_DEFAULT_WIDTH, SHORE_MAX_WIDTH, SHORE_MIN_WIDTH, shoreWidthOf } from '@dnd/core/src/shared/materialPatch';

/** The softest edge the card sets, cells. */
const SOFT_MAX = 2;
import { defaultBorderTexture } from '@dnd/core/src/engine/plateauKit';
import { BORDER_DEFAULT_WIDTH, BORDER_MAX_WIDTH, BORDER_MIN_WIDTH, borderWidthOf } from '@dnd/core/src/shared/plateauShade';
import { GROUND_HEIGHT_MAX, GROUND_HEIGHT_MIN, GROUND_HEIGHT_STEP, groundHeightOf } from '@dnd/core/src/shared/plateaus';
import type { ClearWater, StepRings } from '@/store/types';
import {
  CLEAR_WATER_CLARITY,
  CLEAR_WATER_DEPTH,
  CLEAR_WATER_LINES,
  CLEAR_WATER_LINE_SIZE,
  CLEAR_WATER_LINE_SOFTNESS,
  CLEAR_WATER_RIM_SHADE,
  CLEAR_WATER_RIM_WIDTH,
  CLEAR_WATER_TINT,
  LINE_SEED_MAX,
  LINE_SIZE_RANGE,
  RIM_WIDTH_RANGE,
  SHORE_DEFAULT,
  WATER_PRESETS,
  clearWaterLook,
  presetOf,
  waterGround,
  type WaterPreset,
} from '@dnd/core/src/shared/clearWater';
import {
  STEP_COUNT_MAX,
  STEP_LIFT_DEFAULT,
  STEP_LINE_DEFAULT,
  STEP_SHADE_DEFAULT,
  STEP_WIDTH_DEFAULT,
  STEP_WIDTH_RANGE,
  stepRingsLook,
} from '@dnd/core/src/shared/stepRings';

const styleOf = (o: ShapeChild): DungeonStyle | undefined => selectLayerForChild(state(), o.id)?.style;
const fmtSq = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/* ── Size and layer ────────────────────────────────────── */

const size = defineCardField<'shape', string>({
  id: 'card.floor.size',
  label: 'Size',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'readout',
  read: (o) => {
    const b = getChildBounds(o);
    return `${fmtSq(b.width)} × ${fmtSq(b.height)} sq`;
  },
  write: () => {},
});

const layer = defineCardField<'shape', string>({
  id: 'card.floor.layer',
  label: 'Layer',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  render: LayerField,
  read: (o) => selectLayerForChild(state(), o.id)?.id ?? '',
  write: (_store, ids, layerId) => {
    const cmd = createMoveToLayerCommand([...ids], layerId);
    if (cmd) undoManager.execute(cmd);
  },
});

/** How high the floor stands, cells, in half steps: what the table reads, and a shadow. Never a wall or a room. */
const height = defineCardField<'shape', number>({
  id: 'card.floor.height',
  label: 'Height',
  schema: z.number().min(GROUND_HEIGHT_MIN).max(GROUND_HEIGHT_MAX),
  default: 0,
  home: 'card',
  control: 'stepper',
  range: { min: GROUND_HEIGHT_MIN, max: GROUND_HEIGHT_MAX, step: GROUND_HEIGHT_STEP, unit: 'sq' },
  read: (o) => groundHeightOf(o.height),
  // 0 is the default, so it is stored as nothing.
  write: (_store, ids, h) => editChildren('Floor height', ids, () => ({ height: groundHeightOf(h) || undefined })),
});

/** A piece the brush gave rock of its own (`edgeMaterial`): a cave, or a ground piece's rim. */
const hasOwnRock = (o: ShapeChild): boolean => !!o.edgeMaterial;
/** A brush cave: its rock is its wall, so it has one rock choice and no Walls or Edge band. */
const isBrushCave = (o: ShapeChild): boolean => !!o.edgeMaterial && !o.ground;

/**
 * Walls: None turns the piece into ground (no wall, no room, out of the floor union); a wall
 * set turns it into a walled floor with that set pinned on it.
 */
const walls = defineCardField<'shape', string | null>({
  id: 'card.floor.walls',
  label: 'Walls',
  schema: z.string().nullable(),
  default: null,
  home: 'card',
  control: 'custom',
  render: WallsField,
  // Clear water is always ground: it has no walls to pick.
  visibleWhen: (o) => !isBrushCave(o) && !o.clearWater,
  // What its outline is drawn with: its edge band, its own pin, else its layer's set.
  read: (o) => (o.ground ? null : drawnWallSetOf(o) || o.edgeMaterial || LAYER_WALLS),
  write: (_store, ids, v) =>
    editChildren(
      'Floor walls',
      ids,
      (c) => {
        if (c.childType !== 'shape') return null;
        if (v === null) return c.ground ? null : { ground: true };
        if (v === LAYER_WALLS) return c.ground ? { ground: undefined } : null;
        // The set picked is what draws: an edge band of the floor's own would stand over it, so it goes.
        return { ground: undefined, styleOverrides: { ...(c.styleOverrides ?? {}), wallTextureSetId: v }, ...(c.edgeBand !== undefined ? { edgeBand: undefined } : {}) };
      },
      undefined,
      // …and so would a room's own wall set on the floor's edges: the latest pick wins.
      v === null || v === LAYER_WALLS ? [] : roomPinsOver(ids, 'wallTextureSetId'),
    ),
});

/** The rock a brush cave or a brush ground piece's rim is laid with: any cave or cliff kit. */
const rock = defineCardField<'shape', string>({
  id: 'card.floor.rock',
  label: 'Rock',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  render: RockField,
  visibleWhen: hasOwnRock,
  read: (o) => o.edgeMaterial ?? '',
  write: (_store, ids, v) => {
    if (v) editChildren('Rock', ids, (c) => (c.childType === 'shape' && c.edgeMaterial ? { edgeMaterial: v } : null));
  },
});

const dungeonLayerOf = (o: ShapeChild): DungeonLayer | null => {
  const l = selectLayerForChild(state(), o.id);
  return l?.type === 'dungeon' ? (l as DungeonLayer) : null;
};

/**
 * How thick this floor's walls are, cells: its own pin, else its layer's. A cave's rock is
 * laid larger or smaller by it. Ground has no wall, so only its rock rim takes one.
 */
const wallWidth = defineCardField<'shape', number>({
  id: 'card.floor.wallWidth',
  label: 'Wall width',
  schema: z.number().min(WALL_WIDTH_RANGE.min).max(WALL_WIDTH_RANGE.max),
  default: 0.5,
  home: 'card',
  control: 'stepper',
  range: WALL_WIDTH_RANGE,
  visibleWhen: (o) => !o.ground || !!o.edgeMaterial,
  read: (o) => {
    const layer = dungeonLayerOf(o);
    return wallWidthPin(o) ?? (layer ? layerDrawStyle(layer).wallWidth : 0.5);
  },
  write: (_store, ids, w) =>
    editChildren(
      'Wall width',
      ids,
      (c) => (c.childType === 'shape' ? { styleOverrides: { ...(c.styleOverrides ?? {}), wallWidth: cardWallWidth(w, wallSetOf(c)) } } : null),
      editKey('floor.wallWidth', ids),
      // A room's own wall width on the floor's edges goes with it: the latest pick wins.
      roomPinsOver(ids, 'wallWidth'),
    ),
});

/** How far the piece's edge blends into what is under it, cells; 0 is a crisp edge. */
const soft = defineCardField<'shape', number>({
  id: 'card.floor.soft',
  label: 'Edge softness',
  schema: z.number().min(0).max(SOFT_MAX),
  default: 0,
  home: 'card',
  control: 'stepper',
  section: 'Look',
  range: { min: 0, max: SOFT_MAX, step: 0.25, unit: 'sq' },
  // A walled floor's edge is its wall's: softness is for ground.
  visibleWhen: (o) => o.ground === true && hasLiveTexture(o.textureId),
  read: (o) => o.soft ?? 0,
  write: (_store, ids, v) => editChildren('Edge softness', ids, (c) => (c.childType === 'shape' ? { soft: v > 0 ? v : undefined } : null), editKey('floor.soft', ids)),
});

const isClear = (o: ShapeChild): boolean => !!o.clearWater;

/** A water piece's shore: a ground texture on the land side, or None. On clear water absent is None, the dirt floor stored as `default`. */
const shore = defineCardField<'shape', string>({
  id: 'card.floor.shore',
  label: 'Shore',
  schema: z.string(),
  default: SHORE_NONE,
  home: 'card',
  control: 'custom',
  section: 'Water',
  render: ShoreField,
  visibleWhen: isClear,
  // '' shows as the dirt floor, by name.
  read: (o) => (o.shore === undefined || o.shore === SHORE_NONE ? SHORE_NONE : o.shore === SHORE_DEFAULT ? '' : o.shore),
  write: (_store, ids, v) => {
    if (!v) return;
    const stored = v === SHORE_NONE ? undefined : v === defaultShoreId() ? SHORE_DEFAULT : v;
    editChildren('Shore', ids, (c) => (c.childType === 'shape' ? { shore: stored } : null));
  },
});

/** The shore band's width, cells. */
const shoreWidth = defineCardField<'shape', number>({
  id: 'card.floor.shoreWidth',
  label: 'Shore width',
  schema: z.number().min(SHORE_MIN_WIDTH).max(SHORE_MAX_WIDTH),
  default: SHORE_DEFAULT_WIDTH,
  home: 'card',
  control: 'stepper',
  section: 'Water',
  range: { min: SHORE_MIN_WIDTH, max: SHORE_MAX_WIDTH, step: 0.25, unit: 'sq' },
  visibleWhen: (o) => isClear(o) && o.shore !== undefined && o.shore !== SHORE_NONE,
  read: (o) => shoreWidthOf(o.shoreWidth),
  write: (_store, ids, w) => editChildren('Shore width', ids, (c) => (c.childType === 'shape' ? { shoreWidth: w === SHORE_DEFAULT_WIDTH ? undefined : w } : null)),
});

/** A pale line just inside the water along its edge. */
const shallowLine = defineCardField<'shape', boolean>({
  id: 'card.floor.shallowLine',
  label: 'Shallow line',
  schema: z.boolean(),
  default: false,
  home: 'card',
  control: 'switch',
  section: 'Water',
  visibleWhen: isClear,
  read: (o) => o.shallowLine === true,
  write: (_store, ids, on) => editChildren('Shallow line', ids, (c) => (c.childType === 'shape' ? { shallowLine: on ? true : undefined } : null)),
});

/* ── Clear water ───────────────────────────────────────── */

/** Writes one setting of the picked clear water; its default is stored as nothing. A slider's drag folds into one undo step. */
function writeWater<K extends keyof ClearWater>(label: string, ids: readonly string[], key: K, value: ClearWater[K], fallback: ClearWater[K], coalesce = true): void {
  editChildren(
    label,
    ids,
    (c) => {
      if (c.childType !== 'shape' || !c.clearWater) return null;
      const next: ClearWater = { ...c.clearWater, [key]: value };
      if (key !== 'tint' && value === fallback) delete next[key];
      return { clearWater: next };
    },
    coalesce ? editKey(`floor.water.${key}`, ids) : undefined,
  );
}

const waterLook = (o: ShapeChild) => clearWaterLook(o.clearWater ?? { tint: CLEAR_WATER_TINT });

/** The colour everything under the water is multiplied by. */
const waterColour = defineCardField<'shape', string>({
  id: 'card.floor.waterColour',
  label: 'Colour',
  schema: z.string(),
  default: CLEAR_WATER_TINT,
  home: 'card',
  control: 'colour',
  section: 'Water',
  visibleWhen: isClear,
  read: (o) => waterLook(o).tint,
  write: (_store, ids, v) => writeWater('Water colour', ids, 'tint', v, CLEAR_WATER_TINT),
});

/** A 0 to 1 setting of clear water, as a slider read in per cent. */
function waterSlider(key: 'depth' | 'rimShade' | 'lines' | 'lineSoftness' | 'clarity', label: string, fallback: number) {
  return defineCardField<'shape', number>({
    id: `card.floor.water.${key}`,
    label,
    schema: z.number().min(0).max(1),
    default: fallback,
    home: 'card',
    control: 'slider',
    section: 'Water',
    range: { min: 0, max: 1, step: 0.05, unit: '%' },
    visibleWhen: isClear,
    read: (o) => waterLook(o)[key],
    write: (_store, ids, v) => writeWater(label, ids, key, v, fallback),
  });
}

/** A setting of clear water in cells, as a slider. */
function waterCells(key: 'rimWidth' | 'lineSize', label: string, fallback: number, range: { min: number; max: number }) {
  return defineCardField<'shape', number>({
    id: `card.floor.water.${key}`,
    label,
    schema: z.number().min(range.min).max(range.max),
    default: fallback,
    home: 'card',
    control: 'slider',
    section: 'Water',
    range: { min: range.min, max: range.max, step: 0.25, unit: 'sq' },
    visibleWhen: isClear,
    read: (o) => waterLook(o)[key],
    write: (_store, ids, v) => writeWater(label, ids, key, v, fallback),
  });
}

/** The preset the water's look is (colour, Clarity, rim and lines), as picture tiles; a pick sets those on the picked waters. */
const waterPreset = defineCardField<'shape', string>({
  id: 'card.floor.water.preset',
  label: 'Preset',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  section: 'Water',
  render: WaterPresetField,
  visibleWhen: isClear,
  read: (o) => (o.clearWater ? (presetOf(o.clearWater) ?? '') : ''),
  write: (_store, ids, v) => {
    if (WATER_PRESETS.some((p) => p.id === v)) applyWaterPreset(ids, v as WaterPreset);
  },
});

const waterClarity = waterSlider('clarity', 'Clarity', CLEAR_WATER_CLARITY);

/** The level the water stands at with none set, among the water it touches. */
const autoLevel = (o: ShapeChild): number => {
  const layer = dungeonLayerOf(o);
  if (!layer) return 0;
  // Read off the layer as it would be with this water on Auto, so what it touches is counted.
  const auto: ShapeChild = o.clearWater?.level === undefined ? o : { ...o, clearWater: { ...o.clearWater, level: undefined } };
  return waterGround(auto === o ? layer : { ...layer, children: layer.children.map((c) => (c.id === o.id ? auto : c)) }, auto).level;
};

/** The surface height, squares, on the ground's scale: set by the slider, or the automatic level while Auto is on. */
const waterLevel = defineCardField<'shape', number>({
  id: 'card.floor.water.level',
  label: 'Level',
  schema: z.number().min(GROUND_HEIGHT_MIN).max(GROUND_HEIGHT_MAX),
  default: 0,
  home: 'card',
  control: 'slider',
  section: 'Water',
  range: { min: GROUND_HEIGHT_MIN, max: GROUND_HEIGHT_MAX, step: GROUND_HEIGHT_STEP, unit: 'sq' },
  visibleWhen: isClear,
  read: (o) => waterLook(o).level ?? autoLevel(o),
  write: (_store, ids, v) =>
    editChildren(
      'Water level',
      ids,
      (c) => (c.childType === 'shape' && c.clearWater ? { clearWater: { ...c.clearWater, level: Math.min(GROUND_HEIGHT_MAX, Math.max(GROUND_HEIGHT_MIN, v)) } } : null),
      editKey('floor.water.level', ids),
    ),
});

/** On, the level follows the ground under the water; off, it stays where it is now. */
const waterLevelAuto = defineCardField<'shape', boolean>({
  id: 'card.floor.water.levelAuto',
  label: 'Auto level',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  section: 'Water',
  visibleWhen: isClear,
  read: (o) => o.clearWater?.level === undefined,
  write: (_store, ids, on) =>
    editChildren('Auto level', ids, (c) => {
      if (c.childType !== 'shape' || !c.clearWater) return null;
      const next: ClearWater = { ...c.clearWater };
      if (on) delete next.level;
      else next.level = autoLevel(c);
      return { clearWater: next };
    }),
});

const waterDepth = waterSlider('depth', 'Depth', CLEAR_WATER_DEPTH);
const waterRimShade = waterSlider('rimShade', 'Rim shade', CLEAR_WATER_RIM_SHADE);
const waterRimWidth = waterCells('rimWidth', 'Rim width', CLEAR_WATER_RIM_WIDTH, RIM_WIDTH_RANGE);
const waterLines = waterSlider('lines', 'Lines', CLEAR_WATER_LINES);
const waterLineSize = waterCells('lineSize', 'Line size', CLEAR_WATER_LINE_SIZE, LINE_SIZE_RANGE);
const waterLineSoftness = waterSlider('lineSoftness', 'Line softness', CLEAR_WATER_LINE_SOFTNESS);

/** A different net of lines, picked at random: one undo step a press. */
const waterNewPattern = defineCardField<'shape', number>({
  id: 'card.floor.water.lineSeed',
  label: 'New pattern',
  schema: z.number(),
  default: 0,
  home: 'card',
  control: 'button',
  section: 'Water',
  visibleWhen: (o) => isClear(o) && waterLook(o).lines > 0,
  read: (o) => waterLook(o).lineSeed,
  write: (_store, ids) => writeWater('New pattern', ids, 'lineSeed', 1 + Math.floor(Math.random() * LINE_SEED_MAX), 0, false),
});

/* ── Steps ─────────────────────────────────────────────── */

const hasSteps = (o: ShapeChild): boolean => !!o.steps;
const stepsOf = (o: ShapeChild) => stepRingsLook(o.steps ?? { count: 1 });

/** Writes one setting of the picked floors' steps; its default is stored as nothing. */
function writeSteps<K extends Exclude<keyof StepRings, 'count'>>(label: string, ids: readonly string[], key: K, value: number, fallback: number): void {
  editChildren(
    label,
    ids,
    (c) => {
      if (c.childType !== 'shape' || !c.steps) return null;
      const next: StepRings = { ...c.steps, [key]: value };
      if (value === fallback) delete next[key];
      return { steps: next };
    },
    editKey(`floor.steps.${key}`, ids),
  );
}

/** How many steps rise inside the outline; 0 takes them off. */
const steps = defineCardField<'shape', number>({
  id: 'card.floor.steps',
  label: 'Steps',
  schema: z.number().int().min(0).max(STEP_COUNT_MAX),
  default: 0,
  home: 'card',
  control: 'stepper',
  section: 'Steps',
  range: { min: 0, max: STEP_COUNT_MAX, step: 1 },
  read: (o) => (o.steps ? stepsOf(o).count : 0),
  write: (_store, ids, n) =>
    editChildren('Steps', ids, (c) => (c.childType === 'shape' ? { steps: n > 0 ? { ...(c.steps ?? {}), count: n } : undefined } : null)),
});

const stepWidth = defineCardField<'shape', number>({
  id: 'card.floor.stepWidth',
  label: 'Step width',
  schema: z.number().min(STEP_WIDTH_RANGE.min).max(STEP_WIDTH_RANGE.max),
  default: STEP_WIDTH_DEFAULT,
  home: 'card',
  control: 'stepper',
  section: 'Steps',
  range: { min: STEP_WIDTH_RANGE.min, max: STEP_WIDTH_RANGE.max, step: 0.25, unit: 'sq' },
  visibleWhen: hasSteps,
  read: (o) => stepsOf(o).width,
  write: (_store, ids, w) => writeSteps('Step width', ids, 'width', w, STEP_WIDTH_DEFAULT),
});

/** A 0 to 1 setting of the steps, as a slider read in per cent. */
function stepSlider(key: 'line' | 'shade' | 'lift', label: string, fallback: number) {
  return defineCardField<'shape', number>({
    id: `card.floor.steps.${key}`,
    label,
    schema: z.number().min(0).max(1),
    default: fallback,
    home: 'card',
    control: 'slider',
    section: 'Steps',
    range: { min: 0, max: 1, step: 0.05, unit: '%' },
    visibleWhen: hasSteps,
    read: (o) => stepsOf(o)[key],
    write: (_store, ids, v) => writeSteps(label, ids, key, v, fallback),
  });
}

const stepLine = stepSlider('line', 'Line', STEP_LINE_DEFAULT);
const stepShade = stepSlider('shade', 'Shade', STEP_SHADE_DEFAULT);
const stepLift = stepSlider('lift', 'Lift', STEP_LIFT_DEFAULT);

/** How many nodes the outline has, while it is open in node mode. */
const nodes = defineCardField<'shape', string>({
  id: 'card.floor.nodes',
  label: 'Nodes',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'readout',
  visibleWhen: (o) => state().tools.shapeNodeEditId === o.id,
  read: (o) => String(openOutlineNodes(state()) ?? o.contours[0]?.length ?? 0),
  write: () => {},
});

/* ── Look ──────────────────────────────────────────────── */

const colour = defineCardField<'shape', string>({
  id: 'card.floor.colour',
  label: 'Colour',
  schema: z.string(),
  default: '#ffffff',
  home: 'card',
  control: 'custom',
  section: 'Look',
  render: ColourField,
  visibleWhen: (o) => !hasLiveTexture(o.textureId) && !o.clearWater,
  read: (o) => {
    const style = styleOf(o);
    return style ? floorColorOf(o, style) : '#ffffff';
  },
  // Pins only the floors it paints: a colour under a texture shows nowhere.
  write: (_store, ids, value) =>
    editChildren(
      'Floor colour',
      ids,
      (c) =>
        c.childType === 'shape' && !hasLiveTexture(c.textureId)
          ? { styleOverrides: { ...(c.styleOverrides ?? {}), floorColor: value } }
          : null,
      editKey('floor.colour', ids),
    ),
});

const texture = defineCardField<'shape', string>({
  id: 'card.floor.texture',
  label: 'Texture',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  section: 'Look',
  render: TextureField,
  read: (o) => o.textureId ?? '',
  // A texture picked for clear water turns it back into a floor of that texture.
  write: (_store, ids, textureId) =>
    editChildren('Set Texture', ids, (c) => ({ textureId: textureId || undefined, ...(c.childType === 'shape' && c.clearWater && textureId ? { clearWater: undefined } : {}) })),
});

const tint = defineCardField<'shape', string>({
  id: 'card.floor.tint',
  label: 'Tint',
  schema: z.string(),
  default: '#ffffff',
  home: 'card',
  control: 'colour',
  section: 'Look',
  visibleWhen: (o) => hasLiveTexture(o.textureId),
  read: (o) => o.textureTint,
  write: (_store, ids, value) =>
    editChildren(
      'Texture tint',
      ids,
      (c) => (c.childType === 'shape' && hasLiveTexture(c.textureId) ? { textureTint: value } : null),
      editKey('floor.tint', ids),
    ),
});

/** The floor's fill and texture alpha; its walls, band, props and lights keep theirs. */
const opacity = defineCardField<'shape', number>({
  id: 'card.floor.opacity',
  label: 'Opacity',
  schema: z.number().min(0).max(1),
  default: 1,
  home: 'card',
  control: 'slider',
  section: 'Look',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  read: (o) => o.opacity ?? 1,
  // Full opacity is the default, so it is stored as nothing.
  write: (_store, ids, v) =>
    editChildren('Floor opacity', ids, () => ({ opacity: v < 1 ? v : undefined }), editKey('floor.opacity', ids)),
});

/* ── Fill ──────────────────────────────────────────────── */

const fill = defineCardField<'shape', FillValue>({
  id: 'card.floor.fill',
  label: 'Fill',
  schema: z.object({ scale: z.number().min(TEXTURE_SCALE_RANGE.min).max(TEXTURE_SCALE_RANGE.max), rotate: z.number(), x: z.number(), y: z.number() }),
  default: { scale: 1, rotate: 0, x: 0, y: 0 },
  home: 'card',
  control: 'custom',
  section: 'Look',
  render: FillField,
  visibleWhen: (o) => hasLiveTexture(o.textureId),
  read: fillOf,
  // Writes only what moved from the first floor's value, so a mixed pick keeps the rest.
  write: (_store, ids, v) => {
    const head = pickedFloors(ids)[0];
    if (!head) return;
    const now = fillOf(head);
    const patch: Partial<ShapeChild> = {};
    if (v.scale !== now.scale) patch.textureScale = v.scale;
    if (v.rotate !== now.rotate) patch.textureFillRotation = degToRad(v.rotate);
    if (v.x !== now.x) patch.textureOffsetX = v.x;
    if (v.y !== now.y) patch.textureOffsetY = v.y;
    editChildren('Texture fill', ids, (c) => (c.childType === 'shape' ? patch : null), editKey('floor.fill', ids));
  },
});

/* ── Edge ──────────────────────────────────────────────── */

/**
 * None, a band, or Painted border; the layer's own band unpins it, so the floor follows its
 * layer again. Painted border is paint only: a floor drawing a band lets it go for the paint,
 * one with stone walls keeps them.
 */
const edgeBand = defineCardField<'shape', string | null>({
  id: 'card.floor.edgeBand',
  label: 'Edge band',
  schema: z.string().nullable(),
  default: null,
  home: 'card',
  control: 'custom',
  section: 'Edge',
  render: FloorEdgeField,
  // A piece with rock of its own draws that rock on its edge, never a band.
  visibleWhen: (o) => !hasOwnRock(o),
  read: (o) => (o.edgePaint ? PAINTED_EDGE : edgeBandOf(o)),
  write: (_store, ids, v) =>
    editChildren(
      'Edge band',
      ids,
      (c) => {
        if (c.childType !== 'shape') return null;
        if (v === PAINTED_EDGE) {
          const paint = c.edgePaint ?? defaultBorderTexture();
          if (!paint) return null;
          return { edgePaint: paint, edgeBand: edgeBandOf(c) !== null ? null : c.edgeBand };
        }
        // The band it would draw anyway (its pinned set's, or its layer's) unpins it.
        return { edgePaint: undefined, edgeBand: v === unpinnedBandOf(c) ? undefined : v };
      },
      undefined,
      // A room's own wall set on the floor's edges would stand over the pick: the latest pick wins.
      roomPinsOver(ids, 'wallTextureSetId'),
    ),
});

/** Floor edges on the floor's layer, Sharp or Blend: the layer's one choice, written for every layer the picked floors lie on. */
const floorEdges = defineCardField<'shape', boolean>({
  id: 'card.floor.edges',
  label: 'Floor edges',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'seg',
  section: 'Edge',
  options: [...FLOOR_EDGE_OPTIONS],
  read: (o) => blendsFloorEdges(dungeonLayerOf(o)),
  write: (_store, ids, blend) =>
    setFloorEdges(
      state(),
      ids.flatMap((id) => selectLayerForChild(state(), id)?.id ?? []),
      blend,
    ),
});

const hasPaint = (o: ShapeChild) => !!o.edgePaint;

/** A painted border's texture: an outdoor floor. */
const edgePaint = defineCardField<'shape', string>({
  id: 'card.floor.edgePaint',
  label: 'Border texture',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  section: 'Edge',
  render: EdgePaintField,
  visibleWhen: hasPaint,
  read: (o) => o.edgePaint ?? '',
  write: (_store, ids, id) => {
    if (id) editChildren('Border texture', ids, (c) => (c.childType === 'shape' && c.edgePaint ? { edgePaint: id } : null));
  },
});

/** A painted border's width, cells. */
const edgePaintWidth = defineCardField<'shape', number>({
  id: 'card.floor.edgePaintWidth',
  label: 'Border width',
  schema: z.number().min(BORDER_MIN_WIDTH).max(BORDER_MAX_WIDTH),
  default: BORDER_DEFAULT_WIDTH,
  home: 'card',
  control: 'stepper',
  section: 'Edge',
  range: { min: BORDER_MIN_WIDTH, max: BORDER_MAX_WIDTH, step: 0.25 },
  visibleWhen: hasPaint,
  read: (o) => borderWidthOf(o.edgePaintWidth),
  write: (_store, ids, w) =>
    editChildren('Border width', ids, (c) => (c.childType === 'shape' && c.edgePaint ? { edgePaintWidth: w === BORDER_DEFAULT_WIDTH ? undefined : w } : null)),
});

export const floorCard = defineCard<'shape'>({
  kind: 'shape',
  title: () => 'Floor',
  verbs: FLOOR_VERBS,
  fields: [
    size, layer, walls, rock, wallWidth, height, nodes, colour, texture, tint, opacity, soft, fill,
    waterPreset, waterColour, waterClarity, waterLevel, waterLevelAuto, waterDepth, waterRimShade, waterRimWidth, waterLines, waterLineSize, waterLineSoftness, waterNewPattern,
    shore, shoreWidth, shallowLine,
    steps, stepWidth, stepLine, stepShade, stepLift,
    edgeBand, edgePaint, edgePaintWidth, floorEdges,
  ],
});
