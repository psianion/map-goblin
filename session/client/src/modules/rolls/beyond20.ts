/**
 * §2.4.4 / D7 — the Beyond20 bridge. Beyond20 renders a roll on D&D Beyond and dispatches
 * it into whatever page is listening; we translate that into a `rolls:post` command and
 * send it. No dice are rolled here and none are checked: everything below is display data,
 * length-capped on the way out and capped again by the server, which trusts none of it.
 *
 * Attribution is the tab's own identity (D7) — the character name only rides along as a
 * label, so nothing here needs to know who you are.
 *
 * Shapes verified against Beyond20 source, not just the published API doc — see
 * docs/beyond20-vtt-capabilities.md for the full reference and the two divergences below.
 */

import type { InitiativeState } from '@dnd/mechanics/initiative'
import type { RollCard, RollDamage, RollKind, RollPost, RollSpell, RollsState } from '@dnd/mechanics/rolls'
import { countSave, dndBeyondAddress, ownCharacter, ownPcOf, type TokenDef, type TokensState } from '@dnd/mechanics/tokens'
import { type DetectedSheet, useDetectedSheet } from '../../session/detectedSheet'
import { captureFromRoll } from '../../session/initiativeView'
import { trySendCommand, useSessionStore } from '../../session/store'
import type { TriggersState } from '@dnd/mechanics/triggers'
import { rollsD20 } from '../../shell/foldRepeats'
import { promptAnsweredBy, requestAnsweredBy } from './dice'
import { inOneTab } from './oneTab'
import { cleanFacts, rollLabel } from './rollKinds'
import { abilityKey, parseSheetCharacter, signed, type SheetCharacter } from './sheetCharacter'
import { syncSheet } from './sheetLink'
import { sendOrKeep } from './unsent'

/** Mirrors the server's caps (§2.2) so an overlong roll is trimmed, not rejected. */
const CAPS = {
  characterName: 60,
  title: 100,
  formula: 100,
  breakdown: 200,
  text: 200,
  description: 2000,
} as const

const cap = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const arr = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** `total_damages` values are Roll JSON objects; `damage_rolls[n][1]` can be either a Roll
 *  object, a plain message string, or (defensively) a bare number — this reads a display
 *  total whichever shape shows up (§4/§5). */
const rollTotal = (value: unknown): string | undefined => {
  const asString = cap(value, 40)
  if (asString !== undefined) return asString
  const asNumber = num(value)
  if (asNumber !== undefined) return String(asNumber)
  const total = num(obj(value).total)
  return total !== undefined ? String(total) : undefined
}

/** advantage on the wire (§9): only these four values mark the roll, the rest add nothing. */
const ADVANTAGE_MARKERS: Record<number, string> = {
  3: ' (adv)',
  4: ' (dis)',
  6: ' (super adv)',
  7: ' (super dis)',
}

/** Unlike `cap()`, this drops an over-length value instead of truncating it — a sliced URL is
 *  a broken link that still looks valid, which is worse than not stashing one at all. */
const dropIfOverlong = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined

/**
 * A player's sheet, off a Beyond20 `character` object — but only a PC's (§6): `type` is
 * `"Character"` for a PC, `"Monster" | "Vehicle" | "Creature" | "Extra-Vehicle"` for
 * everything else, and the DM rolling a monster stat block must never be offered a bind to
 * it. Loosely mirrors the server's caps (`@dnd/mechanics/tokens` validate.ts `SHEET_*`) —
 * the server is the real gate (host-locks `url` to dndbeyond.com on top of this), this only
 * keeps the stash from holding obvious junk.
 */
function sheetFromCharacter(value: unknown): DetectedSheet | undefined {
  const c = obj(value)
  if (c.type !== 'Character') return undefined
  const name = cap(c.name, CAPS.characterName)
  if (!name) return undefined
  const id = dropIfOverlong(c.id, 40)
  const url = dropIfOverlong(c.url, 300)
  const avatar = dropIfOverlong(c.avatar, 300)
  return { name, ...(id ? { id } : {}), ...(url ? { url } : {}), ...(avatar ? { avatar } : {}) }
}

/** Beyond20's roll `type` → what the table calls it. Types that only show a card (spell-card,
 *  item, trait, avatar) are `shown` unless they carry rolls, and the rest (digital-dice,
 *  custom, anything new) stay plain rolls. */
const KIND_OF_TYPE: Record<string, RollKind> = {
  skill: 'skill',
  'saving-throw': 'save',
  ability: 'ability',
  attack: 'attack',
  'spell-attack': 'spell',
  initiative: 'initiative',
  'death-save': 'death-save',
  'hit-dice': 'hit-dice',
  'roll-table': 'table',
  'chat-message': 'chat',
}
const CARD_OF_TYPE: Record<string, { what: RollCard['what']; rolled: RollKind | null }> = {
  'spell-card': { what: 'spell', rolled: 'spell' },
  item: { what: 'item', rolled: 'item' },
  trait: { what: 'trait', rolled: 'trait' },
  avatar: { what: 'portrait', rolled: null },
}
const ABILITY_NAMES: Record<string, string> = {
  STR: 'Strength',
  DEX: 'Dexterity',
  CON: 'Constitution',
  INT: 'Intelligence',
  WIS: 'Wisdom',
  CHA: 'Charisma',
}
/** The caps the server enforces on the new fields; over-long is refused there, so it is cut here. */
const KIND_CAPS = { subject: 40, damageType: 20, spellFact: 40, cardName: 100, cardFact: 60, image: 300 } as const

/** "Strength Check" → "Strength", "Wisdom Saving Throw" → "Wisdom": the name of the thing rolled. */
const plainName = (value: unknown, max: number): string | undefined =>
  cap(typeof value === 'string' ? value.replace(/\s+(check|saving throw|save)$/i, '') : undefined, max)

/** The natural d20 of a kept roll when Beyond20 says which die it was (the `parts` of the roll). */
function naturalDie(kept: Record<string, unknown> | undefined): number | undefined {
  const part = obj(arr(kept?.parts)[0])
  if (part.faces !== 20 || part.amount !== 1) return undefined
  return num(obj(arr(part.rolls)[0]).roll)
}

/** The natural 20 or 1 of a kept roll. The sheet flags the highest and lowest face of any die as critical; only a d20's counts. */
function naturalOf(kept: Record<string, unknown> | undefined): 20 | 1 | undefined {
  const die = naturalDie(kept)
  if (die !== undefined) return die === 20 || die === 1 ? die : undefined
  const { faces } = obj(arr(kept?.parts)[0])
  if (typeof kept?.formula === 'string' ? !rollsD20(kept.formula) : faces !== undefined && faces !== 20) return undefined
  return kept?.['critical-success'] === true ? 20 : kept?.['critical-failure'] === true ? 1 : undefined
}

/** What a death save counts by: the total the kept d20 made, and its natural face when that was a 20 or a 1. */
export function deathSaveOf(detail: unknown): { total: number; nat?: 20 | 1 } | undefined {
  const rolls = arr(obj(Array.isArray(detail) ? detail[0] : detail).attack_rolls).map(obj)
  const kept = rolls.find((r) => r.discarded !== true && num(r.total) !== undefined) ?? rolls[0]
  const total = num(kept?.total)
  if (total === undefined) return undefined
  const nat = naturalOf(kept)
  return { total, ...(nat ? { nat } : {}) }
}

/** The dice a roll's `parts` rolled, as "d20 15 +4": each die with what it showed, the numbers
 *  between them with their sign (a +0 says nothing). `short` writes a lone die as "d20". `dropped`
 *  are the faces of a d20 the roll did not keep, shown struck after the kept one as "✗6". */
function partsText(roll: Record<string, unknown> | undefined, short: boolean, dropped: number[] = []): string | undefined {
  const out: string[] = []
  let sign = ''
  for (const part of arr(roll?.parts)) {
    if (typeof part === 'string') {
      sign = part.trim()
      continue
    }
    const n = num(part)
    if (n !== undefined) {
      if (n !== 0 || sign === '*' || sign === '/') out.push(`${sign}${n}`)
    } else {
      const die = obj(part)
      const faces = arr(die.rolls).flatMap((r) => num(obj(r).roll) ?? [])
      if (faces.length === 0) {
        sign = ''
        continue
      }
      const label = cap(die.formula, 20) ?? `${faces.length}d${num(die.faces) ?? '?'}`
      const struck = dropped.length > 0 && out.length === 0 ? ` ✗${dropped.join(',')}` : ''
      out.push(`${sign}${short ? label.replace(/^1d/, 'd') : label} ${faces.join(',')}${struck}`)
    }
    sign = ''
  }
  return out.length > 0 ? out.join(' ') : undefined
}

/** What was rolled, for the line: the attack's dice, then each damage roll's, "d20 15 +4, 1d4 2 +2". */
function diceDetail(rolls: Record<string, unknown>[], kept: Record<string, unknown> | undefined, noSingleTotal: boolean, damageRolls: unknown[]): string | undefined {
  const dropped = rolls
    .filter((r) => r.discarded === true)
    .flatMap((r) => arr(obj(arr(r.parts).find((p) => typeof p === 'object')).rolls).flatMap((x) => num(obj(x).roll) ?? []))
  const attack = noSingleTotal
    ? rolls.flatMap((r) => partsText(r, true) ?? []).join(' / ')
    : partsText(kept, true, dropped)
  const damage = damageRolls.flatMap((entry) => partsText(obj(arr(entry)[1]), false) ?? []).join(', ')
  return [attack, damage].filter(Boolean).join(', ') || undefined
}

function damageOf(entries: unknown[]): RollDamage[] {
  const out: RollDamage[] = []
  for (const entry of entries) {
    if (out.length >= 8) break
    const [label, roll] = arr(entry)
    const amount = num(obj(roll).total) ?? num(roll)
    if (amount === undefined || !Number.isInteger(amount) || amount < 0 || amount > 9999) continue
    const raw = cap(label, 40)?.toLowerCase() ?? ''
    const crit = /^critical\s+/.test(raw)
    // The sheet labels a type "Piercing Damage"; the line says "piercing" and adds "damage" itself.
    const word = raw.replace(/^critical\s+/, '').replace(/\s+damage$/, '')
    const healing = word === 'healing' || word === 'temp hp' || word === 'temporary hit points'
    const type = !word || word === 'damage' || word === 'healing' ? undefined : word.slice(0, KIND_CAPS.damageType)
    out.push({ amount, ...(type ? { type } : {}), ...(crit ? { crit } : {}), ...(healing ? { healing } : {}) })
  }
  return out
}

function spellOf(request: Record<string, unknown>): RollSpell | undefined {
  const spell: RollSpell = {}
  const fact = (value: unknown) => cap(value, KIND_CAPS.spellFact)
  const levelSchool = fact(request['level-school'])
  const castAt = fact(request['cast-at'])
  const range = fact(request.range)
  const duration = fact(request.duration)
  if (levelSchool) spell.levelSchool = levelSchool
  if (castAt) spell.castAt = castAt
  if (range) spell.range = range
  if (duration) spell.duration = duration
  if (request.concentration === true) spell.concentration = true
  if (request.ritual === true) spell.ritual = true
  return Object.keys(spell).length > 0 ? spell : undefined
}

/** The card a "Display to VTT" message becomes: a name, up to six short facts, a picture. */
function cardOf(what: RollCard['what'], req: Record<string, unknown>, request: Record<string, unknown>): RollCard | undefined {
  const name = cap(request.name, KIND_CAPS.cardName) ?? cap(req.title, KIND_CAPS.cardName)
  if (!name) return undefined
  const fact = (value: unknown) => cap(value, KIND_CAPS.cardFact)
  const quantity = num(request.quantity)
  const tags = arr(request.tags).filter((t): t is string => typeof t === 'string' && t !== '')
  const picks =
    what === 'spell'
      ? [request['level-school'], request['casting-time'], request.range, request.duration, request.components]
      : what === 'item'
        ? [request['item-type'], quantity !== undefined && quantity > 0 ? `Quantity ${quantity}` : undefined, tags.join(', ')]
        : what === 'trait'
          ? [typeof req.source === 'string' ? req.source : undefined, request['source-type']]
          : []
  const facts = cleanFacts(picks.flatMap((p) => fact(p) ?? [])).slice(0, 6)
  const avatar = what === 'portrait' ? obj(request.character).avatar : undefined
  const image = dndBeyondAddress(avatar, KIND_CAPS.image) ? (avatar as string) : undefined
  return { what, name, facts, ...(image ? { image } : {}) }
}

/**
 * What the roll's `type` says it is, and the facts that ride with it. Hide-names (whisper 3)
 * keeps the kind and the numbers but never the subject, the spell or a card: those are the
 * names it exists to hide.
 */
function kindFields(
  req: Record<string, unknown>,
  kept: Record<string, unknown> | undefined,
  hasRolls: boolean,
  noSingleTotal: boolean,
  hideNames: boolean,
): Partial<RollPost> {
  const request = obj(req.request)
  const type = typeof request.type === 'string' ? request.type : ''
  const card = CARD_OF_TYPE[type]
  let kind: RollKind | undefined = KIND_OF_TYPE[type]
  let shown: RollCard | undefined
  if (card) {
    if (hasRolls && card.rolled) kind = card.rolled
    else if (!hideNames) {
      shown = cardOf(card.what, req, request)
      if (shown) kind = 'shown'
    }
  }
  if (!kind) return {}

  const subject = hideNames
    ? undefined
    : kind === 'skill'
      ? cap(request.skill ?? request.name, KIND_CAPS.subject)
      : kind === 'ability'
        ? (plainName(request.name, KIND_CAPS.subject) ?? cap(ABILITY_NAMES[String(request.ability).toUpperCase()], KIND_CAPS.subject))
        : kind === 'save'
          ? (plainName(request.name, KIND_CAPS.subject) ?? cap(ABILITY_NAMES[String(request.ability).toUpperCase()], KIND_CAPS.subject))
          : ['attack', 'spell', 'item', 'trait', 'table', 'shown'].includes(kind)
            ? cap(request.name, KIND_CAPS.subject)
            : undefined

  const rolled = ['attack', 'spell', 'item', 'trait'].includes(kind)
  const nat = naturalOf(kept)
  const toHit = rolled && kept && !noSingleTotal ? num(kept.total) : undefined
  const damage = damageOf(arr(req.damage_rolls))
  const spell = !hideNames && kind === 'spell' ? spellOf(request) : undefined
  return {
    kind,
    ...(subject ? { subject } : {}),
    ...(nat ? { nat } : {}),
    ...(toHit !== undefined ? { toHit } : {}),
    ...(damage.length > 0 ? { damage } : {}),
    ...(spell ? { spell } : {}),
    ...(shown ? { card: shown } : {}),
  }
}

/**
 * `detail` is the `[request]` array Beyond20 puts on the event (a bare request is accepted
 * too, in case that ever changes). Returns `null` for anything that carries no roll —
 * other Beyond20 messages on the same bus, or junk. Unknown fields are ignored by design:
 * the extension's payload grows, and a roll that arrives title-less still lands.
 */
export function translateRenderedRoll(detail: unknown): RollPost | null {
  const req = obj(Array.isArray(detail) ? detail[0] : detail)

  // Advantage/disadvantage sends both d20s with the loser flagged `discarded` — taking the
  // kept one is the difference between "27" and "12" on the table.
  const rolls = arr(req.attack_rolls).map(obj)
  const kept =
    rolls.find((r) => r.discarded !== true && num(r.total) !== undefined) ??
    rolls.find((r) => num(r.total) !== undefined)
  // `damage_rolls` entries are `[type, Roll, flags]`; damage-only rolls have no attack roll.
  const damageRoll = obj(arr(arr(req.damage_rolls)[0])[1])

  const dice =
    rolls.length > 1
      ? rolls
          .map((r) => `${num(r.total) ?? '?'}${r.discarded === true ? ' ✗' : ''}`)
          .join(' / ')
      : undefined
  const critMarker =
    kept?.['critical-success'] === true
      ? 'nat 20!'
      : kept?.['critical-failure'] === true
        ? 'nat 1'
        : undefined
  const damageFromTotals = Object.entries(obj(req.total_damages))
    .map(([label, total]) => [cap(label, 40), rollTotal(total)] as const)
    .filter(([, total]) => total)
    .map(([label, total]) => (label ? `${label} ${total}` : total))
    .join(', ')
  // total_damages only appears for ≥2 damages of a kind (§4) — a single damage roll (or a
  // `total_damages`-less display type) falls back to summarizing `damage_rolls` itself.
  const damageFromRolls = arr(req.damage_rolls)
    .map((entry) => arr(entry))
    .map(([label, roll]) => [cap(label, 40), rollTotal(roll)] as const)
    .filter(([, total]) => total)
    .map(([label, total]) => (label ? `${label} ${total}` : total))
    .join(', ')
  const damage = damageFromTotals || damageFromRolls || undefined

  // Hide-names (whisper 3): `title` and the top-level `character` string are already the
  // censored replacement — but `hidden-monster-replacement` is free text and can be set to
  // "", which `cap()` treats as absent. Falling through to `request.name` / the
  // `request.character` object below would then publish the real name — those are never
  // censored (§6/§13). So when hidden, the top-level strings are the only source, empty
  // replacement included.
  const hideNames = req.whisper === 3
  const title =
    cap(req.title, CAPS.title) ?? (hideNames ? undefined : cap(obj(req.request).name, CAPS.title))
  const advantage = num(obj(req.request).advantage)
  const advantageMarker = advantage !== undefined ? (ADVANTAGE_MARKERS[advantage] ?? '') : ''
  const pickedFormula = cap(kept?.formula, CAPS.formula) ?? cap(damageRoll.formula, CAPS.formula)
  const formula = pickedFormula ? cap(pickedFormula + advantageMarker, CAPS.formula) : undefined
  // RollType DOUBLE (1) and THRICE (5) roll every d20 for real — 2 or 3 entries, none
  // `discarded` — so there is no single roll to call "the" total; `breakdown` already lists
  // every value via `dice` above.
  const noSingleTotal = rolls.length > 1 && rolls.every((r) => r.discarded !== true)
  const total = noSingleTotal ? undefined : (num(kept?.total) ?? num(damageRoll.total))
  // §13: `character` is a string on the wire (the name, pre-censored for hide-names), not
  // the object api.md documents — but accept the object shape too, and the raw request's
  // object as a last resort for a synthetic/malformed detail that skipped the string.
  const characterName = hideNames
    ? cap(req.character, CAPS.characterName)
    : (cap(req.character, CAPS.characterName) ??
      cap(obj(req.character).name, CAPS.characterName) ??
      cap(obj(obj(req.request).character).name, CAPS.characterName))
  // Item/spell/trait card text (§4) — source line, then attributes, then the description
  // itself. Beyond20 already nulls `description` on a hide-names whisper.
  const attributeLines = Object.entries(obj(req.attributes))
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== '')
    .map(([key, value]) => `${key}: ${value}`)
  const kindPart = kindFields(req, kept, rolls.length > 0 || arr(req.damage_rolls).length > 0, noSingleTotal, hideNames)
  // A shown card already lists its source among its facts; saying it again above the description is noise.
  const sourceLine = typeof req.source === 'string' && req.source ? req.source : undefined
  const sourceIsFact = sourceLine && kindPart.card?.facts.some((f) => f.toLowerCase() === sourceLine.trim().toLowerCase())
  const description = [
    sourceIsFact ? undefined : sourceLine,
    ...attributeLines,
    typeof req.description === 'string' && req.description ? req.description : undefined,
  ].filter((part): part is string => Boolean(part))
  const descriptionText = description.length
    ? cap(description.join('\n'), CAPS.description)
    : undefined
  // Chat-message rolls (and the notes-to-vtt [[before]]/[[after]] blocks they carry, §4) put
  // their text in `request.message`, not `title` or a damage/attack roll.
  const text = cap(obj(req.request).message, CAPS.text)

  // Nothing displayable — an hp-update, a settings message, or malformed detail.
  if (!title && !formula && total === undefined && !text && !descriptionText) return null

  return {
    source: 'dndbeyond',
    characterName,
    title,
    formula,
    // A roll with a kind shows what was rolled; a plain one keeps what it always listed.
    breakdown: cap(kindPart.kind ? diceDetail(rolls, kept, noSingleTotal, arr(req.damage_rolls)) : [dice, critMarker, damage].filter(Boolean).join(' · '), CAPS.breakdown),
    // Rules text is for a shown card, behind its "Description" control; no other line carries it.
    ...(kindPart.kind && kindPart.kind !== 'shown' ? {} : { description: descriptionText }),
    total,
    text,
    // WhisperType: 0 no · 1 whisper · 2 query · 3 public-but-names-hidden. Only 1 is secret.
    visibility: req.whisper === 1 ? 'private' : 'public',
    ...kindPart,
  }
}

// ─── the linked sheet ───────────────────────────────────────────────────────────

/** The seat's own character, when it follows the sheet with this id. */
function linkedDef(sheetId: string): TokenDef | undefined {
  const { session, you } = useSessionStore.getState()
  const tokens = session?.modules?.tokens as TokensState | undefined
  if (!tokens?.library || !you?.identityId) return undefined
  const def = ownPcOf(tokens, you.identityId)
  return def?.sheet?.id === sheetId ? def : undefined
}

/**
 * Whose a roll from the sheet with this id is. Beyond20 hands every roll to every table tab open
 * in the browser, so a roll from a sheet linked to a character a seat holds at this table is that
 * seat's alone: every other tab (another player's, a seat with no character, the DM's) lets it
 * go, or one roll is posted once per tab, each as its own seat. A sheet no held character follows
 * is anybody's: the table tab used last posts it (`oneTab.ts`).
 */
function sheetSeat(sheetId: string | undefined): 'mine' | 'other' | 'anyone' {
  if (!sheetId) return 'anyone'
  const { session, you } = useSessionStore.getState()
  const library = (session?.modules?.tokens as TokensState | undefined)?.library ?? {}
  const holders = Object.values(library).flatMap((def) => (def.sheet?.id === sheetId && def.ownerIdentityId ? [def.ownerIdentityId] : []))
  if (holders.length === 0) return 'anyone'
  return you?.identityId && holders.includes(you.identityId) ? 'mine' : 'other'
}

/** The line already posted for a sheet whose hit points the table does not show yet: what the
 *  sheet read and what the table held then. One sheet load sends two events with the same
 *  character, so the second finds its line already told; it is forgotten once the table shows
 *  the sheet's value, or holds something else than it did. */
const toldHp = new Map<string, { sheet: number; table: number }>()

/** Death saves counted here and not yet echoed back, for a roll that follows another quickly. */
let counted: { sheetId: string; saves: { passed: number; failed: number } } | null = null

/** Everything the sheet just said that the character keeps, as `pc-sync-sheet` takes it. */
function syncPayload(character: SheetCharacter): Record<string, unknown> {
  const { sheet, hp, ac, speed, conditions, stats } = character
  return {
    sheetId: sheet.id,
    ...(hp ? { hp } : {}),
    ...(ac !== undefined ? { ac } : {}),
    ...(speed !== undefined ? { speed } : {}),
    conditions,
    ...(sheet.exhaustion !== undefined ? { exhaustion: sheet.exhaustion } : {}),
    ...(sheet.classes ? { classes: sheet.classes } : {}),
    ...(sheet.level !== undefined ? { level: sheet.level } : {}),
    ...(stats ? { stats } : {}),
  }
}

/**
 * The bonus a skill, ability check, save or initiative roll from the linked sheet shows, as `pc-sync-sheet`'s
 * `seen` takes it; undefined when the request carries no usable modifier. Whispered and
 * hidden-names rolls count too: the numbers go to the DM and the character's own seat only.
 */
export function seenOf(detail: unknown, post: Pick<RollPost, 'kind'>): Record<string, unknown> | undefined {
  const request = obj(obj(Array.isArray(detail) ? detail[0] : detail).request)
  if (post.kind === 'initiative') {
    const initiative = signed(request.initiative ?? request.modifier, -20, 40)
    return initiative !== undefined ? { initiative } : undefined
  }
  const bonus = signed(request.modifier, -20, 40)
  if (bonus === undefined) return undefined
  if (post.kind === 'skill') {
    const name = cap(request.skill ?? request.name, 40)?.toLowerCase()
    const proficiency = cap(request.proficiency, 40)
    return name ? { skill: { name, bonus, ...(proficiency ? { proficiency } : {}) } } : undefined
  }
  if (post.kind === 'ability') {
    const ability = abilityKey(request.ability) ?? abilityKey(request.name)
    return ability ? { check: { ability, bonus } } : undefined
  }
  if (post.kind === 'save') {
    const ability = abilityKey(request.ability)
    return ability ? { save: { ability, bonus } } : undefined
  }
  return undefined
}

/** A skill, ability check, save or initiative roll from this seat's linked sheet: the bonus it showed, kept on the character. */
function trackSeen(detail: unknown, post: RollPost): void {
  const req = obj(Array.isArray(detail) ? detail[0] : detail)
  const character = parseSheetCharacter(obj(req.request).character)
  const def = character && linkedDef(character.sheet.id)
  const seen = def && seenOf(detail, post)
  if (def?.sheet?.id && seen) syncSheet({ sheetId: def.sheet.id, seen })
}

/** One DM-only line when the sheet is about to change the hit points the table holds now:
 *  "Nettle's sheet now reads 14/22, down 8". A reload that undoes the DM's change is told too. */
function noteSheetHp(def: TokenDef, character: SheetCharacter): void {
  const { hp, sheet } = character
  if (!hp) return
  const before = def.hp?.current
  if (before === undefined || before === hp.current) {
    toldHp.delete(sheet.id)
    return
  }
  const told = toldHp.get(sheet.id)
  if (told?.sheet === hp.current && told.table === before) return
  toldHp.set(sheet.id, { sheet: hp.current, table: before })
  const change = hp.current - before
  const text = `${sheet.name}'s sheet now reads ${hp.current}/${hp.max}, ${change < 0 ? 'down' : 'up'} ${Math.abs(change)}`
  useSessionStore.getState().sendCommand('rolls', 'post', {
    source: 'dndbeyond',
    characterName: cap(sheet.name, CAPS.characterName),
    kind: 'sheet-hp',
    text: cap(text, CAPS.text),
    mode: 'gmonly',
  })
}

/** The conditions each linked sheet last said here, so one load's two events tell a change once. */
const toldConditions = new Map<string, string[]>()

const titled = (name: string): string => name.charAt(0).toUpperCase() + name.slice(1)

/** One DM-only line per condition the sheet added or removed: "Nettle is now Poisoned". */
function noteSheetConditions(def: TokenDef, character: SheetCharacter): void {
  const { conditions, sheet } = character
  const before = toldConditions.get(sheet.id) ?? def.sheet?.conditions
  toldConditions.set(sheet.id, conditions)
  if (!before) return
  const lines = [
    ...conditions.filter((c) => !before.includes(c)).map((c) => `${sheet.name} is now ${titled(c)}`),
    ...before.filter((c) => !conditions.includes(c)).map((c) => `${sheet.name} is no longer ${titled(c)}`),
  ]
  for (const text of lines) {
    useSessionStore.getState().sendCommand('rolls', 'post', {
      source: 'dndbeyond',
      characterName: cap(sheet.name, CAPS.characterName),
      kind: 'sheet-hp',
      text: cap(text, CAPS.text),
      mode: 'gmonly',
    })
  }
}

/** A sheet update for a character this seat follows: sync it, and tell the DM of a change in hit points and conditions. */
function followSheet(def: TokenDef, character: SheetCharacter): void {
  syncSheet(syncPayload(character))
  noteSheetHp(def, character)
  noteSheetConditions(def, character)
  if (character.hp && character.hp.current > 0) counted = null
}

/**
 * What a roll from the linked sheet changes on the character, which the sheet never says:
 * a death save while at 0 hit points adds a pass (10 or more) or a fail (under 10, a natural 1
 * twice), a natural 20 ends the count (the sheet's own hit points follow), and a concentration
 * spell names what the character now concentrates on. Sent as a sync of its own, since the roll
 * is the only moment the table hears of either.
 */
function trackRoll(detail: unknown, post: RollPost): void {
  const req = obj(Array.isArray(detail) ? detail[0] : detail)
  // Only a roll made in the open names what everyone can see; a death save counts whispered to the
  // DM too. A hidden-names roll leaves the token as it was.
  if (req.whisper !== 0 && !(req.whisper === 1 && post.kind === 'death-save')) return
  const character = parseSheetCharacter(obj(req.request).character)
  const def = character && linkedDef(character.sheet.id)
  if (!def) return
  const sheetId = def.sheet?.id as string
  if (post.kind === 'death-save') {
    const { session, you } = useSessionStore.getState()
    // On the map the token has the hit points of the moment: the DM's Damage lands there alone.
    const who = ownCharacter(session?.modules?.tokens as TokensState, session?.activeSceneId ?? null, you?.identityId ?? '') ?? def
    if (who.hp?.current !== 0) return
    const save = deathSaveOf(detail)
    if (!save) return
    const was = who.deathSaves ?? (counted?.sheetId === sheetId ? counted.saves : undefined)
    const saves = countSave(was, save.total, save.nat) ?? { passed: 0, failed: 0 }
    counted = { sheetId, saves }
    syncSheet({ sheetId, deathSaves: saves })
  } else if (post.kind === 'spell' && post.spell?.concentration && post.subject) {
    syncSheet({ sheetId, concentration: post.subject.slice(0, 60) })
  }
}

/**
 * A sheet update's whole character: kept for the lobby, and, when it is the sheet this seat's
 * character follows, synced to the table. True when it was synced, which stands in for the
 * private "HP 24/38" line a sheet the table does not follow still gets.
 */
function hearSheet(request: unknown): boolean {
  useDetectedSheet.getState().markConnected()
  const character = parseSheetCharacter(obj(request).character)
  if (!character) return false
  useDetectedSheet.getState().hear(character)
  const def = linkedDef(character.sheet.id)
  if (!def) return false
  followSheet(def, character)
  return true
}

const onHeard = () => useDetectedSheet.getState().markConnected()
// Beyond20's own signals: it is loaded on this page, and its settings reached it.
window.addEventListener('Beyond20_Loaded', onHeard, true)
window.addEventListener('Beyond20_NewSettings', onHeard, true)

const onRenderedRoll = (event: Event) => {
  onHeard()
  const detail = (event as CustomEvent).detail
  // The full character object rides in `request.character` (§3/§13) — `translateRenderedRoll`
  // only sees the top-level `character` string, so this reads the raw detail on its own.
  const req = obj(Array.isArray(detail) ? detail[0] : detail)
  const sheet = sheetFromCharacter(obj(req.request).character)
  // Hide-names (whisper 3) censors the *displayed* name but never `request.character` itself
  // (§6/§13 — the same fact `translateRenderedRoll`'s `hideNames` guard exists for). Stashing
  // here would let "Link" write the real name into shared table state off a hidden roll, so a
  // hidden roll stashes nothing at all.
  if (sheet && req.whisper !== 3) useDetectedSheet.getState().stash(sheet)
  // After the stash, which every tab keeps for its own first link: a roll from a sheet another
  // seat's character follows is that seat's to post, answer, track and count.
  const whose = sheetSeat(parseSheetCharacter(obj(req.request).character)?.sheet.id)
  if (whose === 'other') return

  const post = translateRenderedRoll(detail)
  if (!post) return
  const take = () => {
    const { asked, prompt } = answered(post)
    sendOrKeep({
      label: (post.kind && rollLabel({ kind: post.kind, subject: post.subject })) ?? post.title ?? 'Roll',
      // The pill's own key: an answer rolled here and one rolled on the sheet are one answer.
      ...(asked ? { key: `request:${asked.id}` } : prompt ? { key: `prompt:${prompt.id}` } : {}),
      send: () => deliver(detail, post),
    })
  }
  if (whose === 'mine') take()
  else inOneTab(take)
}

/** What this seat was asked that the roll answers: the DM's request, else a trap's save or a room's check. */
function answered(post: RollPost) {
  const store = useSessionStore.getState()
  // A skill, ability check or save the DM asked for answers the request, and only that: the
  // answer is its own line in the DM's log, so the roll is not posted a second time. A trap's
  // save or a room's check open on this seat is answered the same way (D2), its outcome a line
  // of the trigger log.
  const player = store.you?.role === 'player'
  const sceneId = store.session?.activeSceneId ?? null
  const asked = player ? requestAnsweredBy(store.session?.modules?.rolls as RollsState | undefined, store.you?.identityId, post) : undefined
  const prompt =
    player && !asked
      ? promptAnsweredBy(store.session?.modules?.triggers as TriggersState | undefined, sceneId, store.you?.identityId, post)
      : undefined
  return { asked, prompt, sceneId }
}

/** One roll from the sheet and everything the table takes from it; false, with nothing done, when it could not go out. */
function deliver(detail: unknown, post: RollPost): boolean {
  const store = useSessionStore.getState()
  const { asked, prompt, sceneId } = answered(post)
  const rolled = {
    total: post.total,
    ...(post.formula ? { formula: post.formula } : {}),
    ...(post.breakdown ? { breakdown: post.breakdown } : {}),
  }
  const went = asked
    ? trySendCommand('rolls', 'roll-result', { requestId: asked.id, ...rolled })
    : prompt && sceneId
      ? trySendCommand('triggers', 'roll-prompt', { sceneId, promptId: prompt.id, ...rolled })
      : trySendCommand('rolls', 'post', post)
  if (!went) return false
  // Auto-track: Beyond20 already titles the roll "Initiative", so a party rolling on D&D
  // Beyond fills the tracker without touching the table at all. Capture belongs at the
  // sender, not in the initiative module — and the rule for what counts is that module's.
  const set = captureFromRoll(
    store.session?.modules?.initiative as InitiativeState | undefined,
    store.you?.identityId,
    post,
  )
  if (set) store.sendCommand('initiative', 'set', set)
  trackRoll(detail, post)
  trackSeen(detail, post)
  return true
}

// Beyond20 dispatches a *non-bubbling* CustomEvent on `document`, so a default window
// listener would never see it — the capture phase runs regardless of `bubbles`, and still
// catches an event dispatched at `window` itself (e2e's synthetic roll). Module scope, so
// it is live for the tab's whole lifetime: rolls that arrive between renders still land.
window.addEventListener('Beyond20_RenderedRoll', onRenderedRoll, true)

// ponytail: no dedup — and do NOT dedup by dropping `rendered === 'fallback'`: on custom
// domains "fallback" is the ONLY render Beyond20 ever delivers (GenericDisplayer.postHTML
// hardcodes it), and Beyond20 already de-dupes upstream (forwardMessageToDOM bounces the
// fallback 500ms and cancels it when a real render lands). If the DDB gate ever shows
// doubled lines, dedup by request id/timestamp window instead.

// `Beyond20_UpdateHP` detail = `[request, name, hp, maxHp, tempHp]` (§2/§7). The sheet is kept
// for the lobby, and the seat's own linked character follows it; a sheet the table does not
// follow posts nothing, so a load of an unlinked sheet leaves the log as it was.
const onUpdateHP = (event: Event) => {
  const detail = arr((event as CustomEvent).detail)
  const sheet = sheetFromCharacter(obj(detail[0]).character)
  if (sheet) useDetectedSheet.getState().stash(sheet)
  hearSheet(detail[0])
}
window.addEventListener('Beyond20_UpdateHP', onUpdateHP, true)

// `Beyond20_UpdateConditions` detail = `[request, name, conditions, exhaustion]` (§2/§7).
// Same as hit points: kept and followed, never posted.
const onUpdateConditions = (event: Event) => {
  const detail = arr((event as CustomEvent).detail)
  const sheet = sheetFromCharacter(obj(detail[0]).character)
  if (sheet) useDetectedSheet.getState().stash(sheet)
  hearSheet(detail[0])
}
window.addEventListener('Beyond20_UpdateConditions', onUpdateConditions, true)
