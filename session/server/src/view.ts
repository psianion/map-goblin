// Bot step B — a picture of what the players see on the live table. The bot asks
// (`POST /api/sessions/:id/view`), one human DM's open table draws it in a page of its own and
// uploads it (`PUT .../view/:requestId`), and the ask is answered with those bytes. This desk holds
// the asks waiting for their upload and the short passes the drawing loads the table with.

import { randomUUID } from 'node:crypto'
import type { ViewPicture } from './ws/SessionManager'

/** How long an ask waits for the DM's tab before it is answered "not available". */
export const VIEW_WAIT_MS = 10_000

/** The drawing's player pass: long enough to load one table, no longer. */
export const VIEW_TOKEN_TTL_MS = 2 * 60_000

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
   * for the same session while one is out shares its answer, so one capture serves both. Null after
   * `waitMs` with no upload.
   */
  ask(sessionId: string, send: (requestId: string) => Omit<PendingView, 'sessionId'> | null): Promise<ViewPicture | null>
  /** The ask an upload names, while it waits. */
  pending(requestId: string): PendingView | null
  /** Settle a waiting ask with its picture. False when it is no longer waiting. */
  answer(requestId: string, picture: ViewPicture): boolean
  /** Remember a pass minted for a drawing of `sceneId` on `sessionId`, until `exp`. */
  issue(token: string, sessionId: string, sceneId: string, exp: number): void
  /** The scene a live pass this desk minted for `sessionId` was asked for; null for any other token. */
  pass(token: string, sessionId: string): { sceneId: string } | null
}

export function createViewDesk(waitMs = VIEW_WAIT_MS, now: () => number = Date.now): ViewDesk {
  const waiting = new Map<string, PendingView & { settle: (picture: ViewPicture | null) => void }>()
  const asking = new Map<string, Promise<ViewPicture | null>>()
  const passes = new Map<string, { sessionId: string; sceneId: string; exp: number }>()

  return {
    ask(sessionId, send) {
      const running = asking.get(sessionId)
      if (running) return running
      const requestId = randomUUID()
      const sent = send(requestId)
      if (!sent) return Promise.resolve(null)
      const answer = new Promise<ViewPicture | null>((resolve) => {
        const settle = (picture: ViewPicture | null): void => {
          clearTimeout(timer)
          waiting.delete(requestId)
          asking.delete(sessionId)
          resolve(picture)
        }
        const timer = setTimeout(() => settle(null), waitMs)
        waiting.set(requestId, { sessionId, ...sent, settle })
      })
      asking.set(sessionId, answer)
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

    issue(token, sessionId, sceneId, exp) {
      const at = now()
      for (const [held, pass] of passes) if (pass.exp <= at) passes.delete(held)
      passes.set(token, { sessionId, sceneId, exp })
    },

    pass(token, sessionId) {
      const pass = passes.get(token)
      return pass && pass.sessionId === sessionId && pass.exp > now() ? { sceneId: pass.sceneId } : null
    },
  }
}
