// What a Discord sign-in leaves in the address when the server sends the browser back: a
// single-use `?signin=<code>`, or `?signin_error=<reason>` and, for some reasons, `&who=<name>`.
// Read once on load, then taken out of the address so a reload never tries the code again.

import { redeemDiscordSignIn, type DiscordDmSeats, type DiscordPlayerSeat } from './auth';

export type SignInRefusal = 'not-member' | 'not-the-dm' | 'banned' | 'expired' | 'denied' | 'unavailable';

const REASONS: readonly string[] = ['not-member', 'not-the-dm', 'banned', 'expired', 'denied', 'unavailable'];

export interface SignInReturn {
  code: string | null;
  refusal: { reason: SignInRefusal; who?: string } | null;
}

export function readSignInReturn(search = window.location.search): SignInReturn {
  const params = new URLSearchParams(search);
  const reason = params.get('signin_error');
  const who = params.get('who') ?? undefined;
  return {
    code: params.get('signin') || null,
    // A reason this page does not know reads as "Discord did not answer": try again.
    refusal: reason ? { reason: (REASONS.includes(reason) ? reason : 'unavailable') as SignInRefusal, ...(who ? { who } : {}) } : null,
  };
}

/** The address without the sign-in's parameters; everything else on it stays. */
export function clearSignInReturn(): void {
  const url = new URL(window.location.href);
  for (const key of ['signin', 'signin_error', 'who']) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
}

/**
 * The code works once, and a page can mount more than once for one load (StrictMode in dev
 * runs effects twice): every mount for the same code shares the one redeem.
 */
const redeems = new Map<string, Promise<unknown>>();
export function redeemSignInOnce<T extends DiscordPlayerSeat | DiscordDmSeats>(code: string): Promise<T | 'expired' | 'unreachable'> {
  let pending = redeems.get(code);
  if (!pending) {
    pending = redeemDiscordSignIn<T>(code);
    redeems.set(code, pending);
  }
  return pending as Promise<T | 'expired' | 'unreachable'>;
}
