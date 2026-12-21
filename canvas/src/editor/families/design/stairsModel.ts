// The stair kits the installed packs ship, as the Door tool's Kit column and the stairs card show
// them, and the writes that change picked stairs: a span on a plateau's edge or stairs drawn as a
// line. Every write goes to the picked flight, else to the next one drawn.

import { useStore } from '@/store/store';
import type { DungeonLayer, MapBuilderStore, StairLook, StairSpan, StairSpiral, StairwayChild } from '@/store/types';
import { RemoveChildCommand, UpdateChildCommand } from '@/store/commands';
import { undoManager } from '@/store/undoManager';
import { stairsPick, type StairsPick } from '@dnd/core/src/store/selectionResolve';
import { barThickness, kitHasRails, kitHasStepShadow, kitStep, packStairKits, railKitFor, railKits, stairKitFor, STONE_STAIRS, type StairKit } from '@dnd/core/src/assets/stairKits';
import { resizeStairs } from '@dnd/core/src/shared/stairPlace';
import { groundAt } from '@dnd/core/src/shared/plateaus';
import { SPIRAL_MIN_WIDTH, SPIRAL_SWEEP_MAX, SPIRAL_SWEEP_MIN, spiralNodes, stairwayShape, stepOf, takesRises } from '@dnd/core/src/shared/flights';
import { levelOf } from '@dnd/core/src/shared/lookScope';
import { continueUpCommand, levelToward, stairwayLeadsTo, stairwayLevelCommand } from '@dnd/core/src/store/stairwayCommands';
import { stairwayFlightOn } from '@dnd/core/src/engine/stairs/resolvedFlight';
import { effectiveContours } from '@dnd/core/src/engine/tools/childTransform';
import { notify } from '@dnd/ui/toast';
import { editKey, runEdit } from './cardWrites';
import type { Swatch } from '@/editor/SwatchPicker';

/** The Kit value for the packs' default kit: a span that names none. */
export const DEFAULT_STAIRS = 'default';

/** A kit's picture: its one-cell, one-cell-run piece where it has one. */
const artOf = (kit: StairKit | null): string | undefined => (kit ? (kit.pieces.find((p) => p.wide === 1 && p.run === 1) ?? kit.pieces[0])?.entryId : undefined);

/**
 * The stair kit tiles: the default kit (the overlay), Stone (the stone kit of the cliff's colour,
 * `cliffArt`), then every other kit. None with no kit installed.
 */
export function stairKitSwatches(cliffArt: string | undefined): Swatch[] {
  const kits = packStairKits();
  if (kits.length === 0) return [];
  const fallback = stairKitFor(undefined, undefined);
  const stone = stairKitFor(STONE_STAIRS, cliffArt);
  return [
    { value: DEFAULT_STAIRS, label: fallback!.label, art: artOf(fallback) },
    ...(stone ? [{ value: STONE_STAIRS, label: 'Stone', title: `Stone in the cliff's colour (${stone.label})`, art: artOf(stone) }] : []),
    ...kits.filter((k) => k !== fallback).map((k) => ({ value: k.id, label: k.label, art: artOf(k) })),
  ];
}

/** The picked flight of stairs, if one is. */
export const pickedStairs = (s: Pick<MapBuilderStore, 'layers' | 'selection'>) => (s.selection.selectedIds.length === 1 ? stairsPick(s, s.selection.selectedIds[0]) : null);

/** Writes `change` to the stairs `ids` name, one undo step; a change that is null leaves them. */
export function editStairs(label: string, ids: readonly string[], change: (span: StairSpan, plateauEdgeArt: string | undefined) => StairSpan | null): void {
  const pick = ids.length === 1 ? stairsPick(useStore.getState(), ids[0]) : null;
  if (!pick) return;
  const next = change(pick.span, pick.plateau.edgeArt);
  if (!next) return;
  const stairs = (pick.plateau.stairs ?? []).map((s) => (s.id === pick.span.id ? next : s));
  undoManager.execute(new UpdateChildCommand(label, pick.layer.id, pick.plateau.id, { stairs: pick.plateau.stairs }, { stairs }));
}

/** A kit picked for stairs: the default clears it; Stone is taken as the stone kit of the cliff's colour. */
export function stairKitValue(value: string, cliffArt: string | undefined): string | undefined {
  if (value === DEFAULT_STAIRS) return undefined;
  return value === STONE_STAIRS ? stairKitFor(STONE_STAIRS, cliffArt)?.id : value;
}

/** The picked stairs' kit, or with none picked the kit the next stairs are laid with. */
export function pickStairKit(value: string): void {
  const s = useStore.getState() as MapBuilderStore;
  const pick = pickedStairs(s);
  const way = pick ? null : pickedStairway(s);
  if (way) {
    const kit = stairKitValue(value, undefined);
    undoManager.execute(new UpdateChildCommand('Stairs kit', way.layerId, way.child.id, { kit: way.child.kit }, { kit }));
    return;
  }
  if (!pick) {
    s.updateToolSettings({ stairKit: value === DEFAULT_STAIRS ? undefined : value });
    return;
  }
  editStairs('Stairs kit', s.selection.selectedIds, (span, art) => {
    const kit = stairKitValue(value, art);
    const next: StairSpan = { ...span };
    if (kit) next.kit = kit;
    else delete next.kit;
    return next;
  });
}

/** The picked stairs made `width` cells wide, where the edge and the stairs beside them allow. */
export function resizePickedStairs(ids: readonly string[], width: number): void {
  const pick = ids.length === 1 ? stairsPick(useStore.getState(), ids[0]) : null;
  if (!pick) return;
  editStairs('Stairs width', ids, (span) => resizeStairs(pick.plateau, span, width));
}

/** The picked stairs taken off their edge. */
export function deletePickedStairs(ids: readonly string[]): void {
  const pick = ids.length === 1 ? stairsPick(useStore.getState(), ids[0]) : null;
  if (!pick) return;
  const left = (pick.plateau.stairs ?? []).filter((s) => s.id !== pick.span.id);
  undoManager.execute(new UpdateChildCommand('Delete stairs', pick.layer.id, pick.plateau.id, { stairs: pick.plateau.stairs }, { stairs: left.length > 0 ? left : undefined }));
  useStore.getState().setSelectedIds([]);
}

// ─── The dials: step, shade, shade length, length, leads to ───

/** A picked flight: a span on a plateau's edge, or stairs drawn as a line. */
export type FlightPick = { kind: 'span'; pick: StairsPick } | { kind: 'way'; layerId: string; child: StairwayChild };

/** The picked stairway, if one is alone in the selection. */
export function pickedStairway(s: Pick<MapBuilderStore, 'layers' | 'selection'>): { layerId: string; child: StairwayChild } | null {
  const ids = s.selection.selectedIds;
  if (ids.length !== 1) return null;
  for (const l of s.layers) {
    if (l.type !== 'dungeon') continue;
    const child = l.children.find((c): c is StairwayChild => c.id === ids[0] && c.childType === 'stairway');
    if (child) return { layerId: l.id, child };
  }
  return null;
}

/** The picked flight of either kind. */
export function pickedFlight(s: Pick<MapBuilderStore, 'layers' | 'selection'>): FlightPick | null {
  const span = pickedStairs(s);
  if (span) return { kind: 'span', pick: span };
  const way = pickedStairway(s);
  return way ? { kind: 'way', ...way } : null;
}

/** The dials a flight's look carries. */
export type StairDial = 'step' | 'shade' | 'shadeLength' | 'stepShadow';

const DIAL_SETTING = { step: 'stairStep', shade: 'stairShade', shadeLength: 'stairShadeLength', stepShadow: 'stairStepShadow' } as const;
const DIAL_LABEL = { step: 'Step size', shade: 'Stairs shade', shadeLength: 'Shade length', stepShadow: 'Step shadow' } as const;

/** The look the dock shows: the picked flight's, else what the next flight takes. */
export function dockStairLook(s: MapBuilderStore): StairLook {
  const pick = pickedFlight(s);
  if (pick?.kind === 'span') return pick.pick.span;
  if (pick?.kind === 'way') return pick.child;
  const t = s.tools.settings;
  return { kit: t.stairKit, step: t.stairStep, shade: t.stairShade, shadeLength: t.stairShadeLength, stepShadow: t.stairStepShadow };
}

/** A flight's step as it is drawn: its own, else its kit's. */
export function stepShown(look: StairLook, cliffArt?: string): number {
  return stepOf(look, kitStep(stairKitFor(look.kit === DEFAULT_STAIRS ? undefined : look.kit, cliffArt)));
}

/** Writes a dial of the picked flight (one undo step, a slider's drag folded into one), else of the next flight drawn. */
export function setStairDial(dial: StairDial, value: number | undefined): void {
  const s = useStore.getState() as MapBuilderStore;
  const pick = pickedFlight(s);
  const label = DIAL_LABEL[dial];
  const coalesce = editKey(`stairs.${dial}`, s.selection.selectedIds);
  if (!pick) {
    s.updateToolSettings({ [DIAL_SETTING[dial]]: value });
    return;
  }
  if (pick.kind === 'way') {
    runEdit(label, [new UpdateChildCommand(label, pick.layerId, pick.child.id, { [dial]: pick.child[dial] }, { [dial]: value })], coalesce);
    return;
  }
  const { pick: p } = pick;
  const stairs = (p.plateau.stairs ?? []).map((sp) => {
    if (sp.id !== p.span.id) return sp;
    const next: StairSpan = { ...sp };
    if (value === undefined) delete next[dial];
    else next[dial] = value;
    return next;
  });
  runEdit(label, [new UpdateChildCommand(label, p.layer.id, p.plateau.id, { stairs: p.plateau.stairs }, { stairs })], coalesce);
}

/** The level a stairway on `layerId` leads to, as the Leads to choice. */
export type LeadsTo = 'same' | 'above' | 'below';

/** Which Leads to choices there are from `layerId`'s level: one each way a level lies. */
export function leadsToChoices(s: MapBuilderStore, layerId: string | null): Record<LeadsTo, boolean> {
  const layer = layerId ? s.layers.find((l) => l.id === layerId) : undefined;
  const levelId = layer ? levelOf(s.levels, layer).id : s.ui.activeLevelId;
  return { same: true, above: levelToward(s, levelId, 'above') !== null, below: levelToward(s, levelId, 'below') !== null };
}

/** Where the picked stairway leads, else where the next one drawn will. */
export function leadsToValue(s: MapBuilderStore): LeadsTo {
  const way = pickedStairway(s);
  if (way) return stairwayLeadsTo(s, way.layerId, way.child) ?? 'same';
  return s.tools.settings.stairLeadsTo ?? 'same';
}

/** Leads the picked stairway to the level above or below (making its twin there) or back to its own, else sets it for the next. */
export function setLeadsTo(value: LeadsTo): void {
  const s = useStore.getState() as MapBuilderStore;
  const way = pickedStairway(s);
  if (!way) {
    s.updateToolSettings({ stairLeadsTo: value === 'same' ? undefined : value });
    return;
  }
  const layer = s.layers.find((l) => l.id === way.layerId);
  if (!layer) return;
  const to = value === 'same' ? null : (levelToward(s, levelOf(s.levels, layer).id, value)?.id ?? null);
  if (value !== 'same' && !to) return;
  const cmd = stairwayLevelCommand(s, way.layerId, way.child.id, to);
  if (cmd) undoManager.execute(cmd);
  else if (to) notify.info('That level has no unlocked layer to take the stairs');
}

/** A stairway's line length, cells, as drawn. */
export function stairwayLength(c: StairwayChild): number {
  return stairwayShape(c)?.length ?? 0;
}

/**
 * The picked flight made `length` cells long: a span's own length, or a stairway's last node slid
 * along its last stretch by the difference. One undo step.
 */
export function setFlightLength(length: number): void {
  const s = useStore.getState() as MapBuilderStore;
  const pick = pickedFlight(s);
  if (!pick) return;
  if (pick.kind === 'span') {
    const { pick: p } = pick;
    const stairs = (p.plateau.stairs ?? []).map((sp) => (sp.id === p.span.id ? { ...sp, length } : sp));
    runEdit('Stairs length', [new UpdateChildCommand('Stairs length', p.layer.id, p.plateau.id, { stairs: p.plateau.stairs }, { stairs })]);
    return;
  }
  const c = pick.child;
  // A spiral's length is its sweep's: set there.
  if (c.spiral) return;
  const nodes = (effectiveContours(c)[0] ?? []).map(([x, y]): [number, number] => [x, y]);
  if (nodes.length < 2) return;
  const n = nodes.length;
  const [a, b] = [nodes[n - 2], nodes[n - 1]];
  const seg = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const last = Math.max(0.25, seg + (length - stairwayLength(c)));
  nodes[n - 1] = [a[0] + ((b[0] - a[0]) / seg) * last, a[1] + ((b[1] - a[1]) / seg) * last];
  runEdit('Stairs length', [new UpdateChildCommand('Stairs length', pick.layerId, c.id, { contours: c.contours, transform: c.transform }, { contours: [nodes], transform: undefined })]);
}

/** The picked stairway's ends swapped: its nodes run the other way (and the twin's with them); each railing stays on the side it was on. */
export function flipPickedStairway(): void {
  const way = pickedStairway(useStore.getState());
  if (!way) return;
  const c = way.child;
  // Its line runs the other way: the side that was its left is now its right; their look stays.
  const { left, right, ...railLook } = c.rails ?? {};
  const rails = c.rails ? { before: { rails: c.rails }, after: { rails: { ...(right && { left: true }), ...(left && { right: true }), ...railLook } } } : { before: {}, after: {} };
  // A spiral turns the other way round the same arc: its end becomes its start.
  if (c.spiral) {
    const spiral: StairSpiral = { ...c.spiral, start: c.spiral.start + c.spiral.sweep, sweep: -c.spiral.sweep };
    undoManager.execute(new UpdateChildCommand('Flip stairs', way.layerId, c.id, { spiral: c.spiral, contours: c.contours, ...rails.before }, { spiral, contours: [spiralNodes(spiral, c.width)], ...rails.after }));
    return;
  }
  const contours = c.contours.map((ring) => [...ring].reverse());
  // Curve handles are kept per node: they turn round with the nodes.
  const tangents = c.tangents?.map((ring) => (ring ? [...ring].reverse().map((t) => (t ? { tin: t.tout, tout: t.tin } : t)) : ring));
  undoManager.execute(new UpdateChildCommand('Flip stairs', way.layerId, c.id, { contours: c.contours, tangents: c.tangents, ...rails.before }, { contours, tangents, ...rails.after }));
}

/** The picked stairway taken off its layer, its twin with it. */
export function deletePickedStairway(): void {
  const way = pickedStairway(useStore.getState());
  if (!way) return;
  undoManager.execute(new RemoveChildCommand('Delete stairs', way.layerId, way.child.id));
  useStore.getState().setSelectedIds([]);
}

// ─── Spirals and steps set by hand ───────────────────────────

/** Where the Step shadow slider starts when Auto is switched off: half a step. */
export const STEP_SHADOW_START = 0.5;

/** Whether the look's kit can take a step shadow dial: it says where its line ends and ships its shadow. */
export function takesStepShadow(look: Pick<StairLook, 'kit'>, cliffArt?: string): boolean {
  return kitHasStepShadow(stairKitFor(look.kit === DEFAULT_STAIRS ? undefined : look.kit, cliffArt));
}

// ─── Railings, floor blend and the way up (stairs drawn as a line) ───

/** What stairs drawn as a line carry beyond their look. */
export type StairwayDial = 'rails' | 'blend' | 'rises' | 'shown';

const WAY_SETTING = { rails: 'stairRails', blend: 'stairBlend', rises: 'stairRises', shown: 'stairShown' } as const;
const WAY_LABEL = { rails: 'Stairs railing', blend: 'Floor blend', rises: 'Stairs way up', shown: 'Stairs shown length' } as const;

/** The railings, floor blend, way up and Shown dial the panel shows: the picked stairway's, else what the next one drawn takes. */
export function dockStairway(s: MapBuilderStore): Pick<StairwayChild, 'kit' | 'spiral' | 'rails' | 'blend' | 'rises' | 'shown'> {
  const way = pickedStairway(s);
  if (way) return way.child;
  const t = s.tools.settings;
  return { kit: t.stairKit, rails: t.stairRails, blend: t.stairBlend, rises: t.stairRises, shown: t.stairShown };
}

/**
 * Writes the picked stairway's railings, floor blend, way up or Shown dial (one undo step, the
 * blend slider's drag folded into one, and a run of edits under `coalesce`), else the next one's.
 */
export function setStairwayDial<K extends StairwayDial>(dial: K, value: StairwayChild[K], coalesce?: string): void {
  const s = useStore.getState() as MapBuilderStore;
  const way = pickedStairway(s);
  if (!way) {
    s.updateToolSettings({ [WAY_SETTING[dial]]: value });
    return;
  }
  const label = WAY_LABEL[dial];
  const key = coalesce ?? (dial === 'blend' ? 'stairway.blend' : undefined);
  runEdit(label, [new UpdateChildCommand(label, way.layerId, way.child.id, { [dial]: way.child[dial] }, { [dial]: value })], key ? editKey(key, s.selection.selectedIds) : undefined);
}

/** Whether a stairway's kit lays railings: its steps are cut a step at a time and some installed kit has a bar and a post. */
export function takesRails(look: Pick<StairLook, 'kit'>): boolean {
  return kitHasRails(stairKitFor(look.kit === DEFAULT_STAIRS ? undefined : look.kit, undefined));
}

/** Whether a stairway has a railing on: Rail width and Rail style show only then. */
export const railsOn = (c: Pick<StairwayChild, 'rails'>): boolean => !!(c.rails?.left || c.rails?.right);

/** Rail width's steps, cells: half to four times the packs' bars (painted 0.1 thick), in steps of 0.05 as a wall's Width. */
export const RAIL_WIDTH_RANGE = { min: 0.05, max: 0.4, step: 0.05 } as const;
/** Rail width with no railing to read it from: the packs' bars as painted. */
export const RAIL_WIDTH_DEFAULT = 0.1;

/** The railing a stairway takes (`railKitFor`): its picked style's, else its kit's own, else the packs' first. */
const railKitOf = (c: Pick<StairwayChild, 'kit' | 'rails'>) => railKitFor(stairKitFor(c.kit === DEFAULT_STAIRS ? undefined : c.kit, undefined), c.rails?.style);

/** A stairway's rail width as drawn: its own, else its railing's bar as painted. */
export function railWidthShown(c: Pick<StairwayChild, 'kit' | 'rails'>): number {
  if (c.rails?.width !== undefined) return c.rails.width;
  const kit = railKitOf(c);
  return kit ? Math.round(barThickness(kit.rail) * 100) / 100 : RAIL_WIDTH_DEFAULT;
}

/** A stairway's rail style as drawn: the id of the kit whose bar and post it takes. */
export const railStyleShown = (c: Pick<StairwayChild, 'kit' | 'rails'>): string => railKitOf(c)?.id ?? '';

/** The Rail style tiles: every railing the installed packs declare, pictured by its bar and named by its kit. */
export function railStyleSwatches(): Swatch[] {
  return railKits().map((k) => ({ value: k.id, label: k.label, art: k.rail.entryId }));
}

/** The picked stairway's rail width or style, else the next one's; the sides kept. A slider's or stepper's run folds into one undo step. */
export function setRailLook(patch: { width?: number } | { style?: string }): void {
  const rails = dockStairway(useStore.getState() as MapBuilderStore).rails;
  if (!railsOn({ rails })) return;
  const coalesce = 'width' in patch ? 'stairway.railWidth' : undefined;
  // The width is kept to its step: steps of 0.05 drift in floating point.
  const next = 'width' in patch && patch.width !== undefined ? { width: Math.round(patch.width * 100) / 100 } : patch;
  setStairwayDial('rails', { ...rails, ...next }, coalesce);
}

/** A spiral's inner and outer rail as the sides of its line as drawn: outward is left of travel on a clockwise turn (screen y down). */
export function spiralRailSides(spiral: Pick<StairSpiral, 'sweep'> | undefined): { inner: 'left' | 'right'; outer: 'left' | 'right' } {
  return (spiral?.sweep ?? 1) >= 0 ? { inner: 'right', outer: 'left' } : { inner: 'left', outer: 'right' };
}

/** One railing switched on or off, the other and their look kept; none left takes the setting away. */
export function setRail(side: 'left' | 'right', on: boolean): void {
  const { left, right, ...look } = { ...dockStairway(useStore.getState() as MapBuilderStore).rails, [side]: on };
  setStairwayDial('rails', left || right ? { ...(left && { left: true }), ...(right && { right: true }), ...look } : undefined);
}

/**
 * Whether Goes: Down / Up applies: the picked stairway stays on its level with level ground at both
 * ends; with none picked, Leads to is Same.
 */
export function takesGoes(s: MapBuilderStore): boolean {
  const way = pickedStairway(s);
  if (!way) return !s.tools.settings.stairLeadsTo;
  const layer = s.layers.find((l): l is DungeonLayer => l.id === way.layerId && l.type === 'dungeon');
  if (!layer) return false;
  return takesRises(way.child, { ground: (x, y) => groundAt(layer, x, y), levels: s.levels, levelId: layer.levelId });
}

/** Whether a stairway's steps are set by hand: their edges or widths. */
export const handSet = (c: Pick<StairwayChild, 'stepEdges' | 'stepWidths'>): boolean => (c.stepEdges?.length ?? 0) > 0 || (c.stepWidths?.length ?? 0) > 0;

/** The picked stairway's steps back to even: both their edges and their widths cleared. One undo step. */
export function resetPickedSteps(): void {
  const way = pickedStairway(useStore.getState());
  if (!way || !handSet(way.child)) return;
  const c = way.child;
  undoManager.execute(new UpdateChildCommand('Reset steps', way.layerId, c.id, { stepEdges: c.stepEdges, stepWidths: c.stepWidths }, { stepEdges: undefined, stepWidths: undefined }));
}

/** A stairway's patch for a new width: a spiral's nodes made again from its settings. */
export function widthPatch(c: StairwayChild, width: number): Partial<StairwayChild> {
  return c.spiral ? { width, contours: [spiralNodes(c.spiral, width)] } : { width };
}

/**
 * The picked spiral given a new inner radius (its outer edge stays, so its width takes up the
 * difference; kept 0 to the outer radius less half a cell) or a new sweep (15° to 360°, its turn's
 * way kept). One undo step, a slider's drag folded into one.
 */
export function setSpiral(patch: { inner?: number; sweep?: number }): void {
  const s = useStore.getState() as MapBuilderStore;
  const way = pickedStairway(s);
  if (!way?.child.spiral) return;
  const c = way.child;
  const old = c.spiral!;
  const outer = old.inner + c.width;
  const inner = patch.inner === undefined ? old.inner : Math.max(0, Math.min(outer - SPIRAL_MIN_WIDTH, patch.inner));
  const turn = patch.sweep === undefined ? Math.abs(old.sweep) : Math.min(SPIRAL_SWEEP_MAX, Math.max(SPIRAL_SWEEP_MIN, Math.abs(patch.sweep)));
  const spiral: StairSpiral = { ...old, inner, sweep: old.sweep < 0 ? -turn : turn };
  const width = outer - inner;
  const label = patch.inner !== undefined ? 'Spiral inner radius' : 'Spiral sweep';
  runEdit(label, [new UpdateChildCommand(label, way.layerId, c.id, { spiral: old, width: c.width, contours: c.contours }, { spiral, width, contours: [spiralNodes(spiral, width)] })], editKey(`stairs.${label}`, s.selection.selectedIds));
}

// ─── A stairwell: how much shows, and the next flight up ──────

/** Where Shown length starts for the next stairs drawn, when Auto cut is switched off: half the flight. */
export const SHOWN_START = 0.5;

/** How much of the picked stairway its level shows now, to the slider's step; with none picked, SHOWN_START. Auto cut switched off starts here, so nothing moves. */
export function shownNow(s: MapBuilderStore): number {
  const way = pickedStairway(s);
  const layer = way && s.layers.find((l): l is DungeonLayer => l.id === way.layerId && l.type === 'dungeon');
  const f = way && layer ? stairwayFlightOn(layer, way.child) : null;
  if (!f) return SHOWN_START;
  const span = f.shown ?? { from: 0, to: f.length };
  return f.length > 0 ? Math.round(((span.to - span.from) / f.length) * 20) / 20 : 1;
}

/** Auto cut switched on (the Shown dial cleared) or off (set to what shows now), on the picked stairway or the next one drawn. */
export function setShownAuto(auto: boolean): void {
  setStairwayDial('shown', auto ? undefined : shownNow(useStore.getState() as MapBuilderStore));
}

/** Shown length set by hand: a slider's drag is one undo step. */
export function setShown(value: number): void {
  setStairwayDial('shown', value, 'stairway.shown');
}

/** Whether Continue up applies: the picked stairway leads to another level (either end of its flight). */
export function takesContinueUp(s: MapBuilderStore): boolean {
  const way = pickedStairway(s);
  return !!way && stairwayLeadsTo(s, way.layerId, way.child) !== null;
}

/** Whether Continue up has a level to lead to: there is one above the upper end of the picked stairway's flight. */
export function canContinueUp(s: MapBuilderStore): boolean {
  const way = pickedStairway(s);
  const layer = way && s.layers.find((l) => l.id === way.layerId);
  if (!way || !layer) return false;
  const upper = stairwayLeadsTo(s, way.layerId, way.child) === 'above' ? way.child.toLevelId! : levelOf(s.levels, layer).id;
  return levelToward(s, upper, 'above') !== null;
}

/**
 * The next flight up from the picked stairway, its twin on the level above, one undo step. The new
 * flight is picked, on the level it starts from: from a flight's lower end the view moves up a floor.
 */
export function continuePickedStairsUp(): void {
  const s = useStore.getState() as MapBuilderStore;
  const way = pickedStairway(s);
  if (!way || !canContinueUp(s)) return;
  const made = continueUpCommand(s, way.layerId, way.child.id);
  if (!made) {
    notify.info('The level above has no unlocked layer to take the stairs');
    return;
  }
  undoManager.execute(made.command);
  if (made.layerId !== way.layerId) s.setActiveLayerId(made.layerId);
  s.setSelectedIds([made.id]);
}
