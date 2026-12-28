// The roll pill on each party rail seat (dice rolls pass: R1 to R12, M1, M3): which roll, request,
// trap save, room check or initiative call a seat shows this viewer, and the total badge left on
// the portrait once the pill folds. Read only off the state this viewer is already sent, so it
// cannot show a player another seat's private roll or request.
//
// Two halves: `seatRolls` is what a seat holds (no clock), `pillOf` is what shows at a moment
// (the Rolling beat, the hold, the fold). The per-seat store hook at the bottom memoises the
// first, so a store change that is not rolls, triggers or initiative never rescans the log, and a
// seat whose pill did not change does not render again.

import { useLayoutEffect, useMemo, useReducer, useRef } from 'react';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import { modeOf, requestKindOf, type RollEvent, type RollMode, type RollsState } from '@dnd/mechanics/rolls';
import { ownCharacter, type TokensState } from '@dnd/mechanics/tokens';
import { sceneTriggersOf, type Ability, type TriggersState } from '@dnd/mechanics/triggers';
import { prefersReducedMotion } from '../../session/motion';
import { useSessionStore } from '../../session/store';
import { mixer } from '../sound/mixer';
import { abilityName, owedRequests } from './dice';
import { rollLabel } from './rollKinds';
import { useUnsent } from './unsent';

/** M2: the Rolling beat. The server answers at once; this is played for feel. */
export const ROLLING_MS = 600;
/** M1: a result holds this long, then folds to the badge. */
export const RESULT_MS = 6000;
/** An answer to a request, a trap or a room check holds longer. */
export const ANSWER_MS = 9000;

/** A rail seat: a player's, by identity, or the DM's portrait at the foot of the rail. */
export interface PillSeat {
  ids: readonly string[];
  dm: boolean;
}

export interface PillViewer {
  identityId: string;
  dm: boolean;
}

/** One roll as a pill shows it. */
export interface ShownRoll {
  id: string;
  label?: string;
  /** The tile's number: the total, or an attack's to hit. Absent on the roller's blind copy. */
  total?: number;
  formula?: string;
  dice?: string;
  dropped?: number;
  nat?: 20 | 1;
  mode: RollMode;
  /** The roller's own blind roll: they rolled, they do not know what. */
  blind: boolean;
  /** An answer to a request, a trap or a room check. */
  answer: boolean;
  dc?: number;
  verdict?: 'pass' | 'fail';
  /** The viewer's own answer, which went to the DM (A4). */
  sent: boolean;
  /** R5: to hit and damage on one pill. */
  sub?: string;
  /** The viewer's own roll, to roll again as it was. */
  again?: { formula: string; title?: string };
  hold: number;
}

/** What a seat is asked to roll. `id` is the request, the prompt, or the initiative entry. */
export type Asked =
  | { kind: 'request'; id: string; label: string; dc?: number; check: string; save: boolean }
  | { kind: 'prompt'; id: string; label: string; dc?: number; check: Ability; save: boolean; source: string; dmOnly: boolean }
  | { kind: 'initiative'; id: string; label: 'Initiative' }
  | { kind: 'death-save'; id: string; label: 'Death save' };

/** What a death save needs of the viewer's own character. */
export interface OwnCharacter {
  tokenId: string | null;
  /** A sheet owns its hit points. */
  linked: boolean;
  /** At 0 hit points, neither stable nor dead. */
  dying: boolean;
  /** At 0 with the count set back to none: a natural 20 its sheet has yet to follow. */
  told: boolean;
}

export function ownCharacterOf(tokens: TokensState | undefined, sceneId: string | null, identityId: string): OwnCharacter | null {
  const who = tokens?.library ? ownCharacter(tokens, sceneId, identityId) : undefined;
  if (!who) return null;
  const saves = who.deathSaves;
  return {
    tokenId: 'defId' in who ? who.id : null,
    linked: !!who.sheet,
    dying: !!who.hp && who.hp.current <= 0 && !(saves && (saves.passed >= 3 || saves.failed >= 3)),
    told: saves?.passed === 0 && saves.failed === 0,
  };
}

export interface SeatRolls {
  /** The newest roll this seat made that the viewer sees. */
  last: ShownRoll | null;
  /** The viewer's own seat owes a roll (R8, R9), or the DM's portrait holds an unclaimed token's. */
  ask: Asked | null;
  /** R6: the DM sees a seat still owes a roll. */
  wait: { label: string; dc?: number } | null;
}

export interface PillInput {
  rolls: RollsState | undefined;
  triggers: TriggersState | undefined;
  initiative: InitiativeState | undefined;
  sceneId: string | null;
  /** The viewer's own character, on the viewer's own seat only. */
  character?: OwnCharacter | null;
}

export type Pill =
  | { st: 'rolling'; label?: string }
  | { st: 'result'; roll: ShownRoll }
  | { st: 'blind'; roll: ShownRoll }
  | { st: 'ask'; ask: Asked }
  | { st: 'wait'; label: string; dc?: number }
  /** The viewer's own rolls that wait for the link (`unsent.ts`). */
  | { st: 'unsent'; label: string };

export interface Badge {
  total: number;
  nat?: 20 | 1;
  label: string;
}

/** Kinds that are notes or cards, not rolls: they never open a pill. */
const NOT_ROLLS = new Set(['sheet-hp', 'shown', 'chat']);

const withoutDc = (title: string | undefined): string | undefined => title?.replace(/, DC \d+$/, '');
const dcIn = (title: string | undefined): number | undefined => {
  const m = title ? /, DC (\d+)$/.exec(title) : null;
  return m ? Number(m[1]) : undefined;
};
const judge = (total: number | undefined, dc: number | undefined): 'pass' | 'fail' | undefined =>
  total === undefined || dc === undefined ? undefined : total >= dc ? 'pass' : 'fail';

/** "To hit, 11 slashing": an attack's damage beside its to-hit. */
function attackLine(e: RollEvent): string | undefined {
  const damage = (e.damage ?? []).map((d) => `${d.amount} ${d.type ?? (d.healing ? 'healing' : 'damage')}`);
  if (e.toHit !== undefined) return ['To hit', ...damage].join(', ');
  return damage.length > 0 ? damage.join(', ') : undefined;
}

/** "Two fails", or what a natural 20 brings; the owner of a linked sheet has to say it there. */
function saveLine(e: RollEvent, ownLinked: boolean): string | undefined {
  if (e.nat === 1) return 'Two fails';
  if (e.nat !== 20) return undefined;
  return ownLinked ? 'Back up at 1 HP, set it on your sheet' : 'Back up at 1 HP';
}

function fromLog(e: RollEvent, viewer: PillViewer, { rolls, character }: PillInput): ShownRoll | null {
  if (e.kind && NOT_ROLLS.has(e.kind)) return null;
  const blind = e.blind === true;
  const total = e.toHit ?? e.total ?? (e.damage?.length ? e.damage.reduce((s, d) => s + d.amount, 0) : undefined);
  if (total === undefined && !blind) return null;
  const answer = !!e.requestId && e.source === 'server' && !e.text;
  const mine = e.identityId === viewer.identityId;
  const dc = answer ? (rolls?.requests?.find((r) => r.id === e.requestId)?.dc ?? dcIn(e.title)) : undefined;
  const label = answer ? withoutDc(e.title) : (e.kind ? rollLabel({ kind: e.kind, subject: e.subject }) : undefined) ?? e.title;
  const save = e.kind === 'death-save' && !blind;
  const sub = save ? saveLine(e, mine && character?.linked === true) : e.kind === 'attack' || e.kind === 'spell' ? attackLine(e) : undefined;
  return {
    id: e.id,
    ...(label ? { label } : {}),
    ...(total !== undefined && !blind ? { total } : {}),
    ...(e.formula ? { formula: e.formula } : {}),
    ...(e.breakdown && !blind ? { dice: e.breakdown } : {}),
    ...(e.dropped !== undefined ? { dropped: e.dropped } : {}),
    ...(e.nat ? { nat: e.nat } : {}),
    mode: modeOf(e),
    blind,
    answer,
    ...(dc !== undefined ? { dc } : {}),
    ...(answer && judge(total, dc) ? { verdict: judge(total, dc) } : save && !e.nat ? { verdict: judge(total, 10) } : {}),
    sent: answer && mine && !viewer.dm,
    ...(sub ? { sub } : {}),
    ...(mine && e.source === 'server' && !answer && !blind && e.kind !== 'initiative' && !save && e.formula
      ? { again: { formula: e.formula.replace(/\s*\((adv|dis)\)$/, ''), ...(e.title ? { title: e.title } : {}) } }
      : {}),
    hold: answer ? ANSWER_MS : RESULT_MS,
  };
}

/** A trap's save or a room's check, as its outcome line in the trigger log carries it. */
function fromOutcome(
  line: { id: string; at: number; detail?: Record<string, unknown>; forIdentityId?: string },
  viewer: PillViewer,
): ShownRoll | null {
  const d = line.detail ?? {};
  const save = (d.save ?? {}) as { total?: unknown; formula?: unknown; breakdown?: unknown; dropped?: unknown; nat?: unknown };
  if (typeof save.total !== 'number') return null;
  const ability = typeof d.ability === 'string' ? abilityName(d.ability as Ability) : undefined;
  const word = d.prompt === 'trap' ? 'save' : d.prompt === 'ability-check' ? 'check' : undefined;
  const dc = typeof d.dc === 'number' ? d.dc : undefined;
  return {
    id: line.id,
    ...(ability && word ? { label: `${ability} ${word}` } : {}),
    total: save.total,
    ...(typeof save.formula === 'string' ? { formula: save.formula } : {}),
    ...(typeof save.breakdown === 'string' ? { dice: save.breakdown } : {}),
    ...(typeof save.dropped === 'number' ? { dropped: save.dropped } : {}),
    ...(save.nat === 20 || save.nat === 1 ? { nat: save.nat } : {}),
    mode: 'dm',
    blind: false,
    answer: true,
    ...(dc !== undefined ? { dc } : {}),
    verdict: d.success === true ? 'pass' : 'fail',
    sent: line.forIdentityId === viewer.identityId && !viewer.dm,
    hold: ANSWER_MS,
  };
}

const promptLabel = (p: { kind: 'trap' | 'ability-check'; ability?: Ability }): string =>
  `${p.ability ? `${abilityName(p.ability)} ` : ''}${p.kind === 'trap' ? 'save' : 'check'}`;

/**
 * The death save the viewer's own character owes: in a fight on its own turn, until it has rolled
 * one; outside a fight for as long as it is dying.
 */
function owedSave({ rolls, initiative, character }: PillInput, viewer: PillViewer): Asked | null {
  if (!character?.dying) return null;
  const last = (rolls?.log ?? []).filter((e) => e.kind === 'death-save' && e.identityId === viewer.identityId).at(-1);
  if (character.told && last?.nat === 20) return null;
  const label = 'Death save' as const;
  const fight = initiative?.status === 'running' ? initiative : undefined;
  const at = fight?.entries.findIndex((e) => (e.tokenId ? e.tokenId === character.tokenId : e.identityId === viewer.identityId)) ?? -1;
  if (!fight || at < 0) return { kind: 'death-save', id: 'dying', label };
  if (at !== fight.turn) return null;
  // The tracker writes a line as each turn begins, by the same clock as the rolls.
  const began = fight.log.filter((line) => /'s turn\b/.test(line.text)).at(-1)?.at;
  if (last && began !== undefined && last.at >= began) return null;
  return { kind: 'death-save', id: `${fight.round}:${at}`, label };
}

/** What a seat holds for this viewer, with no clock in it. */
export function seatRolls(input: PillInput, seat: PillSeat, viewer: PillViewer): SeatRolls {
  const ids = new Set(seat.ids);
  const own = !viewer.dm && ids.has(viewer.identityId);
  const scene = input.triggers && input.sceneId ? sceneTriggersOf(input.triggers, input.sceneId) : undefined;

  // The newest roll: the rolls log and the trigger log's outcomes, newest first.
  let last: { at: number; roll: ShownRoll } | null = null;
  const log = Array.isArray(input.rolls?.log) ? input.rolls.log : [];
  for (let i = log.length - 1; i >= 0; i -= 1) {
    const e = log[i]!;
    if (!ids.has(e.identityId)) continue;
    const roll = fromLog(e, viewer, input);
    if (roll) {
      last = { at: e.at, roll };
      break;
    }
  }
  for (let i = (scene?.log.length ?? 0) - 1; i >= 0; i -= 1) {
    const line = scene!.log[i]!;
    if (line.kind !== 'roll-outcome') continue;
    if (line.forIdentityId ? !ids.has(line.forIdentityId) : !seat.dm) continue;
    if (last && line.at <= last.at) break;
    const roll = fromOutcome(line, viewer);
    if (roll) last = { at: line.at, roll };
    break;
  }

  const prompts = scene?.prompts ?? [];
  const requests = (input.rolls?.requests ?? []).filter((r) => !r.shared);
  const gathering = input.initiative?.status === 'gathering' && Array.isArray(input.initiative.entries) ? input.initiative.entries : [];

  let ask: Asked | null = null;
  if (own) {
    const entry = gathering.find((e) => e.identityId === viewer.identityId && e.initiative === null);
    const prompt = prompts.filter((p) => p.targetIdentityId === viewer.identityId).at(-1);
    const req = owedRequests(input.rolls, viewer.identityId).at(-1);
    if (entry) ask = { kind: 'initiative', id: entry.key, label: 'Initiative' };
    else if (prompt && (!req || prompt.at >= req.at))
      ask = { kind: 'prompt', id: prompt.id, label: promptLabel(prompt), ...(prompt.dc !== undefined ? { dc: prompt.dc } : {}), check: prompt.ability ?? 'dex', save: prompt.kind === 'trap', source: prompt.text, dmOnly: false };
    else if (req)
      ask = { kind: 'request', id: req.id, label: req.label, ...(req.dc !== undefined ? { dc: req.dc } : {}), check: req.ability ?? req.label, save: requestKindOf(req) === 'save' };
    else ask = owedSave(input, viewer);
  } else if (viewer.dm && seat.dm) {
    const prompt = prompts.filter((p) => p.targetIdentityId === null).at(-1);
    if (prompt)
      ask = { kind: 'prompt', id: prompt.id, label: promptLabel(prompt), ...(prompt.dc !== undefined ? { dc: prompt.dc } : {}), check: prompt.ability ?? 'dex', save: prompt.kind === 'trap', source: prompt.text, dmOnly: true };
  }

  let wait: SeatRolls['wait'] = null;
  if (viewer.dm && !seat.dm) {
    const owes = (id: string | null) => id !== null && ids.has(id);
    const entry = gathering.find((e) => owes(e.identityId ?? null) && e.initiative === null);
    const prompt = prompts.filter((p) => owes(p.targetIdentityId)).at(-1);
    const req = requests
      .filter((r) => (r.targets === null || r.targets.some((t) => ids.has(t))) && !r.results.some((x) => ids.has(x.identityId)))
      .at(-1);
    if (entry) wait = { label: 'Initiative' };
    else if (prompt && (!req || prompt.at >= req.at)) wait = { label: promptLabel(prompt), ...(prompt.dc !== undefined ? { dc: prompt.dc } : {}) };
    else if (req) wait = { label: req.label, ...(req.dc !== undefined ? { dc: req.dc } : {}) };
  }

  return { last: last?.roll ?? null, ask, wait };
}

/**
 * What shows at `now`, given when the newest roll arrived in this tab: the Rolling beat, then the
 * result for its hold, then whatever the seat owes, else nothing and the badge. `next` is when
 * that changes by itself, or null when it never will. Reduced motion has no beat.
 */
export function pillOf(rolls: SeatRolls, arrived: number, now: number, reduced: boolean): { pill: Pill | null; badge: Badge | null; next: number | null } {
  const { last } = rolls;
  const beat = reduced ? 0 : ROLLING_MS;
  if (last) {
    const elapsed = now - arrived;
    if (elapsed < beat) return { pill: { st: 'rolling', ...(last.label ? { label: last.label } : {}) }, badge: null, next: arrived + beat };
    if (elapsed < beat + last.hold) return { pill: last.blind ? { st: 'blind', roll: last } : { st: 'result', roll: last }, badge: null, next: arrived + beat + last.hold };
  }
  if (rolls.ask) return { pill: { st: 'ask', ask: rolls.ask }, badge: null, next: null };
  if (rolls.wait) return { pill: { st: 'wait', ...rolls.wait }, badge: null, next: null };
  const badge = last && last.total !== undefined ? { total: last.total, ...(last.nat ? { nat: last.nat } : {}), label: last.label ?? last.formula ?? 'Roll' } : null;
  return { pill: null, badge, next: null };
}

// ── when a roll arrived in this tab ───────────────────────────────────────────

/** Line id to the moment this tab first saw it; 0 for lines already there when the rail first looked. */
const arrivals = new Map<string, number>();
let primed = false;

/** The arrival of every line in `input` this tab has not seen yet. Old lines on first sight never animate. */
function noteArrivals(input: PillInput): void {
  const now = primed ? Date.now() : 0;
  for (const e of input.rolls?.log ?? []) if (!arrivals.has(e.id)) arrivals.set(e.id, now);
  if (input.triggers && input.sceneId) for (const l of sceneTriggersOf(input.triggers, input.sceneId).log) if (!arrivals.has(l.id)) arrivals.set(l.id, now);
  primed = true;
}

/** Tests only: forget what this tab has seen. */
export function resetArrivals(): void {
  arrivals.clear();
  primed = false;
}

// ── the per-seat hook ─────────────────────────────────────────────────────────

type SessionSnapshot = ReturnType<typeof useSessionStore.getState>;

/** A store selector for one seat that recomputes only when its inputs change, and keeps its answer while equal. */
function seatSelector(seat: PillSeat): (s: SessionSnapshot) => SeatRolls {
  let held: { rolls: unknown; triggers: unknown; initiative: unknown; sceneId: string | null; viewer: string; character: OwnCharacter | null } | null = null;
  let tokens: unknown;
  let character: OwnCharacter | null = null;
  let out: SeatRolls = { last: null, ask: null, wait: null };
  let sig = '';
  return (s) => {
    const modules = s.session?.modules;
    // A step of any token is a new tokens state; the character's part of it is the same object until it differs.
    if (tokens !== modules?.tokens || held?.sceneId !== (s.session?.activeSceneId ?? null)) {
      tokens = modules?.tokens;
      const own = s.you && s.you.role !== 'dm' && seat.ids.includes(s.you.identityId);
      const now = own ? ownCharacterOf(tokens as TokensState | undefined, s.session?.activeSceneId ?? null, s.you!.identityId) : null;
      if (JSON.stringify(now) !== JSON.stringify(character)) character = now;
    }
    const inputs = {
      character,
      rolls: modules?.rolls,
      triggers: modules?.triggers,
      initiative: modules?.initiative,
      sceneId: s.session?.activeSceneId ?? null,
      viewer: `${s.you?.role}:${s.you?.identityId}`,
    };
    if (held && held.rolls === inputs.rolls && held.triggers === inputs.triggers && held.initiative === inputs.initiative && held.sceneId === inputs.sceneId && held.viewer === inputs.viewer && held.character === inputs.character) return out;
    held = inputs;
    const input = { rolls: inputs.rolls, triggers: inputs.triggers, initiative: inputs.initiative, sceneId: inputs.sceneId, character } as PillInput;
    // Before the join there is nothing to be new against.
    if (s.session) noteArrivals(input);
    const next = seatRolls(input, seat, { identityId: s.you?.identityId ?? '', dm: s.you?.role === 'dm' });
    const nextSig = JSON.stringify(next);
    if (nextSig !== sig) {
      out = next;
      sig = nextSig;
    }
    return out;
  };
}

/** The newest roll of the viewer's own seat, and when it landed in this tab (0 when it was there before). */
export function useOwnRoll(): { roll: ShownRoll | null; arrived: number } {
  const me = useSessionStore((s) => s.you?.identityId ?? '');
  const dm = useSessionStore((s) => s.you?.role === 'dm');
  const select = useMemo(() => seatSelector({ ids: [me], dm }), [me, dm]);
  const roll = useSessionStore(select).last;
  return { roll, arrived: roll ? (arrivals.get(roll.id) ?? 0) : 0 };
}

/**
 * One seat's pill and badge as they stand now, re-rendering only when this seat's own rolls
 * change or its pill turns by the clock (a timer per turn, never a frame loop). Plays the dice
 * as a fresh roll lands and settles, unless `quiet`: a seat drawn twice (the rail and the phone's
 * own pill) is heard once.
 */
export function useSeatPill(seat: PillSeat, quiet = false): { pill: Pill | null; badge: Badge | null } {
  const key = `${seat.dm ? 'dm' : 'seat'}:${seat.ids.join(',')}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the seat
  const select = useMemo(() => seatSelector(seat), [key]);
  const rolls = useSessionStore(select);
  const own = useSessionStore((s) => !!s.you && seat.ids.includes(s.you.identityId));
  const unsent = useUnsent((s) => s.kept);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  const arrived = rolls.last ? (arrivals.get(rolls.last.id) ?? 0) : 0;
  const now = Date.now();
  const view = pillOf(rolls, arrived, now, prefersReducedMotion());

  useLayoutEffect(() => {
    if (view.next === null) return;
    const timer = setTimeout(tick, Math.max(0, view.next - Date.now()));
    return () => clearTimeout(timer);
  }, [view.next]);

  // A5: the rattle as a fresh roll lands, a settle as its result shows. Softer for someone else's.
  const heard = useRef<string | null>(null);
  const st = view.pill?.st;
  useLayoutEffect(() => {
    const id = rolls.last?.id;
    if (quiet || !id || arrived === 0) return;
    if (st === 'rolling' && heard.current !== `${id}:rattle`) {
      heard.current = `${id}:rattle`;
      mixer.dice('rattle', !own);
    } else if ((st === 'result' || st === 'blind') && heard.current !== `${id}:settle`) {
      if (heard.current !== `${id}:rattle`) mixer.dice('rattle', !own);
      heard.current = `${id}:settle`;
      mixer.dice('settle', !own);
    }
  }, [st, rolls.last?.id, arrived, own, quiet]);

  // A request's own pill says so itself, and keeps its Roll.
  if (own && unsent.length > 0 && st !== 'ask') return { pill: { st: 'unsent', label: unsent.length === 1 ? unsent[0]!.label : `${unsent.length} rolls` }, badge: null };
  return { pill: view.pill, badge: view.badge };
}
