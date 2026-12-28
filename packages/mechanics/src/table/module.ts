// The table module (table v2, Session menu): the DM's pause and movement lock. A player's
// `tokens.move` is refused while either is on (the tokens module reads this through its
// `tableOf` seam).
//
// The truth is the session's row (`sessions.paused`, `movement_locked`, migration 006): the
// server mirrors every write there and answers refusals from it. This slice is what the seats
// are shown; `sync` (internal, absent from `commands`) sets it from the row when a session
// opens, so a new session never inherits the last one's pause.
//
// Table lobby pass: the row also says whether the table has started (false is the lobby) and
// the DM's two lobby switches. `ready` is not on the row: it is which `sceneId:mapId` each seat
// has finished loading, said by the seat itself.

import { ANY_ROLE, type CommandError, type GameModule } from '../contract'
import { refusal } from '../doors/types'
import { TABLE_PAUSED } from '../tokens/module'
import { ID_MAX, Reject, bad, bool, obj, str } from '../tokens/validate'
import type { TableFlags } from '../tokens/types'

/** A `sceneId:mapId`. */
const READY_KEY_MAX = ID_MAX * 2 + 1

export interface TableState extends TableFlags {
  /** identityId → the `sceneId:mapId` that seat has finished loading. */
  ready: Record<string, string>
  /**
   * Table reset: the session has been started at least once, so it holds a Start snapshot and
   * Reset session has something to go back to. Set by the first Start; a new session syncs it
   * false.
   */
  startedOnce: boolean
}

/** What the seats are shown before a session's row is read: a running table, as before the lobby. */
export const TABLE_INITIAL: TableState = {
  paused: false,
  movementLocked: false,
  started: true,
  playersMakePcs: true,
  lobbyShowsScene: true,
  speedLimit: false,
  ready: {},
  startedOnce: false,
}

/**
 * What every command from a player's seat gets while the DM holds the table, whatever its
 * module: the server's dispatch answers it before any handler runs. The DM's never do.
 */
export const TABLE_PAUSED_ERROR: CommandError = {
  code: 'unauthorized',
  message: refusal(TABLE_PAUSED, null, 'the DM has paused the table'),
}

export const TABLE_NOT_STARTED = 'table-not-started'

/** A player's command on a table still in the lobby, unless it is on {@link LOBBY_COMMANDS}. */
export const TABLE_NOT_STARTED_ERROR: CommandError = {
  code: 'unauthorized',
  message: refusal(TABLE_NOT_STARTED, null, 'the DM has not started the table yet'),
}

/** `module.action` a player may send in the lobby, and while the table is paused. */
export const LOBBY_COMMANDS: readonly string[] = [
  'tokens.pc-create',
  'tokens.pc-claim',
  'tokens.pc-release',
  'tokens.pc-update',
  'tokens.pc-link-sheet',
  'tokens.pc-sync-sheet',
  'tokens.pc-unlink-sheet',
  'table.ready',
  'story.dismiss',
]

/** A slice stored before the lobby pass, with the fields it lacks. */
const normalized = (state: Partial<TableState>): TableState => ({ ...TABLE_INITIAL, ...state })

export const tableModule: GameModule<TableState> = {
  name: 'table',
  commands: {
    pause: ['dm'],
    'lock-movement': ['dm'],
    'limit-speed': ['dm'],
    start: ['dm'],
    'set-lobby': ['dm'],
    ready: ANY_ROLE,
  },
  initialState: TABLE_INITIAL,

  handler(action, payload, ctx) {
    try {
      const p = obj(payload ?? {}, 'payload')
      const state = normalized(ctx.state)
      if (action === 'sync') {
        // A session opening in this process: what the seats had loaded is said again by each.
        const flag = (key: keyof TableFlags) => (p[key] === undefined ? TABLE_INITIAL[key] : bool(p[key], key))
        return ctx.setState({
          paused: flag('paused'),
          movementLocked: flag('movementLocked'),
          started: flag('started'),
          playersMakePcs: flag('playersMakePcs'),
          lobbyShowsScene: flag('lobbyShowsScene'),
          speedLimit: flag('speedLimit'),
          ready: {},
          startedOnce: p.startedOnce === undefined ? false : bool(p.startedOnce, 'startedOnce'),
        })
      }
      if (action === 'ready') {
        const key = str(p.key, 'key', READY_KEY_MAX)
        if (state.ready[ctx.sender.identityId] === key) return
        return ctx.setState({ ...state, ready: { ...state.ready, [ctx.sender.identityId]: key } })
      }
      if (action === 'set-lobby') {
        if (p.playersMakePcs === undefined && p.lobbyShowsScene === undefined) {
          bad('set-lobby needs playersMakePcs or lobbyShowsScene')
        }
        return ctx.setState({
          ...state,
          ...(p.playersMakePcs === undefined ? {} : { playersMakePcs: bool(p.playersMakePcs, 'playersMakePcs') }),
          ...(p.lobbyShowsScene === undefined ? {} : { lobbyShowsScene: bool(p.lobbyShowsScene, 'lobbyShowsScene') }),
        })
      }
      const on = bool(p.on, 'on')
      if (action === 'pause') ctx.setState({ ...state, paused: on })
      else if (action === 'lock-movement') ctx.setState({ ...state, movementLocked: on })
      else if (action === 'limit-speed') ctx.setState({ ...state, speedLimit: on })
      // On runs the party's placement and off clears what is on show: the server's after-write rules.
      // The first Start is also when the server saves the Start snapshot, so it marks `startedOnce`.
      else if (action === 'start') ctx.setState({ ...state, started: on, ...(on ? { startedOnce: true } : {}) })
      else bad(`table has no action '${action}'`)
    } catch (err) {
      if (err instanceof Reject) return { code: err.code, message: err.message }
      throw err
    }
  },
}
