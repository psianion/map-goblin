// The players' link (replay-editor plan §4): a night shared by the DM is a frozen players' cut
// under a random key, and that key is all anybody needs to watch it. This file makes the cuts and
// the keys and reads the stored copies; http.ts holds the routes.

import { randomInt } from 'node:crypto'
import type { SittingEdits } from '@dnd/mechanics/record/edits'
import type { SessionRow, ShareRow, Stores } from './db/stores'
import { sittingsOf, type Sitting } from './modules/journal'
import { playersCut, type PlayersCut } from './modules/playersCut'
import { recordBeats } from './modules/recordBeats'

const KEY_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
const KEY_LENGTH = 12

/** About 70 bits, with no two characters that read alike. */
export const newShareKey = (): string => Array.from({ length: KEY_LENGTH }, () => KEY_CHARS[randomInt(KEY_CHARS.length)]).join('')

/** What a watcher's browser sends where a seat sends its token: it opens that share's pictures alone. */
export const WATCH_PASS = 'watch.'

/** A share as the DM's page knows it. */
export interface ShareInfo {
  key: string
  createdAt: number
  updatedAt: number
  /** The edits it was made with. */
  edits: SittingEdits
  /** Captions and chapter names it had no moment for. */
  unmatched: number
  /** The last row of the sitting when it was made. */
  lastSeq: number
}
export const shareInfo = (row: Omit<ShareRow, 'body'>): ShareInfo => ({
  key: row.key,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  edits: JSON.parse(row.edits) as SittingEdits,
  unmatched: row.unmatched,
  lastSeq: row.last_seq,
})

export interface MadeCut {
  sitting: Sitting
  edits: SittingEdits
  /** Null when nothing was played in it. */
  cut: PlayersCut | null
}

export interface Shares {
  /** One sitting's players' cut as its record and its edits are now; null when there is no such sitting. */
  make(session: SessionRow, n: string): Promise<MadeCut | null>
  /** The stored copy a key opens; null for an unknown key and a link that was stopped. */
  open(key: string): PlayersCut | null
}

/** Stored copies kept parsed, and cuts just made: a few, since one can run to megabytes. */
const KEPT = 3

function remember<T>(kept: Map<string, T>, key: string, value: T): T {
  kept.delete(key)
  kept.set(key, value)
  if (kept.size > KEPT) kept.delete(kept.keys().next().value as string)
  return value
}

export function createShares(stores: Stores): Shares {
  const opened = new Map<string, { updatedAt: number; cut: PlayersCut }>()
  /** By what it was made of, so a preview is not worked out again for the share that follows it. */
  const made = new Map<string, Promise<PlayersCut | null>>()
  return {
    async make(session, n) {
      const stored = stores.journal.rows(session.id)
      const sitting = sittingsOf(stored).find((s) => String(s.n) === n)
      if (!sitting) return null
      const edits = stores.sessionEdits.of(session.id)[sitting.firstSeq] ?? { beats: {}, cards: [] }
      const of = JSON.stringify([session.id, stored.length, sitting.firstSeq, edits])
      let making = made.get(of)
      if (!making) {
        const rows = stored.map((r) => ({ seq: r.seq, at: r.at, kind: r.kind, seat: r.seat, sceneId: r.scene_id, body: JSON.parse(r.body) as unknown }))
        const began = performance.now()
        making = playersCut({ stores, campaignId: session.campaign_id, rows, beats: recordBeats(stores, session.id, rows), sitting, edits })
        remember(made, of, making)
        making.then(
          (cut) => console.log(`replay: players' cut of ${rows.length} rows made in ${Math.round(performance.now() - began)} ms, ${cut?.replay.rows.length ?? 0} rows left`),
          () => made.delete(of),
        )
      }
      return { sitting, edits, cut: await making }
    },
    open(key) {
      const at = stores.sessionShares.updatedAt(key)
      if (at === undefined) return null
      const known = opened.get(key)
      if (known?.updatedAt === at) return remember(opened, key, known).cut
      const body = stores.sessionShares.body(key)
      return body === undefined ? null : remember(opened, key, { updatedAt: at, cut: JSON.parse(body) as PlayersCut }).cut
    },
  }
}
