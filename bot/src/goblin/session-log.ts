// The table log, re-derived for the session thread (plan §4's stream, GameLog's wording).
// The client never sends "the log" as a message: rolls, door and fog lines and trigger text
// all ride their modules' state, so this rebuilds the same feed the Log panel shows — from
// the DM seat, which receives it unredacted.
//
// Pure and Discord-free, like session-stats: events in, formatted lines out. What makes it
// more than a formatter is the seeding — module state persists per *campaign*, so the join
// snapshot arrives carrying the tail of every previous session, and a thread that replayed
// it would open with last week's dice. The first snapshot is recorded, never spoken.

import type {
  GoblinEvent,
  InitiativeState,
  PlayerInfo,
  SessionState,
  TokensState,
  TriggersState,
  WireJournalEntry,
  WireLogEntry,
  WireRollEvent,
  WireToken,
  WireTriggerEntry,
} from './observer'
import { isBotSeat, pcTokenOf } from './session-stats'

export interface LogLine {
  at: number
  text: string
  /** Where the line belongs. The thread hangs under the *DM* channel, so anything the party
   * is meant to read — a shared Journal card — is `party` and goes to the campaign channel
   * too. Party lines are still written to the thread, which stays the full record. */
  to: 'thread' | 'party'
}

/** targetId → display name, from whatever map the caller has managed to fetch. Undefined is
 * fine — the line degrades to "a door", exactly as a player without the name would read it. */
export type NameOf = (targetId: string) => string | undefined

export interface SessionLog {
  /** Lines this event added, oldest first. Empty for anything already seen or unspeakable. */
  apply: (event: GoblinEvent) => LogLine[]
  /** Drops the leaves still waiting out {@link AWAY_GRACE_MS}: the session is over. */
  stop: () => void
}

/**
 * How long a seat may be gone before the thread says it stepped away. A reload, a dropped
 * socket or the same seat opened twice is back inside it, and then neither line is written.
 */
export const AWAY_GRACE_MS = 30_000

/** Discord's own short-time render, so every reader sees the table's clock in their zone. */
const stamp = (at: number): string => `<t:${Math.floor(at / 1000)}:t>`

const quiet = (at: number, text: string): LogLine => ({ at, text: `${stamp(at)} *${text}*`, to: 'thread' })

/** Quoted line by line — never `>>>`, which would swallow every later line in the chunk. */
const quoted = (body: string): string =>
  body
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')

/** A bold chapter mark: the scene, the fight, the round. */
const marked = (at: number, text: string): LogLine => ({ at, text: `${stamp(at)} **${text}**`, to: 'thread' })

/**
 * Who is at the table, as the thread names them: a Discord member by mention (the thread is
 * posted with pings off), a guest by their seat's name.
 */
interface Roster {
  seat: (identityId: string | undefined) => PlayerInfo | undefined
  /** The seat the roster knows by this name, when exactly one has it. */
  named: (name: string) => PlayerInfo | undefined
  /** The PC the seat plays on the active scene. */
  pcName: (identityId: string) => string | undefined
}

const memberOf = (seat: PlayerInfo): string => (seat.discord ? `<@${seat.discord.id}>` : seat.name)

/** " · @member" closing a line, or nothing when it would only repeat who leads it. */
function closing(seat: PlayerInfo | undefined, fallbackName: string | undefined, who: string): string {
  // The bot's own seat forwards `/roll`s from Discord; it is nobody's member.
  const seatName = seat?.name ?? fallbackName
  if (seatName && isBotSeat(seatName)) return ''
  const member = seat ? memberOf(seat) : fallbackName
  if (!member || member === who) return ''
  return ` · ${member}`
}

/**
 * What a sheet roll was, from its `kind` and `subject`: "Perception check", "Dexterity save",
 * "casts Fireball". Undefined for a roll with no kind, one this build has no words for, and the
 * kinds that carry their own text — the line then reads as it always did.
 */
function kindLabel(kind: string | undefined, subject: string | undefined): string | undefined {
  const named = subject?.trim()
  switch (kind) {
    case 'skill':
    case 'ability':
      return named ? `${named} check` : kind === 'skill' ? 'skill check' : 'ability check'
    case 'save':
      return named ? `${named} save` : 'saving throw'
    case 'attack':
      return named ? `${named} attack` : 'attack'
    case 'spell':
      return named ? `casts ${named}` : 'casts a spell'
    case 'item':
      return named ? `uses ${named}` : 'uses an item'
    case 'trait':
      return named ? `uses ${named}` : 'uses a trait'
    case 'initiative':
      return 'initiative'
    case 'death-save':
      return 'death save'
    case 'hit-dice':
      return 'hit dice'
    default:
      return undefined
  }
}

/** Time, mark, who, what, result, member. Text with no dice is quoted under its lead, with no die. */
function rollLine(event: WireRollEvent, roster: Roster): LogLine {
  // A `/roll` forwarded from Discord arrives on the bot's own seat, which plays no one.
  const found = roster.seat(event.identityId)
  const seat = found && !isBotSeat(found.name) ? found : undefined
  const who =
    event.characterName ||
    (seat && roster.pcName(seat.identityId)) ||
    (seat?.role === 'dm' ? 'DM' : (event.playerName ?? 'Someone'))
  // The sheet's hit-point note is the DM's alone: the thread hangs under the DM's channel and
  // the line is never `party`. It is a table note, not a roll, so it reads as one.
  if (event.kind === 'sheet-hp' && event.text) {
    // "sheet now reads…" belongs to the character; a full sentence (a condition, a link) stands as written.
    const sentence = event.text.startsWith('sheet ') ? `${who}'s ${event.text}` : event.text
    return quiet(event.at, sentence)
  }
  const member = closing(seat, event.playerName, who)
  const secret = event.visibility === 'private'
  // "rolled 1d20+2 in Discord:" ends in a colon for the table's own line; here the total follows.
  const title = kindLabel(event.kind, event.subject) ?? event.title?.replace(/:$/, '')
  const math = [event.formula, event.breakdown].filter(Boolean).join(' = ')
  const said = event.text && event.total === undefined && !math
  // The spell/item card the table log prints under the roll.
  const card = event.description ? `\n${quoted(event.description)}` : ''

  if (said) {
    const lead = [stamp(event.at), ...(secret ? ['🔒'] : []), `**${who}**${title ? ` ${title}` : ''}`]
    return { at: event.at, text: `${lead.join(' ')}${member}\n${quoted(event.text!)}${card}`, to: 'thread' }
  }
  const what = [title, event.text].filter(Boolean).join(' ')
  const label = secret ? (what ? `${what}, private` : 'private') : what
  const parts = [`${stamp(event.at)} ${secret ? '🔒' : '🎲'} **${who}**${label ? ` ${label}` : ''}`]
  if (event.total !== undefined) parts.push(`· **${event.total}**`)
  if (math) parts.push(`\`${math}\``)
  return { at: event.at, text: `${parts.join(' ')}${member}${card}`, to: 'thread' }
}

/** "Fenwick's turn", "Goblins' turn". */
export const turnOf = (name: string): string => `${name}${name.endsWith('s') ? "'" : "'s"} turn`

/**
 * The server writes a sentence for these two moments too; the thread writes its own, from the
 * state, so the fight reads as chapter marks — and drops the server's twin of each.
 */
const BOT_WRITES = [/^Initiative order:/, /^Round \d+ — /]

/** JournalSidebar.tsx's own labels — the card reads the same in Discord as on the table. */
const KICKER_LABEL: Record<string, string> = {
  place: 'Place',
  person: 'Person',
  missive: 'Missive',
  lore: 'Lore',
}

/** A card the DM shared with the table. `imageKeys` are ignored: v1 posts the text. */
function journalLine(entry: WireJournalEntry): LogLine {
  // The server rejects a kicker outside the vocabulary, so the fallback is only for a build
  // that adds one — the card still reads rather than vanishing.
  const label = KICKER_LABEL[entry.kicker] ?? 'Lore'
  const head = `${stamp(entry.at)} 📜 **${label} — ${entry.title}**`
  return { at: entry.at, text: entry.body ? `${head}\n${quoted(entry.body)}` : head, to: 'party' }
}

/** tableLog.ts's sentences, word for word — the thread and the Log panel must read alike. */
function logSentence(action: string, name: string | undefined): string {
  switch (action) {
    case 'opened':
      return name ? `opened ${name}` : 'opened a door'
    case 'closed':
      return name ? `closed ${name}` : 'closed a door'
    case 'locked':
      return name ? `locked ${name}` : 'locked a door'
    case 'unlocked':
      return name ? `unlocked ${name}` : 'unlocked a door'
    case 'revealed-secret':
      return name ? `revealed the secret door ${name}` : 'revealed a secret door'
    case 'revealed-room':
      return name ? `revealed ${name}` : 'revealed a room'
    case 'hid-room':
      return name ? `hid ${name}` : 'hid a room'
    case 'revealed-all':
      return 'revealed the whole map'
    case 'hid-all':
      return 'hid the whole map'
    case 'changed-fog':
      return 'changed what the map shows'
    case 'reset-fog':
      return 'reset the fog'
    default:
      // Wire data — an action this build has no words for is dropped, not half-printed.
      return ''
  }
}

/** Untrusted wire arrays, read defensively the way GameLog reads them. */
const listOf = <T extends { id?: unknown }>(value: unknown): T[] =>
  (Array.isArray(value) ? value : []).filter(
    (e): e is T => typeof e === 'object' && e !== null && typeof (e as { id?: unknown }).id === 'string',
  )

const triggerLogsOf = (state: { byScene?: Record<string, { log?: unknown }> }): WireTriggerEntry[] =>
  Object.values(state.byScene ?? {}).flatMap((scene) => listOf<WireTriggerEntry>(scene?.log))

/** `later` receives the lines written after the event that caused them: a seat that stayed away. */
export function createSessionLog(nameOf: NameOf, later: (lines: LogLine[]) => void = () => {}): SessionLog {
  const seen = new Set<string>()
  /** Seats that left and may yet be back inside the grace, by identityId. */
  const pendingLeaves = new Map<string, ReturnType<typeof setTimeout>>()
  let seeded = false
  const sceneNames = new Map<string, string>()
  /** Every seat the table has named this session, bot seats included — a roll needs its roller. */
  const seats = new Map<string, PlayerInfo>()
  let activeSceneId: string | null = null
  /** Whether the table is out of its lobby; unknown until the first snapshot. */
  let started: boolean | undefined
  let tokensByScene: Record<string, Record<string, WireToken>> = {}
  /**
   * The last initiative state, for the two lines the thread writes itself: its combatants, and
   * those the thread has named (one no seated player is sent stays unnamed until one is).
   */
  let fight = { running: false, round: 0, keys: new Set<string>(), told: new Set<string>() }

  const roster: Roster = {
    seat: (identityId) => (identityId ? seats.get(identityId) : undefined),
    named: (name) => {
      const matches = [...seats.values()].filter((s) => s.name === name)
      return matches.length === 1 ? matches[0] : undefined
    },
    pcName: (identityId) => {
      const onScene = activeSceneId ? tokensByScene[activeSceneId] : undefined
      const token =
        pcTokenOf(Object.values(onScene ?? {}), identityId) ??
        pcTokenOf(Object.values(tokensByScene).flatMap((scene) => Object.values(scene ?? {})), identityId)
      return token?.name || undefined
    },
  }

  /** The module sends its whole state, so the latest one simply replaces the last. */
  const takeTokens = (state: TokensState | undefined): void => {
    if (state && typeof state === 'object' && 'byScene' in state) tokensByScene = state.byScene ?? {}
  }

  /** "@Aino joined as Nettle" — the member and the character, or whichever the seat has. */
  function presenceLine(player: PlayerInfo, joined: boolean, at: number): LogLine {
    const who = memberOf(player)
    if (player.role === 'dm') {
      if (!joined) return quiet(at, `${who} stepped away`)
      return quiet(at, who === 'DM' ? 'DM joined the table' : `${who} joined as DM`)
    }
    const pc = roster.pcName(player.identityId)
    const as = pc && pc !== player.name ? pc : undefined
    const sentence = joined
      ? as ? `${who} joined as ${as}` : `${who} joined the table`
      : as ? `${who} stepped away from ${as}` : `${who} stepped away`
    return quiet(at, sentence)
  }

  /** True when the seat had a leave waiting, which is now never written. */
  function cancelLeave(identityId: string): boolean {
    const pending = pendingLeaves.get(identityId)
    if (!pending) return false
    clearTimeout(pending)
    pendingLeaves.delete(identityId)
    return true
  }

  /**
   * A join is written only for a seat that was not at the table; a leave waits out the grace,
   * and a seat back inside it writes neither line. The board's away state is session-stats'.
   */
  function presence(player: PlayerInfo, joined: boolean): LogLine[] {
    if (isBotSeat(player.name)) return []
    const id = player.identityId
    const known = seats.get(id)
    seats.set(id, { ...known, ...player })
    if (joined) {
      if (cancelLeave(id) || known?.connected) return []
      return [presenceLine(player, true, Date.now())]
    }
    // Already gone, or already waiting: the first leave is the one that counts.
    if (pendingLeaves.has(id) || known?.connected === false) return []
    const leftAt = Date.now()
    pendingLeaves.set(
      id,
      setTimeout(() => {
        pendingLeaves.delete(id)
        later([presenceLine(seats.get(id) ?? player, false, leftAt)])
      }, AWAY_GRACE_MS),
    )
    return []
  }

  /**
   * Fight start and each new round, from the state; everything else the server wrote. A combatant
   * no seated player is sent (`unseen`) is left out of all of it, and joins once one is.
   */
  function fromInitiative(state: InitiativeState | undefined, speak: boolean): LogLine[] {
    const running = state?.status === 'running'
    const round = Number(state?.round) || 0
    const all = Array.isArray(state?.entries) ? state.entries : []
    const entries = all.filter((e) => !e.unseen)
    const lines: LogLine[] = []
    const now = Date.now()
    if (speak && running && !fight.running) {
      const order = entries.map((e) => (e.initiative === null ? e.name : `${e.name} ${e.initiative}`)).join(' · ')
      lines.push({ at: now, text: `${stamp(now)} **Fight started.** ${order}`, to: 'thread' })
    } else if (speak && running && round > fight.round) {
      const current = all[Number(state?.turn) || 0]
      lines.push(current && !current.unseen ? { at: now, text: `${stamp(now)} **Round ${round}** · ${turnOf(current.name)}`, to: 'thread' } : marked(now, `Round ${round}`))
    }
    const joined = speak && running && fight.running ? entries.filter((e) => fight.keys.has(e.key) && !fight.told.has(e.key)) : []
    for (const e of joined) lines.push(quiet(now, `${e.name} joins the fight.`))
    fight = {
      running,
      round: running ? round : 0,
      keys: new Set(all.map((e) => e.key)),
      told: new Set(all.length ? [...fight.told, ...entries.map((e) => e.key)] : []),
    }
    const written = diff(
      listOf<WireTriggerEntry & { unseen?: true }>(state?.log),
      speak ? (e) => (e.unseen || BOT_WRITES.some((re) => re.test(e.text)) ? null : writtenLine(e)) : null,
    )
    return [...written, ...lines]
  }

  /** Emit the entries not yet seen — or swallow them all, which is what seeding is. */
  function diff<T extends { id: string; at: number }>(
    entries: T[],
    speak: ((entry: T) => LogLine | null) | null,
  ): LogLine[] {
    const lines: LogLine[] = []
    for (const entry of entries) {
      if (seen.has(entry.id)) continue
      seen.add(entry.id)
      const line = speak?.(entry)
      if (line) lines.push(line)
    }
    return lines
  }

  /** A line whose sentence was written server-side; the mirror only decides where it goes. */
  const writtenLine = (entry: WireTriggerEntry): LogLine | null =>
    entry.text ? quiet(entry.at, entry.text) : null

  /** Trigger text plus the shared Journal cards — the one state both paths read. */
  const fromTriggers = (state: TriggersState, speak: boolean): LogLine[] => [
    ...diff(triggerLogsOf(state), speak ? (e) => (e.text ? quiet(e.at, e.text) : null) : null),
    ...diff(listOf<WireJournalEntry>(state.journal), speak ? journalLine : null),
  ]

  /** The actor is a roster name; the member closes the line when that seat signed in. */
  const doorFogLine = (entry: WireLogEntry): LogLine | null => {
    const sentence = logSentence(entry.action, entry.targetId ? nameOf(entry.targetId) : undefined)
    if (!sentence) return null
    const actor = entry.actor || 'Someone'
    const seat = roster.named(actor)
    const line = quiet(entry.at, `${actor} ${sentence}`)
    return seat?.discord ? { ...line, text: `${line.text} · ${memberOf(seat)}` } : line
  }

  const speakRoll = (entry: WireRollEvent): LogLine => rollLine(entry, roster)

  function fromModules(modules: Record<string, unknown> | undefined, speak: boolean): LogLine[] {
    const of = (module: string): unknown => (modules?.[module] as { log?: unknown } | undefined)?.log
    takeTokens(modules?.tokens as TokensState | undefined)
    return [
      ...diff(listOf<WireRollEvent>(of('rolls')), speak ? speakRoll : null),
      ...diff(listOf<WireLogEntry>(of('doors')), speak ? doorFogLine : null),
      ...diff(listOf<WireLogEntry>(of('fog')), speak ? doorFogLine : null),
      ...fromTriggers((modules?.triggers as TriggersState | undefined) ?? {}, speak),
      ...(modules && 'initiative' in modules ? fromInitiative(modules.initiative as InitiativeState, speak) : []),
    ].sort((a, b) => a.at - b.at)
  }

  function fromSnapshot(state: SessionState): LogLine[] {
    for (const scene of state.scenes ?? []) sceneNames.set(scene.id, scene.name)
    for (const player of state.players ?? []) {
      seats.set(player.identityId, player)
      // Back by the time the bot resynced: the same as a join inside the grace.
      if (player.connected) cancelLeave(player.identityId)
    }
    activeSceneId = state.activeSceneId
    started = (state.modules?.table as { started?: boolean } | undefined)?.started !== false
    // The first snapshot is the campaign's history, not this session's news. Later snapshots
    // are resyncs, and their unseen tail is what a brief disconnect would otherwise have eaten.
    const speak = seeded
    seeded = true
    return fromModules(state.modules, speak)
  }

  return {
    apply: (event) => {
      switch (event.type) {
        case 'session-state':
          return fromSnapshot(event.state)
        case 'player-joined':
          return presence(event.player, true)
        case 'player-left':
          return presence(event.player, false)
        case 'scene-changed':
          activeSceneId = event.sceneId
          return [marked(Date.now(), `Scene: ${sceneNames.get(event.sceneId) ?? event.sceneId}`)]
        case 'tokens':
          takeTokens(event.state)
          return []
        case 'table': {
          const now = event.state.started === true
          const changed = started !== undefined && started !== now
          started = now
          return changed ? [marked(Date.now(), now ? 'The table has started' : 'Back to the lobby')] : []
        }
        case 'rolls':
          return diff(listOf<WireRollEvent>(event.state.log), speakRoll)
        case 'doors':
          return diff(listOf<WireLogEntry>(event.state.log), doorFogLine)
        case 'fog':
          return diff(listOf<WireLogEntry>(event.state.log), doorFogLine)
        case 'triggers':
          return fromTriggers(event.state, true)
        case 'initiative':
          return fromInitiative(event.state, true)
        default:
          return []
      }
    },
    stop: () => {
      for (const pending of pendingLeaves.values()) clearTimeout(pending)
      pendingLeaves.clear()
    },
  }
}

/** Discord caps a Components-v2 message at 4000 characters; one flush can hold a busy
 * window's worth of dice. Lines never split — a chunk break lands between them. */
export const CHUNK_MAX = 3_500

/** Every named door and room in a map document, keyed by id — the lookup behind {@link NameOf}.
 * Fetched with the DM token, so secret doors resolve too; the thread lives in the DM channel. */
export function mapNames(doc: unknown): Map<string, string> {
  const names = new Map<string, string>()
  const rec = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
  const put = (id: unknown, name: unknown): void => {
    if (typeof id === 'string' && typeof name === 'string' && name.trim()) names.set(id, name.trim())
  }
  for (const raw of arr(rec(doc).layers)) {
    const layer = rec(raw)
    if (layer.type !== 'dungeon') continue
    // Rooms read the way the table's own log names them: "N · name", or the bare name when
    // the room has no number (core's `roomLabel`, restated: the bot reads the wire, not core).
    for (const raw2 of arr(layer.rooms)) {
      const room = rec(raw2)
      const name = typeof room.name === 'string' ? room.name.trim() : ''
      const label = typeof room.number === 'number' && name ? `${room.number} · ${name}` : name
      put(room.id, label)
    }
    for (const raw2 of arr(layer.children)) {
      const child = rec(raw2)
      if (child.childType === 'door') put(child.id, child.name)
    }
  }
  return names
}

export function chunkLines(lines: string[], max = CHUNK_MAX): string[] {
  const chunks: string[] = []
  let current = ''
  for (const line of lines) {
    if (current && current.length + 1 + line.length > max) {
      chunks.push(current)
      current = ''
    }
    current = current ? `${current}\n${line}` : line
  }
  if (current) chunks.push(current)
  return chunks
}
