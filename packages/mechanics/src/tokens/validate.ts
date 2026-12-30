// Wire payloads are untrusted: every field that reaches `setState` (and therefore the
// persisted row and every other client) is parsed here first. Also home to the D13 snap
// and the `canOccupy` seam S3's fog tightens.

import type { CommandError, Viewer } from '../contract'
import { refusal } from '../doors/types'
import { CONDITIONS, HP_MAX, type Condition } from '../initiative/types'
import {
  ROOM_UNEXPLORED,
  SIZE_CELLS,
  bonusKey,
  type AbilityKey,
  type Disposition,
  type HpVisibility,
  type Nameplate,
  type SceneVision,
  type SheetStats,
  type Token,
  type TokenDef,
  type TokenEffect,
  type TokenKind,
  type TokenSheet,
  type TokenSize,
} from './types'

export const NAME_MAX = 60
export const ID_MAX = 64
export const COLOR_MAX = 32
// ponytail: flat caps, not quotas — library + instances share one JSON row per campaign
// (D5/D12), so the thing worth bounding is total row size. Revisit if a table shows up.
export const LIBRARY_MAX = 500
export const SCENE_TOKENS_MAX = 500

export const SIZES = Object.keys(SIZE_CELLS) as TokenSize[]
export const DISPOSITIONS: readonly Disposition[] = ['friendly', 'neutral', 'hostile']
const VISION_MODES: readonly NonNullable<TokenDef['sight']>['visionMode'][] = [
  'normal',
  'darkvision',
]

/** A refusal on its way out to the sender; the handler turns it into a CommandError. */
export class Reject extends Error {
  readonly code: CommandError['code']
  constructor(code: CommandError['code'], message: string) {
    super(message)
    this.code = code
  }
}

export function bad(message: string): never {
  throw new Reject('invalid-command', message)
}

export function denied(message: string): never {
  throw new Reject('unauthorized', message)
}

export function str(v: unknown, field: string, max: number): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) {
    bad(`${field} must be a string of 1..${max} characters`)
  }
  return v
}

export function num(v: unknown, field: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad(`${field} must be a finite number`)
  return v
}

export function bool(v: unknown, field: string): boolean {
  if (typeof v !== 'boolean') bad(`${field} must be a boolean`)
  return v
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], field: string): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) {
    bad(`${field} must be one of: ${allowed.join(', ')}`)
  }
  return v as T
}

export function obj(v: unknown, field: string): Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) bad(`${field} must be an object`)
  return v as Record<string, unknown>
}

function nullableId(v: unknown, field: string): string | null {
  return v === null ? null : str(v, field, ID_MAX)
}

/**
 * D13: odd-width tokens sit on cell centres, even-width ones on cell intersections. Tiny
 * renders at half a cell but snaps like a 1×1 (ponytail: half-cell snapping when someone
 * asks for it).
 */
export function snap(v: number, size: TokenSize): number {
  const cells = Math.max(1, SIZE_CELLS[size])
  return cells % 2 === 1 ? Math.floor(v) + 0.5 : Math.round(v)
}

/** One step of the walk keys: `[dx, dy]`, each -1, 0 or 1, and not both 0. */
export function parseStep(v: unknown): [number, number] {
  if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => n === -1 || n === 0 || n === 1) || (v[0] === 0 && v[1] === 0)) {
    bad('step must be [dx, dy], each -1, 0 or 1, and not both 0')
  }
  return [v[0], v[1]]
}

/**
 * S3 D8 — where a player token may stand: what the walk grid allows, or with no walk grid,
 * ground the players have. The DM is fenced by none of it, and a scene with no map
 * (`scene` null) has nothing to enforce. Called on every place and move — module.test.ts
 * pins the call site.
 */
export function canOccupy(
  token: Token,
  pos: { x: number; y: number },
  scene: SceneVision | null,
  role: Viewer['role'],
): boolean {
  // Delegates rather than repeating the rule: `occupyRefusal` answers the same question
  // with the cause attached, and two copies of "where may a token stand" would drift.
  return occupyRefusal(token, pos, scene, role) === null
}

/**
 * The same question as `canOccupy`, answered with the reason instead of a boolean —
 * `null` when the space is fine.
 *
 * `canOccupy` collapsed locked door, closed door, unexplored room and unzoned map into one
 * sentence, so the player got "that space cannot be occupied" whichever it was and could
 * not tell a door they could open from a wall. Every cause below is already sitting in the
 * data the check reads; only the boolean return threw them away.
 *
 * The message keeps "that space cannot be occupied" verbatim after the prefix. That string
 * is what the shipped client matches to decide a refusal is a move refusal at all, so the
 * wire stays backward compatible and the prefix is purely additive.
 */
export function occupyRefusal(
  token: Token,
  pos: { x: number; y: number },
  scene: SceneVision | null,
  role: Viewer['role'],
  from: { x: number; y: number } | null = null,
  step = false,
): string | null {
  if (role === 'dm' || !scene) return null
  // Table fix pass §2.3: where the scene has a walk grid, it is the whole answer.
  if (scene.walkRefusal) return scene.walkRefusal(token, pos, from, step)
  // Fog rework: with no walk grid to ask, ground the players have is where a token may stand.
  return scene.known(token.levelId, pos.x, pos.y) ? null : refusal(ROOM_UNEXPLORED, null, 'that space cannot be occupied')
}

export function parseSight(v: unknown): TokenDef['sight'] {
  if (v === null) return null
  const o = obj(v, 'sight')
  return {
    range: num(o.range, 'sight.range'),
    angle: num(o.angle, 'sight.angle'),
    visionMode: oneOf(o.visionMode, VISION_MODES, 'sight.visionMode'),
  }
}

export const SHEET_NAME_MAX = 60
export const SHEET_ID_MAX = 40
export const SHEET_URL_MAX = 300

/** `avatar` only survives as any `https://` link (or overlong) — DDB serves portraits from CDN
 *  hosts, and it's stored, never rendered, so a wide host allowlist there is not a clickable-
 *  link risk. */
function httpsUrl(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= max && v.startsWith('https://')
    ? v
    : undefined
}

/** `url` is what `PlayerList`/`MePanel` render as a clickable anchor next to the player's own
 *  name — anything but D&D Beyond's own domain would let a player publish an arbitrary link to
 *  every seat at the table under their character's name, so this is host-locked rather than
 *  just scheme-checked. */
const DNDBEYOND_URL = /^https:\/\/(www\.)?dndbeyond\.com\//
function dndbeyondUrl(v: unknown, max: number): string | undefined {
  return typeof v === 'string' && v.length > 0 && v.length <= max && DNDBEYOND_URL.test(v)
    ? v
    : undefined
}

/**
 * An address on D&D Beyond itself: `https:`, host `dndbeyond.com` or one under it, no
 * credentials, no port. The one rule for every address a sheet hands the table that some other
 * seat's browser loads (a shown card's picture) or the server fetches (the portrait copy). A
 * look-alike (`dndbeyond.com.evil.test`, `evildndbeyond.com`) is not under it.
 */
export function dndBeyondAddress(raw: unknown, max: number): URL | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > max) return null
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  const host = url.hostname.toLowerCase()
  return host === 'dndbeyond.com' || host.endsWith('.dndbeyond.com') ? url : null
}

/**
 * A player's D&D Beyond sheet, captured off a Beyond20 payload and stashed on the token that
 * claims it — display/link data only, never re-derived from or trusted for anything else.
 * Unlike `parseSight`/`parseLight`, a bad `name` does not reject the whole command: it returns
 * `undefined` so the caller decides (`update` refuses an explicit-but-nameless sheet, the same
 * way it refuses any other malformed field). `id`/`url`/`avatar` are each optional and dropped
 * independently when invalid rather than sinking a sheet that otherwise has a good name.
 */
export function parseSheet(v: unknown): TokenSheet | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  const name = typeof o.name === 'string' ? o.name.trim() : ''
  if (!name || name.length > SHEET_NAME_MAX) return undefined
  const id =
    typeof o.id === 'string' && o.id.length > 0 && o.id.length <= SHEET_ID_MAX ? o.id : undefined
  const url = dndbeyondUrl(o.url, SHEET_URL_MAX)
  const avatar = httpsUrl(o.avatar, SHEET_URL_MAX)
  const classes = o.classes === undefined ? undefined : quietly(() => parseClasses(o.classes))
  const level = o.level === undefined ? undefined : quietly(() => parseSheetLevel(o.level))
  const race = o.race === undefined ? undefined : quietly(() => str(o.race, 'race', SHEET_RACE_MAX))
  const exhaustion = o.exhaustion === undefined ? undefined : quietly(() => parseExhaustion(o.exhaustion))
  const stats = o.stats === undefined ? undefined : parseSheetStats(o.stats)
  return {
    name,
    ...(id ? { id } : {}),
    ...(url ? { url } : {}),
    ...(avatar ? { avatar } : {}),
    ...(classes ? { classes } : {}),
    ...(level !== undefined ? { level } : {}),
    ...(race ? { race } : {}),
    ...(exhaustion !== undefined ? { exhaustion } : {}),
    ...(stats ? { stats } : {}),
  }
}

export const ABILITIES: readonly AbilityKey[] = ['str', 'dex', 'con', 'int', 'wis', 'cha']
export const SPELLCASTING_MAX = 6
export const SEEN_SKILLS_MAX = 30
export const SEEN_NAME_MAX = 40

/**
 * The sheet's own numbers (`abilities`, `proficiency`, `spellcasting`), each part parsed on its
 * own and dropped quietly when bad. Undefined when no part survives. `seen` is never taken
 * here: it only comes from the character's rolls (`mergeSeen`).
 */
export function parseSheetStats(v: unknown): Omit<SheetStats, 'seen'> | undefined {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return undefined
  const o = v as Record<string, unknown>
  const abilities = o.abilities === undefined ? undefined : quietly(() => parseAbilities(o.abilities))
  const proficiency = o.proficiency === undefined ? undefined : quietly(() => whole(o.proficiency, 'proficiency', 2, 6))
  const spellcasting = o.spellcasting === undefined ? undefined : quietly(() => parseSpellcasting(o.spellcasting))
  const out = {
    ...(abilities ? { abilities } : {}),
    ...(proficiency !== undefined ? { proficiency } : {}),
    ...(spellcasting ? { spellcasting } : {}),
  }
  return Object.keys(out).length ? out : undefined
}

function parseAbilities(v: unknown): NonNullable<SheetStats['abilities']> {
  const o = obj(v, 'abilities')
  const out: NonNullable<SheetStats['abilities']> = {}
  for (const [key, raw] of Object.entries(o)) {
    const ability = oneOf(key, ABILITIES, 'abilities')
    const a = obj(raw, `abilities.${key}`)
    out[ability] = { score: whole(a.score, `abilities.${key}.score`, 1, 30), mod: whole(a.mod, `abilities.${key}.mod`, -5, 10) }
  }
  if (!Object.keys(out).length) bad('abilities must name at least one ability')
  return out
}

function parseSpellcasting(v: unknown): NonNullable<SheetStats['spellcasting']> {
  if (!Array.isArray(v) || v.length === 0 || v.length > SPELLCASTING_MAX) {
    bad(`spellcasting must be an array of 1..${SPELLCASTING_MAX}`)
  }
  return v.map((raw, i) => {
    const o = obj(raw, `spellcasting[${i}]`)
    const dc = o.dc === undefined ? undefined : whole(o.dc, `spellcasting[${i}].dc`, 1, 40)
    const attack = o.attack === undefined ? undefined : whole(o.attack, `spellcasting[${i}].attack`, -10, 30)
    return {
      name: str(o.name, `spellcasting[${i}].name`, SHEET_CLASS_NAME_MAX),
      ...(dc !== undefined ? { dc } : {}),
      ...(attack !== undefined ? { attack } : {}),
    }
  })
}

const seenBonus = (v: unknown, field: string) => whole(v, field, -20, 40)

/**
 * `seen` with one roll's bonuses laid over it: `{skill?: {name, bonus, proficiency?}, check?:
 * {ability, bonus}, save?: {ability, bonus}, initiative?}`, each part parsed on its own and dropped quietly when bad. A new skill past
 * {@link SEEN_SKILLS_MAX} is dropped. Returns `seen` itself when nothing usable was given.
 */
export function mergeSeen(seen: SheetStats['seen'], v: unknown): SheetStats['seen'] {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return seen
  const o = v as Record<string, unknown>
  const skill = o.skill === undefined ? undefined : quietly(() => {
    const s = obj(o.skill, 'seen.skill')
    const name = str(typeof s.name === 'string' ? s.name.trim().toLowerCase() : s.name, 'seen.skill.name', SEEN_NAME_MAX)
    const word = s.proficiency === undefined ? undefined : quietly(() => str(s.proficiency, 'seen.skill.proficiency', SEEN_NAME_MAX))
    return { name, bonus: seenBonus(s.bonus, 'seen.skill.bonus'), word }
  })
  const check = o.check === undefined ? undefined : quietly(() => {
    const s = obj(o.check, 'seen.check')
    return { ability: oneOf(s.ability, ABILITIES, 'seen.check.ability'), bonus: seenBonus(s.bonus, 'seen.check.bonus') }
  })
  const save = o.save === undefined ? undefined : quietly(() => {
    const s = obj(o.save, 'seen.save')
    return { ability: oneOf(s.ability, ABILITIES, 'seen.save.ability'), bonus: seenBonus(s.bonus, 'seen.save.bonus') }
  })
  const initiative = o.initiative === undefined ? undefined : quietly(() => seenBonus(o.initiative, 'seen.initiative'))
  const skills = seen?.skills ?? {}
  const roomFor = skill && (skill.name in skills || Object.keys(skills).length < SEEN_SKILLS_MAX)
  if (!roomFor && !check && !save && initiative === undefined) return seen
  return {
    ...seen,
    ...(skill && roomFor ? { skills: { ...skills, [skill.name]: skill.bonus } } : {}),
    ...(skill?.word && roomFor ? { proficiencies: { ...seen?.proficiencies, [skill.name]: skill.word } } : {}),
    ...(check ? { checks: { ...seen?.checks, [check.ability]: check.bonus } } : {}),
    ...(save ? { saves: { ...seen?.saves, [save.ability]: save.bonus } } : {}),
    ...(initiative !== undefined ? { initiative } : {}),
  }
}

/** The typed bonuses a roll from the sheet stands in for: the {@link bonusKey} of each one it showed. */
export function seenKeys(v: unknown): string[] {
  const roll = mergeSeen(undefined, v)
  return [
    ...Object.keys(roll?.skills ?? {}).map((name) => bonusKey('skill', name)),
    ...Object.keys(roll?.checks ?? {}).map((ability) => bonusKey('check', ability)),
    ...Object.keys(roll?.saves ?? {}).map((ability) => bonusKey('save', ability)),
    ...(roll?.initiative !== undefined ? [bonusKey('initiative')] : []),
  ]
}

export function parseBonusKey(v: unknown): string {
  if (typeof v === 'string' && /^(initiative|(check|save):(str|dex|con|int|wis|cha)|skill:[a-z]{1,40})$/.test(v)) return v
  return bad('key must name a skill, a check, a save or initiative')
}

/** Every skill, check and save there is, and room for a sheet's own. */
export const TYPED_BONUSES_MAX = 60

export const parseTypedBonus = (v: unknown): number => whole(v, 'bonus', -40, 40)

/** A sheet's optional part that is bad is dropped, not refused (see `parseSheet`). */
function quietly<T>(parse: () => T): T | undefined {
  try {
    return parse()
  } catch (err) {
    if (err instanceof Reject) return undefined
    throw err
  }
}

export const SHEET_CLASSES_MAX = 6
export const SHEET_CLASS_NAME_MAX = 40
export const SHEET_RACE_MAX = 40
export const EXHAUSTION_MAX = 10
export const CONCENTRATION_MAX = 60
/** How many condition names one sheet update may carry before the filter runs. */
export const SHEET_CONDITIONS_MAX = 30

/** `{name ≤ 40, level 1..20}[]`, at most 6. */
export function parseClasses(v: unknown): NonNullable<TokenSheet['classes']> {
  if (!Array.isArray(v) || v.length > SHEET_CLASSES_MAX) bad(`classes must be an array of at most ${SHEET_CLASSES_MAX}`)
  return v.map((raw, i) => {
    const o = obj(raw, `classes[${i}]`)
    return { name: str(o.name, `classes[${i}].name`, SHEET_CLASS_NAME_MAX), level: whole(o.level, `classes[${i}].level`, 1, 20) }
  })
}

export function parseSheetLevel(v: unknown): number {
  return whole(v, 'level', 1, 20)
}

export function parseExhaustion(v: unknown): number {
  return whole(v, 'exhaustion', 0, EXHAUSTION_MAX)
}

export function parseConcentration(v: unknown): string {
  return str(v, 'concentration', CONCENTRATION_MAX)
}

/** `{passed 0..3, failed 0..3}`. */
export function parseDeathSaves(v: unknown): NonNullable<TokenDef['deathSaves']> {
  const o = obj(v, 'deathSaves')
  return { passed: whole(o.passed, 'deathSaves.passed', 0, 3), failed: whole(o.failed, 'deathSaves.failed', 0, 3) }
}

/**
 * A sheet's conditions: D&D Beyond's names, lower-cased, kept only when they are one of
 * {@link CONDITIONS}; anything else (a homebrew condition, a typo) is dropped, not refused.
 */
export function sheetConditions(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > SHEET_CONDITIONS_MAX) {
    bad(`conditions must be an array of at most ${SHEET_CONDITIONS_MAX}`)
  }
  const known: readonly string[] = CONDITIONS
  const names = v.flatMap((c) => (typeof c === 'string' ? [c.trim().toLowerCase()] : []))
  return [...new Set(names.filter((c) => known.includes(c)))]
}

export function parseLight(v: unknown): TokenDef['light'] {
  if (v === null) return null
  const o = obj(v, 'light')
  return {
    dim: num(o.dim, 'light.dim'),
    bright: num(o.bright, 'light.bright'),
    color: str(o.color, 'light.color', COLOR_MAX),
    angle: num(o.angle, 'light.angle'),
  }
}

export type DefFields = Omit<TokenDef, 'id'>

/**
 * The fields a def and a placed instance share. `base` is the def being patched (library
 * upsert) or instantiated (place); anything the payload omits falls back to it, then to a
 * default. Only `name` has no default.
 */
/** `null` clears pack art; absent leaves it alone (parseDefFields' base fallback). */
function parsePackAsset(v: unknown): TokenDef['packAsset'] {
  if (v === null) return undefined
  const o = obj(v, 'packAsset')
  return { packId: str(o.packId, 'packAsset.packId', ID_MAX), assetId: str(o.assetId, 'packAsset.assetId', ID_MAX) }
}

export const KINDS: readonly TokenKind[] = ['pc', 'npc', 'monster']
export const NAMEPLATES: readonly Nameplate[] = ['hover', 'always', 'never']
export const HP_VISIBILITY: readonly HpVisibility[] = ['dm', 'owner', 'all']
export const AC_MAX = 99
export const SPEED_MAX = 999
export const EFFECT_NAME_MAX = 40
export const EFFECTS_MAX = 20
export const ROUNDS_MAX = 999

function whole(v: unknown, field: string, min: number, max: number): number {
  const n = num(v, field)
  if (!Number.isInteger(n) || n < min || n > max) bad(`${field} must be a whole number in ${min}..${max}`)
  return n
}

/**
 * `{max, current?, temp?}`; `current` defaults to `max` and is clamped into `0..max`. `temp`
 * is 0..9999 and 0 is stored as absent.
 */
export function parseHp(v: unknown): NonNullable<TokenDef['hp']> {
  const o = obj(v, 'hp')
  const max = whole(o.max, 'hp.max', 1, HP_MAX)
  const current = o.current === undefined ? max : whole(o.current, 'hp.current', -HP_MAX, HP_MAX)
  const temp = o.temp === undefined ? 0 : whole(o.temp, 'hp.temp', 0, HP_MAX)
  return { current: Math.max(0, Math.min(max, current)), max, ...(temp > 0 ? { temp } : {}) }
}

export function parseCondition(v: unknown, field = 'name'): Condition {
  return oneOf(v, CONDITIONS, field)
}

export function parseConditions(v: unknown): string[] {
  if (!Array.isArray(v)) bad('conditions must be an array')
  return [...new Set(v.map((c, i) => parseCondition(c, `conditions[${i}]`)))]
}

export function parseEffects(v: unknown): TokenEffect[] {
  if (!Array.isArray(v) || v.length > EFFECTS_MAX) bad(`effects must be an array of at most ${EFFECTS_MAX}`)
  return v.map((raw, i) => {
    const o = obj(raw, `effects[${i}]`)
    return {
      name: str(o.name, `effects[${i}].name`, EFFECT_NAME_MAX),
      roundsLeft: whole(o.roundsLeft, `effects[${i}].roundsLeft`, 1, ROUNDS_MAX),
    }
  })
}

export function parseAc(v: unknown): number {
  return whole(v, 'ac', 0, AC_MAX)
}

export function parsePassive(v: unknown): number {
  return whole(v, 'passive', 0, AC_MAX)
}

export function parseSpeed(v: unknown): number {
  return whole(v, 'speed', 0, SPEED_MAX)
}

/** A token's ring (table lobby pass): `#rrggbb`, lower or upper case, or `none`. */
export function parseRing(v: unknown): string {
  if (v === 'none' || (typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v))) return v as string
  return bad("ring must be '#rrggbb' or 'none'")
}

/**
 * Table v2 — a def or token with every new field filled: `kind` npc, `nameplate` hover,
 * `showHp` dm, no conditions, no effects. Rows written before the fields existed read through
 * this (the server's tokens validator and session spawn call it on old `TokenDef` rows).
 * Pure; returns the same object when nothing was missing.
 */
export function normalizeTokenDef<T extends TokenDef>(def: T): T & Required<Pick<TokenDef, 'kind' | 'nameplate' | 'showHp' | 'conditions' | 'effects'>> {
  if (def.kind && def.nameplate && def.showHp && def.conditions && def.effects) {
    return def as T & Required<Pick<TokenDef, 'kind' | 'nameplate' | 'showHp' | 'conditions' | 'effects'>>
  }
  return {
    ...def,
    kind: def.kind ?? 'npc',
    nameplate: def.nameplate ?? 'hover',
    showHp: def.showHp ?? 'dm',
    conditions: def.conditions ?? [],
    effects: def.effects ?? [],
  }
}

/** Optional numeric/owner fields: present in the payload wins (`null` clears), else the base. */
function optional<T>(p: Record<string, unknown>, key: string, base: T | undefined, parse: (v: unknown) => T): T | undefined {
  if (p[key] === undefined) return base
  return p[key] === null ? undefined : parse(p[key])
}

export function parseDefFields(p: Record<string, unknown>, base?: TokenDef): DefFields {
  const packAsset = p.packAsset !== undefined ? parsePackAsset(p.packAsset) : base?.packAsset
  let hp = optional(p, 'hp', base?.hp, parseHp)
  // A pool edit that does not name temporary hit points leaves the sheet's in place, as `update` does.
  if (hp && p.hp !== undefined && base?.hp?.temp && obj(p.hp, 'hp').temp === undefined) hp = { ...hp, temp: base.hp.temp }
  // A pool named above 0 ends the death saves.
  const deathSaves = p.hp !== undefined && hp && hp.current > 0 ? undefined : base?.deathSaves
  const ac =optional(p, 'ac', base?.ac, parseAc)
  const speed = optional(p, 'speed', base?.speed, parseSpeed)
  const passive = optional(p, 'passive', base?.passive, parsePassive)
  const ownerIdentityId = optional(p, 'ownerIdentityId', base?.ownerIdentityId, (v) => str(v, 'ownerIdentityId', ID_MAX))
  const ownerName = optional(p, 'ownerName', base?.ownerName, (v) => str(v, 'ownerName', NAME_MAX))
  const ring = optional(p, 'ring', base?.ring, parseRing)
  return {
    name: p.name !== undefined ? str(p.name, 'name', NAME_MAX) : (base?.name ?? bad('name is required')),
    imageAssetId:
      p.imageAssetId !== undefined
        ? nullableId(p.imageAssetId, 'imageAssetId')
        : (base?.imageAssetId ?? null),
    size: p.size !== undefined ? oneOf(p.size, SIZES, 'size') : (base?.size ?? 'medium'),
    disposition:
      p.disposition !== undefined
        ? oneOf(p.disposition, DISPOSITIONS, 'disposition')
        : (base?.disposition ?? 'neutral'),
    sight: p.sight !== undefined ? parseSight(p.sight) : (base?.sight ?? null),
    light: p.light !== undefined ? parseLight(p.light) : (base?.light ?? null),
    ...(packAsset ? { packAsset } : {}),
    kind: p.kind !== undefined ? oneOf(p.kind, KINDS, 'kind') : (base?.kind ?? 'npc'),
    nameplate: p.nameplate !== undefined ? oneOf(p.nameplate, NAMEPLATES, 'nameplate') : (base?.nameplate ?? 'hover'),
    showHp: p.showHp !== undefined ? oneOf(p.showHp, HP_VISIBILITY, 'showHp') : (base?.showHp ?? 'dm'),
    conditions: p.conditions !== undefined ? parseConditions(p.conditions) : (base?.conditions ?? []),
    effects: p.effects !== undefined ? parseEffects(p.effects) : (base?.effects ?? []),
    ...(hp ? { hp } : {}),
    ...(ac !== undefined ? { ac } : {}),
    ...(speed !== undefined ? { speed } : {}),
    ...(passive !== undefined ? { passive } : {}),
    ...(ownerIdentityId ? { ownerIdentityId } : {}),
    ...(ownerName ? { ownerName } : {}),
    ...(ring ? { ring } : {}),
    // The sheet link and what it brings are the player's (`pc-link-sheet`, `pc-sync-sheet`):
    // never taken from this payload, only carried from the def, so a token placed from it
    // follows the same sheet and a DM's library edit leaves the link alone.
    ...(base?.sheet ? { sheet: base.sheet } : {}),
    ...(base?.concentration ? { concentration: base.concentration } : {}),
    ...(deathSaves ? { deathSaves } : {}),
    ...(base?.bonuses ? { bonuses: base.bonuses } : {}),
  }
}
