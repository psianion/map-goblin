// Table reset — Reset session: the Start snapshot (`session_start_state`), made ready to write
// back over the campaign's modules.

import { INITIAL_STATE } from '@dnd/mechanics/initiative'
import { withoutTableSounds, type SoundState } from '@dnd/mechanics/sound'
import type { StoryState } from '@dnd/mechanics/story'
import type { Token, TokensState } from '@dnd/mechanics/tokens'
import type { StartState } from '../db/stores'
import { releaseSeats } from '../party'

/**
 * Every module as it stood at Start, except: no PC token on any scene, with today's library kept
 * so no character is lost, but every character and token freed from its seat, since the reset
 * clears the saved seats; no fight; nothing on show; no loop or shot left playing; and no `table`
 * slice, which the new session syncs from its own row.
 */
export function startStates(start: StartState, tokensNow: TokensState | undefined): Record<string, unknown> {
  const modules = start.modules
  const states: Record<string, unknown> = { ...modules, initiative: INITIAL_STATE }
  delete states.table
  const tokens = modules.tokens as TokensState | undefined
  if (tokens) {
    const library = tokensNow?.library ?? tokens.library
    const isPc = (t: Token): boolean =>
      t.kind === 'pc' || (t.defId !== null && (library[t.defId]?.kind === 'pc' || tokens.library[t.defId]?.kind === 'pc'))
    const byScene: TokensState['byScene'] = {}
    for (const [sceneId, onScene] of Object.entries(tokens.byScene)) {
      byScene[sceneId] = Object.fromEntries(Object.entries(onScene).filter(([, t]) => !isPc(t)))
    }
    states.tokens = releaseSeats({ ...tokens, library, byScene }, 'all')
  }
  const story = modules.story as StoryState | undefined
  if (story) states.story = { ...story, shown: null, titleCard: null }
  const sound = modules.sound as SoundState | undefined
  if (sound) states.sound = withoutTableSounds(sound)
  return states
}

/** Every scene a module state names: its `byScene` keys, and the tokens' party start areas and level spots. */
export function scenesNamed(states: Readonly<Record<string, unknown>>): string[] {
  const named = new Set<string>()
  for (const state of Object.values(states)) {
    const { byScene, partyStart, levelSpots } = (state ?? {}) as { byScene?: unknown; partyStart?: unknown; levelSpots?: unknown }
    for (const keyed of [byScene, partyStart, levelSpots]) {
      if (keyed && typeof keyed === 'object') for (const sceneId of Object.keys(keyed)) named.add(sceneId)
    }
  }
  return [...named]
}
