// Pure models for the live session board and the session-end cards (plan §11 M5).
// No discord.js, no DB, no clock of its own — the runner in src/goblin/live-session.ts
// gathers the state and hands it here.

import type { SessionRecap } from '../db/stores'
import type { WireInitiativeEntry } from '../goblin/observer'
import { turnOf } from '../goblin/session-log'
import type { FightView, LiveView, SeatView } from '../goblin/session-stats'
import { cardText, componentCount, MAX_COMPONENTS, TONE, type Block, type ContainerSpec } from '../lib/card'

/** The shared table link (plan §4): the server has no per-user join route, so the invite
 * code *is* the link, and it goes to the campaign's player channel. */
export function joinUrl(publicTableUrl: string, inviteCode: string): string {
  return `${publicTableUrl.replace(/\/+$/, '')}/join/${inviteCode}`
}

/** "2h 13m", "47m", "under a minute" — a summary line, not a stopwatch. */
export function durationLabel(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return 'under a minute'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${minutes}m`
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

/** Discord renders this client-side and keeps counting on its own — an elapsed timer that
 * costs no edits, which is the whole reason the board can be throttled to one every 5s. */
export function elapsedLabel(startedAt: number): string {
  return `<t:${Math.floor(startedAt / 1000)}:R>`
}

/** Class and level, from the bot's own character record for a seat's member. */
export interface Profile {
  className: string
  level: number
}

export interface LiveSessionInput {
  campaignName: string
  dmDiscordId: string
  joinUrl: string
  startedAt: number
  calendarLine: string
  live: LiveView
  /** The bot's own record for the seat's member, when there is one. */
  profileOf?: (seat: SeatView) => Profile | undefined
  /** The file name of the latest picture of the table, attached to the board's message. */
  mapFile?: string
}

/** What a picture of the table is called for anyone who cannot see it. */
export const MAP_ALT = 'The map as the players see it'

/** The picture of the table as a card's one media item, from a file attached beside it. */
const mapMedia = (file: string): Pick<ContainerSpec, 'media'> => ({
  media: [{ url: `attachment://${file}`, alt: MAP_ALT }],
})

/** `/map`: the table as the players see it right now. */
export function mapCard(campaignName: string, sceneName: string | null, file: string): ContainerSpec {
  return {
    eyebrow: `Map · ${campaignName}`,
    ...(sceneName ? { header: sceneName } : {}),
    ...mapMedia(file),
    noPing: true,
  }
}

/** The party channel's word that the table moved to another scene; the picture is the new one. */
export function sceneChangeCard(campaignName: string, sceneName: string | null, file?: string): ContainerSpec {
  return {
    eyebrow: `Scene · ${campaignName}`,
    blocks: [sceneName ? `The party moves to ${sceneName}.` : 'The party moves on.'],
    ...(file ? mapMedia(file) : {}),
    noPing: true,
  }
}

/** Blocks with a portrait for this many players; every one after reads as a single line. */
export const BOARD_BLOCKS = 7

/** Discord's cap on all the text in one message is 4000; the rest is headroom. */
const BOARD_TEXT_MAX = 3_800

/** "Poisoned" as a small chip. */
const chip = (condition: string): string => `\`${condition.charAt(0).toUpperCase()}${condition.slice(1)}\``

/** Ten segments, so the bar reads the same at every size: "▰▰▰▰▰▰▱▱▱▱ 14/22 HP". */
function hpBar(hp: { current: number; max: number }): string {
  const filled = Math.max(0, Math.min(10, Math.round((hp.current / hp.max) * 10)))
  return `${'▰'.repeat(filled)}${'▱'.repeat(10 - filled)} ${hp.current}/${hp.max} HP`
}

/** The hit-point bar and the condition chips, or nothing when the token shows neither. */
function vitals(seat: SeatView): string {
  const c = seat.character
  if (!c) return ''
  const chips = c.conditions.map(chip).join(' ')
  return [c.hp ? hpBar(c.hp) : '', chips].filter(Boolean).join(' · ')
}

/** "Played by @Aino", the proof of a Discord sign-in — or a guest, who has none. */
function playedBy(seat: SeatView): string {
  const who = seat.discord ? `<@${seat.discord.id}>` : 'a guest'
  const away = seat.connected
    ? ''
    : seat.awaySince === undefined
      ? ' · stepped away'
      : ` · stepped away ${elapsedLabel(seat.awaySince)}`
  return `played by ${who}${away}`
}

const capital = (line: string): string => `${line.charAt(0).toUpperCase()}${line.slice(1)}`

/** One thing the board shows: in full, and as the single line it falls back to. */
interface Unit {
  full: Block
  line: string
  current: boolean
  player: boolean
}

function playerUnit(seat: SeatView, profile: Profile | undefined, current: boolean): Unit {
  // A seat with no PC token yet is named by the seat, and says so.
  const name = seat.character?.name ?? seat.name
  const missing = seat.character ? '' : 'No character yet'
  // The linked sheet is the player's own word; the bot's record is the fallback.
  const sheet = seat.character
  const klass =
    sheet?.classes ?? (profile ? `${profile.className} ${profile.level}` : sheet?.level ? `Level ${sheet.level}` : '')
  const sub = [missing, klass, playedBy(seat)].filter(Boolean).join(' · ')
  const lines = current
    ? [`### ${name} · their turn`, `-# ${capital(sub)}`]
    : [`**${name}**${klass ? ` · ${klass}` : ''}`, `-# ${capital([missing, playedBy(seat)].filter(Boolean).join(' · '))}`]
  const body = [...lines, vitals(seat)].filter(Boolean).join('\n')
  const picture = seat.character?.avatar ?? seat.discord?.avatar
  const hp = seat.character?.hp ? `${seat.character.hp.current}/${seat.character.hp.max} HP` : ''
  const member = seat.discord ? `<@${seat.discord.id}>` : '_guest_'
  const line = [
    `**${name}**`,
    missing && `_${missing.toLowerCase()}_`,
    klass,
    hp,
    seat.character?.conditions.map(chip).join(' ') ?? '',
    `${member}${seat.connected ? '' : ' _away_'}`,
  ]
    .filter(Boolean)
    .join(' · ')
  return {
    full: picture ? { text: body, thumb: picture, alt: `${name} portrait` } : body,
    line: current ? `> ${line}` : line,
    current,
    player: true,
  }
}

/** A combatant no seat plays: the DM's, by name only. */
function npcUnit(entry: WireInitiativeEntry, current: boolean): Unit {
  return {
    full: current ? `### ${entry.name} · their turn\n-# The DM's turn` : `**${entry.name}**\n-# The DM's turn`,
    line: current ? `> ${entry.name}` : entry.name,
    current,
    player: false,
  }
}

/** The board's body: the first `full` units as blocks, everything after as one line each. */
function laidOut(units: Unit[], full: number, intro: Block[], overflow = units.length): Block[] {
  const blocks: Block[] = [...intro]
  units.slice(0, full).forEach((unit, i) => {
    if (i > 0) blocks.push({ rule: unit.current || units[i - 1].current ? 'line' : 'gap' })
    blocks.push(unit.full)
  })
  const rest = units.slice(full, overflow).map((unit) => unit.line)
  const dropped = units.length - Math.max(full, overflow)
  if (dropped > 0) rest.push(`_…and ${dropped} more_`)
  if (rest.length) {
    if (blocks.length) blocks.push({ rule: 'line' })
    blocks.push(rest.join('\n'))
  }
  return blocks
}

/**
 * Layout 1B: a portrait block per player, the scene at the head while exploring and the round
 * in a fight. Blocks for the first seven players, a line each after that; and whatever the
 * table, the card is shrunk until it fits one message — portraits give way first, then lines.
 */
export function liveSessionBoard(input: LiveSessionInput): ContainerSpec {
  const { live } = input
  const fight = live.fight && live.fight.entries.length ? live.fight : null
  const profile = (seat: SeatView): Profile | undefined => input.profileOf?.(seat)
  const signedIn = live.players.some((p) => p.discord)

  const units = fight ? fightUnits(fight, live.players, profile) : live.players.map((p) => playerUnit(p, profile(p), false))
  const intro: Block[] = fight
    ? [fight.entries.map((e, i) => (i === fight.turn && !fight.hiddenTurn ? `**${e.name}**` : e.name)).join(' › '), { rule: 'line' }]
    : []

  const shell: ContainerSpec = {
    accent: TONE.live,
    ...(fight ? fightHead(input, fight) : exploreHead(input)),
    // The board talks *about* people, and would re-ping them on every edit if left to itself.
    noPing: true,
    blocks: [],
    ...footerOf(live, fight, signedIn),
    ...(input.mapFile ? mapMedia(input.mapFile) : {}),
    action: { label: 'Join the table', url: input.joinUrl },
  }
  if (units.length === 0)
    return { ...shell, blocks: ['_The benches are empty. First one in picks the good chair._'] }

  const fits = (spec: ContainerSpec): boolean =>
    componentCount(spec) <= MAX_COMPONENTS && cardText(spec).length <= BOARD_TEXT_MAX
  let players = 0
  let full = units.findIndex((unit) => unit.player && ++players > BOARD_BLOCKS)
  if (full < 0) full = units.length
  while (full > 0 && !fits({ ...shell, blocks: laidOut(units, full, intro) })) full -= 1
  let overflow = units.length
  while (overflow > full && !fits({ ...shell, blocks: laidOut(units, full, intro, overflow) })) overflow -= 1
  return { ...shell, blocks: laidOut(units, full, intro, overflow) }
}

/** In turn order; a seated player the fight never listed still gets their block, after it. */
function fightUnits(fight: FightView, players: SeatView[], profile: (seat: SeatView) => Profile | undefined): Unit[] {
  const listed = new Set<string>()
  const units = fight.entries.map((entry, i) => {
    const current = i === fight.turn && !fight.hiddenTurn
    const seat = entry.identityId ? players.find((p) => p.identityId === entry.identityId) : undefined
    if (!seat) return npcUnit(entry, current)
    listed.add(seat.identityId)
    return playerUnit(seat, profile(seat), current)
  })
  for (const seat of players) if (!listed.has(seat.identityId)) units.push(playerUnit(seat, profile(seat), false))
  return units
}

function exploreHead(input: LiveSessionInput): Pick<ContainerSpec, 'eyebrow' | 'header' | 'subhead'> {
  return {
    eyebrow: `Live · ${input.campaignName}`,
    header: input.live.sceneName ?? 'The DM is still setting the stage',
    subhead: `DM <@${input.dmDiscordId}> · started ${elapsedLabel(input.startedAt)} · ${input.calendarLine}`,
  }
}

function fightHead(input: LiveSessionInput, fight: FightView): Pick<ContainerSpec, 'eyebrow' | 'header' | 'subhead'> {
  const current = fight.hiddenTurn ? undefined : fight.entries[fight.turn]
  const lead = current ? `**${turnOf(current.name)}** · ` : ''
  return {
    eyebrow: [`Live · ${input.campaignName}`, input.live.sceneName].filter(Boolean).join(' · '),
    header: `Round ${fight.round}`,
    subhead: `${lead}DM <@${input.dmDiscordId}> · fight started ${elapsedLabel(fight.startedAt)}`,
  }
}

/** Exploring: how many are here. In a fight: who is up next. Either way, what an @name means. */
function footerOf(live: LiveView, fight: FightView | null, signedIn: boolean): Pick<ContainerSpec, 'footer'> {
  if (fight) {
    const after = [1, 2]
      .map((step) => fight.entries[(fight.turn + step) % fight.entries.length])
      .filter((e, i, all) => e && (fight.hiddenTurn || e !== fight.entries[fight.turn]) && all.indexOf(e) === i)
      .map((e) => e.name)
    const next = after.length ? `Next: ${after.join(', then ')}` : ''
    const parts = [next, signedIn ? 'every @name signed in with Discord' : ''].filter(Boolean)
    return parts.length ? { footer: capital(parts.join(' · ')) } : {}
  }
  if (live.players.length === 0) return {}
  const here = live.players.filter((p) => p.connected).length
  const away = live.players.length - here
  const count = `${here} at the table${away ? `, ${away} away` : ''}`
  return { footer: signedIn ? `Every @name signed in with Discord · ${count}` : count }
}

/** What the live board becomes once the evening is over: one line, no link. The replay is
 * the DM's, so it goes to the DM channel as its own card (sessionReplayCard). */
export function sessionClosedBoard(campaignName: string, durationMs: number): ContainerSpec {
  return {
    accent: TONE.quiet,
    eyebrow: `Session · ${campaignName}`,
    blocks: [`Table closed after ${durationLabel(durationMs)}.`],
  }
}

/** Where the DM watches an evening back. The server only opens it for the campaign's DM. */
export function replayUrl(publicTableUrl: string, goblinSessionId: string): string {
  return `${publicTableUrl.replace(/\/+$/, '')}/replay/${goblinSessionId}`
}

/** The one card session end leaves in the DM channel. */
export function sessionReplayCard(
  campaignName: string,
  durationMs: number,
  link: string,
  thumb?: string,
  mapFile?: string,
): ContainerSpec {
  return {
    eyebrow: `Session · ${campaignName}`,
    header: 'The table is closed',
    subhead: `Played **${durationLabel(durationMs)}**`,
    ...(thumb ? { thumb, thumbAlt: 'Campaign banner' } : {}),
    blocks: ['Watch the evening back, move by move. Only you can open it.'],
    ...(mapFile ? mapMedia(mapFile) : {}),
    action: { label: 'Watch the replay', url: link },
  }
}

/** Card 4: both places the DM should look, and their own way in — `tableUrl` signs them in as
 * the DM when the table could mint that, and is the plain table address when it could not. */
export function sessionStartedReply(
  campaignName: string,
  playerChannelId: string,
  dmChannelId: string,
  tableUrl: string,
  /** The transcript is on and waits for the DM to join a voice channel. */
  transcriptWaits = false,
): ContainerSpec {
  return {
    accent: TONE.live,
    eyebrow: `Session · ${campaignName}`,
    header: 'The table is open',
    blocks: [
      `Players join from the board in <#${playerChannelId}> and sign in with Discord.\nEverything that happens at the table is written to a thread in <#${dmChannelId}>.`,
      ...(transcriptWaits ? ['The transcript starts when you join a voice channel.'] : []),
    ],
    action: { label: 'Open the table', url: tableUrl },
  }
}

/** The DM reset the table from the table itself: the old board has closed, and this card says
 * why a new one follows in the player channel, with the new link. */
export function sessionResetCard(campaignName: string, link: string): ContainerSpec {
  return {
    accent: TONE.live,
    eyebrow: `Session · ${campaignName}`,
    header: 'The table is open again',
    blocks: [`The DM reset the table. New table link: ${link}\nThe old link no longer works.`],
    action: { label: 'Join the table', url: link },
  }
}

export function sessionEndedReply(recap: SessionRecap, dmChannelId: string): ContainerSpec {
  return {
    eyebrow: 'Session',
    blocks: [
      `**Table closed** after ${durationLabel(recap.durationMs)}.\nThe replay link is in <#${dmChannelId}>.`,
    ],
  }
}
