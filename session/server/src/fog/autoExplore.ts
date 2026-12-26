// §4 — party-mode auto-explore. One hook, on one seam: after a token move/place or a door
// swing lands, ask the vision whether the party's sight just earned them any ground, and if
// it did, write it back through the fog module.
//
// Everything after that is somebody else's existing path: `dispatchInternal` runs the write,
// `ctx.setState` persists it and broadcasts it, the Broadcaster attaches D5's geometry delta
// for non-DM viewers, and the fog RETRACTS re-send tokens and doors under fresh redaction.
// There is deliberately no second reveal path.

import type { AfterWrite } from '../modules/registry'
import type { Vision } from './vision'

/**
 * The commands that can move what the party can see. The hook's own `fog.auto-explore` write
 * is not among them, so the loop closes on the first pass.
 *
 * Everything that changes the *set* of tokens doing the sweeping is in it, not just the two
 * that move one: a claim (or the DM's `assign`, which is the same fact from the other side)
 * adds a pair of eyes, `update` can resize the token they belong to (and since P4, hand it
 * sight or a torch), `set-sight-link` lends the party a whole extra sweep, and hide/delete
 * take them away. Left out, the party's own newly-claimed scout lit nothing until somebody
 * happened to take a step.
 */
const TRIGGERS: Record<string, readonly string[]> = {
  tokens: ['move', 'place', 'claim', 'assign', 'update', 'hide', 'delete', 'set-sight-link', 'set-token-level', 'bring'],
  doors: ['toggle', 'reveal-secret'],
  // Switching Auto-explore on clears what the party sees now, not on its next step. A DM's fog
  // stroke, Fog all and the switch itself are deliberately absent: fogged ground stays fogged
  // until a party token moves and sees it again.
  fog: ['set-auto-explore'],
}

export function autoExplore(vision: Vision): AfterWrite {
  return ({ module, action, sceneId }, ctx, registry) => {
    if (!sceneId || !TRIGGERS[module]?.includes(action)) return
    const patch = vision.autoExplorePatch(sceneId)
    if (!patch) return
    const error = registry.dispatchInternal('fog', 'auto-explore', patch, ctx)
    if (error) console.warn(`[fog] auto-explore after ${module}.${action} refused: ${error.message}`)
  }
}
