// The Door tool: a click on a wall hangs a door there; on open floor, or anywhere with the
// panel's Freestanding on, it stands free at the dock's angle. Style, width and angle change
// per door, so they sit in the dock.

import { DoorOpen } from 'lucide-react';
import { z } from 'zod';
import { DOOR_ANGLE_STEP, minDoorWidth, PLACEABLE_DOOR_STYLES } from '@dnd/core/src/engine/tools/DoorTool';
import { choiceStyle, doorStyleChoice, doorStyleChoiceLabel, type DoorStyleChoice } from './doorModel';
import { defineSetting, defineTool } from '@/editor/registry/define';
import { DOOR_WIDTH_MAX } from '@/editor/models/selectionModel';
import { DoorAngleControl } from './controls';
import { DoorSelectionPanel, KitColumn } from './StairsFields';
import {
  dockStairLook,
  dockStairway,
  leadsToValue,
  pickedStairs,
  pickedStairway,
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_RANGE,
  railStyleShown,
  railsOn,
  railWidthShown,
  resizePickedStairs,
  setLeadsTo,
  setRail,
  setRailLook,
  setShown,
  setShownAuto,
  setStairDial,
  setStairwayDial,
  SHOWN_START,
  spiralRailSides,
  STEP_SHADOW_START,
  stepShown,
  takesGoes,
  takesRails,
  takesStepShadow,
  widthPatch,
  type LeadsTo,
} from './stairsModel';
import { LeadsToControl, RailStyleField } from './StairsFields';
import { BLEND_MAX, blendOf, SPIRAL_SWEEP, SPIRAL_SWEEP_MAX, SPIRAL_SWEEP_MIN, STEP_MAX, STEP_MIN } from '@dnd/core/src/shared/flights';
import { useStore } from '@/store/store';
import { UpdateChildCommand } from '@/store/commands';
import { undoManager } from '@/store/undoManager';

/** Where the Shade slider starts when Auto is switched off. */
const AUTO_SHADE_START = 0.45;
import { dockMouth, pickedEntrance, resizePickedEntrance, resizePickedMouthDoor } from './entranceModel';

const STYLE_CHOICES: DoorStyleChoice[] = [...PLACEABLE_DOOR_STYLES, 'opening', 'stairs'];

export const doorStyle = defineSetting<DoorStyleChoice>({
  id: 'door.style',
  label: 'Style',
  schema: z.enum(STYLE_CHOICES as [DoorStyleChoice, ...DoorStyleChoice[]]),
  default: 'single',
  home: 'dock',
  control: 'seg',
  section: 'Style',
  options: STYLE_CHOICES.map((value) => ({ value, label: doorStyleChoiceLabel(value) })),
  bind: {
    read: (s) => doorStyleChoice(s.tools.settings.doorStyle ?? 'single', s.tools.settings.doorBare, s.tools.settings.doorStairs),
    // A wider style takes the width up with it. Opening is an archway placed bare. Stairs lay
    // flights on plateau and pit edges, keeping the door style for when doors come back.
    write: (store, choice) => {
      const st = store.getState();
      if (choice === 'stairs') {
        st.updateToolSettings({ doorStairs: true });
        return;
      }
      const style = choiceStyle(choice);
      st.updateToolSettings({
        doorStyle: style,
        doorBare: choice === 'opening',
        doorStairs: false,
        doorWidth: Math.max(st.tools.settings.doorWidth, minDoorWidth(style, choice === 'opening')),
      });
    },
  },
});

export const doorWidth = defineSetting<number>({
  id: 'door.width',
  label: 'Width',
  schema: z.number().min(1).max(DOOR_WIDTH_MAX),
  default: 1,
  home: 'dock',
  control: 'stepper',
  section: 'Width',
  // Whole cells for every style: an Opening steps 1, 2, 3 as a door does.
  range: { min: 1, max: DOOR_WIDTH_MAX, step: 1, unit: 'sq' },
  bind: {
    // Picked stairs or a picked cave mouth: its width, and a change resizes it. Else the width of the
    // next door; the next mouth's, one the kit has, where the Opening lays a mouth piece.
    read: (s) => {
      const span = pickedStairs(s)?.span ?? pickedEntrance(s)?.span;
      const way = pickedStairway(s);
      if (way) return way.child.width;
      return span ? Math.round(span.to - span.from) : (dockMouth(s)?.width ?? s.tools.settings.doorWidth);
    },
    // Never narrower than the style allows: a double needs room for two leaves.
    write: (store, width) => {
      const st = store.getState();
      if (pickedStairs(st)) {
        resizePickedStairs(st.selection.selectedIds, width);
        return;
      }
      const way = pickedStairway(st);
      if (way) {
        undoManager.execute(new UpdateChildCommand('Stairs width', way.layerId, way.child.id, { width: way.child.width, contours: way.child.contours }, widthPatch(way.child, width)));
        return;
      }
      if (pickedEntrance(st)) {
        resizePickedEntrance(st.selection.selectedIds, width);
        return;
      }
      if (resizePickedMouthDoor(st.selection.selectedIds, width)) return;
      st.updateToolSettings({ doorWidth: Math.max(width, minDoorWidth(st.tools.settings.doorStyle, st.tools.settings.doorBare)) });
    },
  },
});

const stairsStyle = (get: (id: string) => unknown) => get('door.style') === 'stairs';

/** How the Stairs style lays a flight: on a raised edge, as a line of clicked nodes, or a spiral dragged out. */
export const stairShape = defineSetting<'edge' | 'line' | 'spiral'>({
  id: 'door.stairShape',
  label: 'Shape',
  schema: z.enum(['edge', 'line', 'spiral']),
  default: 'edge',
  home: 'dock',
  control: 'seg',
  section: 'Shape',
  options: [
    { value: 'edge', label: 'Edge' },
    { value: 'line', label: 'Line' },
    { value: 'spiral', label: 'Spiral' },
  ],
  visibleWhen: stairsStyle,
  bind: {
    read: (s) => s.tools.settings.stairShape ?? 'edge',
    write: (store, v) => store.getState().updateToolSettings({ stairShape: v }),
  },
});

/** A step's depth: the picked flight's, else the next one's; its kit's own until set. */
export const stairStep = defineSetting<number>({
  id: 'door.stairStep',
  label: 'Step size',
  schema: z.number().min(STEP_MIN).max(STEP_MAX),
  default: 0.2,
  home: 'panel',
  control: 'slider',
  section: 'Stairs',
  range: { min: STEP_MIN, max: STEP_MAX, step: 0.05, unit: 'sq' },
  visibleWhen: stairsStyle,
  persist: false,
  bind: {
    read: (s) => stepShown(dockStairLook(s as never), pickedStairs(s)?.plateau.edgeArt),
    write: (_store, v) => setStairDial('step', v),
  },
});

/** Shade: automatic (from the height), or set by hand. */
export const stairShadeAuto = defineSetting<boolean>({
  id: 'door.stairShadeAuto',
  label: 'Auto shade',
  schema: z.boolean(),
  default: true,
  home: 'panel',
  control: 'switch',
  section: 'Stairs',
  visibleWhen: stairsStyle,
  persist: false,
  bind: {
    read: (s) => dockStairLook(s as never).shade === undefined,
    write: (_store, auto) => setStairDial('shade', auto ? undefined : AUTO_SHADE_START),
  },
});

export const stairShade = defineSetting<number>({
  id: 'door.stairShade',
  label: 'Shade',
  schema: z.number().min(0).max(1),
  default: AUTO_SHADE_START,
  home: 'panel',
  control: 'slider',
  section: 'Stairs',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (get) => stairsStyle(get) && get('door.stairShadeAuto') === false,
  persist: false,
  bind: {
    read: (s) => dockStairLook(s as never).shade ?? AUTO_SHADE_START,
    write: (_store, v) => setStairDial('shade', v),
  },
});

/** How far along the flight, from its far end, the shade reaches. */
/** The shadow under each step's front line: the kit's painted size, or a share of the step. Only for a kit that ships its shadow. */
const takesShadow = (get: (id: string) => unknown) => stairsStyle(get) && takesStepShadow(dockStairLook(useStore.getState() as never));

export const stairStepShadowAuto = defineSetting<boolean>({
  id: 'door.stairStepShadowAuto',
  label: 'Auto step shadow',
  schema: z.boolean(),
  default: true,
  home: 'panel',
  control: 'switch',
  section: 'Stairs',
  visibleWhen: takesShadow,
  persist: false,
  bind: {
    read: (s) => dockStairLook(s as never).stepShadow === undefined,
    write: (_store, auto) => setStairDial('stepShadow', auto ? undefined : STEP_SHADOW_START),
  },
});

export const stairStepShadow = defineSetting<number>({
  id: 'door.stairStepShadow',
  label: 'Step shadow',
  schema: z.number().min(0).max(1),
  default: STEP_SHADOW_START,
  home: 'panel',
  control: 'slider',
  section: 'Stairs',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (get) => takesShadow(get) && get('door.stairStepShadowAuto') === false,
  persist: false,
  bind: {
    read: (s) => dockStairLook(s as never).stepShadow ?? STEP_SHADOW_START,
    write: (_store, v) => setStairDial('stepShadow', v),
  },
});

const spiralShape = (get: (id: string) => unknown) => stairsStyle(get) && get('door.stairShape') === 'spiral';

/** How far round the next spiral turns. */
export const stairSpiralSweep = defineSetting<number>({
  id: 'door.stairSpiralSweep',
  label: 'Sweep',
  schema: z.number().min(SPIRAL_SWEEP_MIN).max(SPIRAL_SWEEP_MAX),
  default: SPIRAL_SWEEP,
  home: 'panel',
  control: 'slider',
  section: 'Spiral',
  range: { min: SPIRAL_SWEEP_MIN, max: SPIRAL_SWEEP_MAX, step: 5, unit: '°' },
  visibleWhen: spiralShape,
  bind: {
    read: (s) => s.tools.settings.stairSpiralSweep ?? SPIRAL_SWEEP,
    write: (store, v) => store.getState().updateToolSettings({ stairSpiralSweep: v }),
  },
});

/** The next spiral's inner radius: a third of its outer radius (Auto), or set. */
export const stairSpiralInnerAuto = defineSetting<boolean>({
  id: 'door.stairSpiralInnerAuto',
  label: 'Auto inner radius',
  schema: z.boolean(),
  default: true,
  home: 'panel',
  control: 'switch',
  section: 'Spiral',
  visibleWhen: spiralShape,
  bind: {
    read: (s) => s.tools.settings.stairSpiralInner === undefined,
    write: (store, auto) => store.getState().updateToolSettings({ stairSpiralInner: auto ? undefined : 1 }),
  },
});

export const stairSpiralInner = defineSetting<number>({
  id: 'door.stairSpiralInner',
  label: 'Inner radius',
  schema: z.number().min(0).max(12),
  default: 1,
  home: 'panel',
  control: 'slider',
  section: 'Spiral',
  range: { min: 0, max: 12, step: 0.25, unit: 'sq' },
  visibleWhen: (get) => spiralShape(get) && get('door.stairSpiralInnerAuto') === false,
  bind: {
    read: (s) => s.tools.settings.stairSpiralInner ?? 1,
    write: (store, v) => store.getState().updateToolSettings({ stairSpiralInner: v }),
  },
});

export const stairShadeLength = defineSetting<number>({
  id: 'door.stairShadeLength',
  label: 'Shade length',
  schema: z.number().min(0).max(1),
  default: 1,
  home: 'panel',
  control: 'slider',
  section: 'Stairs',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: stairsStyle,
  persist: false,
  bind: {
    read: (s) => dockStairLook(s as never).shadeLength ?? 1,
    write: (_store, v) => setStairDial('shadeLength', v),
  },
});

/** Stairs drawn as a line or a spiral: the next one's railings, floor blend and way up (the picked one's while one is). */
const wayShape = (get: (id: string) => unknown) => stairsStyle(get) && get('door.stairShape') !== 'edge';
const nextIsSpiral = (get: (id: string) => unknown) => {
  const way = pickedStairway(useStore.getState());
  return way ? !!way.child.spiral : get('door.stairShape') === 'spiral';
};
const takesRailsNow = (get: (id: string) => unknown, spiral: boolean) => wayShape(get) && nextIsSpiral(get) === spiral && takesRails(dockStairway(useStore.getState() as never));

/** A railing switch for the next stairs: on a spiral its inner or outer side, else its left or right as drawn. */
const railSetting = (id: string, label: string, side: (spiral: Parameters<typeof spiralRailSides>[0]) => 'left' | 'right', spiral: boolean) =>
  defineSetting<boolean>({
    id: `door.${id}`,
    label,
    schema: z.boolean(),
    default: false,
    home: 'panel',
    control: 'switch',
    section: 'Stairs',
    visibleWhen: (get) => takesRailsNow(get, spiral),
    persist: false,
    bind: {
      read: (s) => {
        const d = dockStairway(s as never);
        return !!d.rails?.[side(d.spiral)];
      },
      write: (_store, on) => setRail(side(dockStairway(useStore.getState() as never).spiral), on),
    },
  });

export const stairInnerRail = railSetting('stairInnerRail', 'Inner rail', (sp) => spiralRailSides(sp).inner, true);
export const stairOuterRail = railSetting('stairOuterRail', 'Outer rail', (sp) => spiralRailSides(sp).outer, true);
export const stairLeftRail = railSetting('stairLeftRail', 'Left rail', () => 'left', false);
export const stairRightRail = railSetting('stairRightRail', 'Right rail', () => 'right', false);

/** The rail width and style show while the next stairs (or the picked ones) have a rail on. */
const railLookNow = (get: (id: string) => unknown) => {
  const d = dockStairway(useStore.getState() as never);
  return wayShape(get) && takesRails(d) && railsOn(d);
};

/** How thick the next stairs' railings are, cells, as a wall's Width; their posts scale with it. */
export const stairRailWidth = defineSetting<number>({
  id: 'door.stairRailWidth',
  label: 'Rail width',
  schema: z.number().min(RAIL_WIDTH_RANGE.min).max(RAIL_WIDTH_RANGE.max),
  default: RAIL_WIDTH_DEFAULT,
  home: 'panel',
  control: 'stepper',
  section: 'Stairs',
  range: RAIL_WIDTH_RANGE,
  visibleWhen: railLookNow,
  persist: false,
  bind: {
    read: (s) => railWidthShown(dockStairway(s as never)),
    write: (_store, v) => setRailLook({ width: v }),
  },
});

/** Whose bar and post the next stairs' railings are laid with, as pictures. */
export const stairRailStyle = defineSetting<string>({
  id: 'door.stairRailStyle',
  label: 'Rail style',
  schema: z.string(),
  default: '',
  home: 'panel',
  control: 'custom',
  section: 'Stairs',
  render: RailStyleField,
  visibleWhen: railLookNow,
  persist: false,
  bind: {
    read: (s) => railStyleShown(dockStairway(s as never)),
    write: (_store, v) => setRailLook({ style: v }),
  },
});

export const stairBlend = defineSetting<number>({
  id: 'door.stairBlend',
  label: 'Floor blend',
  schema: z.number().min(0).max(BLEND_MAX),
  default: 1,
  home: 'panel',
  control: 'slider',
  section: 'Stairs',
  range: { min: 0, max: BLEND_MAX, step: 0.5, unit: 'steps' },
  visibleWhen: wayShape,
  persist: false,
  bind: {
    read: (s) => blendOf(dockStairway(s as never)),
    write: (_store, v) => setStairwayDial('blend', v),
  },
});

/** The next stairs (or the picked ones) lead to another level: Auto cut and Shown length show only then. */
const leadsAway = (get: (id: string) => unknown) => wayShape(get) && leadsToValue(useStore.getState() as never) !== 'same';

/** How much of the next stairs leading to another level their own level shows: cut automatically, or set. */
export const stairCutAuto = defineSetting<boolean>({
  id: 'door.stairCutAuto',
  label: 'Auto cut',
  schema: z.boolean(),
  default: true,
  home: 'panel',
  control: 'switch',
  section: 'Stairs',
  visibleWhen: leadsAway,
  persist: false,
  bind: {
    read: (s) => dockStairway(s as never).shown === undefined,
    write: (_store, auto) => setShownAuto(auto),
  },
});

export const stairShown = defineSetting<number>({
  id: 'door.stairShown',
  label: 'Shown length',
  schema: z.number().min(0).max(1),
  default: SHOWN_START,
  home: 'panel',
  control: 'slider',
  section: 'Stairs',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (get) => leadsAway(get) && get('door.stairCutAuto') === false,
  persist: false,
  bind: {
    read: (s) => dockStairway(s as never).shown ?? SHOWN_START,
    write: (_store, v) => setShown(v),
  },
});

/** Goes: Down / Up, for stairs that stay on their level over level ground. */
export const stairGoes = defineSetting<'down' | 'up'>({
  id: 'door.stairGoes',
  label: 'Goes',
  schema: z.enum(['down', 'up']),
  default: 'down',
  home: 'panel',
  control: 'seg',
  section: 'Stairs',
  options: [
    { value: 'down', label: 'Down' },
    { value: 'up', label: 'Up' },
  ],
  visibleWhen: (get) => wayShape(get) && takesGoes(useStore.getState() as never),
  persist: false,
  bind: {
    read: (s) => (dockStairway(s as never).rises ? 'up' : 'down'),
    write: (_store, v) => setStairwayDial('rises', v === 'up' ? true : undefined),
  },
});

/** Where a line or spiral of stairs leads: its own level, or the level above or below. */
export const stairLeadsTo = defineSetting<LeadsTo>({
  id: 'door.stairLeadsTo',
  label: 'Leads to',
  schema: z.enum(['same', 'above', 'below']),
  default: 'same',
  home: 'dock',
  control: 'custom',
  section: 'Leads to',
  render: LeadsToControl,
  visibleWhen: (get) => stairsStyle(get) && get('door.stairShape') !== 'edge',
  persist: false,
  bind: {
    read: (s) => leadsToValue(s as never),
    write: (_store, v) => setLeadsTo(v),
  },
});

/** The angle of a door placed on open floor, degrees; a door on a wall takes the wall's. */
export const doorAngle = defineSetting<number>({
  id: 'door.angle',
  label: 'Angle',
  schema: z.number().int().min(0).max(180 - DOOR_ANGLE_STEP).multipleOf(DOOR_ANGLE_STEP),
  default: 0,
  home: 'dock',
  control: 'custom',
  section: 'Angle',
  range: { min: 0, max: 180 - DOOR_ANGLE_STEP, step: DOOR_ANGLE_STEP, unit: '°' },
  render: DoorAngleControl,
  path: 'doorAngle',
  // Stairs lie along their edge or their line: no angle of their own.
  visibleWhen: (get) => !stairsStyle(get),
});

export const doorSecret = defineSetting<boolean>({
  id: 'door.secret',
  label: 'Secret',
  schema: z.boolean(),
  default: false,
  home: 'panel',
  control: 'switch',
  section: 'New doors',
  path: 'doorSecret',
});

/** On, every click places a door free on a piece of its own, never on a wall. */
export const doorFreestanding = defineSetting<boolean>({
  id: 'door.freestanding',
  label: 'Freestanding',
  schema: z.boolean(),
  default: false,
  home: 'panel',
  control: 'switch',
  section: 'New doors',
  bind: {
    read: (s) => s.tools.settings.doorFreestanding ?? false,
    write: (store, on) => store.getState().updateToolSettings({ doorFreestanding: on }),
  },
});

const k = (text: string) => ({ text, key: true });
const t = (text: string) => ({ text });

export const doorTool = defineTool({
  id: 'door',
  label: 'Door',
  description: 'Single, double, portcullis, archway',
  icon: DoorOpen,
  // Not D: that is the Design family's own key.
  key: 'S',
  engine: ['door'],
  settings: [doorStyle, stairShape, doorWidth, stairStep, stairStepShadowAuto, stairStepShadow, stairShadeAuto, stairShade, stairShadeLength, stairInnerRail, stairOuterRail, stairLeftRail, stairRightRail, stairRailWidth, stairRailStyle, stairBlend, stairCutAuto, stairShown, stairGoes, stairSpiralSweep, stairSpiralInnerAuto, stairSpiralInner, stairLeadsTo, doorAngle, doorSecret, doorFreestanding],
  dock: [{ id: 'door.kit', caption: 'Kit', render: KitColumn }],
  // Picked stairs or a picked cave mouth show their card; anything else keeps the tool's panel.
  selectionPanel: DoorSelectionPanel,
  hint: (s) => ({
    label: 'Door',
    segments: [
      t(
        s.tools.settings.doorStairs
          ? (s.tools.settings.stairShape ?? 'edge') === 'line'
            ? 'Click the nodes of a flight · Enter or a double-click ends it · a double-click alone makes a straight one · drag a picked flight’s foot to set its length · '
            : s.tools.settings.stairShape === 'spiral'
              ? 'Drag from a spiral’s centre out to its edge · drag a picked flight’s foot to set its length · '
              : 'Click a plateau or pit edge to lay stairs down it · drag stairs along their edge · drag a picked flight’s foot to set its length · Delete removes the picked stairs · '
          : s.tools.settings.doorBare && s.tools.settings.doorStyle === 'archway' && !s.tools.settings.doorFreestanding
          ? 'Click a wall to open it · on a cliff edge it makes a cave mouth · drag a mouth along its edge · Delete removes the picked mouth · '
          : s.tools.settings.doorFreestanding
          ? 'Click anywhere to stand a door free · double-click a door opens or shuts it · '
          : 'Click a wall to hang a door · between two walls it spans the gap · on open floor it stands free · double-click a door opens or shuts it · ',
      ),
      k('Esc'),
      t(' cancel'),
    ],
  }),
});
