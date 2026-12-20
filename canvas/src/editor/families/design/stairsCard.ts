// The stairs card, for a flight the Door tool picked on a plateau's or pit's edge: Kit, Width,
// Length, Step size, Step shadow, Shade and Shade length, and Delete, which takes the flight off and closes
// the cliff again.

import { Trash2 } from 'lucide-react';
import { z } from 'zod';
import type { StairSpan } from '@/store/types';
import { defineCard, defineCardField } from '@/editor/registry/define';
import type { Verb } from '@/editor/registry/types';
import { DOOR_WIDTH_MAX } from '@/editor/models/selectionModel';
import { DEFAULT_STAIRS, deletePickedStairs, pickStairKit, resizePickedStairs, setFlightLength, setStairDial, STEP_SHADOW_START, stepShown, takesStepShadow } from './stairsModel';
import { STEP_MAX, STEP_MIN } from '@dnd/core/src/shared/flights';
import { useStore } from '@/store/store';
import { stairFlights } from '@dnd/core/src/shared/plateaus';
import { stairsPick } from '@dnd/core/src/store/selectionResolve';
import { StairKitField } from './StairsFields';

const kit = defineCardField<'stairs', string>({
  id: 'card.stairs.kit',
  label: 'Kit',
  schema: z.string(),
  default: DEFAULT_STAIRS,
  home: 'card',
  control: 'custom',
  render: StairKitField,
  read: (o: StairSpan) => o.kit ?? DEFAULT_STAIRS,
  write: (_store, _ids, value) => pickStairKit(value),
});

const width = defineCardField<'stairs', number>({
  id: 'card.stairs.width',
  label: 'Width',
  schema: z.number().int().min(1).max(DOOR_WIDTH_MAX),
  default: 1,
  home: 'card',
  control: 'stepper',
  range: { min: 1, max: DOOR_WIDTH_MAX, step: 1, unit: 'sq' },
  read: (o: StairSpan) => Math.round(o.to - o.from),
  write: (_store, ids, value) => resizePickedStairs(ids, value),
});

/** How far the picked span runs down from its edge: its own length, else its drop. */
function spanLength(o: StairSpan): number {
  const s = useStore.getState();
  const pick = s.selection.selectedIds.map((id) => stairsPick(s, id)).find((p) => p?.span.id === o.id);
  const flight = pick && stairFlights(pick.layer).find((f) => f.plateau.id === pick.plateau.id && f.span.id === o.id);
  return Math.round((flight?.length ?? o.length ?? 1) * 10) / 10;
}

const length = defineCardField<'stairs', number>({
  id: 'card.stairs.length',
  label: 'Length',
  schema: z.number().min(0.5).max(40),
  default: 1,
  home: 'card',
  control: 'stepper',
  range: { min: 0.5, max: 40, step: 0.5, unit: 'sq' },
  read: spanLength,
  write: (_store, _ids, value) => setFlightLength(value),
});

const step = defineCardField<'stairs', number>({
  id: 'card.stairs.step',
  label: 'Step size',
  schema: z.number().min(STEP_MIN).max(STEP_MAX),
  default: 0.2,
  home: 'card',
  control: 'slider',
  range: { min: STEP_MIN, max: STEP_MAX, step: 0.05, unit: 'sq' },
  read: (o: StairSpan) => stepShown(o),
  write: (_store, _ids, value) => setStairDial('step', value),
});

const shadeAuto = defineCardField<'stairs', boolean>({
  id: 'card.stairs.shadeAuto',
  label: 'Auto shade',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  read: (o: StairSpan) => o.shade === undefined,
  write: (_store, _ids, auto) => setStairDial('shade', auto ? undefined : 0.45),
});

const shade = defineCardField<'stairs', number>({
  id: 'card.stairs.shade',
  label: 'Shade',
  schema: z.number().min(0).max(1),
  default: 0.45,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (o: StairSpan) => o.shade !== undefined,
  read: (o: StairSpan) => o.shade ?? 0.45,
  write: (_store, _ids, value) => setStairDial('shade', value),
});

const shadeLength = defineCardField<'stairs', number>({
  id: 'card.stairs.shadeLength',
  label: 'Shade length',
  schema: z.number().min(0).max(1),
  default: 1,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  read: (o: StairSpan) => o.shadeLength ?? 1,
  write: (_store, _ids, value) => setStairDial('shadeLength', value),
});

const stepShadowAuto = defineCardField<'stairs', boolean>({
  id: 'card.stairs.stepShadowAuto',
  label: 'Auto step shadow',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  visibleWhen: (o: StairSpan) => takesStepShadow(o),
  read: (o: StairSpan) => o.stepShadow === undefined,
  write: (_store, _ids, auto) => setStairDial('stepShadow', auto ? undefined : STEP_SHADOW_START),
});

const stepShadow = defineCardField<'stairs', number>({
  id: 'card.stairs.stepShadow',
  label: 'Step shadow',
  schema: z.number().min(0).max(1),
  default: STEP_SHADOW_START,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: 1, step: 0.05, unit: '%' },
  visibleWhen: (o: StairSpan) => takesStepShadow(o) && o.stepShadow !== undefined,
  read: (o: StairSpan) => o.stepShadow ?? STEP_SHADOW_START,
  write: (_store, _ids, value) => setStairDial('stepShadow', value),
});

const deleteStairs: Verb = {
  id: 'delete',
  label: 'Delete',
  icon: Trash2,
  danger: true,
  run: (store) => deletePickedStairs(store.getState().selection.selectedIds),
};

export const stairsCard = defineCard<'stairs'>({
  kind: 'stairs',
  title: () => 'Stairs',
  verbs: [deleteStairs],
  fields: [kit, width, length, step, stepShadowAuto, stepShadow, shadeAuto, shade, shadeLength],
});
