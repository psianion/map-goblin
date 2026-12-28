// Table v2 — the plain logic behind the Dice tab, the player roll bar, the roll prompt card
// and the result chips (boards 5 and 20). Server-side rolls (`rolls.roll`) so a blind roll
// stays blind; requests and their answers are rolls state, already cut for this seat.

import { create } from 'zustand';
import { FORMULA_REFUSED, formulaText, hasSingleD20, parseDiceTerms } from '@dnd/core/src/shared/dice-format';
import { isValidFormula } from '@dnd/mechanics/dice';
import { LABEL_MAX, MAX_SAVED, MAX_TABLES, MAX_TABLE_ROWS, requestKindOf, type RequestKind, type RollEvent, type RollKind, type RollMode, type RollPost, type RollRequest, type RollsState } from '@dnd/mechanics/rolls';
import { bonusKey, type AbilityKey, type Token, type TokenDef, type TokensState } from '@dnd/mechanics/tokens';
import { sceneTriggersOf, type TriggerPrompt, type TriggersState } from '@dnd/mechanics/triggers';
import { countOf } from '../../shell/dock/count';
import { trySendCommand, useSessionStore } from '../../session/store';
import { readRemembered, remember } from '../../session/remembered';
import { useTableShell } from '../../shell/tableShell';
import { sendOrKeep } from './unsent';

export const sendRolls = (action: string, payload: unknown): void =>
  useSessionStore.getState().sendCommand('rolls', action, payload);

export const QUICK_DICE = [20, 12, 10, 8, 6, 4, 100] as const;

export type Advantage = 'none' | 'adv' | 'dis';

/**
 * Advantage needs the formula's one d20 (P5): an empty field (the d20 button) or a formula with
 * exactly one. Anything else rolls normally, so the switch is not offered.
 */
export function advantageFits(formula: string): boolean {
  const f = formula.trim();
  if (!f) return true;
  const terms = parseDiceTerms(f);
  return !!terms && hasSingleD20(terms);
}

/** "Reads as 1d20 + 1d4 + 3", or "Not a roll yet", under a formula field (B1). Empty for an empty field. */
export function readsAs(formula: string): { text: string; bad: boolean } {
  const f = formula.trim();
  if (!f) return { text: '', bad: false };
  const terms = parseDiceTerms(f);
  return terms ? { text: `Reads as ${formulaText(terms)}`, bad: false } : { text: 'Not a roll yet', bad: true };
}

export const MODE_LABEL: Record<RollMode, string> = { public: 'Public', dm: 'To DM', gmonly: 'GM only', blind: 'Blind' };
/** The roll bar's privacy (board 5): a player picks Public or To DM. */
export const PLAYER_MODES: readonly RollMode[] = ['public', 'dm'];

/** "Rolling GM only" — the dock's context text for the Dice tab. */
export const modeContext = (mode: RollMode): string => `Rolling ${MODE_LABEL[mode]}`;

/** One roll, rolled on the server, kept while the link is down. Refuses a malformed formula here, before it is sent. */
export function rollFormula(formula: string, mode: RollMode, adv: Advantage = 'none', title?: string): boolean {
  const f = formula.replace(/\s+/g, '');
  if (!isValidFormula(f)) return false;
  sendOrKeep({ label: title ?? f, send: () => trySendCommand('rolls', 'roll', { formula: f, mode, ...(adv !== 'none' ? { adv } : {}), ...(title ? { title } : {}) }) });
  return true;
}

/** "1d20+3" from a die and a modifier. */
export const withMod = (die: number, mod: number): string => `1d${die}${mod > 0 ? `+${mod}` : mod < 0 ? `${mod}` : ''}`;

export const ROLL_MODE_KEY = 'gg-roll-mode';

/** Who saw the DM's last rolls on this browser, so a reload does not turn GM only into Public. */
export function readRollMode(): RollMode {
  const kept = readRemembered(ROLL_MODE_KEY);
  return kept !== null && Object.hasOwn(MODE_LABEL, kept) ? (kept as RollMode) : 'public';
}

/** The DM's dice settings, shared by the Dice tab body and its context text. The mode is remembered; advantage is not. */
export const useDiceSettings = create<{ mode: RollMode; adv: Advantage; set: (p: Partial<{ mode: RollMode; adv: Advantage }>) => void }>()((set) => ({
  mode: readRollMode(),
  adv: 'none',
  set: (p) => {
    set(p);
    if (p.mode) remember(ROLL_MODE_KEY, p.mode);
  },
}));

const rollsD20 = (formula: string): boolean => (parseDiceTerms(formula) ?? []).some((t) => 'sides' in t && t.sides === 20);

/**
 * One roll from the Dice tab (a die, the typed field, a saved roll) with its settings. Advantage
 * goes out only with a formula of one d20, and a roll of any d20 puts it back to Normal (B2). A
 * roll with no d20 in it leaves it for the next one.
 */
export function rollWithSettings(formula: string, title?: string): boolean {
  const { mode, adv, set } = useDiceSettings.getState();
  if (!rollFormula(formula, mode, advantageFits(formula) ? adv : 'none', title)) return false;
  if (adv !== 'none' && rollsD20(formula)) set({ adv: 'none' });
  return true;
}

/** Abilities and skills a check names (board 20's Ask players). */
export const CHECKS: readonly { id: string; label: string }[] = [
  { id: 'strength', label: 'Strength' },
  { id: 'dexterity', label: 'Dexterity' },
  { id: 'constitution', label: 'Constitution' },
  { id: 'intelligence', label: 'Intelligence' },
  { id: 'wisdom', label: 'Wisdom' },
  { id: 'charisma', label: 'Charisma' },
  { id: 'acrobatics', label: 'Acrobatics' },
  { id: 'animal-handling', label: 'Animal Handling' },
  { id: 'arcana', label: 'Arcana' },
  { id: 'athletics', label: 'Athletics' },
  { id: 'deception', label: 'Deception' },
  { id: 'history', label: 'History' },
  { id: 'insight', label: 'Insight' },
  { id: 'intimidation', label: 'Intimidation' },
  { id: 'investigation', label: 'Investigation' },
  { id: 'medicine', label: 'Medicine' },
  { id: 'nature', label: 'Nature' },
  { id: 'perception', label: 'Perception' },
  { id: 'performance', label: 'Performance' },
  { id: 'persuasion', label: 'Persuasion' },
  { id: 'religion', label: 'Religion' },
  { id: 'sleight-of-hand', label: 'Sleight of Hand' },
  { id: 'stealth', label: 'Stealth' },
  { id: 'survival', label: 'Survival' },
];

export const checkLabel = (id: string): string => CHECKS.find((c) => c.id === id)?.label ?? id;

/** The six abilities, the saving throws Ask players offers (C1). */
export const SAVES: readonly { id: string; label: string }[] = CHECKS.slice(0, 6);

/** An ability's sheet key, from its id (`dexterity`) or its short form (`dex`). */
const ABILITY_KEY: Record<string, AbilityKey> = {
  strength: 'str',
  dexterity: 'dex',
  constitution: 'con',
  intelligence: 'int',
  wisdom: 'wis',
  charisma: 'cha',
};
const abilityKeyOf = (id: string): AbilityKey | undefined =>
  ABILITY_KEY[id] ?? (Object.values(ABILITY_KEY).includes(id as AbilityKey) ? (id as AbilityKey) : undefined);

/** The ability a skill rolls with (5e). */
const SKILL_ABILITY: Record<string, AbilityKey> = {
  acrobatics: 'dex',
  'animal-handling': 'wis',
  arcana: 'int',
  athletics: 'str',
  deception: 'cha',
  history: 'int',
  insight: 'wis',
  intimidation: 'cha',
  investigation: 'int',
  medicine: 'wis',
  nature: 'int',
  perception: 'wis',
  performance: 'cha',
  persuasion: 'cha',
  religion: 'int',
  'sleight-of-hand': 'dex',
  stealth: 'dex',
  survival: 'wis',
};

/** "Dexterity" off a short key, for a trap's or a room check's words. */
export const abilityName = (key: AbilityKey): string => checkLabel(Object.keys(ABILITY_KEY).find((id) => ABILITY_KEY[id] === key) ?? key);

/** What a roll is asked for: a check, a saving throw, or initiative. */
export type BonusKind = RequestKind | 'initiative';

/** The saves a character is proficient in from its starting class (5e); a later class adds none. */
const CLASS_SAVES: Record<string, readonly AbilityKey[]> = {
  artificer: ['con', 'int'],
  barbarian: ['str', 'con'],
  bard: ['dex', 'cha'],
  'blood hunter': ['dex', 'int'],
  cleric: ['wis', 'cha'],
  druid: ['int', 'wis'],
  fighter: ['str', 'con'],
  monk: ['str', 'dex'],
  paladin: ['wis', 'cha'],
  ranger: ['str', 'dex'],
  rogue: ['dex', 'int'],
  sorcerer: ['con', 'cha'],
  warlock: ['wis', 'cha'],
  wizard: ['int', 'wis'],
};

/** Where the character keeps a typed bonus for this roll; `check` as {@link bonusFor} takes it. */
export function typedKey(check: string, kind: BonusKind): string {
  if (kind === 'initiative') return bonusKey('initiative');
  const ability = abilityKeyOf(check);
  return ability ? bonusKey(kind, ability) : bonusKey('skill', check);
}

/**
 * C2: the bonus a seat rolls `check` with — the one its player typed (a later roll from the
 * sheet clears it), else the bonus its linked sheet showed in a roll of the same thing, else (a save its starting class is proficient in) the ability's modifier and the
 * proficiency bonus, else the ability's modifier off the sheet, else nothing. `from` says which.
 * `check` is a check id (`perception`, `dexterity`) or an ability key (`dex`).
 */
export function bonusFor(
  token: Pick<TokenDef, 'sheet' | 'bonuses'> | undefined,
  check: string,
  kind: BonusKind,
): { bonus: number; from: 'typed' | 'seen' | 'class' | 'ability' | 'none'; proficiency?: string } {
  const typed = token?.bonuses?.[typedKey(check, kind)];
  if (typed !== undefined) return { bonus: typed, from: 'typed' };
  const stats = token?.sheet?.stats;
  const mod = (key: AbilityKey | undefined) => (key ? stats?.abilities?.[key]?.mod : undefined);
  const pick = (seen: number | undefined, ability: number | undefined) =>
    seen !== undefined ? { bonus: seen, from: 'seen' as const } : ability !== undefined ? { bonus: ability, from: 'ability' as const } : { bonus: 0, from: 'none' as const };
  if (kind === 'initiative') return pick(stats?.seen?.initiative, mod('dex'));
  const ability = abilityKeyOf(check);
  if (kind === 'save') {
    const seen = ability ? stats?.seen?.saves?.[ability] : undefined;
    const first = token?.sheet?.classes?.[0]?.name.trim().toLowerCase();
    const proficient = !!ability && !!first && Object.hasOwn(CLASS_SAVES, first) && CLASS_SAVES[first]!.includes(ability);
    const m = mod(ability);
    if (seen === undefined && proficient && m !== undefined && stats?.proficiency !== undefined) return { bonus: m + stats.proficiency, from: 'class' };
    return pick(seen, m);
  }
  if (ability) return pick(stats?.seen?.checks?.[ability], mod(ability));
  const seen = Object.entries(stats?.seen?.skills ?? {}).find(([name]) => plainCheck(name) === plainCheck(check));
  const proficiency = seen && stats?.seen?.proficiencies?.[seen[0]];
  return { ...pick(seen?.[1], mod(SKILL_ABILITY[check])), ...(proficiency ? { proficiency } : {}) };
}

/** Who Ask players for a check goes to: null for every player, else these identity ids. */
export const useAskTargets = create<{ targets: string[] | null; set: (targets: string[] | null) => void }>()((set) => ({
  targets: null,
  set: (targets) => set({ targets }),
}));

/** Opens the Dice tab with this seat as the only target of Ask players for a check. */
export function askSeatForRoll(identityId: string): void {
  useAskTargets.getState().set([identityId]);
  useTableShell.setState({ dockTab: 'dice', lastDockTab: 'dice' });
}

/** "Perception check, DC 14". */
export const requestTitle = (r: Pick<RollRequest, 'label' | 'dc'>): string => (r.dc === undefined ? r.label : `${r.label}, DC ${r.dc}`);

/** Pass, fail, or nothing to judge (no DC). */
export const verdict = (r: Pick<RollRequest, 'dc'>, total: number): 'pass' | 'fail' | null =>
  r.dc === undefined ? null : total >= r.dc ? 'pass' : 'fail';

/** The requests this seat still owes an answer to (a player's prompt card). */
export function owedRequests(state: RollsState | undefined, identityId: string | undefined): RollRequest[] {
  if (!identityId) return [];
  return (state?.requests ?? []).filter(
    (r) => (r.targets === null || r.targets.includes(identityId)) && !r.results.some((x) => x.identityId === identityId),
  );
}

/** "Sleight of Hand" and `sleight-of-hand` are the same check. */
const plainCheck = (s: string): string => s.toLowerCase().replace(/[^a-z]/g, '');

/** A roll from the sheet that can answer something: a skill, ability check or save with a subject and a total. */
const answering = (roll: Pick<RollPost, 'kind' | 'subject' | 'total'>): roll is { kind: RollKind; subject: string; total: number } =>
  roll.total !== undefined && !!roll.subject && (roll.kind === 'skill' || roll.kind === 'ability' || roll.kind === 'save');

/**
 * The open request a roll from the sheet answers: a skill, ability check or save whose subject
 * is the check that was asked for, with a total to answer it with. A check asked for as a save
 * is answered by a save and nothing else (D4: the request's `kind` says which). Anything that
 * does not match is no answer.
 */
export function requestAnsweredBy(
  state: RollsState | undefined,
  identityId: string | undefined,
  roll: Pick<RollPost, 'kind' | 'subject' | 'total'>,
): RollRequest | undefined {
  if (!answering(roll)) return undefined;
  const subject = plainCheck(roll.subject);
  return owedRequests(state, identityId)
    .filter((r) => (requestKindOf(r) === 'save') === (roll.kind === 'save') && plainCheck(r.ability ?? r.label.replace(/\s+(check|saving throw|save)$/i, '')) === subject)
    .at(-1);
}

/**
 * D2: the open trap save or room check on this seat a roll from the sheet answers, the same way a
 * request is matched: a save answers a trap, an ability check answers a room check, and the
 * ability must be the one asked for. A player is only ever sent their own prompts.
 */
export function promptAnsweredBy(
  state: TriggersState | undefined,
  sceneId: string | null,
  identityId: string | undefined,
  roll: Pick<RollPost, 'kind' | 'subject' | 'total'>,
): TriggerPrompt | undefined {
  if (!state || !sceneId || !identityId || !answering(roll) || roll.kind === 'skill') return undefined;
  const subject = plainCheck(roll.subject);
  return sceneTriggersOf(state, sceneId)
    .prompts.filter(
      (p) =>
        p.targetIdentityId === identityId &&
        !!p.ability &&
        (p.kind === 'trap') === (roll.kind === 'save') &&
        plainCheck(abilityName(p.ability)) === subject,
    )
    .at(-1);
}

/** A player's token on the live scene: the PC they own (the one a request's quick action lands on). */
export function tokenOfSeat(tokens: TokensState | undefined, sceneId: string | null, identityId: string): Token | undefined {
  const scene = sceneId ? tokens?.byScene?.[sceneId] : undefined;
  const owned = Object.values(scene ?? {}).filter((t) => t.ownerId === identityId);
  return owned.find((t) => t.kind === 'pc') ?? owned[0];
}

/** The longest a table row's words may be (`CAPS.text` in packages/mechanics/src/rolls/module.ts). */
const ROW_TEXT_MAX = 200;

/** Rows typed as "1-10 Nothing" or "11 A wandering ogre", one a line, and the lines that are neither blank nor a row. */
export function parseTableRows(text: string): { rows: { range: [number, number]; text: string }[]; unread: string[] } {
  const rows: { range: [number, number]; text: string }[] = [];
  const unread: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const m = /^\s*(-?\d+)(?:\s*[-–]\s*(-?\d+))?\s+(.+?)\s*$/.exec(line);
    const lo = Number(m?.[1]);
    const hi = m?.[2] === undefined ? lo : Number(m[2]);
    if (!m || hi < lo || m[3].length > ROW_TEXT_MAX) unread.push(line.trim());
    else rows.push({ range: [lo, hi], text: m[3] });
  }
  return { rows, unread };
}

const clip = (s: string): string => (s.length > 24 ? `${s.slice(0, 24).trimEnd()}…` : s);

/** Why a new table cannot be saved yet, or null. `held` is how many the campaign has. */
export function tableProblem(name: string, die: string, rowsText: string, held: number): string | null {
  if (held >= MAX_TABLES) return `A campaign holds at most ${MAX_TABLES} tables. Delete one first.`;
  if (!name.trim()) return 'The table needs a name.';
  if (name.trim().length > LABEL_MAX) return `A name is at most ${LABEL_MAX} characters.`;
  if (!isValidFormula(die)) return `The die is not a roll. Try 1d20.`;
  const { rows, unread } = parseTableRows(rowsText);
  if (unread.length > 0) {
    const named = unread.slice(0, 3).map((line) => `"${clip(line)}"`).join(', ');
    const more = unread.length > 3 ? ` and ${unread.length - 3} more` : '';
    return `${countOf(unread.length, 'row')} cannot be read: ${named}${more}. A row reads "1-10 Nothing", with at most ${ROW_TEXT_MAX} characters.`;
  }
  if (rows.length === 0) return 'The table needs at least one row like "1-10 Nothing".';
  if (rows.length > MAX_TABLE_ROWS) return `A table holds at most ${MAX_TABLE_ROWS} rows. This one has ${rows.length}.`;
  return null;
}

/** Why a new saved roll cannot be saved yet, or null. `held` is how many the DM has. */
export function savedProblem(name: string, formula: string, held: number): string | null {
  if (held >= MAX_SAVED) return `A campaign holds at most ${MAX_SAVED} saved rolls. Delete one first.`;
  if (!name.trim()) return 'The roll needs a name.';
  if (name.trim().length > LABEL_MAX) return `A name is at most ${LABEL_MAX} characters.`;
  if (!isValidFormula(formula)) return FORMULA_REFUSED;
  return null;
}

/** How long a result chip stands beside its roller's token. */
export const CHIP_MS = 5000;

/** The log's newest rolls with a total, from the last `CHIP_MS`. */
export function recentResults(log: readonly RollEvent[] | undefined, now: number): RollEvent[] {
  return (log ?? []).filter((e) => typeof e.total === 'number' && now - e.at < CHIP_MS);
}

/** The dock row's context while the Dice tab is open. */
export const useDiceContext = (): string => modeContext(useDiceSettings((s) => s.mode));

/**
 * What the sheet says about Beyond20: linked, seen but not linked, or not heard from. A character
 * can follow a sheet that this browser is not hearing (the extension is not loaded here), which
 * is said as it is. `wide` marks the words that need a row to themselves.
 */
export function beyond20State(
  linked: string | undefined,
  detected: string | undefined,
  connected: boolean,
): { label: string; live: boolean; wide?: true } {
  if (linked && !connected) return { label: `Linked to ${linked}, but Beyond20 is not connected in this browser`, live: false, wide: true };
  if (linked) return { label: `Beyond20: ${linked}`, live: true };
  if (detected) return { label: `Beyond20 sees ${detected}`, live: true };
  return { label: 'Beyond20 not connected', live: false };
}
