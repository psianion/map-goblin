// The speed limit's two joins between the initiative and tokens modules, neither of which reads
// the other: the turn that begins gives its token a start square (internal `tokens.turn-start`),
// and the tokens module asks which fight is running on a scene.

import { turnChange, type InitiativeState } from '@dnd/mechanics/initiative'
import type { Fight, FightOf } from '@dnd/mechanics/tokens'
import type { ModuleStateStore } from '../db/stores'
import type { AfterWrite } from './registry'

/**
 * After an initiative write that begins another turn, or ends the fight, the start square moves
 * with it, in the same undo step. A combatant who joins or leaves around the current turn changes
 * only who is shown a reach, so the tokens are sent again as they are; so they are when the DM
 * flips the switch.
 */
export const turnStarts: AfterWrite = ({ module, action, sceneId, before }, ctx, registry) => {
  if (module === 'table' && action === 'limit-speed') return registry.refresh('tokens', ctx, sceneId)
  if (module !== 'initiative' || !before) return
  const was = before as InitiativeState
  const now = registry.readState(ctx.campaignId, 'initiative') as InitiativeState
  const turn = turnChange(was, now)
  if (turn) {
    const error = registry.dispatchInternal('tokens', 'turn-start', turn, ctx)
    if (error) console.warn(`[tokens] turn start refused: ${error.message}`)
  } else if (now.status === 'running' && was.entries.length !== now.entries.length) {
    registry.refresh('tokens', ctx, now.sceneId)
  }
}

/**
 * The fight running on a scene, for the tokens module. Asked for every seat on every token frame,
 * and a read parses the whole slice, so the last answer is kept until something writes.
 */
export function runningFight(
  store: Pick<ModuleStateStore, 'get' | 'revision'>,
  campaignOf: (sceneId: string) => string | undefined,
): FightOf {
  let kept: { campaignId: string; revision: number; sceneId: string | null; fight: Fight } | null = null
  return (sceneId) => {
    const campaignId = campaignOf(sceneId)
    if (!campaignId) return null
    if (kept?.campaignId !== campaignId || kept.revision !== store.revision) {
      const state = store.get(campaignId, 'initiative') as InitiativeState | undefined
      const running = state?.status === 'running'
      kept = {
        campaignId,
        revision: store.revision,
        sceneId: running ? state.sceneId : null,
        fight: {
          turnTokenId: (running && state.entries[state.turn]?.tokenId) || null,
          tokenIds: new Set(running ? state.entries.flatMap((e) => (e.tokenId ? [e.tokenId] : [])) : []),
        },
      }
    }
    return kept.sceneId === sceneId ? kept.fight : null
  }
}
