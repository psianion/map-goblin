// Discord sign-in's two short-lived things. The `state` that rides through Discord is signed
// with the server's HMAC secret, so the callback can trust what it says without storing it; the
// sign-in code the table redeems follows the handoff code (handoff.ts): only its hash is kept,
// in this process, and it answers once.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Role } from '@dnd/core/src/shared/protocol'

/** How long a trip through Discord may take, from start to callback. */
export const STATE_TTL_MS = 10 * 60_000
/** A code the callback hands the table: the time it takes the page to load, as a handoff. */
export const SIGNIN_TTL_MS = 60_000
/** A code the bot hands the DM in Discord: they may read the message before they press it. */
export const DM_LINK_TTL_MS = 10 * 60_000

export interface SignInState {
  /** The invite code for a player, the campaign id for a DM; empty for a DM of every campaign they run. */
  target: string
  role: Role
  /** Also set in a cookie at start: a state carried to another browser is refused. */
  nonce: string
  /** Expiry, epoch ms. */
  exp: number
  /** The sign-in began in Handouts and goes back there; absent, it is the table's own. */
  to?: 'handouts'
}

/** Kept apart from session tokens, which the same secret signs. */
const STATE_PREFIX = 'discord-signin-state.'

const sign = (secret: string, payload: string): string =>
  createHmac('sha256', secret).update(STATE_PREFIX + payload).digest('base64url')

export function signState(secret: string, state: SignInState): string {
  const payload = Buffer.from(JSON.stringify(state)).toString('base64url')
  return `${payload}.${sign(secret, payload)}`
}

/** The state this server signed, expired or not; null for anything it did not sign. */
export function readState(secret: string, value: string | null): SignInState | null {
  const [payload, signature, extra] = (value ?? '').split('.')
  if (!payload || !signature || extra !== undefined) return null
  const left = Buffer.from(signature)
  const right = Buffer.from(sign(secret, payload))
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return null
  }
  const { target, role, nonce, exp, to } = (parsed ?? {}) as Record<string, unknown>
  if (typeof target !== 'string' || typeof nonce !== 'string' || typeof exp !== 'number') return null
  if (role !== 'dm' && role !== 'player') return null
  if (to !== undefined && to !== 'handouts') return null
  return { target, role, nonce, exp, ...(to ? { to } : {}) }
}

export function newNonce(): string {
  return randomBytes(16).toString('base64url')
}

/**
 * What a code signs in to: a player's one seat at the table they signed in to, or the DM seat
 * of each campaign a DM runs (one when they named it, every one when they did not).
 */
export type SignInSeats =
  | { role: 'player'; campaignId: string; identityId: string; sessionId: string }
  | { role: 'dm'; seats: { campaignId: string; identityId: string }[] }

/** Expiry, epoch ms. */
export type SignIn = SignInSeats & { exp: number }

export interface SignInStore {
  /** A fresh 32-byte code for these seats; the plaintext is returned and never stored. */
  mint(signIn: SignInSeats, ttlMs: number, now?: number): string
  /** The sign-in a live code names, consumed on the way out; null for anything else. */
  redeem(code: string, now?: number): SignIn | null
}

const hash = (code: string): string => createHash('sha256').update(code).digest('hex')

export function createSignInStore(): SignInStore {
  const pending = new Map<string, SignIn>()
  const sweep = (now: number) => {
    for (const [key, entry] of pending) if (entry.exp <= now) pending.delete(key)
  }
  return {
    mint(signIn, ttlMs, now = Date.now()) {
      sweep(now)
      const code = randomBytes(32).toString('base64url')
      pending.set(hash(code), { ...signIn, exp: now + ttlMs })
      return code
    },
    redeem(code, now = Date.now()) {
      const key = hash(code)
      const entry = pending.get(key)
      // Single use: a code is gone after its first redeem, whether it was still live or not.
      pending.delete(key)
      if (!entry || entry.exp <= now) return null
      return entry
    },
  }
}
