// Plan 4 and 5.1: a click that did not move a token opens what the opener says, a drag opens
// nothing, and the opener's table by seat and kind.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { Token } from '@dnd/mechanics/tokens';
import { attachTokenInput, useTokenInteraction, type TokenLayer } from './drag';
import { PEEK_MS, closeOpenCard, openTokenCard } from './opener';
import { BRAM, DM, YARA, def, seat, token, tokensState } from './playTestSeat';

const ogre = token({ id: 'ogre', name: 'Ogre', x: 0.5, y: 0.5 });
const bram = token({ id: 'bram', name: 'Bram', kind: 'pc', defId: 'd-bram', ownerId: BRAM.identityId, x: 4.5, y: 0.5 });
const yara = token({ id: 'yara', name: 'Yara', kind: 'pc', defId: 'd-yara', ownerId: YARA.identityId, x: 8.5, y: 0.5 });
const library = [
  def({ id: 'd-bram', name: 'Bram', kind: 'pc', ownerIdentityId: BRAM.identityId }),
  def({ id: 'd-yara', name: 'Yara', kind: 'pc', ownerIdentityId: YARA.identityId }),
];

const reset = () =>
  useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null, cardOpen: false, railOpen: null, railPeek: null });

beforeEach(reset);
afterEach(() => vi.useRealTimers());

describe('the one opener (plan 5.1)', () => {
  it('DM: a PC opens its rail card and selects the token, with no card beside it', () => {
    seat({ tokens: tokensState([ogre, bram], library) }, DM);
    openTokenCard(bram);
    expect(useTokenInteraction.getState()).toMatchObject({ railOpen: BRAM.identityId, cardOpen: false, selectedId: 'bram' });
    openTokenCard(bram);
    expect(useTokenInteraction.getState().railOpen).toBeNull();
  });

  it('DM: an NPC or monster opens the token card; a second click shuts it; the rail card shuts first', () => {
    seat({ tokens: tokensState([ogre, bram], library) }, DM);
    openTokenCard(bram);
    openTokenCard(ogre);
    expect(useTokenInteraction.getState()).toMatchObject({ cardOpen: true, selectedId: 'ogre', railOpen: null });
    openTokenCard(ogre);
    expect(useTokenInteraction.getState().cardOpen).toBe(false);
  });

  it('DM: two or more selected open the group card', () => {
    seat({ tokens: tokensState([ogre, bram], library) }, DM);
    useTokenInteraction.getState().selectMany(['ogre', 'bram']);
    openTokenCard(bram);
    expect(useTokenInteraction.getState()).toMatchObject({ cardOpen: true, selectedIds: ['ogre', 'bram'], railOpen: null });
  });

  it('player: their own PC opens their card; a friend’s shows that seat’s pill for a moment; anything else nothing', () => {
    vi.useFakeTimers();
    seat({ tokens: tokensState([ogre, bram, yara], library) }, BRAM);
    openTokenCard(bram);
    expect(useTokenInteraction.getState()).toMatchObject({ cardOpen: true, selectedId: 'bram' });
    useTokenInteraction.getState().select(null);
    openTokenCard(yara);
    expect(useTokenInteraction.getState()).toMatchObject({ cardOpen: false, railPeek: YARA.identityId });
    vi.advanceTimersByTime(PEEK_MS);
    expect(useTokenInteraction.getState().railPeek).toBeNull();
    openTokenCard(ogre);
    expect(useTokenInteraction.getState()).toMatchObject({ cardOpen: false, railOpen: null, railPeek: null });
  });

  it('Esc shuts an open rail card or token card first', () => {
    useTokenInteraction.setState({ railOpen: 'p-bram' });
    expect(closeOpenCard()).toBe(true);
    expect(useTokenInteraction.getState().railOpen).toBeNull();
    useTokenInteraction.getState().openCard('ogre');
    expect(closeOpenCard()).toBe(true);
    expect(useTokenInteraction.getState()).toMatchObject({ cardOpen: false, selectedId: 'ogre' });
    expect(closeOpenCard()).toBe(false);
  });
});

describe('moving, selecting, opening (plan 4)', () => {
  /** A canvas that hands its listeners back, one screen unit to one world unit. */
  function harness(tokens: Token[]) {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const canvas = {
      addEventListener: (t: string, fn: unknown) => void (listeners[t] ??= []).push(fn as never),
      removeEventListener: () => {},
      getBoundingClientRect: () => ({ left: 0, top: 0 }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
      releasePointerCapture: () => {},
    };
    const engine = { canvas: () => canvas, screenToWorld: (x: number, y: number) => ({ x, y }) } as unknown as RenderEngine;
    const layer: TokenLayer = { tokens: () => tokens, placeAt: () => {}, setDragging: () => {}, settleAt: () => {} };
    const detach = attachTokenInput(engine, layer);
    const fire = (type: string, x: number, y: number, shiftKey = false, buttons = 1) => {
      for (const fn of listeners[type] ?? []) {
        fn({ button: 0, clientX: x, clientY: y, pointerId: 1, shiftKey, buttons, stopPropagation() {}, stopImmediatePropagation() {}, preventDefault() {} });
      }
    };
    return { fire, detach };
  }

  it('a press that ends on the token without moving it opens its card', () => {
    seat({ tokens: tokensState([ogre]) }, DM);
    const h = harness([ogre]);
    h.fire('pointerdown', 0.5, 0.5);
    expect(useTokenInteraction.getState()).toMatchObject({ selectedId: 'ogre', cardOpen: false });
    h.fire('pointerup', 0.5, 0.5);
    expect(useTokenInteraction.getState().cardOpen).toBe(true);
    h.detach();
  });

  it('a drag that moves opens nothing, shuts the open card, and leaves the token outlined', () => {
    seat({ tokens: tokensState([ogre]) }, DM);
    const h = harness([ogre]);
    useTokenInteraction.getState().openCard('ogre');
    h.fire('pointerdown', 0.5, 0.5);
    h.fire('pointermove', 3.5, 0.5);
    expect(useTokenInteraction.getState().cardOpen).toBe(false);
    h.fire('pointerup', 3.5, 0.5);
    expect(useTokenInteraction.getState()).toMatchObject({ selectedId: 'ogre', cardOpen: false });
    h.detach();
  });

  it('a click on a token the seat may not drag still reaches the opener', () => {
    vi.useFakeTimers();
    seat({ tokens: tokensState([yara], library) }, BRAM);
    const h = harness([yara]);
    h.fire('pointerdown', 8.5, 0.5);
    h.fire('pointerup', 8.5, 0.5);
    expect(useTokenInteraction.getState().railPeek).toBe(YARA.identityId);
    h.detach();
  });

  it('two players in one cell: each presses, hovers and opens their own token, whichever is on top', () => {
    const under = { ...bram, x: 8.5 };
    for (const [me, id] of [[BRAM, 'bram'], [YARA, 'yara']] as const) {
      for (const order of [[under, yara], [yara, under]]) {
        reset();
        seat({ tokens: tokensState(order, library) }, me);
        const h = harness(order);
        h.fire('pointermove', 8.5, 0.5, false, 0);
        expect(useTokenInteraction.getState().hoveredId).toBe(id);
        h.fire('pointerdown', 8.5, 0.5);
        expect(useTokenInteraction.getState()).toMatchObject({ selectedId: id, draggingId: id });
        h.fire('pointerup', 8.5, 0.5);
        expect(useTokenInteraction.getState()).toMatchObject({ selectedId: id, draggingId: null, cardOpen: true });
        h.detach();
      }
    }
  });

  it('a cancelled press, or one that ends off the token, opens nothing', () => {
    seat({ tokens: tokensState([ogre]) }, DM);
    const h = harness([ogre]);
    h.fire('pointerdown', 0.5, 0.5);
    h.fire('pointercancel', 0.5, 0.5);
    h.fire('pointerdown', 0.5, 0.5);
    h.fire('pointerup', 20.5, 20.5);
    expect(useTokenInteraction.getState().cardOpen).toBe(false);
    h.detach();
  });

  it('Shift+click builds the group and opens the group card, and never drags', () => {
    seat({ tokens: tokensState([ogre, bram], library) }, DM);
    const h = harness([ogre, bram]);
    h.fire('pointerdown', 0.5, 0.5);
    h.fire('pointerup', 0.5, 0.5);
    h.fire('pointerdown', 4.5, 0.5, true);
    expect(useTokenInteraction.getState()).toMatchObject({ selectedIds: ['ogre', 'bram'], cardOpen: true, draggingId: null });
    h.detach();
  });

  it('a press on the bare map shuts the rail card and clears the selection', () => {
    seat({ tokens: tokensState([ogre]) }, DM);
    const h = harness([ogre]);
    useTokenInteraction.setState({ railOpen: BRAM.identityId, selectedId: 'ogre', selectedIds: ['ogre'] });
    h.fire('pointerdown', 30.5, 30.5);
    expect(useTokenInteraction.getState()).toMatchObject({ railOpen: null, selectedId: null });
    h.detach();
  });
});
