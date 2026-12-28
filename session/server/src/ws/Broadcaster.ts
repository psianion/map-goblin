// The only outbound path for session-scoped messages (D5, spec §2.5).
// Every frame is redacted for its recipient on the way out; the raw socket write lives in
// ClientConnection#deliver and this file is its only caller.

import type { MapDelta, ServerMessage } from '@dnd/core/src/shared/protocol'
import type { Viewer } from '@dnd/mechanics/contract'
import type { Vision } from '../fog/vision'
import type { ModuleRegistry } from '../modules/registry'
import { forwardChanges, sameValue } from '../modules/journal'
import type { ClientConnection } from './ClientConnection'

type StateUpdate = Extract<ServerMessage, { type: 'state-update' }>

/**
 * §2.1 — a fog `state-update` may carry the map slices the change just made available
 * (D5). The wire type in @dnd/core is left as it is: S3's only change there is the version
 * constant (§2.5), so the extra field is declared here, where it is written.
 */
export type OutboundMessage = ServerMessage | (StateUpdate & { mapDelta: MapDelta })

/**
 * …and the field arriving the other way: the scene the command that produced this frame
 * actually wrote, tagged on by `ModuleRegistry`. Declared here for the same reason, because
 * this file is the only one that reads it.
 */
export type SceneTagged = StateUpdate & { sceneId: string }

/** D4 — per viewer, not per role: "my own private rolls" needs the identityId too. */
export type Redactor = (msg: ServerMessage, viewer: Viewer) => OutboundMessage

/**
 * The production redactor: module state is the only thing on the wire with per-viewer
 * secrets in it, so this consults each module's `redact` for its own slice and leaves
 * everything else alone. Roster data (PlayerInfo, identityIds) is public — the client
 * keys players by it.
 *
 * One function, injected once, so Broadcaster still has exactly one place to call it.
 */
export function buildRedactor(registry: ModuleRegistry, vision?: Vision): Redactor {
  // The delta each seat was last handed, per scene: one mutation can go out in two frames (a
  // fog write and the tokens slice it retracts), and the rooms it opened ship once.
  const handed = new Map<string, MapDelta>()
  return (msg, viewer) => {
    if (msg.type === 'state-update') {
      const out = { ...msg, state: registry.redactModule(msg.module, msg.state, viewer) }
      // D5 — atomic: the rooms this change just opened travel in the same frame as the fog
      // state that names them, so there is no window where a client knows a room is
      // revealed and has nothing to draw. The DM already holds the whole map.
      //
      // A token change can open a room too: on a fresh table the room the party stands in
      // counts as revealed (`revealPartyRooms`), so a claim or a move brings its geometry.
      if ((msg.module === 'fog' || msg.module === 'tokens') && viewer.role !== 'dm' && vision) {
        const mapDelta = revealed(msg, vision)
        const seat = `${viewer.identityId}|${mapDelta?.sceneId}`
        if (mapDelta && handed.get(seat) !== mapDelta) {
          handed.set(seat, mapDelta)
          return { ...out, mapDelta }
        }
      }
      return out
    }
    if (msg.type === 'session-state') {
      const modules: Record<string, unknown> = {}
      for (const [name, state] of Object.entries(msg.state.modules)) {
        modules[name] = registry.redactModule(name, state, viewer)
      }
      return { ...msg, state: { ...msg.state, modules } }
    }
    return msg
  }
}

/**
 * One command writes one scene — but the state it broadcasts names *every* scene the table
 * has ever fogged, so the state cannot say which one, and walking `byScene` picks whichever
 * key happens to come first. That is the wrong scene as soon as two are in play: a scene the
 * party has explored but nobody has asked the vision about in this process answers with all
 * of its geometry, and that delta rides out in place of the reveal that actually happened.
 * The client keys its merge off `sceneId` too, so the wrong scene's slice is dropped on
 * arrival and the room the DM just revealed has nothing to draw — the one window D5 exists
 * to close. The scene is threaded through the frame instead.
 */
function revealed(msg: StateUpdate, vision: Vision): MapDelta | null {
  const { sceneId } = msg as Partial<SceneTagged>
  return sceneId ? vision.revealDelta(sceneId) : null
}

/** How Broadcaster finds a session's live clients without owning the session table. */
export type ClientLookup = (sessionId: string) => Iterable<ClientConnection>

export class Broadcaster {
  constructor(
    private readonly clientsOf: ClientLookup,
    /** Seam for the no-bypass test (D5). Production passes buildRedactor(registry). */
    private readonly redact: Redactor,
  ) {}

  broadcast(sessionId: string, msg: ServerMessage, except?: ClientConnection): void {
    for (const client of this.clientsOf(sessionId)) {
      if (client !== except) this.sendTo(client, msg)
    }
  }

  sendTo(conn: ClientConnection, msg: ServerMessage): void {
    if (!reaches(msg, conn.identity)) return
    // A seat that cannot keep up is not sent a backlog: no module state, whole or patched, until its
    // socket has drained and one snapshot replaces the lot. Nothing skipped is numbered, so the
    // client sees no gap to ask about. A snapshot asked for meanwhile is that same one.
    if (msg.type === 'state-update' && conn.fallsBehind()) return
    if (msg.type === 'session-state' && conn.behind) return
    const out = this.redact(msg, conn.identity)
    if (msg.type === 'state-update' && conn.acks) {
      // A seat whose acknowledgements lag gets the latest state later, not this step now. New map
      // geometry goes out all the same: it is told once, and neither skipped nor merged.
      if (conn.lags() && !('mapDelta' in out)) return conn.hold(msg)
      conn.forget(msg.module)
    }
    this.write(conn, out)
  }

  /** The updates held back from a seat whose acknowledgements lagged, each as one difference from what it holds. */
  sendHeld(conn: ClientConnection): void {
    for (const msg of conn.takeHeld()) if (!conn.fallsBehind()) this.write(conn, this.redact(msg, conn.identity))
  }

  private write(conn: ClientConnection, out: OutboundMessage): void {
    if (conn.patches && out.type === 'state-update') {
      const frame = patchFrame(conn, out)
      if (!frame) return
      conn.numbered()
      return conn.deliver(frame)
    }
    // A snapshot is every module whole: what a patching client holds from here on. One that says
    // the modules are kept changes nothing of that.
    if (conn.patches && out.type === 'session-state' && !out.kept) {
      conn.takeHeld()
      conn.sent.clear()
      for (const [module, state] of Object.entries(out.state.modules)) {
        conn.sent.set(module, { state, seq: 0, size: JSON.stringify(state ?? null).length })
      }
    }
    if (out.type !== 'session-state') return conn.deliver(JSON.stringify(out))
    const json = JSON.stringify({ ...out, n: conn.nextNumber })
    if (!out.kept) conn.snapshotBytes = Buffer.byteLength(json)
    conn.numbered()
    conn.deliver(json)
  }
}

/**
 * The frame a patching connection gets for a module update: what changed since the state it
 * holds, numbered after the last frame for that module, or the update whole when it holds
 * nothing yet, or when the patch would not be the smaller of the two. Null when nothing it can
 * see changed and no map rides along: there is nothing to tell it.
 *
 * Both sides of the diff are this viewer's redacted states, so a patch carries only values
 * the whole update would have carried to the same seat. Lists are compared by value: the state is
 * read from the store anew for every command, so no list in it is ever the one sent before.
 */
function patchFrame(conn: ClientConnection, out: Extract<OutboundMessage, { type: 'state-update' }>): string | null {
  const held = conn.sent.get(out.module)
  const seq = (held?.seq ?? 0) + 1
  const n = conn.nextNumber
  const whole = (): string => {
    const json = JSON.stringify({ ...out, seq, n })
    conn.sent.set(out.module, { state: out.state, seq, size: json.length })
    return json
  }
  if (!held) return whole()
  const changes = forwardChanges(held.state, out.state, undefined, sameValue)
  // The rooms the update opens ride on the patch; the state does not, nor the scene the update
  // names, which no client reads.
  const rest: Record<string, unknown> = { ...out }
  delete rest.state
  delete rest.sceneId
  if (changes.length === 0 && !('mapDelta' in out)) {
    // The same as held for this seat, if not the same object: kept, so the next diff is short.
    conn.sent.set(out.module, { ...held, state: out.state })
    return null
  }
  const patch = JSON.stringify({ ...rest, type: 'state-patch', seq, n, changes })
  // A patch well under the last whole frame is taken as smaller than this one without writing
  // it out: that is the move, which is the frame this is for. Anything bigger is measured.
  if (patch.length * 2 > held.size) {
    const json = JSON.stringify({ ...out, seq, n })
    if (json.length <= patch.length) {
      conn.sent.set(out.module, { state: out.state, seq, size: json.length })
      return json
    }
  }
  conn.sent.set(out.module, { state: out.state, seq, size: held.size })
  return patch
}

/**
 * v6 — the frames addressed to some seats only. A roll request's nudge goes to the DM and
 * the players it names; an `effects-ended` frame names tokens (hidden ones included), a
 * `history` frame names the DM's undo and redo, and a `view-request` carries a pass, so all
 * three go to DM seats alone. Everything
 * else reaches every seat and is redacted on the way.
 */
export function reaches(msg: ServerMessage, viewer: Viewer): boolean {
  if (viewer.role === 'dm') return true
  if (msg.type === 'effects-ended' || msg.type === 'history' || msg.type === 'view-request') return false
  if (msg.type === 'roll-requested') {
    const { targets } = msg.request
    return targets === null || targets.includes(viewer.identityId)
  }
  return true
}
