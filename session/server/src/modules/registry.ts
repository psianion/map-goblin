// ModuleRegistry: the table of game modules and the one dispatch path into them.
// Role gating is data — `commands` maps an action to the roles allowed to run it — so a
// module cannot ship an ungated command by forgetting a check.
//
// The contract itself lives in @dnd/mechanics/contract (D2/D3): modules are written
// against a package with no server in it, so a new module is a mechanics folder and a
// `register` call, never an edit here.

import type { PlayerInfo, ServerMessage } from '@dnd/core/src/shared/protocol'
import type {
  CommandError,
  GameModule,
  ModuleContext,
  Viewer,
} from '@dnd/mechanics/contract'
import type { ModuleStateStore } from '../db/stores'
import type { SceneTagged } from '../ws/Broadcaster'
import { History, MERGE_RULES, RECORDED_MODULES, applyChanges, diff, type Change, type StepName } from './history'

/**
 * What the caller supplies; the registry adds `state` and `setState` on top. `streamed`: the
 * command is one step of a move still in progress (a drag), whose write may wait a moment
 * before it reaches the database.
 */
export type DispatchContext = Omit<ModuleContext<unknown>, 'state' | 'setState'> & { streamed?: true }

/**
 * S3 D4c — writer module → the slices its write silently re-redacts. Fog going dark, or a
 * door closing under concealment, does not change one token, yet it changes which ones a
 * player may hold: the tokens slice is re-sent so redaction on the way out drops them.
 * Retraction has to be active — redacting future frames leaves the last known positions
 * sitting in client memory, which is the leak D4c names.
 *
 * Fog moves the doors slice the same way, in the other direction: a player is only told
 * about the doors of rooms they have explored, so without this re-send the door state of
 * the room they just walked into never arrives at all. The triggers slice likewise: a player
 * holds the live light edits of explored rooms only, so a light the DM switched before the
 * party got there (in the lobby, say) stays as authored on their map until it is re-sent.
 *
 * Doors move the *fog* slice for the same reason a reveal moves it: `reveal-secret` hands a
 * player geometry they did not hold a moment ago (D2), and the fog frame is the one that
 * carries geometry (`mapDelta`, D5). The fog state itself is unchanged — what changed is
 * what this viewer may draw — so the re-send is the only way the door child travels without
 * waiting for a reload.
 */
const RETRACTS: Record<string, readonly string[]> = {
  fog: ['tokens', 'doors', 'triggers'],
  doors: ['tokens', 'fog'],
}

/**
 * M4 — the writes a trigger may be conditioned on. After one of these succeeds, the registry
 * tells the triggers module so it can re-evaluate against the post-write truth (a token that
 * just moved, a room that just got revealed). Keying off `tokens.*`/`fog.*` only is also what
 * keeps this from ever cascading into itself: `triggers.event` (dispatched internally, below)
 * is not in this table, so its own successful run never queues a second cascade.
 *
 * S3 P1 — `fog.auto-explore` is in it for the same reason the brush is: a room the party
 * walked into is revealed, and a room-revealed trigger cannot tell the two apart. The
 * causing command's own cascade is no substitute — it runs before the after-write hook and
 * so reads the explored set from *before* the sweep landed. Still no loop: the auto-explore
 * hook fires on `tokens`/`doors` writes only, and `triggers.event` is in neither table.
 */
const CASCADES: Record<string, readonly string[]> = {
  tokens: ['move', 'place', 'update', 'delete', 'claim', 'hide'],
  fog: [
    'auto-explore',
    // Fog rework: every write that can clear a room's first cell, and Fog all, which re-arms.
    'region-set',
    'clear-all',
    'fog-all',
  ],
}

/**
 * S3 P1 — the one seam a *server-side* rule hangs off a successful command: a token move or
 * a door swing in a vision-mode scene earns the party the ground they can now see, and that
 * write has to be a fog write (D5's geometry delta rides fog frames, §4).
 *
 * Injected rather than imported because the rule needs the map geometry and this file must
 * stay a table of modules with no fog in it (D2). It runs after `cascade` for the same
 * reason `cascade` runs at all: the command has already landed and persisted, so a hook that
 * throws cannot un-write it. The registry is handed back so the hook can dispatch, without a
 * construction cycle.
 */
export type AfterWrite = (
  /** `before`: the module's state ahead of the command's first write; absent when it wrote nothing. */
  event: { module: string; action: string; sceneId: string | null; before?: unknown },
  ctx: DispatchContext,
  registry: ModuleRegistry,
) => void

/**
 * Table lobby pass — asked for every player command after the role check: a refusal for the
 * table's state (not started, paused), or null when the command may run. Injected because the
 * truth is the session's row, which this file does not read.
 */
export type SeatGate = (sessionId: string, module: string, action: string) => CommandError | null

/** A module's state before its first write in a dispatch, and after its last. */
export interface Written {
  before: unknown
  now: unknown
}

/** What caused a write the session record is told about. */
export interface WriteName {
  module: string
  action: string
  /** The scene the command named, as every frame it sent was tagged. */
  sceneId: string | null
}

/**
 * Where a write happened. `sessionId` is null for a write no session caused (a scene deleted
 * over HTTP), which the record files under the campaign's live table, if it has one.
 */
export interface WrittenAt {
  campaignId: string
  sessionId: string | null
  sender?: Viewer
  players?: readonly PlayerInfo[]
}

/**
 * Session record — told once per top-level dispatch that wrote anything, cascades and
 * after-write rules included, with each written module's state before and after. Undo and
 * redo steps, a forgotten scene and the server's writes outside a command come the same way.
 * Injected so this file stays free of the database; a hook that throws is logged, never felt.
 */
export type OnWritten = (name: WriteName, at: WrittenAt, written: ReadonlyMap<string, Written>) => void

export class ModuleRegistry {
  private readonly modules = new Map<string, GameModule<unknown>>()
  /** Undo for the DM (§5): per session, in memory, gone with the session. */
  private readonly histories = new Map<string, { campaignId: string; history: History }>()
  /** Set while a top-level dispatch runs: every module it writes, before and after. */
  private recording: { campaignId: string; written: Map<string, Written> } | null = null
  /** The work recording costs, counted for the guard tests (§8). */
  readonly historyStats = { diffs: 0, visited: 0 }

  constructor(
    private readonly store: ModuleStateStore,
    private readonly afterWrite?: AfterWrite,
    private readonly seatGate: SeatGate = () => null,
    private readonly onWritten?: OnWritten,
  ) {}

  register<S>(module: GameModule<S>): void {
    this.modules.set(module.name, module)
  }

  /** null = the command ran. Anything else is a typed error for the sender alone. */
  dispatch(
    module: string,
    action: string,
    payload: unknown,
    ctx: DispatchContext,
  ): CommandError | null {
    const found = this.modules.get(module)
    if (!found) {
      return { code: 'invalid-command', message: `no module '${module}' is registered` }
    }
    const roles = found.commands[action]
    if (!roles) {
      return { code: 'invalid-command', message: `module '${module}' has no action '${action}'` }
    }
    if (!roles.includes(ctx.sender.role)) {
      return {
        code: 'unauthorized',
        message: `role '${ctx.sender.role}' may not run ${module}.${action}`,
      }
    }
    // A table that is not started, or paused, refuses a player's command here, whatever its
    // module. The DM's commands, and the server's own (sent as the DM), always run.
    if (ctx.sender.role !== 'dm') {
      const refused = this.seatGate(ctx.sessionId, module, action)
      if (refused) return refused
    }
    return this.captured(module, action, payload, ctx, () => this.run(found, action, payload, ctx)).error
  }

  /**
   * Table lobby pass §5.1 — a DM's command off the wire, recorded for undo. Each module's state
   * is noted before its first write in this dispatch, cascades and after-write rules included,
   * and the whole dispatch is diffed once when it returns. A command whose own module is not
   * recorded records nothing, whatever it causes (Start placing the party is not a step).
   */
  dispatchRecorded(
    module: string,
    action: string,
    payload: unknown,
    ctx: DispatchContext,
    group?: string,
  ): CommandError | null {
    if (!RECORDED_MODULES.has(module)) return this.dispatch(module, action, payload, ctx)
    const { error, written } = this.captured(module, action, payload, ctx, () => this.dispatch(module, action, payload, ctx))
    if (error || !written || written.size === 0) return error
    this.historyStats.diffs++
    const changes: Record<string, Change[]> = {}
    for (const [name, { before, now }] of written) {
      if (RECORDED_MODULES.has(name)) changes[name] = diff(before, now, MERGE_RULES[name], this.historyStats)
    }
    let entry = this.histories.get(ctx.sessionId)
    if (!entry) this.histories.set(ctx.sessionId, (entry = { campaignId: ctx.campaignId, history: new History() }))
    entry.history.record({
      name: { module, action },
      seat: ctx.sender.identityId,
      group,
      sceneId: sceneOf(payload, ctx.activeSceneId),
      changes,
    })
    return null
  }

  /**
   * The session's last step put back (undo) or forward again (redo), leaf by leaf onto the
   * current state, so whatever else changed since stays. Persisted and told to the table like
   * a write, tagged with the step's scene, with the slices those writes re-redact re-sent. No
   * cascade and no after-write rule runs.
   */
  stepHistory(op: 'undo' | 'redo', ctx: DispatchContext): void {
    const step = this.histories.get(ctx.sessionId)?.history[op]()
    if (!step) return
    const written: string[] = []
    const record = new Map<string, Written>()
    for (const [name, changes] of Object.entries(step.changes)) {
      const module = this.modules.get(name)
      if (!module || changes.length === 0) continue
      const state = this.load(ctx.campaignId, module)
      const next = applyChanges(state, changes, op === 'undo' ? 'before' : 'after', MERGE_RULES[name])
      this.store.put(ctx.campaignId, name, next)
      written.push(name)
      record.set(name, { before: state, now: next })
    }
    if (record.size > 0) this.report({ module: step.name.module, action: op, sceneId: step.sceneId }, ctx, record)
    const retracts = written.flatMap((name) => RETRACTS[name] ?? []).filter((name) => !written.includes(name))
    for (const name of new Set([...written, ...retracts])) this.refresh(name, ctx, step.sceneId)
  }

  /** What the DM's undo and redo buttons would do now. */
  historyOf(sessionId: string): { undo: StepName | null; redo: StepName | null } {
    return this.histories.get(sessionId)?.history.names() ?? { undo: null, redo: null }
  }

  /** The session's undo history goes with it. */
  forgetHistory(sessionId: string): void {
    this.histories.delete(sessionId)
  }

  /** Every streamed write still held for the campaign, written now: the table is going quiet. */
  flushSaves(campaignId: string): void {
    this.store.flush(campaignId)
  }

  /**
   * The one door into an action that is not in a module's `commands` map — skipping both
   * the role gate and the existence check `dispatch` makes against `commands`. Only this
   * registry calls it, and only for `triggers.event` (see the cascade below): the wire's
   * `CommandRouter` calls `dispatch` exclusively, so an action left out of `commands` — the
   * way `event` deliberately is — stays permanently unreachable from a socket no matter what
   * a client sends. That absence *is* the access control; this method is the one place
   * allowed to step around it.
   *
   * @internal Only `cascade` (below) and `registry.test.ts` call this. `CommandRouter` must
   * never reach for it — `dispatch` is the only entry a socket gets, on purpose (see above).
   */
  dispatchInternal(
    module: string,
    action: string,
    payload: unknown,
    ctx: DispatchContext,
  ): CommandError | null {
    const found = this.modules.get(module)
    if (!found) {
      return { code: 'invalid-command', message: `no module '${module}' is registered` }
    }
    return this.captured(module, action, payload, ctx, () => this.run(found, action, payload, ctx)).error
  }

  /**
   * Session record — a top-level dispatch notes every module it writes, cascades and after-write
   * rules included, and the record is told once when it returns. A dispatch inside another (a
   * cascade, a rule's own command) joins the open capture. Told whatever the result: a write that
   * landed before a refusal or a throw is on the table all the same. `written` comes back only to
   * the top level.
   */
  private captured(
    module: string,
    action: string,
    payload: unknown,
    ctx: DispatchContext,
    go: () => CommandError | null,
  ): { error: CommandError | null; written?: ReadonlyMap<string, Written> } {
    if (this.recording) return { error: go() }
    const written = new Map<string, Written>()
    this.recording = { campaignId: ctx.campaignId, written }
    try {
      return { error: go(), written }
    } finally {
      this.recording = null
      if (written.size > 0) this.report({ module, action, sceneId: sceneOf(payload, ctx.activeSceneId) }, ctx, written)
    }
  }

  /** The record's hook, swallowed like a bad cascade: a record failure never fails the command. */
  private report(name: WriteName, at: WrittenAt, written: ReadonlyMap<string, Written>): void {
    if (!this.onWritten) return
    try {
      this.onWritten(name, at, written)
    } catch (err) {
      console.warn(`[journal] ${name.module}.${name.action} was not recorded`, err)
    }
  }

  /**
   * A write the server makes outside any command — a republish dropping re-authored doors, a
   * returning player's seat carried over at join — told to the record like a command's. The
   * caller has already stored `now`; nothing is broadcast here.
   */
  wroteOutside(at: WrittenAt, module: string, action: string, before: unknown, now: unknown): void {
    this.report({ module, action, sceneId: null }, at, new Map([[module, { before, now }]]))
  }

  private run(
    found: GameModule<unknown>,
    action: string,
    payload: unknown,
    ctx: DispatchContext,
  ): CommandError | null {
    // Lazy on purpose: a command that never reads its state (ping, scenes) never touches
    // the row, so dispatch stays one prepared statement for the modules that do.
    let loaded: { value: unknown } | undefined
    const read = () => (loaded ??= { value: this.load(ctx.campaignId, found) }).value
    let before: { value: unknown } | undefined

    // The scene this command names, read the way every scene-scoped module reads its own
    // payload, and tagged onto every `state-update` the dispatch sends — the module's own
    // and the retract re-sends. Module state names every scene the table has ever touched,
    // so a frame is the only thing that can say which one a change was about, and the
    // geometry a reveal carries has to be keyed off the scene that was written (D5).
    const sceneId = sceneOf(payload, ctx.activeSceneId)
    // A drag's moves arrive ten a second; only the one that ends it has to be on disk at once.
    // Everything else, the moves cascades and rules make included, is written as it lands.
    const streamed = ctx.streamed === true && action === 'move'
    const say = (msg: ServerMessage): void => {
      if (msg.type !== 'state-update' || !sceneId) return ctx.broadcast(msg)
      const tagged: SceneTagged = { ...msg, sceneId }
      ctx.broadcast(tagged)
    }

    const full: ModuleContext<unknown> = {
      ...ctx,
      get state() {
        return read()
      },
      // D3 — one call persists and tells the table. The broadcast carries the *raw* state;
      // per-viewer redaction happens once, at the Broadcaster choke point (D4).
      setState: (next) => {
        if (this.recording?.campaignId === ctx.campaignId) {
          const seen = this.recording.written.get(found.name)
          this.recording.written.set(found.name, { before: seen ? seen.before : read(), now: next })
        }
        before ??= { value: read() }
        loaded = { value: next }
        if (streamed) this.store.putSoon(ctx.campaignId, found.name, next)
        else this.store.put(ctx.campaignId, found.name, next)
        say({ type: 'state-update', module: found.name, state: next })
        for (const name of RETRACTS[found.name] ?? []) this.resend(name, ctx.campaignId, say)
      },
    }
    const result = found.handler(action, payload, full) ?? null
    // The move that ends a drag lands whatever its streamed steps left held, even when it
    // writes nothing itself (dropped on the cell the last step reached).
    if (action === 'move' && !streamed) this.store.flush(ctx.campaignId, found.name)
    if (result === null) {
      this.cascade(found.name, action, sceneId, ctx)
      // Swallowed for the same reason a bad cascade is: a server-side rule that throws is a
      // bug to notice in the log, never something the player who moved a token sees instead
      // of their move succeeding.
      try {
        this.afterWrite?.({ module: found.name, action, sceneId, ...(before ? { before: before.value } : {}) }, ctx, this)
      } catch (err) {
        console.warn(`[fog] after-write hook from ${found.name}.${action} threw`, err)
      }
    }
    return result
  }

  /**
   * M4 — after a `tokens`/`fog` write actually lands, ask triggers whether anything just
   * fired. Swallowed on error: a bad cascade is a server-side bug to notice, never something
   * the player who moved a token should see instead of their move succeeding.
   */
  private cascade(module: string, action: string, sceneId: string | null, ctx: DispatchContext): void {
    if (!CASCADES[module]?.includes(action)) return
    if (!sceneId || !this.modules.has('triggers')) return
    try {
      const error = this.dispatchInternal('triggers', 'event', { sceneId, source: { module, action } }, ctx)
      if (error) console.warn(`[triggers] cascade from ${module}.${action} refused: ${error.message}`)
    } catch (err) {
      console.warn(`[triggers] cascade from ${module}.${action} threw`, err)
    }
  }

  /** Plain state read, no viewer redaction — for a server-side caller that is not running a
   *  command (P4's world-clock ticker: "has anything moved since I last looked"). */
  readState(campaignId: string, name: string): unknown {
    const module = this.modules.get(name)
    return module ? this.load(campaignId, module) : undefined
  }

  /** Join snapshots (§2.3.4): every module's slice, redacted for the viewer receiving it. */
  snapshotModules(campaignId: string, viewer: Viewer): Record<string, unknown> {
    const slices: Record<string, unknown> = {}
    for (const module of this.modules.values()) {
      slices[module.name] = this.redactModule(module.name, this.load(campaignId, module), viewer)
    }
    return slices
  }

  /** How the Broadcaster's redactor reaches a module's `redact` (D4). */
  redactModule(name: string, state: unknown, viewer: Viewer): unknown {
    const module = this.modules.get(name)
    return module?.redact ? module.redact(state, viewer) : state
  }

  /** Unchanged state, said again — for viewers a *different* module just redacted it for. */
  /**
   * Table fix pass — an after-write rule's own re-send of one slice, for a change that moved what
   * a viewer is owed without writing that module: a token hidden mid-fight (its initiative row).
   * Tagged with the
   * scene like every other frame, and redacted per viewer on the way out.
   */
  refresh(name: string, ctx: DispatchContext, sceneId: string | null): void {
    this.resend(name, ctx.campaignId, (msg) =>
      ctx.broadcast(msg.type === 'state-update' && sceneId ? ({ ...msg, sceneId } as SceneTagged) : msg),
    )
  }

  private resend(name: string, campaignId: string, say: (msg: ServerMessage) => void): void {
    const module = this.modules.get(name)
    if (!module) return
    say({ type: 'state-update', module: module.name, state: this.load(campaignId, module) })
  }

  /**
   * A deleted scene's slice out of every module that keeps one (`forgetScene`). Only stored
   * state is rewritten: a module never written for this campaign has nothing to forget.
   */
  forgetScene(campaignId: string, sceneId: string): void {
    // A step may name the scene that just went; the campaign's sessions start their undo over.
    this.forgetHistories(campaignId)
    const record = new Map<string, Written>()
    for (const module of this.modules.values()) {
      const forget = (module as { forgetScene?: (state: unknown, sceneId: string) => unknown }).forgetScene
      if (!forget) continue
      const state = this.store.get(campaignId, module.name)
      if (state === undefined) continue
      const next = forget.call(module, state, sceneId)
      this.store.put(campaignId, module.name, next)
      record.set(module.name, { before: state, now: next })
    }
    if (record.size > 0) this.report({ module: 'scenes', action: 'forget', sceneId }, { campaignId, sessionId: null }, record)
  }

  /**
   * Table reset — one scene's play out of every module that keeps any (`resetScene`), built like
   * `forgetScene`: only stored state is rewritten, the campaign's undo starts over, and the
   * record is told once (`scenes.reset`). Unlike a forget the table is looking at the scene, so
   * each written slice is said again to every seat, with the slices its write re-redacts.
   */
  resetScene(sceneId: string, ctx: DispatchContext): void {
    this.forgetHistories(ctx.campaignId)
    const record = new Map<string, Written>()
    for (const module of this.modules.values()) {
      const reset = (module as { resetScene?: (state: unknown, sceneId: string) => unknown }).resetScene
      if (!reset) continue
      const state = this.store.get(ctx.campaignId, module.name)
      if (state === undefined) continue
      const next = reset.call(module, state, sceneId)
      if (next === state) continue
      this.store.put(ctx.campaignId, module.name, next)
      record.set(module.name, { before: state, now: next })
    }
    if (record.size === 0) return
    this.report({ module: 'scenes', action: 'reset', sceneId }, ctx, record)
    const written = [...record.keys()]
    const retracts = written.flatMap((name) => RETRACTS[name] ?? []).filter((name) => !written.includes(name))
    for (const name of new Set([...written, ...retracts])) this.refresh(name, ctx, sceneId)
  }

  /**
   * The table closes: what each module does not keep for the next one (`closeTable`) goes, and
   * the record is told while the session is still open. Nothing is broadcast: every seat is told
   * the end next.
   */
  closeTable(at: WrittenAt): void {
    for (const module of this.modules.values()) {
      const state = module.closeTable ? this.store.get(at.campaignId, module.name) : undefined
      if (state === undefined) continue
      const next = module.closeTable!(state)
      if (next === state) continue
      this.store.put(at.campaignId, module.name, next)
      this.wroteOutside(at, module.name, 'close', state, next)
    }
  }

  /**
   * Table reset — the campaign's modules put back to the states given (a session's Start, made
   * ready by the caller), with every scene in `gone` forgotten out of them. A module not named
   * keeps what it has. Nothing is broadcast: the session this happens under is ending.
   */
  restore(at: WrittenAt, states: Readonly<Record<string, unknown>>, gone: readonly string[]): void {
    this.forgetHistories(at.campaignId)
    const record = new Map<string, Written>()
    for (const [name, state] of Object.entries(states)) {
      const module = this.modules.get(name)
      if (!module || state === undefined) continue
      const forget = (module as { forgetScene?: (state: unknown, sceneId: string) => unknown }).forgetScene
      let next: unknown = state
      for (const sceneId of gone) if (forget) next = forget.call(module, next, sceneId)
      const before = this.load(at.campaignId, module)
      this.store.put(at.campaignId, name, next)
      record.set(name, { before, now: next })
    }
    if (record.size > 0) this.report({ module: 'sessions', action: 'reset', sceneId: null }, at, record)
  }

  /** Every undo history of the campaign's sessions: a reset or a forgotten scene starts them over. */
  private forgetHistories(campaignId: string): void {
    for (const [sessionId, entry] of this.histories) {
      if (entry.campaignId === campaignId) this.histories.delete(sessionId)
    }
  }

  /** Every module's state, unredacted — the session record's opening snapshot. */
  readAll(campaignId: string): Record<string, unknown> {
    const states: Record<string, unknown> = {}
    for (const module of this.modules.values()) states[module.name] = this.load(campaignId, module)
    return states
  }

  private load(campaignId: string, module: GameModule<unknown>): unknown {
    // In a recorded dispatch a module written once is read back as the very object it wrote,
    // so the second write shares the first one's untouched subtrees and the diff skips them.
    const live = this.recording?.campaignId === campaignId ? this.recording.written.get(module.name) : undefined
    if (live) return live.now
    return this.store.get(campaignId, module.name) ?? module.initialState
  }
}

/**
 * The scene a command names: its payload's `sceneId`, else the table's active scene. Fog,
 * doors and tokens each apply exactly this rule to their own payload; it is here as well
 * because the frames leaving this file all need the same answer and none of them can ask a
 * module for it.
 */
function sceneOf(payload: unknown, activeSceneId: string | null): string | null {
  const named = (payload as { sceneId?: unknown } | null | undefined)?.sceneId
  return typeof named === 'string' ? named : activeSceneId
}
