import { PROTOCOL_VERSION } from '@dnd/core/src/shared/protocol';
import { createElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { Container, type Ticker } from 'pixi.js';
import { DOOR_CLOSED, DOOR_LOCKED, DOOR_OUT_OF_REACH, DOORS_DM_ONLY } from '@dnd/mechanics/doors';
import { crossingRefusalMessage } from '@dnd/mechanics/crossings';
import { TABLE_INITIAL } from '@dnd/mechanics/table';
import { MOVE_BLOCKED, MOVEMENT_LOCKED, OUTSIDE_MAP, ROOM_UNEXPLORED, SOLID_GROUND, TABLE_PAUSED, TOO_FAR } from '@dnd/mechanics/tokens';
import type { Token } from '@dnd/mechanics/tokens';
import type { PlayerInfo, SessionState } from '@dnd/core/src/shared/protocol';
import type { Layer } from '@dnd/core/src/store/types';
import { doorRefusal, liveDoors } from '../doors/doors';
import { useSessionStore } from '../../session/store';
import { useToasts, type Toast } from '../../session/toasts';
import { useRefusalToasts } from '../../session/useRefusalToasts';
import { tokenLabelText } from './TokenRenderer';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import {
  SETTLE_MS,
  approach,
  attachTokenInput,
  canDrag,
  dragRefusal,
  createThrottle,
  drawOrder,
  hitTest,
  pickToken,
  tableRefusal,
  tokenRefusal,
  useDragPoint,
  useTokenInteraction,
  type TokenLayer,
} from './drag';
import { mapScale, toCells, toUnits } from './sight';
import {
  DISPOSITION_COLOR,
  FAR_ZOOM,
  HIDDEN_ALPHA,
  initials,
  mountTokenLayer,
  nameplateShown,
  signature,
  tokenAppearance,
  tokensOf,
} from './TokenRenderer';
import { glyphRasterCount, glyphTexture } from './tokenGlyphs';
import { useAsPlayers } from '../fog/asPlayers';
import { REPLAY_SEAT } from '../../replay/timeline';

// jsdom has no 2D canvas for Pixi to measure text on: the token layer's name and count labels are
// stood in for by plain containers, which is all the layer asks of them.
vi.mock('pixi.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pixi.js')>();
  class StandInText extends actual.Container {
    anchor = { set: () => {} };
  }
  return { ...actual, Text: StandInText };
});

const token = (over: Partial<Token> = {}): Token => ({
  id: 't1',
  name: 'Goblin Boss',
  imageAssetId: null,
  size: 'medium',
  disposition: 'hostile',
  sight: null,
  light: null,
  defId: null,
  x: 0.5,
  y: 0.5,
  elevation: 0,
  z: 0,
  hidden: false,
  ownerId: null,
  ...over,
});

describe('move throttle (D9 — ~10 Hz + a final on drop)', () => {
  it('fires the leading call and drops the rest of the window', () => {
    let now = 1000;
    const throttle = createThrottle(100, () => now);
    const sent: number[] = [];
    const send = () => sent.push(now);

    throttle.run(send); // leading edge
    now += 40;
    throttle.run(send); // inside the window — dropped
    now += 40;
    throttle.run(send); // still inside — dropped
    now += 40;
    throttle.run(send); // 120ms after the first
    expect(sent).toEqual([1000, 1120]);
  });

  it('reset re-arms it, so a new drag always sends its first position', () => {
    const now = 0;
    const throttle = createThrottle(100, () => now);
    expect(throttle.run(() => {})).toBe(true);
    expect(throttle.run(() => {})).toBe(false);
    throttle.reset();
    expect(throttle.run(() => {})).toBe(true);
  });
});

describe('approach (rubber-band tween)', () => {
  it('covers ~95% of the distance in the 150ms budget', () => {
    expect(approach(0, 10, 150)).toBeCloseTo(9.5, 1);
  });

  it('is frame-rate independent — two half steps land where one full step does', () => {
    const half = approach(0, 10, 75);
    expect(approach(half, 10, 75)).toBeCloseTo(approach(0, 10, 150), 6);
  });

  it('lands exactly on the target instead of easing forever', () => {
    expect(approach(9.9999, 10, 16)).toBe(10);
  });
});

describe('canDrag (D10, client-side gate)', () => {
  it('lets the DM drag anything', () => {
    expect(canDrag(token({ ownerId: 'p1' }), 'dm', 'dm1')).toBe(true);
  });

  it('lets a player drag only their own token', () => {
    expect(canDrag(token({ ownerId: 'p1' }), 'player', 'p1')).toBe(true);
    expect(canDrag(token({ ownerId: 'p2' }), 'player', 'p1')).toBe(false);
    expect(canDrag(token({ ownerId: null }), 'player', 'p1')).toBe(false);
  });

  it('refuses before the join snapshot lands', () => {
    expect(canDrag(token({ ownerId: 'p1' }), undefined, undefined)).toBe(false);
  });
});

describe('hitTest', () => {
  it('picks a token whose box covers the point, and nothing outside it', () => {
    const t = token({ x: 2.5, y: 2.5 });
    expect(hitTest([t], 2.9, 2.2)?.id).toBe('t1');
    expect(hitTest([t], 3.2, 2.5)).toBeUndefined();
  });

  it('scales the box with the token size', () => {
    const huge = token({ id: 'h', size: 'huge', x: 0, y: 0 }); // 3 cells wide
    expect(hitTest([huge], 1.4, -1.4)?.id).toBe('h');
    expect(hitTest([token({ size: 'tiny', x: 0, y: 0 })], 0.4, 0)).toBeUndefined();
  });

  it('returns the topmost of overlapping tokens (z, then elevation)', () => {
    const low = token({ id: 'low', z: 0, elevation: 0 });
    const high = token({ id: 'high', z: 1 });
    const flying = token({ id: 'flying', z: 0, elevation: 30 });
    expect(hitTest([low, high, flying], 0.5, 0.5)?.id).toBe('high');
    expect(hitTest([low, flying], 0.5, 0.5)?.id).toBe('flying');
    expect(drawOrder(high)).toBeGreaterThan(drawOrder(flying));
  });

  it('means the seat its own token under another one in the same cell, else the topmost', () => {
    const mine = token({ id: 'mine', ownerId: 'p-1' });
    const theirs = token({ id: 'theirs', ownerId: 'p-2' });
    const all = [mine, theirs];
    expect(pickToken(all, 0.5, 0.5, 'player', 'p-1')?.id).toBe('mine');
    expect(pickToken(all, 0.5, 0.5, 'player', 'p-2')?.id).toBe('theirs');
    expect(pickToken(all, 0.5, 0.5, 'player', 'p-3')?.id).toBe('theirs');
    expect(pickToken(all, 0.5, 0.5, 'dm', 'dm')?.id).toBe('theirs');
    expect(pickToken(all, 5, 5, 'player', 'p-1')).toBeUndefined();
  });
});

describe('initials + disposition colours (portrait-less fallback, D11)', () => {
  it('takes one letter from each of the first two words', () => {
    expect(initials('Goblin Boss')).toBe('GB');
    expect(initials('  ancient red dragon ')).toBe('AR');
  });

  it('takes two letters from a single word, and never renders empty', () => {
    expect(initials('Aragorn')).toBe('AR');
    expect(initials('X')).toBe('X');
    expect(initials('   ')).toBe('?');
    expect(initials(undefined as unknown as string)).toBe('?');
  });

  it('maps every disposition to its own colour', () => {
    const colors = Object.values(DISPOSITION_COLOR);
    expect(new Set(colors).size).toBe(colors.length);
    expect(DISPOSITION_COLOR.friendly).not.toBe(DISPOSITION_COLOR.hostile);
  });
});

describe('tokenAppearance (board 3 — hidden is ghosted for the DM, with its badge)', () => {
  it('draws a hidden token ghosted with a badge on the DM seat', () => {
    expect(tokenAppearance(token({ hidden: true }), true)).toEqual({ alpha: HIDDEN_ALPHA, badge: 'hidden' });
  });

  it('never dims a visible token for either seat', () => {
    for (const isDm of [true, false]) expect(tokenAppearance(token({ hidden: false }), isDm).alpha).toBe(1);
  });

  it('badges nothing a player can see — they never receive a hidden token anyway (D4)', () => {
    expect(tokenAppearance(token({ hidden: true }), false).badge).toBeNull();
    expect(tokenAppearance(token({ hidden: false }), true).badge).toBeNull();
  });
});

describe('a refused move (the rubber-band on its own says nothing)', () => {
  const player: PlayerInfo = { identityId: 'p-2', name: 'Borin', role: 'player', connected: true };

  const session = (tokens: Token[]): SessionState => ({
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Crypt', mapId: 'scene-1' }],
    players: [player],
    modules: {
      tokens: { library: {}, byScene: { 'scene-1': Object.fromEntries(tokens.map((t) => [t.id, t])) } },
    },
  });

  /** What the server hands back for `tokens.move` into a room a player may not stand in. */
  const refused = (at: number) => ({
    code: 'invalid-command' as const,
    message: 'that space cannot be occupied',
    at,
  });

  beforeEach(() => {
    cleanup();
    useSessionStore.setState({ session: session([token()]), you: player, client: null, lastError: null });
    useToasts.setState({ toast: null });
  });

  it('reads the sentence a move is refused with, and nobody else’s refusal', () => {
    expect(tokenRefusal('that space cannot be occupied')).toBe("You can't move there.");
    expect(tokenRefusal('you may only move a token you own')).toBeNull();
    expect(tokenRefusal(`${DOOR_LOCKED}: that door is locked`)).toBeNull();
  });

  it('toasts the player who dropped a token where it may not stand, once per drop', () => {
    // The ear is GameTable's, not this panel's: a player dragging a token has no popover
    // open, which is exactly why the panel-mounted version of this never fired for them.
    render(
      createElement(function Ear() {
        useRefusalToasts();
        return null;
      }),
    );

    const shown: Toast[] = [];
    const unsubscribe = useToasts.subscribe((s) => {
      if (s.toast) shown.push(s.toast);
    });
    // A drag across a wall is refused on the way at ~10 Hz and again on the drop; the
    // player is owed one answer, not one per message.
    act(() => useSessionStore.setState({ lastError: refused(1) }));
    act(() => useSessionStore.setState({ lastError: refused(2) }));
    unsubscribe();

    // One toast — the same id throughout, never a second one stacked behind it.
    expect(new Set(shown.map((t) => t.id)).size).toBe(1);
    expect(shown.map((t) => t.message)).toEqual([
      "You can't move there.",
      "You can't move there.",
    ]);
    // …but re-set on the later refusal, which is what restarts its dismissal window. The
    // drop is what the player actually looks up from; a clock started by the first refusal
    // mid-drag had all but run out by then.
    expect(shown[1]).not.toBe(shown[0]);
  });

  it('says nothing when the move was taken — a slow echo is not a refusal', () => {
    render(
      createElement(function Ear() {
        useRefusalToasts();
        return null;
      }),
    );
    act(() => useSessionStore.setState({ session: session([token({ x: 4.5, y: 6.5 })]) }));
    expect(useToasts.getState().toast).toBeNull();
  });
});

describe('a refused drag rubber-bands to where the pointer picked the token up', () => {
  const player: PlayerInfo = { identityId: 'p-2', name: 'Borin', role: 'player', connected: true };
  const mine = (over: Partial<Token> = {}) => token({ ownerId: 'p-2', ...over });

  const session = (tokens: Token[]): SessionState => ({
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Crypt', mapId: 'scene-1' }],
    players: [player],
    modules: {
      tokens: { library: {}, byScene: { 'scene-1': Object.fromEntries(tokens.map((t) => [t.id, t])) } },
    },
  });

  /**
   * A canvas that hands its listeners back. `drag.ts` wires capture-phase DOM listeners and
   * reads only button/clientX/clientY/pointerId off an event, so driving them directly is
   * the whole gesture without jsdom's PointerEvent — which is the GPU-free seam the file
   * was split for.
   */
  function fakeCanvas() {
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    return {
      el: {
        addEventListener: (t: string, fn: unknown) => void (listeners[t] ??= []).push(fn as never),
        removeEventListener: () => {},
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        setPointerCapture: () => {},
        hasPointerCapture: () => false,
        releasePointerCapture: () => {},
      },
      /**
       * Dispatch, with `stopImmediatePropagation` meaning what the DOM means by it: the
       * listeners registered after the one that called it never run. That is the whole of
       * how a grabbed token keeps the door overlay — which listens on this very element —
       * out of the same press, so the fake has to model it rather than no-op it.
       */
      fire(type: string, clientX: number, clientY: number) {
        let stopped = false;
        for (const fn of listeners[type] ?? []) {
          if (stopped) return;
          fn({
            button: 0,
            clientX,
            clientY,
            pointerId: 1,
            stopPropagation() {},
            stopImmediatePropagation() {
              stopped = true;
            },
            preventDefault() {},
          });
        }
      },
    };
  }

  /** Every `tokens` command the tab put on the wire, in order. */
  function harness(held: Token[]) {
    const canvas = fakeCanvas();
    const sent: { action: string; payload: { id: string; x: number; y: number } }[] = [];
    let tokens = held;
    let settled: { x: number; y: number } | null = null;

    useSessionStore.setState({
      session: session(tokens),
      you: player,
      lastError: null,
      client: {
        send: (m: unknown) => {
          const msg = m as { module: string; action: string; payload: typeof sent[number]['payload'] };
          if (msg.module === 'tokens') sent.push({ action: msg.action, payload: msg.payload });
        },
      } as never,
    });

    const engine = {
      canvas: () => canvas.el,
      // One screen unit is one world unit, so a client point is already a world point.
      screenToWorld: (x: number, y: number) => ({ x, y }),
    } as unknown as RenderEngine;

    const layer: TokenLayer = {
      tokens: () => tokens,
      placeAt: () => {},
      setDragging: () => {},
      settleAt: (_id, x, y) => void (settled = { x, y }),
    };

    return {
      canvas,
      sent,
      detach: attachTokenInput(engine, layer),
      settled: () => settled,
      /** The server took a hop: the authoritative slice now says the token moved. */
      accept: (x: number, y: number) => {
        tokens = [mine({ x, y })];
        act(() => useSessionStore.setState({ session: session(tokens) }));
      },
      refuse: () =>
        act(() =>
          useSessionStore.setState({
            lastError: { code: 'invalid-command', message: 'that space cannot be occupied', at: Date.now() },
          }),
        ),
    };
  }

  beforeEach(() => {
    cleanup();
    useToasts.setState({ toast: null });
    useTokenInteraction.setState({ selectedId: null, placingDefId: null, draggingId: null });
  });

  it('undoes the hops the drag already got past the server, not just the last one', async () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);

    // The gesture: down on the token, across, up. The throttle's leading edge puts the
    // first hop on the wire mid-drag, which is the one the server takes.
    h.canvas.fire('pointerdown', 0.5, 0.5);
    h.canvas.fire('pointermove', 2.5, 0.5);
    h.canvas.fire('pointermove', 6.5, 0.5);
    h.canvas.fire('pointerup', 6.5, 0.5);

    // That legal hop is committed over there — this is the ground a refused drag used to
    // keep, one cell at a time.
    h.accept(2.5, 0.5);
    h.refuse();
    await Promise.resolve();

    expect(h.settled(), 'the sprite goes back to the cell it was picked up from').toEqual({
      x: 0.5,
      y: 0.5,
    });
    expect(h.sent.at(-1), 'and the server is told to give the ground back').toEqual({
      action: 'move',
      payload: { id: 't1', x: 0.5, y: 0.5 },
    });
    h.detach();
  });

  it('leaves an accepted drop alone, even when a hop on the way was refused', async () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);

    h.canvas.fire('pointerdown', 0.5, 0.5);
    h.canvas.fire('pointermove', 2.5, 0.5);
    h.canvas.fire('pointerup', 6.5, 0.5);
    const drop = h.sent.at(-1)!.payload;

    // The server refused a cell on the way but took the drop; a move that landed must not
    // be undone by the answer to one that did not.
    h.accept(drop.x, drop.y);
    h.refuse();
    await Promise.resolve();

    expect(h.settled()).toBeNull();
    expect(h.sent.at(-1)!.payload).toEqual(drop);
    h.detach();
  });

  it('a clicked placement stays in hand for a monster, and a character is put down after one', () => {
    const h = harness([]);
    const library = { gob: { id: 'gob', name: 'Goblin', kind: 'monster' }, bram: { id: 'bram', name: 'Bram', kind: 'pc' } };
    useSessionStore.setState((s) => ({ session: { ...s.session!, modules: { ...s.session!.modules, tokens: { library, byScene: {} } } } as never }));
    const armed = () => useTokenInteraction.getState().placingDefId;
    useTokenInteraction.getState().setPlacing('gob');
    h.canvas.fire('pointerdown', 2.5, 0.5);
    h.canvas.fire('pointerdown', 4.5, 0.5);
    expect(armed()).toBe('gob');
    expect(h.sent.map((c) => c.payload)).toMatchObject([{ defId: 'gob', x: 2.5 }, { defId: 'gob', x: 4.5 }]);
    useTokenInteraction.getState().setPlacing('bram');
    h.canvas.fire('pointerdown', 6.5, 0.5);
    expect(armed()).toBeNull();
    expect(h.sent.filter((c) => c.action === 'place')).toHaveLength(3);
    h.detach();
  });

  it('ignores a refusal that arrives long after the gesture settled', async () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);

    h.canvas.fire('pointerdown', 0.5, 0.5);
    h.canvas.fire('pointermove', 2.5, 0.5);
    h.canvas.fire('pointerup', 2.5, 0.5);
    h.accept(2.5, 0.5);

    act(() =>
      useSessionStore.setState({
        lastError: {
          code: 'invalid-command',
          message: 'that space cannot be occupied',
          at: Date.now() + SETTLE_MS + 1,
        },
      }),
    );
    await Promise.resolve();

    expect(h.settled(), 'somebody else’s refusal never moves this token').toBeNull();
    h.detach();
  });

  // The gate refuses this drag before a single move leaves the tab, so the server never
  // answers and the refusal toast never fires. Silence is what the browser gate found.
  it('answers a grab at a token this seat may not move', () => {
    const h = harness([token({ id: 't1', ownerId: null })]);

    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(useToasts.getState().toast?.message).toBe('Only the DM can move this token.');
    // Refused before the wire, not on it: nothing was sent and nothing moved.
    expect(h.sent).toEqual([]);
    expect(h.settled()).toBeNull();

    // One toast per refusal, not one per grab.
    const id = useToasts.getState().toast!.id;
    h.canvas.fire('pointerup', 0.5, 0.5);
    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(useToasts.getState().toast!.id).toBe(id);
    h.detach();
  });

  /**
   * The door overlay listens on this same canvas, and it registers after token input on
   * purpose — tokens are dragged, doors are only tapped. `stopPropagation` never enforced
   * that: propagation is between *nodes*: a same-element listener ran anyway, and
   * pressing down on a token standing in a doorway both grabbed the token and swung the
   * door open under it. A door opens because somebody chose to open it.
   */
  it('keeps the press that grabs a token away from the door overlay behind it', () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);
    const overlay: number[] = [];
    h.canvas.el.addEventListener('pointerdown', () => void overlay.push(1));

    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(overlay, 'the token won the press; the door under it stays shut').toEqual([]);

    // A press that grabs nothing is still the door's to answer.
    h.canvas.fire('pointerup', 0.5, 0.5);
    h.canvas.fire('pointerdown', 40.5, 40.5);
    expect(overlay).toEqual([1]);
    h.detach();
  });

  it('names the holder when the token is somebody else’s', () => {
    const h = harness([token({ id: 't1', ownerId: 'p-9' })]);

    h.canvas.fire('pointerdown', 0.5, 0.5);
    // F4: nobody called p-9 is at the table, so "another player" was the wrong words.
    expect(useToasts.getState().toast?.message).toBe(
      'That token belongs to someone not at the table. The DM can hand it to you.',
    );
    h.detach();
  });

  it('the speed limit: an off-turn drag is refused with a toast before it starts, and goes on the turn', () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);
    const fight = (turn: number, over: Record<string, unknown> = {}) =>
      act(() =>
        useSessionStore.setState((s) => ({
          session: {
            ...s.session!,
            modules: {
              table: { ...TABLE_INITIAL, speedLimit: true },
              initiative: { status: 'running', sceneId: 'scene-1', round: 1, turn, entries: [{ key: 'a', tokenId: 't1' }, { key: 'b', tokenId: 'gob' }], log: [] },
              tokens: { ...(s.session!.modules.tokens as object), reach: { t1: { tokenId: 't1', near: [], far: [] } } },
              ...over,
            },
          } as never,
        })),
      );
    fight(1);
    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(useToasts.getState().toast?.message).toBe("It is not Goblin Boss's turn.");
    expect(useTokenInteraction.getState().draggingId).toBeNull();
    h.canvas.fire('pointermove', 3.5, 0.5);
    h.canvas.fire('pointerup', 3.5, 0.5);
    expect(h.sent).toEqual([]);

    // With the switch off the highlight is only a guide.
    fight(1, { table: TABLE_INITIAL });
    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(useTokenInteraction.getState().draggingId).toBe('t1');
    h.canvas.fire('pointerup', 0.5, 0.5);

    fight(0);
    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(useTokenInteraction.getState().draggingId).toBe('t1');
    h.canvas.fire('pointerup', 0.5, 0.5);
    h.detach();
  });

  it('the speed limit: a drop past the Dash snaps back, and says how far is too far', async () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);
    const message = `${TOO_FAR}: That is farther than Goblin can move this turn.`;
    h.canvas.fire('pointerdown', 0.5, 0.5);
    h.canvas.fire('pointermove', 2.5, 0.5);
    h.canvas.fire('pointermove', 30.5, 0.5);
    h.canvas.fire('pointerup', 30.5, 0.5);
    h.accept(2.5, 0.5);
    act(() => useSessionStore.setState({ lastError: { code: 'invalid-command', message, at: Date.now() } }));
    await Promise.resolve();
    expect(h.settled()).toEqual({ x: 0.5, y: 0.5 });
    expect(h.sent.at(-1)?.payload).toEqual({ id: 't1', x: 0.5, y: 0.5 });
    expect(tokenRefusal(message)).toBe('That is farther than Goblin can move this turn.');
    h.detach();
  });

  it('says where the token is held once it has moved, and nothing after the drop', () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);
    const drag = () => useDragPoint.getState().drag;
    h.canvas.fire('pointerdown', 0.5, 0.5);
    h.canvas.fire('pointermove', 0.7, 0.5);
    expect(drag()).toBeNull();
    h.canvas.fire('pointermove', 2.6, 0.5);
    expect(drag()).toMatchObject({ id: 't1', x: 2.5, y: 0.5, from: { x: 0.5, y: 0.5 }, pointer: { x: 2.6, y: 0.5 }, touch: false, held: null });
    // Within one square the token stays and the pointer goes on.
    h.canvas.fire('pointermove', 2.8, 0.5);
    expect(drag()).toMatchObject({ x: 2.5, pointer: { x: 2.8, y: 0.5 } });
    h.canvas.fire('pointerup', 2.8, 0.5);
    expect(drag()).toBeNull();
    h.detach();
  });

  it('marks the seat as dragging while the gesture is live, and clears it on drop', () => {
    const h = harness([mine({ x: 0.5, y: 0.5 })]);

    h.canvas.fire('pointerdown', 0.5, 0.5);
    expect(useTokenInteraction.getState().draggingId).toBe('t1');

    h.canvas.fire('pointerup', 0.5, 0.5);
    expect(useTokenInteraction.getState().draggingId).toBeNull();
    h.detach();
  });
});

describe('tokensOf', () => {
  const state = { library: {}, byScene: { a: { t1: token(), junk: null as unknown as Token }, b: {} } };

  it('reads the active scene and drops wire junk', () => {
    expect(tokensOf(state, 'a').map((t) => t.id)).toEqual(['t1']);
  });

  it('is empty for a scene with no tokens, an unknown scene, or no scene at all', () => {
    expect(tokensOf(state, 'b')).toEqual([]);
    expect(tokensOf(state, 'nope')).toEqual([]);
    expect(tokensOf(state, null)).toEqual([]);
    expect(tokensOf(undefined, 'a')).toEqual([]);
  });
});

describe('tokenLabelText', () => {
  it('names the player alongside the token when that says something new', () => {
    expect(tokenLabelText('Goblin Archer', 'Borin')).toBe('Goblin Archer · Borin');
  });

  /** The gate walk's "Borin · Borin": the token and its claimant are the same word. */
  it('says the name once when the token is already called that', () => {
    expect(tokenLabelText('Borin', 'Borin')).toBe('Borin');
  });

  it('is just the token name while nobody has claimed it', () => {
    expect(tokenLabelText('Borin', null)).toBe('Borin');
  });
});

describe('tokenRefusal carries the cause the server named', () => {
  it('says the bare fact when the refusal names no cause', () => {
    expect(tokenRefusal('that space cannot be occupied')).toBe("You can't move there.");
  });

  /**
   * The unification: a move blocked by a door is the same fact the doors lane already has
   * words for, so it gets those words rather than a vaguer sentence of its own.
   */
  it('says which door, once a refusal carries the door lane’s prefix', () => {
    expect(tokenRefusal(`${DOOR_LOCKED}: that space cannot be occupied`)).toBe(
      'The door is locked.',
    );
    expect(tokenRefusal(`${DOOR_CLOSED}: that space cannot be occupied`)).toBe(
      'The door is closed.',
    );
  });

  /** …and by name, when this seat holds the door the server named. */
  it('names the door out of the ones this seat holds', () => {
    const doors = liveDoors(
      [
        {
          id: 'l1',
          type: 'dungeon',
          rooms: [],
          standaloneWalls: [],
          children: [
            {
              id: 'door-sump',
              name: 'Sump Portcullis',
              childType: 'door',
              visible: true,
              wallId: 'w1',
              position: [4, 4],
              angle: 0,
              width: 1.6,
              style: 'portcullis',
              state: 'closed',
              isSecret: false,
            },
          ],
        } as unknown as Layer,
      ],
      undefined,
      'scene-1',
    );
    expect(tokenRefusal(`${DOOR_CLOSED} door-sump: that space cannot be occupied`, doors)).toBe(
      'Sump Portcullis is closed.',
    );
    // A door this seat was not handed keeps the nameless sentence — never "Door 1".
    expect(tokenRefusal(`${DOOR_CLOSED} door-elsewhere: that space cannot be occupied`, doors)).toBe(
      'The door is closed.',
    );
  });

  it('stays out of refusals that are not about a move', () => {
    expect(tokenRefusal(`${DOOR_LOCKED}: that door is locked`)).toBeNull();
    expect(tokenRefusal('no token def "goblin"')).toBeNull();
  });
});

// ── P4 §3/§4 — Sight & light, and the links ────────────────────────────────

describe('mapScale / the unit a DM reads ranges in', () => {
  it('quotes the map’s own unit and stores cells either way', () => {
    const feet = { value: 5, unit: 'ft' };
    expect(mapScale({ mapSettings: { cellScale: feet } })).toEqual(feet);
    expect(toUnits(6, feet)).toBe(30);
    expect(toCells(30, feet)).toBe(6);
    // A half-cell radius is 2.5 ft, not 2.5000000000000004.
    expect(toUnits(1.5, feet)).toBe(7.5);
    // No scale on the document ⇒ cells, which is honest rather than a guessed 5 ft.
    expect(mapScale(null)).toEqual({ value: 1, unit: 'cells' });
    expect(mapScale({ mapSettings: { cellScale: { value: 0, unit: 'ft' } } }).value).toBe(1);
  });
});

describe('nameplateShown (table v2)', () => {
  it('always shows, never hides, and hover shows while pointed at or selected', () => {
    expect(nameplateShown(token({ nameplate: 'always' }), false, false)).toBe(true);
    expect(nameplateShown(token({ nameplate: 'never' }), true, true)).toBe(false);
    expect(nameplateShown(token({ nameplate: 'hover' }), false, false)).toBe(false);
    expect(nameplateShown(token({ nameplate: 'hover' }), true, false)).toBe(true);
    expect(nameplateShown(token({}), false, true)).toBe(true);
  });
});

describe('table fix pass B3: a sentence for every refusal a move can get', () => {
  const said = (code: string) => tokenRefusal(`${code}: that space cannot be occupied`);

  it('says each walk refusal in words', () => {
    expect(said(OUTSIDE_MAP)).toBe('There is no ground there.');
    expect(said(SOLID_GROUND)).toBe("You can't stand inside a wall or rock.");
    expect(said(ROOM_UNEXPLORED)).toBe('You have not been that way yet.');
    expect(said(MOVE_BLOCKED)).toBe('The way there is blocked.');
    expect(tokenRefusal(`${DOOR_LOCKED} door-1: that space cannot be occupied`)).toBe('The door is locked.');
    expect(tokenRefusal(`${DOOR_CLOSED} door-1: that space cannot be occupied`)).toBe('The door is closed.');
  });

  it('says paused and locked, which carry no "cannot be occupied"', () => {
    expect(tokenRefusal(`${TABLE_PAUSED}: the DM has paused the table`)).toBe('The DM has paused the table.');
    expect(tokenRefusal(`${MOVEMENT_LOCKED}: the DM has locked token movement`)).toBe('The DM has locked movement.');
  });

  it("names a refusing crossing and the DM's note", () => {
    expect(tokenRefusal(crossingRefusalMessage({ id: 'cliff', name: 'Cliff' }))).toBe('Cliff blocks the way.');
    expect(tokenRefusal(crossingRefusalMessage({ id: 'cliff', name: 'Cliff', note: 'climb it with a rope' }))).toBe(
      'Cliff blocks the way. climb it with a rope',
    );
  });

  it('refuses a player drag while the table is paused or movement is locked, never the DM', () => {
    expect(tableRefusal('player', { ...TABLE_INITIAL, paused: true, movementLocked: false })).toBe('The DM has paused the table.');
    expect(tableRefusal('player', { ...TABLE_INITIAL, paused: false, movementLocked: true })).toBe('The DM has locked movement.');
    expect(tableRefusal('player', { ...TABLE_INITIAL, paused: false, movementLocked: false })).toBeNull();
    expect(tableRefusal('dm', { ...TABLE_INITIAL, paused: true, movementLocked: true })).toBeNull();
  });

  // F4: the old words blamed "another player" with nobody else at the table.
  it('names the real reason a token cannot be dragged', () => {
    const pim: PlayerInfo = { identityId: 'p-1', name: 'Pim', role: 'player', connected: true };
    expect(dragRefusal(token({ ownerId: null }))).toBe('Only the DM can move this token.');
    expect(dragRefusal(token({ ownerId: 'p-1' }), [pim])).toBe('Pim is holding that token.');
    expect(dragRefusal(token({ ownerId: 'p-1' }), [{ ...pim, connected: false }])).toBe(
      "That token is Pim's, who is not here. The DM can hand it to you.",
    );
    expect(dragRefusal(token({ ownerId: 'p-9' }), [pim])).toBe(
      'That token belongs to someone not at the table. The DM can hand it to you.',
    );
  });

  it("words a player's own door refusals", () => {
    expect(doorRefusal(`${DOOR_OUT_OF_REACH} door-1: stand next to that door to open or close it`)).toBe(
      'Stand next to the door to open it.',
    );
    expect(doorRefusal(`${DOORS_DM_ONLY} door-1: only the DM opens doors at this table`)).toBe(
      'Only the DM opens doors at this table.',
    );
  });
});

describe('the marks on a map token cost nothing per frame', () => {
  it('paints each glyph once, however many tokens wear it and however often they are rebuilt', () => {
    const before = glyphRasterCount();
    for (let i = 0; i < 200; i += 1) {
      glyphTexture('poisoned', 32);
      glyphTexture('link', 32);
      glyphTexture('concentrating', 32);
    }
    expect(glyphRasterCount() - before).toBe(3);
    glyphTexture('poisoned', 32);
    expect(glyphRasterCount() - before).toBe(3);
  });

  it('rebuilds a token only when what its marks draw changes, never when it moves', () => {
    const base = token({ hp: { current: 9, max: 22 }, conditions: ['prone'] });
    const same = signature(base, false);
    expect(signature({ ...base, x: 9.5, y: 4.5 }, false)).toBe(same);
    expect(signature({ ...base, hp: { current: 9, max: 22, temp: 4 } }, false)).not.toBe(same);
    expect(signature({ ...base, concentration: 'Bless' }, false)).not.toBe(same);
    expect(signature({ ...base, deathSaves: { passed: 1, failed: 0 } }, false)).not.toBe(same);
    expect(signature({ ...base, sheet: { name: 'Nettle', id: '1' } }, false)).not.toBe(same);
  });

  it('reads a token saved before the sheet link as it always did', () => {
    const old = token({ hp: { current: 9, max: 22 }, conditions: ['prone'] });
    expect(() => signature(old, true)).not.toThrow();
    expect(signature(old, true)).toBe(signature({ ...old, sheet: undefined, concentration: undefined, deathSaves: undefined }, true));
  });
});

describe('the token layer draws a token’s marks once', () => {
  const slice = (tokens: Token[]): SessionState => ({
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Crypt', mapId: 'scene-1' }],
    players: [],
    modules: { tokens: { library: {}, byScene: { 'scene-1': Object.fromEntries(tokens.map((t) => [t.id, t])) } } },
  });
  const nettle = token({ id: 'nettle', conditions: ['poisoned', 'prone'], hp: { current: 9, max: 22 }, sheet: { name: 'Nettle', id: '1' } });

  /** The layer mounted on a fake scene, with the ticker's callback in hand and the world's zoom to turn. */
  function mounted() {
    useSessionStore.setState({ session: slice([nettle]), you: { identityId: 'dm', name: 'Deb', role: 'dm', connected: true } });
    const world = new Container();
    const overlay = new Container();
    let tick: ((t: Ticker) => void) | null = null;
    const engine = {
      canvas: () => document.createElement('canvas'),
      screenToWorld: (x: number, y: number) => ({ x, y }),
      ticker: () => ({ add: (fn: (t: Ticker) => void) => void (tick = fn), remove: () => {} }),
    } as unknown as RenderEngine;
    const unmount = mountTokenLayer(engine, { worldContainer: world, layerContainer: new Container(), overlayContainer: overlay } as never);
    const layer = overlay.getChildByLabel('tokenLayer') as Container;
    const view = () => layer.getChildByLabel('token-nettle') as Container;
    return {
      unmount,
      view,
      badges: () => view().getChildByLabel('conditions') as Container,
      dot: () => view().getChildByLabel('conditions-far') as Container,
      zoom: (px: number) => {
        world.scale.set(px);
        tick?.({ deltaMS: 16 } as Ticker);
      },
      /** The store speaks again, with the token's marks as they were (or changed). */
      speak: (over: Partial<Token>) => act(() => useSessionStore.setState({ session: slice([{ ...nettle, ...over }]) })),
    };
  }

  it('builds the marks once when the store speaks again with the marks unchanged, and paints no glyph again', () => {
    const layer = mounted();
    const badges = layer.badges();
    const dot = layer.dot();
    const painted = glyphRasterCount();
    layer.speak({ x: 4.5, y: 2.5 });
    layer.speak({ x: 5.5, y: 2.5, hidden: false });
    expect(layer.badges()).toBe(badges);
    expect(layer.dot()).toBe(dot);
    expect(glyphRasterCount()).toBe(painted);
    // The same harness does see a rebuild when the marks do change.
    layer.speak({ conditions: ['poisoned'] });
    expect(layer.badges()).not.toBe(badges);
    layer.unmount();
  });

  it('shows the badges up close and one dot far away, flipping two flags and building nothing', () => {
    const layer = mounted();
    const badges = layer.badges();
    const dot = layer.dot();
    layer.zoom(FAR_ZOOM);
    expect([badges.visible, dot.visible]).toEqual([false, true]);
    layer.zoom(48);
    expect([badges.visible, dot.visible]).toEqual([true, false]);
    layer.zoom(FAR_ZOOM - 10);
    expect([badges.visible, dot.visible]).toEqual([false, true]);
    expect(layer.badges()).toBe(badges);
    expect(layer.dot()).toBe(dot);
    layer.unmount();
  });

  it('puts no dot on a token with no conditions, nor on one that is only down', () => {
    useSessionStore.setState({ session: slice([token({ id: 'nettle', hp: { current: 0, max: 22 }, conditions: ['unconscious'] })]) });
    const world = new Container();
    const overlay = new Container();
    const engine = {
      canvas: () => document.createElement('canvas'),
      screenToWorld: (x: number, y: number) => ({ x, y }),
      ticker: () => ({ add: () => {}, remove: () => {} }),
    } as unknown as RenderEngine;
    const unmount = mountTokenLayer(engine, { worldContainer: world, layerContainer: new Container(), overlayContainer: overlay } as never);
    const view = (overlay.getChildByLabel('tokenLayer') as Container).getChildByLabel('token-nettle') as Container;
    expect(view.getChildByLabel('conditions-far')).toBeNull();
    expect(view.getChildByLabel('conditions')).toBeNull();
    unmount();
  });
});

describe('a hidden token in a players’ view', () => {
  const slice = (tokens: Token[]): SessionState => ({
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Crypt', mapId: 'scene-1' }],
    players: [],
    modules: { tokens: { library: {}, byScene: { 'scene-1': Object.fromEntries(tokens.map((t) => [t.id, t])) } } },
  });
  const lurker = token({ id: 'lurker', hidden: true });
  const seen = token({ id: 'seen' });

  /** The layer mounted for `you`, with the hidden and the visible token on the scene. */
  function mounted(you: PlayerInfo) {
    useSessionStore.setState({ session: slice([lurker, seen]), you });
    const overlay = new Container();
    const engine = {
      canvas: () => document.createElement('canvas'),
      screenToWorld: (x: number, y: number) => ({ x, y }),
      ticker: () => ({ add: () => {}, remove: () => {} }),
    } as unknown as RenderEngine;
    const unmount = mountTokenLayer(engine, { worldContainer: new Container(), layerContainer: new Container(), overlayContainer: overlay } as never);
    const layer = overlay.getChildByLabel('tokenLayer') as Container;
    return { unmount, view: (id: string) => layer.getChildByLabel(`token-${id}`) as Container | null };
  }

  beforeEach(() => useAsPlayers.getState().set(false));

  it('draws ghosted with its badge on the DM’s own view, and not at all as players see it', () => {
    const layer = mounted({ identityId: 'dm', name: 'Deb', role: 'dm', connected: true });
    expect(layer.view('lurker')?.alpha).toBe(HIDDEN_ALPHA);
    expect(layer.view('lurker')?.getChildByLabel('hidden-badge')).not.toBeNull();

    act(() => useAsPlayers.getState().set(true));
    expect(layer.view('lurker')).toBeNull();
    expect(layer.view('seen')?.alpha).toBe(1);

    act(() => useAsPlayers.getState().set(false));
    expect(layer.view('lurker')?.alpha).toBe(HIDDEN_ALPHA);
    layer.unmount();
  });

  it("is not drawn in the replay's Players' view, and ghosted in its DM view", () => {
    useAsPlayers.getState().set(true);
    const layer = mounted(REPLAY_SEAT);
    expect(layer.view('lurker')).toBeNull();
    expect(layer.view('seen')).not.toBeNull();

    act(() => useAsPlayers.getState().set(false));
    expect(layer.view('lurker')?.alpha).toBe(HIDDEN_ALPHA);
    expect(layer.view('lurker')?.getChildByLabel('hidden-badge')).not.toBeNull();
    layer.unmount();
  });
});

describe('through a scene switch the token layer draws the map on screen', () => {
  const state = (activeSceneId: string): SessionState => ({
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId,
    scenes: [
      { id: 'crypt', name: 'Crypt', mapId: 'crypt' },
      { id: 'tower', name: 'Tower', mapId: 'tower' },
    ],
    players: [],
    modules: {
      tokens: {
        library: {},
        byScene: { crypt: { ghoul: token({ id: 'ghoul' }) }, tower: { wizard: token({ id: 'wizard' }) } },
      },
    },
  });

  it("keeps the old scene's tokens until the new map is set, then the new scene's only", () => {
    useAsPlayers.getState().set(false);
    useSessionStore.setState({
      session: state('crypt'),
      you: { identityId: 'p1', name: 'Pip', role: 'player', connected: true },
      mapData: { version: '3.0', layers: [] },
      loadedScene: { sceneId: 'crypt', mapId: 'crypt' },
    });
    const overlay = new Container();
    const engine = {
      canvas: () => document.createElement('canvas'),
      screenToWorld: (x: number, y: number) => ({ x, y }),
      ticker: () => ({ add: () => {}, remove: () => {} }),
    } as unknown as RenderEngine;
    const unmount = mountTokenLayer(engine, { worldContainer: new Container(), layerContainer: new Container(), overlayContainer: overlay } as never);
    const layer = overlay.getChildByLabel('tokenLayer') as Container;
    const drawn = (id: string) => layer.getChildByLabel(`token-${id}`) !== null;
    expect(drawn('ghoul')).toBe(true);

    // The DM moves the table on; the crypt's map is still the one in hand.
    act(() => useSessionStore.setState({ session: state('tower') }));
    expect(drawn('ghoul')).toBe(true);
    expect(drawn('wizard')).toBe(false);

    // The tower's map lands.
    act(() => useSessionStore.setState({ mapData: { version: '3.0', layers: [] }, loadedScene: { sceneId: 'tower', mapId: 'tower' } }));
    expect(drawn('ghoul')).toBe(false);
    expect(drawn('wizard')).toBe(true);
    unmount();
  });
});
