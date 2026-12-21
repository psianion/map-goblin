// The card for stairs drawn as a line: Kit, Width, a spiral's Inner radius and Sweep, Step size
// (or "By hand" with Reset steps), Step shadow, Shade, Shade length, its railings (Inner and Outer
// rail on a spiral, else Left and Right rail; Rail width and Rail style while one is on), Floor blend, Leads to, Auto cut, Shown
// length and Continue up (leading to another level), Goes, Length and Curve, with Flip, Edit nodes, Continue up
// and Delete on its action row. Every row writes the
// picked flight (and its other end on the level it leads to, which the store keeps in step).

import { ArrowUpDown, ChevronsUp, Trash2 } from 'lucide-react';
import { z } from 'zod';
import type { StairwayChild } from '@/store/types';
import { defineCard, defineCardField } from '@/editor/registry/define';
import type { Verb } from '@/editor/registry/types';
import { DOOR_WIDTH_MAX } from '@/editor/models/selectionModel';
import { BLEND_MAX, blendOf, SPIRAL_SWEEP, SPIRAL_SWEEP_MAX, SPIRAL_SWEEP_MIN, STEP_MAX, STEP_MIN } from '@dnd/core/src/shared/flights';
import { useStore } from '@/store/store';
import { nodeModeVerb } from './verbs';
import { editChildren, editKey } from './cardWrites';
import {
  canContinueUp,
  continuePickedStairsUp,
  DEFAULT_STAIRS,
  deletePickedStairway,
  flipPickedStairway,
  handSet,
  pickedStairway,
  pickStairKit,
  RAIL_WIDTH_DEFAULT,
  RAIL_WIDTH_RANGE,
  railStyleShown,
  railsOn,
  railWidthShown,
  setFlightLength,
  setLeadsTo,
  setRail,
  setRailLook,
  setShown,
  setShownAuto,
  setSpiral,
  setStairDial,
  setStairwayDial,
  spiralRailSides,
  stairwayLength,
  STEP_SHADOW_START,
  stepShown,
  takesContinueUp,
  takesGoes,
  takesRails,
  takesStepShadow,
  widthPatch,
  type LeadsTo,
} from './stairsModel';
import { ContinueUpField, LeadsToControl, RailStyleField, StairKitField, StepsByHandField } from './StairsFields';

const patchWays = (label: string, ids: readonly string[], patch: Partial<StairwayChild>, coalesce?: string) =>
  editChildren(label, ids, (c) => (c.childType === 'stairway' ? patch : null), coalesce);

const kit = defineCardField<'stairway', string>({
  id: 'card.stairway.kit',
  label: 'Kit',
  schema: z.string(),
  default: DEFAULT_STAIRS,
  home: 'card',
  control: 'custom',
  render: StairKitField,
  read: (o) => o.kit ?? DEFAULT_STAIRS,
  write: (_store, _ids, value) => pickStairKit(value),
});

const width = defineCardField<'stairway', number>({
  id: 'card.stairway.width',
  label: 'Width',
  schema: z.number().min(0.5).max(DOOR_WIDTH_MAX),
  default: 2,
  home: 'card',
  control: 'stepper',
  range: { min: 0.5, max: DOOR_WIDTH_MAX, step: 0.5, unit: 'sq' },
  read: (o) => Math.round(o.width * 10) / 10,
  // A spiral's nodes follow its width: they are made from its settings.
  write: (_store, ids, value) => editChildren('Stairs width', ids, (c) => (c.childType === 'stairway' ? widthPatch(c, value) : null)),
});

const step = defineCardField<'stairway', number>({
  id: 'card.stairway.step',
  label: 'Step size',
  schema: z.number().min(STEP_MIN).max(STEP_MAX),
  default: 0.2,
  home: 'card',
  control: 'slider',
  range: { min: STEP_MIN, max: STEP_MAX, step: 0.05, unit: 'sq' },
  read: (o) => stepShown(o),
  write: (_store, _ids, value) => setStairDial('step', value),
  visibleWhen: (o) => !handSet(o),
});

/** Steps set by hand fix their count: Step size reads "By hand", with Reset steps. */
const byHand = defineCardField<'stairway', boolean>({
  id: 'card.stairway.byHand',
  label: 'Step size',
  schema: z.boolean(),
  default: false,
  home: 'card',
  control: 'custom',
  render: StepsByHandField,
  visibleWhen: (o) => handSet(o),
  read: (o) => handSet(o),
  write: () => {},
});

const stepShadowAuto = defineCardField<'stairway', boolean>({
  id: 'card.stairway.stepShadowAuto',
  label: 'Auto step shadow',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  visibleWhen: (o) => takesStepShadow(o),
  read: (o) => o.stepShadow === undefined,
  write: (_store, _ids, auto) => setStairDial('stepShadow', auto ? undefined : STEP_SHADOW_START),
});

const stepShadow = defineCardField<'stairway', number>({
  id: 'card.stairway.stepShadow',
  label: 'Step shadow',
  schema: z.number().min(0).max(1),
  default: STEP_SHADOW_START,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (o) => takesStepShadow(o) && o.stepShadow !== undefined,
  read: (o) => o.stepShadow ?? STEP_SHADOW_START,
  write: (_store, _ids, value) => setStairDial('stepShadow', value),
});

const innerRadius = defineCardField<'stairway', number>({
  id: 'card.stairway.inner',
  label: 'Inner radius',
  schema: z.number().min(0).max(40),
  default: 1,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 12, step: 0.25, unit: 'sq' },
  visibleWhen: (o) => !!o.spiral,
  read: (o) => Math.round((o.spiral?.inner ?? 0) * 100) / 100,
  write: (_store, _ids, value) => setSpiral({ inner: value }),
});

const sweep = defineCardField<'stairway', number>({
  id: 'card.stairway.sweep',
  label: 'Sweep',
  schema: z.number().min(SPIRAL_SWEEP_MIN).max(SPIRAL_SWEEP_MAX),
  default: SPIRAL_SWEEP,
  home: 'card',
  control: 'slider',
  range: { min: SPIRAL_SWEEP_MIN, max: SPIRAL_SWEEP_MAX, step: 5, unit: '°' },
  visibleWhen: (o) => !!o.spiral,
  read: (o) => Math.abs(o.spiral?.sweep ?? SPIRAL_SWEEP),
  write: (_store, _ids, value) => setSpiral({ sweep: value }),
});

const shadeAuto = defineCardField<'stairway', boolean>({
  id: 'card.stairway.shadeAuto',
  label: 'Auto shade',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  read: (o) => o.shade === undefined,
  write: (_store, _ids, auto) => setStairDial('shade', auto ? undefined : 0.45),
});

const shade = defineCardField<'stairway', number>({
  id: 'card.stairway.shade',
  label: 'Shade',
  schema: z.number().min(0).max(1),
  default: 0.45,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (o) => o.shade !== undefined,
  read: (o) => o.shade ?? 0.45,
  write: (_store, _ids, value) => setStairDial('shade', value),
});

const shadeLength = defineCardField<'stairway', number>({
  id: 'card.stairway.shadeLength',
  label: 'Shade length',
  schema: z.number().min(0).max(1),
  default: 1,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  read: (o) => o.shadeLength ?? 1,
  write: (_store, _ids, value) => setStairDial('shadeLength', value),
});

/** A railing switch: on a spiral its inner or outer side, else its left or right as drawn; only with a kit that has a railing. */
const railField = (id: string, label: string, side: (o: StairwayChild) => 'left' | 'right', spiral: boolean) =>
  defineCardField<'stairway', boolean>({
    id: `card.stairway.${id}`,
    label,
    schema: z.boolean(),
    default: false,
    home: 'card',
    control: 'switch',
    visibleWhen: (o) => !!o.spiral === spiral && takesRails(o),
    read: (o) => !!o.rails?.[side(o)],
    write: (_store, _ids, on) => {
      const o = pickedStairway(useStore.getState())?.child;
      if (o) setRail(side(o), on);
    },
  });

const innerRail = railField('innerRail', 'Inner rail', (o) => spiralRailSides(o.spiral).inner, true);
const outerRail = railField('outerRail', 'Outer rail', (o) => spiralRailSides(o.spiral).outer, true);
const leftRail = railField('leftRail', 'Left rail', () => 'left', false);
const rightRail = railField('rightRail', 'Right rail', () => 'right', false);

/** How thick its railings' bar is, cells: as a wall's Width; its posts scale with it. Only while a rail is on. */
const railWidth = defineCardField<'stairway', number>({
  id: 'card.stairway.railWidth',
  label: 'Rail width',
  schema: z.number().min(RAIL_WIDTH_RANGE.min).max(RAIL_WIDTH_RANGE.max),
  default: RAIL_WIDTH_DEFAULT,
  home: 'card',
  control: 'stepper',
  range: RAIL_WIDTH_RANGE,
  visibleWhen: (o) => takesRails(o) && railsOn(o),
  read: (o) => railWidthShown(o),
  write: (_store, _ids, value) => setRailLook({ width: value }),
});

/** Whose bar and post its railings are laid with, as pictures. Only while a rail is on. */
const railStyle = defineCardField<'stairway', string>({
  id: 'card.stairway.railStyle',
  label: 'Rail style',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  render: RailStyleField,
  visibleWhen: (o) => takesRails(o) && railsOn(o),
  read: (o) => railStyleShown(o),
  write: (_store, _ids, value) => setRailLook({ style: value }),
});

const blend = defineCardField<'stairway', number>({
  id: 'card.stairway.blend',
  label: 'Floor blend',
  schema: z.number().min(0).max(BLEND_MAX),
  default: 1,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: BLEND_MAX, step: 0.5, unit: 'steps' },
  read: (o) => blendOf(o),
  write: (_store, _ids, value) => setStairwayDial('blend', value),
});

const goes = defineCardField<'stairway', 'down' | 'up'>({
  id: 'card.stairway.goes',
  label: 'Goes',
  schema: z.enum(['down', 'up']),
  default: 'down',
  home: 'card',
  control: 'seg',
  options: [
    { value: 'down', label: 'Down' },
    { value: 'up', label: 'Up' },
  ],
  visibleWhen: () => takesGoes(useStore.getState() as never),
  read: (o) => (o.rises ? 'up' : 'down'),
  write: (_store, _ids, value) => setStairwayDial('rises', value === 'up' ? true : undefined),
});

const leadsTo = defineCardField<'stairway', LeadsTo>({
  id: 'card.stairway.leadsTo',
  label: 'Leads to',
  schema: z.enum(['same', 'above', 'below']),
  default: 'same',
  home: 'card',
  control: 'custom',
  render: LeadsToControl,
  read: () => 'same',
  write: (_store, _ids, value) => setLeadsTo(value),
});

/** Stairs leading to another level: cut automatically where a flight going the other way overlaps them on this level, or shown as long as set. */
const cutAuto = defineCardField<'stairway', boolean>({
  id: 'card.stairway.cutAuto',
  label: 'Auto cut',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  visibleWhen: (o) => !!o.toLevelId,
  read: (o) => o.shown === undefined,
  write: (_store, _ids, auto) => setShownAuto(auto),
});

/** Stairs leading to another level: the next flight of the stairwell, from either end. */
const nextFlight = defineCardField<'stairway', boolean>({
  id: 'card.stairway.nextFlight',
  label: 'Stairwell',
  schema: z.boolean(),
  default: false,
  home: 'card',
  control: 'custom',
  render: ContinueUpField,
  visibleWhen: (o) => !!o.toLevelId,
  read: () => false,
  write: () => {},
});

/** How much of the flight this level shows, from the end on this level; never less than one step. */
const shown = defineCardField<'stairway', number>({
  id: 'card.stairway.shown',
  label: 'Shown length',
  schema: z.number().min(0).max(1),
  default: 1,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (o) => !!o.toLevelId && o.shown !== undefined,
  read: (o) => o.shown ?? 1,
  write: (_store, _ids, value) => setShown(value),
});

const length = defineCardField<'stairway', number>({
  id: 'card.stairway.length',
  label: 'Length',
  schema: z.number().min(0.5).max(100),
  default: 2,
  home: 'card',
  control: 'stepper',
  range: { min: 0.5, max: 100, step: 0.5, unit: 'sq' },
  read: (o) => Math.round(stairwayLength(o) * 10) / 10,
  write: (_store, _ids, value) => setFlightLength(value),
  // A spiral's length is its sweep.
  visibleWhen: (o) => !o.spiral,
});

const curve = defineCardField<'stairway', boolean>({
  id: 'card.stairway.curve',
  label: 'Curve',
  schema: z.boolean(),
  default: false,
  home: 'card',
  control: 'switch',
  read: (o) => o.curve,
  write: (_store, ids, value) => patchWays('Stairs curve', ids, { curve: value }, editKey('stairway.curve', ids)),
  // A spiral is always round.
  visibleWhen: (o) => !o.spiral,
});

const flip: Verb = {
  id: 'flipStairs',
  label: 'Flip',
  icon: ArrowUpDown,
  run: () => flipPickedStairway(),
};

/** On a flight between floors, from either end: the next flight up, on the same line, to the level above its upper end. */
const continueUp: Verb = {
  id: 'continueStairsUp',
  label: 'Continue up',
  icon: ChevronsUp,
  when: (s) => takesContinueUp(s as never),
  disabled: (s) => !canContinueUp(s as never),
  disabledHint: 'Add a level above first',
  run: () => continuePickedStairsUp(),
};

const deleteStairs: Verb = {
  id: 'delete',
  label: 'Delete',
  icon: Trash2,
  danger: true,
  run: () => deletePickedStairway(),
};

export const stairwayCard = defineCard<'stairway'>({
  kind: 'stairway',
  title: (o) => o.name || 'Stairs',
  verbs: [nodeModeVerb, flip, continueUp, deleteStairs],
  fields: [kit, width, innerRadius, sweep, step, byHand, stepShadowAuto, stepShadow, shadeAuto, shade, shadeLength, innerRail, outerRail, leftRail, rightRail, railWidth, railStyle, blend, leadsTo, cutAuto, shown, nextFlight, goes, length, curve],
});
