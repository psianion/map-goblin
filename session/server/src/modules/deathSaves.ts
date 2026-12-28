// A death save the table rolled for a player, counted on their character. The rolls module never
// reads tokens and the tokens module never rolls; this joins them after the roll has landed, so
// a player whose page closes loses nothing. A save rolled on a linked sheet is counted by the
// seat's own page, which is the only one that hears it (`pc-sync-sheet`).

import type { RollsState } from '@dnd/mechanics/rolls'
import { COUNT_DEATH_SAVE } from '@dnd/mechanics/tokens'
import type { AfterWrite } from './registry'

export const deathSaves: AfterWrite = ({ module, action, before }, ctx, registry) => {
  if (module !== 'rolls' || action !== 'roll' || !before || ctx.sender.role !== 'player') return
  const roll = (registry.readState(ctx.campaignId, 'rolls') as RollsState).log.at(-1)
  // A plain d20: no bonus of a player's own making turns a fail into a pass.
  if (roll?.kind !== 'death-save' || roll.formula !== '1d20' || roll.total === undefined) return
  const error = registry.dispatchInternal('tokens', COUNT_DEATH_SAVE, { identityId: ctx.sender.identityId, total: roll.total, nat: roll.nat }, ctx)
  if (error) console.warn(`[tokens] death save refused: ${error.message}`)
}
