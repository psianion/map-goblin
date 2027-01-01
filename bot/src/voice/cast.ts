// Who is at the table and what everything there is called, kept from the observer's stream for
// as long as a table is watched: a Discord account's character, and the names a transcript is
// likely to hear.

import type { GoblinEvent, PlayerInfo, SceneRef, TokensState, WireToken, WireTokenDef } from '../goblin/observer'
import { pcTokenOf } from '../goblin/session-stats'
import { nameWords } from './names'

export interface Cast {
  apply: (event: GoblinEvent) => void
  /** The character played by whichever seat signed in with this Discord account. */
  characterOf: (discordId: string) => string | undefined
  /** Characters, NPCs and scenes. Not monsters: "Swarm of Bats" is ordinary words, not names. */
  names: () => string[]
}

export function createCast(): Cast {
  const seats = new Map<string, PlayerInfo>()
  const tokensByScene = new Map<string, WireToken[]>()
  let library: WireTokenDef[] = []
  let scenes: SceneRef[] = []
  let sceneId: string | null = null

  function ingest(state: TokensState | undefined): void {
    for (const [scene, tokens] of Object.entries(state?.byScene ?? {}))
      tokensByScene.set(scene, Object.values(tokens ?? {}))
    if (state?.library) library = Object.values(state.library)
  }

  return {
    apply: (event) => {
      if (event.type === 'session-state') {
        for (const player of event.state.players ?? []) seats.set(player.identityId, player)
        scenes = event.state.scenes ?? []
        sceneId = event.state.activeSceneId
        ingest(event.state.modules?.tokens as TokensState | undefined)
      } else if (event.type === 'player-joined') seats.set(event.player.identityId, event.player)
      else if (event.type === 'scene-changed') sceneId = event.sceneId
      else if (event.type === 'tokens') ingest(event.state)
    },

    characterOf: (discordId) => {
      for (const seat of seats.values()) {
        if (seat.discord?.id !== discordId) continue
        // Read as the live board reads it: the token on this scene, else the character picked.
        const token =
          pcTokenOf(sceneId ? tokensByScene.get(sceneId) : undefined, seat.identityId) ??
          library.find((def) => def.kind === 'pc' && def.ownerIdentityId === seat.identityId)
        if (token?.name?.trim()) return token.name.trim()
      }
      return undefined
    },

    names: () => {
      const people = [...[...tokensByScene.values()].flat(), ...library].filter((token) => token.kind !== 'monster')
      return [
        ...new Set([
          ...people.flatMap((token) => nameWords(String(token.name ?? ''))),
          ...scenes.map((scene) => String(scene.name ?? '').trim()).filter(Boolean),
        ]),
      ]
    },
  }
}
