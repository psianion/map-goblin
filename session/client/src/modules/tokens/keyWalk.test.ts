import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, renderHook } from '@testing-library/react';
import type { SessionState } from '@dnd/core/src/shared/protocol';
import type { Token } from '@dnd/mechanics/tokens';
import { useSessionStore } from '../../session/store';
import { useToasts } from '../../session/toasts';
import { useHotkeys } from '../../shell/hotkeys';
import { closeSheet, openSheet } from '../../shell/sheets/registry';
import { useTokenInteraction } from './drag';
import { CHORD_MS, GAP_MS, NO_TOKEN, STEP_MS, useKeyWalk } from './keyWalk';
import { BRAM, DM, seat, token, tokensState } from './playTestSeat';

const { keepInView } = vi.hoisted(() => ({ keepInView: vi.fn() }));
vi.mock('../../renderer/camera', async (importOriginal) => ({ ...(await importOriginal<typeof import('../../renderer/camera')>()), keepInView }));

const pc = token({ id: 'pc', name: 'Bram', kind: 'pc', ownerId: BRAM.identityId, x: 5.5, y: 5.5 });
const table = (over: Record<string, unknown> = {}) => ({ started: true, paused: false, movementLocked: false, speedLimit: false, ...over });

let spy: ReturnType<typeof seat>;
/** Every command sent: when, counted from the start of the test, and its step. */
let steps: { at: number; id: string; step: number[] }[];

function sit(tokens: Token[] = [pc], modules: Record<string, unknown> = {}, you = BRAM): void {
  spy = seat({ tokens: tokensState(tokens), table: table(), ...modules }, you);
  const began = Date.now();
  steps = [];
  spy.mockImplementation((_module, _action, payload) => void steps.push({ at: Date.now() - began, ...payload }));
}
const walked = () => steps.map((s) => s.step);
const times = () => steps.map((s) => s.at);

const down = (letter: string, init: KeyboardEventInit = {}, target: Element | Window = window) =>
  fireEvent.keyDown(target, { code: `Key${letter}`, key: letter.toLowerCase(), ...init });
const up = (letter: string) => fireEvent.keyUp(window, { code: `Key${letter}`, key: letter.toLowerCase() });
const tap = (letter: string) => {
  down(letter);
  up(letter);
};
const wait = (ms: number) => vi.advanceTimersByTime(ms);
const refuse = (message: string) => useSessionStore.setState({ lastError: { code: 'invalid-command', message, at: Date.now() } });
/** The server's answer: the token stands here now. */
const moveTo = (x: number, y: number) =>
  useSessionStore.setState((s) => ({ session: { ...s.session, modules: { ...s.session!.modules, tokens: tokensState([{ ...pc, x, y }]) } } as SessionState }));

beforeEach(() => {
  vi.useFakeTimers();
  keepInView.mockClear();
  useSessionStore.setState({ lastError: null });
  useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null });
  useToasts.setState({ toast: null });
  closeSheet();
  sit();
  renderHook(() => {
    useKeyWalk();
    useHotkeys();
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('walking with W A S D', () => {
  it('sends one step for a tap, plain and never streamed', () => {
    tap('D');
    expect(spy).not.toHaveBeenCalled();
    wait(CHORD_MS);
    expect(spy.mock.calls).toEqual([['tokens', 'move', { id: 'pc', step: [1, 0] }]]);
    wait(5000);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('steps up, left, down and right, whatever letters the layout puts there', () => {
    for (const letter of ['W', 'A', 'S', 'D']) {
      down(letter, { key: 'q' });
      up(letter);
      wait(GAP_MS + CHORD_MS);
    }
    expect(walked()).toEqual([[0, -1], [-1, 0], [0, 1], [1, 0]]);
  });

  it('repeats once a second while held, and not for the browser’s own repeat', () => {
    down('D');
    for (let i = 0; i < 30; i++) {
      wait(100);
      down('D', { repeat: true });
    }
    expect(times()).toEqual([40, 1040, 2040]);
    up('D');
    wait(5000);
    expect(steps).toHaveLength(3);
    expect(spy.mock.calls.every((c) => c.length === 3)).toBe(true);
  });

  it('makes two keys within the window one diagonal, and follows the keys held after', () => {
    down('W');
    wait(CHORD_MS - 10);
    down('D');
    wait(10);
    expect(walked()).toEqual([[1, -1]]);
    up('W');
    wait(STEP_MS);
    expect(walked()).toEqual([[1, -1], [1, 0]]);
    down('S');
    wait(STEP_MS);
    expect(walked().at(-1)).toEqual([1, 1]);
  });

  it('stands still while opposite keys are held', () => {
    down('A');
    down('D');
    wait(CHORD_MS + STEP_MS);
    expect(steps).toEqual([]);
    up('A');
    wait(STEP_MS);
    expect(walked()).toEqual([[1, 0]]);
  });
});

describe('no two steps closer than 400 ms', () => {
  it('walks two taps 100 ms apart 400 ms apart, the second let go long before', () => {
    tap('D');
    wait(100);
    tap('S');
    wait(5000);
    expect(times()).toEqual([CHORD_MS, CHORD_MS + GAP_MS]);
    expect(walked()).toEqual([[1, 0], [0, 1]]);
  });

  it('keeps one press waiting: of quick taps inside the gap the last one steps', () => {
    tap('D');
    wait(100);
    tap('S');
    wait(100);
    tap('A');
    wait(5000);
    expect(times()).toEqual([CHORD_MS, CHORD_MS + GAP_MS]);
    expect(walked()).toEqual([[1, 0], [-1, 0]]);
  });

  it('makes a waiting press of two keys one diagonal, and a held one repeats from its own step', () => {
    tap('D');
    wait(100);
    down('S');
    wait(10);
    down('D');
    wait(CHORD_MS + GAP_MS - 110 + STEP_MS);
    expect(times()).toEqual([CHORD_MS, CHORD_MS + GAP_MS, CHORD_MS + GAP_MS + STEP_MS]);
    expect(walked()).toEqual([[1, 0], [1, 1], [1, 1]]);
  });

  it('drops the waiting press when the window loses focus or a move is refused', () => {
    for (const stop of [() => fireEvent.blur(window), () => refuse('move-blocked: that space cannot be occupied')]) {
      steps = [];
      tap('D');
      wait(100);
      tap('S');
      stop();
      wait(5000);
      expect(walked()).toEqual([[1, 0]]);
    }
  });
});

describe('when the keys are not the walk’s', () => {
  const nothing = () => {
    wait(5000);
    expect(spy).not.toHaveBeenCalled();
  };

  it('leaves them alone while typing', () => {
    const input = document.body.appendChild(document.createElement('input'));
    expect(down('D', {}, input)).toBe(true);
    nothing();
  });

  it('leaves them alone with a modifier, and a modifier ends a walk', () => {
    for (const mod of ['ctrlKey', 'altKey', 'metaKey', 'shiftKey']) down('D', { [mod]: true });
    nothing();
    down('D');
    wait(CHORD_MS);
    fireEvent.keyDown(window, { key: 'Meta', code: 'MetaLeft', metaKey: true });
    wait(5000);
    expect(steps).toHaveLength(1);
  });

  it('leaves the DM’s keys to the hotkeys', () => {
    sit([pc], {}, DM);
    down('A');
    nothing();
  });

  it('does nothing in the lobby or while the table is paused', () => {
    sit([pc], { table: table({ paused: true }) });
    down('D');
    nothing();
    sit([pc], { table: table({ started: false }) });
    down('D');
    nothing();
    expect(useToasts.getState().toast).toBeNull();
  });

  it('does nothing under a sheet or a handout filling the screen, or during a drag', () => {
    openSheet('log');
    tap('D');
    nothing();
    closeSheet();
    document.body.innerHTML = '<div data-testid="handout-reader"></div>';
    tap('D');
    nothing();
    document.body.innerHTML = '<div data-testid="story-handout" data-mode="full"></div>';
    tap('D');
    nothing();
    document.body.innerHTML = '';
    useTokenInteraction.setState({ draggingId: 'pc' });
    tap('D');
    nothing();
  });

  it('takes the key before the hotkeys see it', () => {
    expect(down('D')).toBe(false);
  });
});

describe('what ends a walk', () => {
  const holds = (stop: () => void) => {
    down('D');
    wait(CHORD_MS);
    stop();
    wait(5000);
    expect(steps).toHaveLength(1);
  };

  it('the window losing focus', () => holds(() => fireEvent.blur(window)));

  it('the tab hiding', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    holds(() => fireEvent(document, new Event('visibilitychange')));
    hidden.mockRestore();
  });

  it('a refused move, with no toast of its own; the key has to be pressed again', () => {
    holds(() => refuse('move-blocked: that space cannot be occupied'));
    expect(useToasts.getState().toast).toBeNull();
    down('D', { repeat: true });
    wait(5000);
    expect(steps).toHaveLength(1);
  });

  it('but not a refusal of something else', () => {
    down('D');
    wait(CHORD_MS);
    refuse('no such handout');
    wait(STEP_MS);
    expect(steps).toHaveLength(2);
  });

  it('a sheet opened on the way', () => holds(() => openSheet('log')));

  it('movement locked and another’s turn, in a drag’s own words and before anything is sent', () => {
    sit([pc], { table: table({ movementLocked: true }) });
    down('D');
    wait(5000);
    expect(spy).not.toHaveBeenCalled();
    expect(useToasts.getState().toast?.message).toBe('The DM has locked movement.');

    sit([pc], {
      table: table({ speedLimit: true }),
      tokens: { ...tokensState([pc]), reach: { pc: {} } },
      initiative: { status: 'running', turn: 0, entries: [{ tokenId: 'ogre' }] },
    });
    down('D');
    wait(5000);
    expect(spy).not.toHaveBeenCalled();
    expect(useToasts.getState().toast?.message).toBe("It is not Bram's turn.");
  });
});

describe('which token walks', () => {
  const wolf = token({ id: 'wolf', kind: 'npc', ownerId: BRAM.identityId });
  const theirs = token({ id: 'theirs', kind: 'pc', ownerId: 'p-yara' });
  const walks = () => {
    tap('D');
    wait(CHORD_MS + GAP_MS);
    return steps.at(-1)?.id;
  };

  it('the selected one when it is this seat’s, else its character, else any of its own', () => {
    sit([theirs, wolf, pc]);
    expect(walks()).toBe('pc');
    useTokenInteraction.getState().select('wolf');
    expect(walks()).toBe('wolf');
    useTokenInteraction.getState().select('theirs');
    expect(walks()).toBe('pc');
    sit([theirs, wolf]);
    expect(walks()).toBe('wolf');
  });

  it('says so once when there is none', () => {
    sit([theirs]);
    const show = vi.spyOn(useToasts.getState(), 'show');
    down('D');
    wait(5000);
    expect(spy).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledTimes(1);
    expect(useToasts.getState().toast?.message).toBe(NO_TOKEN);
    show.mockRestore();
  });
});

describe('the camera', () => {
  it('goes along with the answer to a step, and with no other move', () => {
    moveTo(6.5, 5.5);
    expect(keepInView).not.toHaveBeenCalled();
    tap('D');
    wait(CHORD_MS);
    expect(keepInView).not.toHaveBeenCalled(); // nothing is guessed ahead
    moveTo(7.5, 5.5);
    expect(keepInView.mock.calls).toEqual([[7.5, 5.5]]);
    wait(5000);
    moveTo(12.5, 5.5);
    expect(keepInView).toHaveBeenCalledTimes(1);
  });

  it('stays put for a drag that follows a step', () => {
    tap('D');
    wait(CHORD_MS);
    useTokenInteraction.setState({ draggingId: 'pc' });
    moveTo(9.5, 5.5);
    expect(keepInView).not.toHaveBeenCalled();
  });
});
