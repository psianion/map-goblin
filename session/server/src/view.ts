// Bot step B — a picture of what the players see on the live table. The bot asks
// (`POST /api/sessions/:id/view`), one human DM's open table draws it in a page of its own and
// uploads it (`PUT .../view/:requestId`), and the ask is answered with those bytes. This desk holds
// the asks waiting for their upload and the short passes the drawing loads the table with.

import { randomUUID } from 'node:crypto'
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- pixi-free by design: the Lighting pass's level rules, pure
import { tokenLevelId } from '@dnd/core/src/shared/visionGate'
import { SIZE_CELLS, type Token } from '@dnd/mechanics/tokens'
import type { ViewPicture } from './ws/SessionManager'

/** How long an ask waits for the DM's tab before it is answered "not available". */
export const VIEW_WAIT_MS = 10_000

/** The drawing's player pass: long enough to load one table, no longer. */
export const VIEW_TOKEN_TTL_MS = 2 * 60_000

/** How long a closed table's picture is kept for the bot to fetch, from when it was drawn. */
export const CLOSING_PICTURE_MS = 10 * 60_000

/** `table`: the whole map, as the seats see it. `party`: where the party stands, for the closing card. */
export type ViewKind = 'table' | 'party'

/** What a `party` picture is drawn of: one level, and a rectangle of its cells. */
export interface PartyView {
  levelId: string
  frame: { x: number; y: number; w: number; h: number }
}

/** Cells shown on every side of the party. */
const PARTY_MARGIN = 4

/**
 * The level most player characters stand on, framed on them. A tie goes to the level the DM is
 * looking at when it is one of them, else the lowest (levels are stored top floor first). Null
 * with no character on the scene: the whole map is drawn.
 */
export function partyView(levels: readonly { id: string }[], tokens: Iterable<Token>, dmLevelId: string): PartyView | null {
  const byLevel = new Map<string, Token[]>()
  for (const token of tokens) {
    if (token.kind !== 'pc' || token.hidden) continue
    const id = tokenLevelId({ levels }, token.levelId)
    byLevel.set(id, [...(byLevel.get(id) ?? []), token])
  }
  if (byLevel.size === 0) return null
  const most = Math.max(...[...byLevel.values()].map((party) => party.length))
  const tied = [...byLevel.keys()].filter((id) => byLevel.get(id)!.length === most)
  const depth = (id: string): number => levels.findIndex((l) => l.id === id)
  const levelId = tied.includes(dmLevelId) ? dmLevelId : tied.reduce((low, id) => (depth(id) > depth(low) ? id : low))
  const party = byLevel.get(levelId)!
  const edge = (side: -1 | 1, at: 'x' | 'y') => party.map((t) => t[at] + side * (SIZE_CELLS[t.size] / 2 + PARTY_MARGIN))
  const [x, y] = [Math.min(...edge(-1, 'x')), Math.min(...edge(-1, 'y'))]
  return { levelId, frame: { x, y, w: Math.max(...edge(1, 'x')) - x, h: Math.max(...edge(1, 'y')) - y } }
}

/** An ask sent to a DM's tab and not yet answered. */
export interface PendingView {
  sessionId: string
  /** The DM seat it was sent to: only that identity's upload answers it. */
  dmIdentityId: string
  sceneId: string
}

export interface ViewDesk {
  /**
   * Ask for a picture. `send` hands the request to a DM seat and names it (identity, scene), or
   * answers null when there is nobody to ask, which settles the ask at once with null. A second ask
   * of the same kind for the same session while one is out shares its answer, so one capture serves
   * both. Null after `waitMs` with no upload.
   */
  ask(sessionId: string, kind: ViewKind, send: (requestId: string) => Omit<PendingView, 'sessionId'> | null): Promise<ViewPicture | null>
  /** The ask an upload names, while it waits. */
  pending(requestId: string): PendingView | null
  /** Settle a waiting ask with its picture. False when it is no longer waiting. */
  answer(requestId: string, picture: ViewPicture): boolean
  /** Remember a pass minted for a drawing of `sceneId` on `sessionId`, until `exp`. */
  issue(token: string, sessionId: string, sceneId: string, kind: ViewKind, exp: number): void
  /** The scene and kind a live pass this desk minted for `sessionId` was asked for; null for any other token. */
  pass(token: string, sessionId: string): { sceneId: string; kind: ViewKind } | null
  /** Keep a closing table's picture for the bot, letting go of the ones whose time is up. */
  keep(sessionId: string, picture: ViewPicture): void
  /** The picture a table closed with, for `CLOSING_PICTURE_MS` after it was drawn. */
  kept(sessionId: string): ViewPicture | null
}

export function createViewDesk(waitMs = VIEW_WAIT_MS, now: () => number = Date.now): ViewDesk {
  const waiting = new Map<string, PendingView & { settle: (picture: ViewPicture | null) => void }>()
  const asking = new Map<string, Promise<ViewPicture | null>>()
  const passes = new Map<string, { sessionId: string; sceneId: string; kind: ViewKind; exp: number }>()
  const closing = new Map<string, ViewPicture>()
  const over = (picture: ViewPicture): boolean => picture.at + CLOSING_PICTURE_MS <= now()

  return {
    ask(sessionId, kind, send) {
      const key = `${sessionId}:${kind}`
      const running = asking.get(key)
      if (running) return running
      const requestId = randomUUID()
      const sent = send(requestId)
      if (!sent) return Promise.resolve(null)
      const answer = new Promise<ViewPicture | null>((resolve) => {
        const settle = (picture: ViewPicture | null): void => {
          clearTimeout(timer)
          waiting.delete(requestId)
          asking.delete(key)
          resolve(picture)
        }
        const timer = setTimeout(() => settle(null), waitMs)
        waiting.set(requestId, { sessionId, ...sent, settle })
      })
      asking.set(key, answer)
      return answer
    },

    pending(requestId) {
      const found = waiting.get(requestId)
      return found ? { sessionId: found.sessionId, dmIdentityId: found.dmIdentityId, sceneId: found.sceneId } : null
    },

    answer(requestId, picture) {
      const found = waiting.get(requestId)
      if (!found) return false
      found.settle(picture)
      return true
    },

    issue(token, sessionId, sceneId, kind, exp) {
      const at = now()
      for (const [held, pass] of passes) if (pass.exp <= at) passes.delete(held)
      passes.set(token, { sessionId, sceneId, kind, exp })
    },

    pass(token, sessionId) {
      const pass = passes.get(token)
      return pass && pass.sessionId === sessionId && pass.exp > now() ? { sceneId: pass.sceneId, kind: pass.kind } : null
    },

    keep(sessionId, picture) {
      for (const [held, old] of closing) if (over(old)) closing.delete(held)
      closing.set(sessionId, picture)
    },

    kept(sessionId) {
      const picture = closing.get(sessionId)
      return picture && !over(picture) ? picture : null
    },
  }
}
