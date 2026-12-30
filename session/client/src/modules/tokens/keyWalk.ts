// A player walks their own token with W, A, S and D, one square a step. The server judges every
// step from where the token really stands, so nothing here guesses ahead: the sprite moves when
// the answer arrives, and a refusal is said by `useRefusalToasts` like a drag's.

import { useEffect } from 'react';
import type { TableState } from '@dnd/mechanics/table';
import type { Token, TokensState } from '@dnd/mechanics/tokens';
import { keepInView } from '../../renderer/camera';
import { useSessionStore } from '../../session/store';
import { showToast } from '../../session/toasts';
import { isTyping } from '../../shell/hotkeys';
import { isInLobby } from '../../shell/lobby/lobbyState';
import { frozenNow } from '../../shell/pause';
import { openSheetNow } from '../../shell/sheets/registry';
import { offTurnRefusal, tableRefusal, tokenRefusal, useTokenInteraction } from './drag';
import { sceneTokens } from './play';

/** The first press waits this long for a second key, so two pressed together are one diagonal. */
export const CHORD_MS = 40;
/** A held key walks one square this often. */
export const STEP_MS = 1000;
/** No two steps are closer than this: a press that comes sooner waits for it, so fast taps walk at an even pace. */
export const GAP_MS = 400;
/** How long after a step the token's next move still counts as that step's answer, for the camera. */
const ANSWER_MS = 2000;

export const NO_TOKEN = 'You have no token on this map.';

/** By `event.code`, the key's place on the board, so every layout walks with the same four keys. */
const STEPS: Record<string, readonly [number, number]> = { KeyW: [0, -1], KeyA: [-1, 0], KeyS: [0, 1], KeyD: [1, 0] };

/** A sheet is open, or a handout fills the screen. */
const covered = (): boolean =>
  openSheetNow() !== null || document.querySelector('[data-testid="handout-reader"], [data-testid="story-handout"][data-mode="full"]') !== null;

/** Whether the walk keys are this seat's right now, with the focus on `focus`. */
function mayWalk(focus: EventTarget | null): boolean {
  const s = useSessionStore.getState();
  if (s.you?.role !== 'player' || !s.session || isInLobby(s) || frozenNow()) return false;
  return !isTyping(focus) && !covered() && useTokenInteraction.getState().draggingId === null;
}

/** The selected token when this seat owns it, else its own on the live scene, a character first. */
function walker(): Token | undefined {
  const { session, you } = useSessionStore.getState();
  const mine = sceneTokens(session?.modules.tokens as TokensState | undefined, session?.activeSceneId).filter((t) => t.ownerId === you?.identityId);
  const { selectedId } = useTokenInteraction.getState();
  return mine.find((t) => t.id === selectedId) ?? mine.find((t) => t.kind === 'pc') ?? mine[0];
}

/** Wires the walk keys to the window. Returns the detach. */
export function attachKeyWalk(): () => void {
  /** The keys held in this walk. */
  const held = new Set<string>();
  /** The keys of the press whose step is still to come, those let go again included. */
  const chord = new Set<string>();
  /** When that press began, and the timer of its step. One press waits at most. */
  let pressedAt = 0;
  let first: ReturnType<typeof setTimeout> | undefined;
  /** When the last step was sent. */
  let sentAt = -Infinity;
  let repeat: ReturnType<typeof setTimeout> | undefined;
  /** The token last stepped, where it was last seen, and when: its next move brings the camera along. */
  let stepped: { id: string; x: number; y: number; at: number } | null = null;

  const stopRepeat = (): void => {
    clearTimeout(repeat);
    repeat = undefined;
  };
  /** Ends the walk and forgets its keys: one still held has to be pressed again. */
  const end = (): void => {
    stopRepeat();
    clearTimeout(first);
    first = undefined;
    held.clear();
    chord.clear();
  };

  const step = (keys: ReadonlySet<string>): void => {
    if (!mayWalk(document.activeElement)) return end();
    let dx = 0;
    let dy = 0;
    for (const key of keys) {
      dx += STEPS[key]![0];
      dy += STEPS[key]![1];
    }
    if (dx === 0 && dy === 0) return; // opposite keys
    const token = walker();
    const { you, session, sendCommand } = useSessionStore.getState();
    const refused = !token
      ? NO_TOKEN
      : (tableRefusal(you?.role, session?.modules.table as TableState | undefined) ?? offTurnRefusal(token, you?.role, session));
    if (!token || refused) {
      if (refused) showToast({ message: refused });
      return end();
    }
    sentAt = Date.now();
    stepped = { id: token.id, x: token.x, y: token.y, at: sentAt };
    sendCommand('tokens', 'move', { id: token.id, step: [dx, dy] });
  };

  /** Timed from each step, not an interval: after a stall an interval's next beat comes early. */
  const hold = (): void => {
    repeat = setTimeout(() => {
      hold();
      step(held);
    }, STEP_MS);
  };

  const begin = (): void => {
    first = undefined;
    const keys = new Set(chord);
    chord.clear();
    // Before the step, which ends the walk when it may not be sent.
    if (held.size > 0) hold();
    step(keys);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    // With a modifier a letter is some other shortcut, and its key-up may never arrive (Cmd on a Mac).
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return end();
    if (!STEPS[e.code] || e.defaultPrevented || !mayWalk(e.target)) return;
    e.preventDefault(); // `shell/hotkeys.ts` leaves the key alone
    if (e.repeat) return;
    held.add(e.code);
    if (repeat !== undefined) return; // the next step takes it in
    const now = Date.now();
    // A second key joins the press; a later one, while the first still waits for the gap, takes its place.
    if (first === undefined || now - pressedAt >= CHORD_MS) {
      clearTimeout(first);
      chord.clear();
      pressedAt = now;
      first = setTimeout(begin, Math.max(CHORD_MS, sentAt + GAP_MS - now));
    }
    chord.add(e.code);
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (held.delete(e.code) && held.size === 0) stopRepeat();
  };

  const onHidden = (): void => {
    if (document.hidden) end();
  };

  let seenError = useSessionStore.getState().lastError;
  const unsubscribe = useSessionStore.subscribe(({ lastError, session }) => {
    if (lastError !== seenError) {
      seenError = lastError;
      if ((repeat !== undefined || first !== undefined) && lastError && tokenRefusal(lastError.message)) end();
    }
    if (!stepped) return;
    // A drag has taken the token over: the camera is not brought along.
    if (useTokenInteraction.getState().draggingId !== null || Date.now() - stepped.at > ANSWER_MS) {
      stepped = null;
      return;
    }
    const scene = session?.activeSceneId ? (session.modules.tokens as TokensState | undefined)?.byScene?.[session.activeSceneId] : undefined;
    const now = scene?.[stepped.id];
    if (!now || (now.x === stepped.x && now.y === stepped.y)) return;
    stepped = { ...stepped, x: now.x, y: now.y };
    keepInView(now.x, now.y);
  });

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', end);
  document.addEventListener('visibilitychange', onHidden);
  return () => {
    end();
    unsubscribe();
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', end);
    document.removeEventListener('visibilitychange', onHidden);
  };
}

/** Mounted once from `GameTable`, before `useHotkeys`, so a walk key is taken before the hotkeys see it. */
export function useKeyWalk(): void {
  useEffect(attachKeyWalk, []);
}
