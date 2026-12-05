// The door card: Name, Style, State, Freestanding (or Stands, for a door across a passage), Opens to, Secret, Width, Angle, then the kit fields
// (Material, Hinge, Swing, Hinges, Jamb). Material and the hanging rows list only the door kits
// an installed pack ships the art for; with none installed they are not shown at all. Jamb shows
// for any door a cave's jamb rock closes.

import { z } from 'zod';
import { selectLayerForChild } from '@/store/selectors';
import { AddWallCommand, CompositeCommand, RemoveWallCommand, UpdateChildCommand, UpdateWallCommand } from '@/store/commands';
import type { AnyChild, Command, DoorChild } from '@/store/types';
import { resolveDoors, resolveWalls } from '@dnd/core/src/shared/wallResolve';
import { isOwnPiece, turnOwnPiece } from '@dnd/core/src/shared/doorwaySeal';
import { anchorFor, doorPlacement, doorStanding, freePiece, isFreestanding } from '@dnd/core/src/shared/freestandingDoor';
import { blockedLayerReason } from '@dnd/core/src/engine/tools/layerGuard';
import { notify } from '@dnd/ui/toast';
import { doorwayEditCommand } from '@dnd/core/src/store/doorwayCommands';
import { DOOR_ANGLE_STEP, doorAngleValue, doorStyleLabel, PLACEABLE_DOOR_STYLES } from '@dnd/core/src/engine/tools/DoorTool';
import { doorKitById, doorKitFor, doorKitOf, doorShowsHinges, isKitStyle, MAX_OPEN_ANGLE, type DoorJamb, type DoorKitId } from '@dnd/core/src/assets/doorKits';
import { defineCard, defineCardField } from '@/editor/registry/define';
import { cleanDoorName, DOOR_HINGES, DOOR_STATES, DOOR_SWINGS, doorModel, doorStyleChange, OPEN_ANGLE_STEP, swingChoice, swingValue, type DoorMaterial } from '@/editor/models/selectionModel';
import { editChildren, editKey, runEdit } from './cardWrites';
import { SELECTION_VERBS } from './verbs';
import { choiceStyle, doorDeg, doorHost, doorStyleChoice, doorStyleChoiceLabel, installedDoorKits, liveKit, state, type DoorStyleChoice } from './doorModel';
import { AngleField, MaterialField, NameField, WidthField } from './DoorFields';
import { entranceKitValue, pickedMouthDoor, pickEntranceKit, resizePickedMouthDoor } from './entranceModel';
import { EntranceKitField } from './StairsFields';

/* ── Name, style, state ────────────────────────────────── */

const name = defineCardField<'door', string>({
  id: 'card.door.name',
  label: 'Name',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'custom',
  render: NameField,
  read: (o) => o.name,
  write: (_store, ids, raw) => editChildren('Rename door', ids, (c) => {
    const next = cleanDoorName(raw, c.name);
    return next === null ? null : { name: next };
  }),
});

/** A wall door can also be a portal (it draws from pack art), so the menu offers it too. */
const STYLES: DoorStyleChoice[] = [...PLACEABLE_DOOR_STYLES, 'portal', 'opening'];

const style = defineCardField<'door', DoorStyleChoice>({
  id: 'card.door.style',
  label: 'Style',
  schema: z.enum(STYLES as [DoorStyleChoice, ...DoorStyleChoice[]]),
  default: 'single',
  home: 'card',
  control: 'select',
  options: STYLES.map((value) => ({ value, label: doorStyleChoiceLabel(value) })),
  read: (o) => doorStyleChoice(o.style, o.bare),
  // The width follows the style, and the walls around a doorway follow the width.
  // Opening is an archway flagged bare; any other choice clears the flag.
  write: (_store, ids, choice) => {
    const next = choiceStyle(choice);
    const bare = choice === 'opening' ? true : undefined;
    const cmds = ids.flatMap((id) => {
      const host = doorHost(state(), id);
      if (!host || doorStyleChoice(host.door.style, host.door.bare) === choice) return [];
      const { after } = doorStyleChange(host.door, next, host.room, bare);
      const cmd = doorwayEditCommand('Door style', host.layer, id, { style: host.door.style, bare: host.door.bare }, { style: next, bare }, {
        width: (after as Partial<DoorChild>).width,
      });
      return cmd ? [cmd] : [];
    });
    runEdit('Door style', cmds);
  },
});

const doorState = defineCardField<'door', DoorChild['state']>({
  id: 'card.door.state',
  label: 'State',
  schema: z.enum(['closed', 'open', 'locked']),
  default: 'closed',
  home: 'card',
  control: 'seg',
  options: DOOR_STATES,
  // An archway cannot be shut, so it has no state to set.
  visibleWhen: (o) => o.style !== 'archway',
  read: (o) => o.state,
  write: (_store, ids, next) => editChildren('Door state', ids, (c) => (c.childType === 'door' ? { state: next } : null)),
});

/** The fields a conversion rewrites, as they stand, for undo. */
const placeOf = (d: DoorChild): Partial<AnyChild> =>
  ({ wallId: d.wallId, position: d.position, angle: d.angle, freestanding: d.freestanding }) as Partial<AnyChild>;

/** On: the door leaves its wall for a piece of its own. */
function standFree(layerId: string, door: DoorChild, at: { position: [number, number]; angle: number }, look: Parameters<typeof freePiece>[3]): Command {
  const piece = { ...freePiece(at.position, at.angle, door.width, look), id: crypto.randomUUID() };
  return new CompositeCommand('Stand door free', [
    new AddWallCommand('Stand door free', layerId, piece),
    new UpdateChildCommand('Stand door free', layerId, door.id, placeOf(door), {
      wallId: piece.id,
      position: at.position,
      angle: at.angle,
      freestanding: true,
    } as Partial<AnyChild>),
  ]);
}

/**
 * Freestanding, both ways, each door one step. On, the door stands where it is on a piece of
 * its own; off, it hangs on the nearest wall within one cell and its piece goes, and with no
 * wall there it stays free and the hint says so.
 */
const freestanding = defineCardField<'door', boolean>({
  id: 'card.door.freestanding',
  label: 'Freestanding',
  schema: z.boolean(),
  default: false,
  home: 'card',
  control: 'switch',
  // A door across a passage says so instead (`stands`).
  visibleWhen: (o) => !acrossPassage(o),
  read: (o) => {
    const layer = selectLayerForChild(state(), o.id);
    return !!layer && isFreestanding(layer, o);
  },
  write: (_store, ids, on) => {
    const st = state();
    const cmds: Command[] = [];
    let refused = false;
    for (const id of ids) {
      const layer = selectLayerForChild(st, id);
      const door = layer?.children.find((c): c is DoorChild => c.id === id && c.childType === 'door');
      if (!layer || !door || isFreestanding(layer, door) === on || blockedLayerReason(layer)) continue;
      if (on) {
        const { wallType, wallDirection } = st.tools.settings;
        cmds.push(standFree(layer.id, door, doorPlacement(layer, door), { wallType, direction: wallDirection, color: layer.style.wallColor }));
        continue;
      }
      const to = anchorFor(layer, door);
      if (!to) {
        refused = true;
        continue;
      }
      // The piece goes with the door unless another door hangs on it too.
      const own = isOwnPiece(layer, id);
      const shared = own && layer.children.some((c) => c.childType === 'door' && c.id !== id && c.wallId === own.id);
      cmds.push(
        new CompositeCommand('Anchor door', [
          new UpdateChildCommand('Anchor door', layer.id, id, placeOf(door), { ...to, freestanding: undefined } as Partial<AnyChild>),
          ...(own && !shared ? [new RemoveWallCommand(layer.id, own.id)] : []),
        ]),
      );
    }
    if (refused && cmds.length === 0) notify.warning('No wall within one cell to hang the door on');
    runEdit(on ? 'Stand door free' : 'Anchor door', cmds);
  },
});

/** Whether the door stands across a passage: on its own piece, both ends joined (`doorStanding`). */
function acrossPassage(o: DoorChild): boolean {
  const layer = selectLayerForChild(state(), o.id);
  return !!layer && doorStanding(layer, o) === 'passage';
}

/** A door across a passage, read-only: it and its piece close the passage, so there is no wall to anchor it to. */
const stands = defineCardField<'door', string>({
  id: 'card.door.stands',
  label: 'Stands',
  schema: z.string(),
  default: '',
  home: 'card',
  control: 'readout',
  visibleWhen: acrossPassage,
  read: () => 'Across a passage',
  write: () => {},
});

const opensTo = defineCardField<'door', number>({
  id: 'card.door.opensTo',
  label: 'Opens to',
  schema: z.number().min(0).max(MAX_OPEN_ANGLE),
  default: 90,
  home: 'card',
  control: 'slider',
  range: { min: 0, max: MAX_OPEN_ANGLE, step: OPEN_ANGLE_STEP, unit: '°' },
  visibleWhen: (o) => o.style !== 'archway' && liveKit(o) !== null,
  read: (o) => {
    const host = doorHost(state(), o.id);
    return doorModel(o, host?.room ?? Infinity, host?.wallSetId).kit?.openAngle ?? 90;
  },
  write: (_store, ids, v) => editChildren('Door opening', ids, () => ({ openAngle: v }), editKey('door.opensTo', ids)),
});

const secret = defineCardField<'door', boolean>({
  id: 'card.door.secret',
  label: 'Secret',
  schema: z.boolean(),
  default: false,
  home: 'card',
  control: 'switch',
  read: (o) => o.isSecret,
  write: (_store, ids, on) => editChildren(on ? 'Make door secret' : 'Make door plain', ids, () => ({ isSecret: on })),
});

/* ── Width and angle ───────────────────────────────────── */

const width = defineCardField<'door', number>({
  id: 'card.door.width',
  label: 'Width',
  schema: z.number().positive(),
  default: 1,
  home: 'card',
  control: 'custom',
  render: WidthField,
  // The width the door has where it stands: a door on its own piece no wider than the piece,
  // whatever it stores (resolveDoors).
  read: (o) => {
    const layer = selectLayerForChild(state(), o.id);
    const r = layer ? resolveDoors(layer, resolveWalls(layer)).find((x) => x.door.id === o.id) : undefined;
    return r?.door.width ?? o.width;
  },
  // Each tick is computed from the layer as it stands, and the drag folds into one step. An Opening
  // in rock with mouth pieces takes the width of the rock's nearest.
  write: (_store, ids, w) => {
    if (resizePickedMouthDoor(ids, w)) return;
    const cmds = ids.flatMap((id) => {
      const host = doorHost(state(), id);
      const cmd = host ? doorwayEditCommand('Door width', host.layer, id, {}, {}, { width: w }) : null;
      return cmd ? [cmd] : [];
    });
    runEdit('Door width', cmds, editKey('door.width', ids));
  },
});

const angle = defineCardField<'door', number>({
  id: 'card.door.angle',
  label: 'Angle',
  schema: z.number().min(0).max(180 - DOOR_ANGLE_STEP),
  default: 0,
  home: 'card',
  control: 'custom',
  render: AngleField,
  read: (o) => {
    const layer = selectLayerForChild(state(), o.id);
    const r = layer ? resolveDoors(layer, resolveWalls(layer)).find((x) => x.door.id === o.id) : undefined;
    return doorDeg(r?.angle ?? 0);
  },
  // Its piece of wall turns about the door's centre, with the door, as one step.
  write: (_store, ids, deg) => {
    const cmds = ids.flatMap((id) => {
      const layer = selectLayerForChild(state(), id);
      const door = layer?.children.find((c): c is DoorChild => c.id === id && c.childType === 'door');
      const turn = layer && turnOwnPiece(layer, id, (doorAngleValue(deg) * Math.PI) / 180);
      if (!layer || !door || !turn) return [];
      return [
        new CompositeCommand('Turn door', [
          new UpdateWallCommand(layer.id, turn.wallId, { points: turn.before }, { points: turn.after }),
          new UpdateChildCommand('Turn door', layer.id, id, { angle: door.angle, position: door.position } as Partial<AnyChild>, turn.door as Partial<AnyChild>),
        ]),
      ];
    });
    runEdit('Turn door', cmds);
  },
});

/* ── Kit ───────────────────────────────────────────────── */

const material = defineCardField<'door', string>({
  id: 'card.door.material',
  label: 'Material',
  schema: z.string().min(1),
  default: 'auto',
  home: 'card',
  control: 'custom',
  section: 'Kit',
  render: MaterialField,
  visibleWhen: (o) => isKitStyle(o.style) && installedDoorKits().length > 0,
  read: (o) => (doorKitById(o.kit) ? (o.kit as string) : 'auto'),
  write: (_store, ids, v) =>
    editChildren('Door material', ids, (c) =>
      c.childType === 'door' ? { kit: v === 'auto' ? undefined : (v as DoorMaterial as DoorKitId) } : null,
    ),
});

const hinge = defineCardField<'door', 'start' | 'end'>({
  id: 'card.door.hinge',
  label: 'Hinge',
  schema: z.enum(['start', 'end']),
  default: 'start',
  home: 'card',
  control: 'seg',
  section: 'Kit',
  options: DOOR_HINGES.map(({ value, label }) => ({ value, label })),
  // A double hangs on both edges, so only a single has a hinge side.
  visibleWhen: (o) => o.style === 'single' && liveKit(o) !== null,
  read: (o) => o.hinge ?? 'start',
  write: (_store, ids, v) => editChildren('Door hinge', ids, (c) => (c.childType === 'door' ? { hinge: v } : null)),
});

const swing = defineCardField<'door', 'normal' | 'reversed'>({
  id: 'card.door.swing',
  label: 'Swing',
  schema: z.enum(['normal', 'reversed']),
  default: 'normal',
  home: 'card',
  control: 'seg',
  section: 'Kit',
  options: DOOR_SWINGS.map(({ value, label }) => ({ value, label })),
  visibleWhen: (o) => liveKit(o) !== null,
  read: (o) => swingChoice(o.swing === -1 ? -1 : 1),
  write: (_store, ids, v) => editChildren('Door swing', ids, (c) => (c.childType === 'door' ? { swing: swingValue(v) } : null)),
});

const hinges = defineCardField<'door', boolean>({
  id: 'card.door.hinges',
  label: 'Hinges',
  schema: z.boolean(),
  default: true,
  home: 'card',
  control: 'switch',
  section: 'Kit',
  visibleWhen: (o) => liveKit(o) !== null,
  read: (o) => doorShowsHinges(o, doorKitById(liveKit(o) ?? undefined)),
  write: (_store, ids, on) => editChildren(on ? 'Show hinges' : 'Hide hinges', ids, () => ({ hinges: on })),
});

/** An Opening in rock whose kit has mouth pieces: which of them lies across it, as pictures. */
const mouth = defineCardField<'door', string>({
  id: 'card.door.mouth',
  label: 'Mouth',
  schema: z.string(),
  default: '0',
  home: 'card',
  control: 'custom',
  section: 'Kit',
  render: EntranceKitField,
  visibleWhen: (o) => o.bare === true && pickedMouthDoor(state())?.door.id === o.id,
  read: () => entranceKitValue(state()),
  write: (_store, _ids, value) => pickEntranceKit(value),
});

const JAMBS: { value: DoorJamb; label: string }[] = [
  { value: 'fit', label: 'Fitted' },
  { value: 'one', label: 'One rock' },
  { value: 'none', label: 'None' },
];

/** Whether a cave's jamb rock closes this door's opening: a cave kit door, or any other style in a cave wall. */
function hasCaveJamb(o: DoorChild): boolean {
  const host = doorHost(state(), o.id);
  const kit = isKitStyle(o.style) ? doorKitOf(o, host?.wallSetId) : doorKitFor(host?.wallSetId);
  return kit?.jamb.kind === 'art';
}

const jamb = defineCardField<'door', DoorJamb>({
  id: 'card.door.jamb',
  label: 'Jamb',
  schema: z.enum(['fit', 'one', 'none']),
  default: 'fit',
  home: 'card',
  control: 'seg',
  section: 'Kit',
  options: JAMBS,
  visibleWhen: hasCaveJamb,
  read: (o) => o.jamb ?? 'fit',
  write: (_store, ids, v) =>
    editChildren('Door jamb', ids, (c) => (c.childType === 'door' ? { jamb: v === 'fit' ? undefined : v } : null)),
});

export const doorCard = defineCard<'door'>({
  kind: 'door',
  title: (o) => o.name || doorStyleLabel(o.style),
  // A door rides its wall: it is not flipped, turned or copied on its own (cardActions).
  verbs: SELECTION_VERBS,
  fields: [name, style, doorState, freestanding, stands, opensTo, secret, width, angle, material, hinge, swing, hinges, mouth, jamb],
});
