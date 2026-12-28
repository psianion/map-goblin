// A link that stops answering is replaced, and a command that could not be sent is said out loud.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type PlayerInfo, type ServerMessage, type SessionState } from '@dnd/core/src/shared/protocol';
import { provideSceneSwap } from './sceneDocs';
import { NOT_SENT, onReconnected, trySendCommand, useSessionStore } from './store';
import { useToasts } from './toasts';

const ME: PlayerInfo = { identityId: 'i1', name: 'Rue', role: 'dm', connected: true };
const SNAPSHOT: SessionState = {
  protocolVersion: PROTOCOL_VERSION,
  sessionId: 's1',
  campaignId: 'c1',
  activeSceneId: null,
  scenes: [],
  players: [ME],
  modules: {},
};

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: { type: string; t?: number; [key: string]: unknown }[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: { code: number }) => void) | null = null;
  constructor() {
    FakeSocket.all.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw));
  }
  /** A dead link: the close handshake is never answered, so `onclose` does not fire. */
  close() {
    this.readyState = 2;
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  say(msg: ServerMessage) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  join() {
    this.open();
    this.say({ type: 'session-state', state: SNAPSHOT, you: ME });
  }
  pong() {
    const ping = this.sent.filter((m) => m.type === 'ping').at(-1)!;
    this.say({ type: 'pong', t: ping.t! });
  }
}

const real = globalThis.WebSocket;
const store = () => useSessionStore.getState();

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;
  store().connect('tok', 'ws://x');
});
afterEach(() => {
  store().disconnect();
  useToasts.getState().dismiss();
  useSessionStore.setState({ session: null, you: null });
  globalThis.WebSocket = real;
  vi.useRealTimers();
});

describe('a silent link', () => {
  it('is closed after 25 seconds without a word, and a new socket joins again', () => {
    const [first] = FakeSocket.all;
    first!.join();
    vi.advanceTimersByTime(24_000);
    expect(store().connection).toBe('open');
    vi.advanceTimersByTime(3000);
    expect(first!.readyState).toBe(2);
    expect(store().connection).toBe('reconnecting');
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(2);
    FakeSocket.all[1]!.join();
    expect(store().connection).toBe('open');
    expect(FakeSocket.all[1]!.sent[0]).toMatchObject({ type: 'join' });
  });

  it('is kept while anything at all still arrives', () => {
    const [first] = FakeSocket.all;
    first!.join();
    for (let i = 0; i < 6; i++) {
      vi.advanceTimersByTime(20_000);
      first!.say({ type: 'state-update', module: 'ping', state: { i }, seq: i + 1 });
    }
    expect(store().connection).toBe('open');
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('is asked once more first, so a page that itself stood still does not drop a good link', () => {
    const [first] = FakeSocket.all;
    first!.join();
    // The page was frozen for a minute: the clock moved on and one timer runs late.
    vi.setSystemTime(Date.now() + 60_000);
    vi.advanceTimersByTime(1000);
    expect(store().connection).toBe('open');
    first!.pong();
    vi.advanceTimersByTime(5000);
    expect(store().connection).toBe('open');
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe('a command nothing answers', () => {
  const asks = (s: FakeSocket) => s.sent.filter((m) => m.type === 'ping').length;
  /** Joined, the table quiet for a second, then a command. */
  const act = () => {
    const [first] = FakeSocket.all;
    first!.join();
    first!.pong();
    vi.advanceTimersByTime(1000);
    trySendCommand('tokens', 'move', { id: 't' });
    return first!;
  };

  it('has the link asked after 5 seconds, and replaced 2 seconds on', () => {
    const first = act();
    const before = asks(first);
    vi.advanceTimersByTime(4900);
    expect(asks(first)).toBe(before);
    vi.advanceTimersByTime(100);
    expect(asks(first)).toBe(before + 1);
    vi.advanceTimersByTime(1900);
    expect(store().connection).toBe('open');
    vi.advanceTimersByTime(100);
    expect(first.readyState).toBe(2);
    expect(store().connection).toBe('reconnecting');
    expect(trySendCommand('tokens', 'move', { id: 't' })).toBe(false);
    expect(useToasts.getState().toast?.message).toBe(NOT_SENT);
  });

  it('counts from the first of several, and keeps the link once anything arrives', () => {
    const first = act();
    vi.advanceTimersByTime(3000);
    trySendCommand('tokens', 'move', { id: 't' });
    const before = asks(first);
    vi.advanceTimersByTime(2000);
    expect(asks(first)).toBe(before + 1);
    first.say({ type: 'state-update', module: 'ping', state: {}, seq: 1 });
    vi.advanceTimersByTime(20_000);
    expect(store().connection).toBe('open');
    expect(FakeSocket.all).toHaveLength(1);
  });

  it('waits for the first word on a new link, whose snapshot may be long on its way', () => {
    const [first] = FakeSocket.all;
    first!.open();
    trySendCommand('tokens', 'move', { id: 't' });
    vi.advanceTimersByTime(20_000);
    expect(store().connection).toBe('open');
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe('a command that could not be sent', () => {
  it('goes out and says so while the link is up', () => {
    FakeSocket.all[0]!.join();
    expect(trySendCommand('rolls', 'roll', {})).toBe(true);
    expect(useToasts.getState().toast).toBeNull();
  });

  it('returns false and shows it while the link is down', () => {
    const [first] = FakeSocket.all;
    first!.join();
    first!.readyState = 3;
    first!.onclose?.();
    expect(trySendCommand('rolls', 'roll', {})).toBe(false);
    expect(useToasts.getState().toast?.message).toBe(NOT_SENT);
    useToasts.getState().dismiss();
    store().sendCommand('tokens', 'move', {});
    expect(useToasts.getState().toast?.message).toBe(NOT_SENT);
  });

  it('shows it for an undo and for a mark too', () => {
    FakeSocket.all[0]!.join();
    FakeSocket.all[0]!.readyState = 3;
    FakeSocket.all[0]!.onclose?.();
    store().sendHistory('undo');
    expect(useToasts.getState().toast?.message).toBe(NOT_SENT);
    useToasts.getState().dismiss();
    store().sendMark({ kind: 'ping', x: 1, y: 1 });
    expect(useToasts.getState().toast?.message).toBe(NOT_SENT);
  });
});

describe('what a ping says of the page', () => {
  let frame: () => void = () => {};
  let visibility: DocumentVisibilityState = 'visible';
  const socket = () => FakeSocket.all[0]!;
  const nextPing = () => {
    vi.advanceTimersByTime(10_000);
    const ping = socket().sent.filter((m) => m.type === 'ping').at(-1)!;
    socket().say({ type: 'pong', t: ping.t! });
    return ping;
  };
  /** The page draws a frame every `every` ms for `ms`. */
  const draw = (ms: number, every: number) => {
    for (let at = 0; at < ms; at += every) {
      vi.advanceTimersByTime(every);
      frame();
    }
  };
  const turn = (to: DocumentVisibilityState) => {
    visibility = to;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  beforeEach(() => {
    visibility = 'visible';
    vi.stubGlobal('requestAnimationFrame', (next: () => void) => ((frame = next), 1));
    vi.stubGlobal('cancelAnimationFrame', () => (frame = () => {}));
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('carries the last round trip, once there is one', () => {
    socket().join();
    expect(socket().sent.find((m) => m.type === 'ping')).toEqual({ type: 'ping', t: expect.any(Number), hidden: false, stall: 0 });
    socket().say({ type: 'pong', t: Date.now() - 2300 });
    expect(nextPing()).toMatchObject({ rtt: 2300, hidden: false });
  });

  it('carries the widest gap between two frames since the ping before', () => {
    socket().join();
    draw(1000, 100);
    vi.advanceTimersByTime(3000);
    frame();
    draw(6000, 100);
    expect(socket().sent.at(-1)).toMatchObject({ type: 'ping', stall: 3000 });
    socket().pong();
    draw(10_000, 100);
    expect(socket().sent.at(-1)).toMatchObject({ type: 'ping', stall: 100 });
  });

  it('leaves the stall out while hidden, and counts no time away as one', () => {
    socket().join();
    draw(1000, 100);
    turn('hidden');
    const away = nextPing();
    expect(away).toMatchObject({ hidden: true });
    expect(away).not.toHaveProperty('stall');
    vi.advanceTimersByTime(5000);
    turn('visible');
    frame();
    draw(6000, 100);
    expect(socket().sent.filter((m) => m.type === 'ping').at(-1)).toMatchObject({ hidden: false, stall: 100 });
  });
});

describe('saying what has been applied', () => {
  const socket = () => FakeSocket.all[0]!;
  const acks = () => socket().sent.filter((m) => m.type === 'ack').map((m) => m.n);
  const step = (n: number) => socket().say({ type: 'state-update', module: 'ping', state: { n }, seq: n, n });
  afterEach(() => vi.unstubAllGlobals());

  it('asks to with its join, and answers a numbered frame at once, then at most four times a second with the newest', () => {
    socket().open();
    expect(socket().sent[0]).toMatchObject({ type: 'join', patches: true, acks: true });
    socket().say({ type: 'session-state', state: SNAPSHOT, you: ME, n: 1 });
    expect(acks()).toEqual([1]);
    for (let n = 2; n <= 21; n++) {
      step(n);
      vi.advanceTimersByTime(50);
    }
    vi.advanceTimersByTime(1000);
    const sent = acks();
    expect(sent.at(-1)).toBe(21);
    expect(sent.length).toBeGreaterThanOrEqual(4);
    expect(sent.length).toBeLessThanOrEqual(6);
    // Nothing arrived, nothing to say.
    vi.advanceTimersByTime(5000);
    expect(acks()).toEqual(sent);
  });

  it('answers every frame at once in a hidden tab, whose timers may run once a minute', () => {
    vi.stubGlobal('document', { visibilityState: 'hidden', addEventListener() {}, removeEventListener() {} });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('cancelAnimationFrame', () => {});
    socket().open();
    socket().say({ type: 'session-state', state: SNAPSHOT, you: ME, n: 1 });
    for (const n of [2, 3, 4]) step(n);
    expect(acks()).toEqual([1, 2, 3, 4]);
  });

  it('says nothing to a server that numbers no frames, and carries nothing over to the next socket', () => {
    socket().join();
    socket().say({ type: 'state-update', module: 'ping', state: { n: 1 }, seq: 1 });
    vi.advanceTimersByTime(1000);
    expect(acks()).toEqual([]);
    step(2);
    step(3);
    socket().readyState = 3;
    socket().onclose?.();
    vi.advanceTimersByTime(2000);
    expect(acks()).toEqual([2]);
    FakeSocket.all[1]!.join();
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all[1]!.sent.some((m) => m.type === 'ack')).toBe(false);
  });

  it('expects no answer: an ack does not start the watch on a quiet link', () => {
    socket().open();
    socket().say({ type: 'session-state', state: SNAPSHOT, you: ME, n: 1 });
    const pings = () => socket().sent.filter((m) => m.type === 'ping').length;
    const before = pings();
    vi.advanceTimersByTime(8000);
    expect(pings()).toBe(before);
    expect(store().connection).toBe('open');
  });
});

describe('a seat that runs behind', () => {
  const socket = () => FakeSocket.all[0]!;
  /** The ping of the next ten seconds, answered `ms` after it went out. */
  function trip(ms: number) {
    vi.advanceTimersByTime(10_000);
    const ping = socket().sent.filter((m) => m.type === 'ping').at(-1)!;
    socket().say({ type: 'pong', t: Date.now() - ms });
    return ping;
  }
  const joins = () => socket().sent.filter((m) => m.type === 'join').length;
  const said = (n: number) => socket().say({ type: 'state-update', module: 'ping', state: { n }, seq: n });
  const pings = () => store().session?.modules.ping;

  it('is told after two slow pings in a row, not one, and no longer once a ping is quick', () => {
    socket().join();
    trip(2500);
    expect(store().behindMs).toBeNull();
    trip(100);
    trip(3000);
    expect(store().behindMs).toBeNull();
    trip(3400);
    expect(store().behindMs).toBe(3400);
    expect(joins()).toBe(1);
    trip(200);
    expect(store().behindMs).toBeNull();
  });

  it('catches up by itself over eight seconds, and at most once in thirty', () => {
    socket().join();
    trip(9000);
    trip(9000);
    expect(joins()).toBe(2);
    expect(store().catchingUp).toBe(true);
    socket().say({ type: 'session-state', state: SNAPSHOT, you: ME });
    expect(store().catchingUp).toBe(false);
    // An answer to a ping from before the catch-up says nothing about now.
    socket().say({ type: 'pong', t: Date.now() - 20_000 });
    trip(9000);
    trip(9000);
    expect(store().behindMs).toBe(9000);
    expect(joins()).toBe(2);
    trip(9000);
    expect(joins()).toBe(3);
  });

  it('skips what is waiting until the snapshot it asked for, and follows on from it', () => {
    socket().join();
    said(1);
    expect(pings()).toEqual({ n: 1 });
    store().catchUp();
    said(2);
    socket().say({ type: 'state-patch', module: 'ping', seq: 3, changes: [{ path: ['n'], after: 3 }] });
    expect(pings()).toEqual({ n: 1 });
    // Everything that is not module state still arrives.
    socket().say({ type: 'scene-changed', sceneId: 'b', mapId: 'mb' });
    expect(store().session?.activeSceneId).toBe('b');
    socket().say({ type: 'session-state', state: { ...SNAPSHOT, modules: { ping: { n: 9 } } }, you: ME });
    expect(pings()).toEqual({ n: 9 });
    socket().say({ type: 'state-patch', module: 'ping', seq: 1, changes: [{ path: ['n'], after: 10 }] });
    expect(pings()).toEqual({ n: 10 });
    expect(socket().sent.some((m) => m.type === 'resync')).toBe(false);
  });

  it('asks for the whole snapshot, and a kept one already on its way does not end the skipping', () => {
    socket().join();
    said(1);
    store().catchUp();
    expect(socket().sent.filter((m) => m.type === 'join').at(-1)).toMatchObject({ full: true, acks: true, patches: true });
    const scenes = [{ id: 'a', name: 'Cave', mapId: 'm1' }];
    socket().say({ type: 'session-state', state: { ...SNAPSHOT, scenes }, you: ME, kept: true });
    expect(store().catchingUp).toBe(true);
    expect(store().session?.scenes).toEqual(scenes);
    said(2);
    expect(pings()).toEqual({ n: 1 });
    socket().say({ type: 'session-state', state: { ...SNAPSHOT, modules: { ping: { n: 9 } } }, you: ME });
    expect(store().catchingUp).toBe(false);
    expect(pings()).toEqual({ n: 9 });
  });

  it('skips nothing while no catch-up was asked for', () => {
    socket().join();
    trip(3000);
    trip(3000);
    for (let n = 1; n < 5; n++) {
      said(n);
      expect(pings()).toEqual({ n });
    }
  });

  describe('and the map', () => {
    const swap = vi.fn(async () => {});
    const player: PlayerInfo = { ...ME, role: 'player' };
    const withScene: SessionState = { ...SNAPSHOT, activeSceneId: 'a', scenes: [{ id: 'a', name: 'Cave', mapId: 'm1' }] };
    const snapshot = (you: PlayerInfo, catchUp?: true) =>
      socket().say({ type: 'session-state', state: withScene, you, ...(catchUp ? { catchUp } : {}) });
    beforeEach(() => {
      swap.mockClear();
      provideSceneSwap(swap);
      socket().open();
    });
    afterEach(() => useSessionStore.setState({ loadedScene: null }));
    const seated = (you: PlayerInfo) => {
      snapshot(you);
      useSessionStore.setState({ loadedScene: { sceneId: 'a', mapId: 'm1' } });
    };

    it('is fetched again after a catch-up this page asked for, though fog and doors are the same', () => {
      seated(player);
      store().catchUp();
      snapshot(player);
      expect(swap).toHaveBeenCalledTimes(1);
      expect(swap).toHaveBeenCalledWith('a', 'm1', 'tok', true);
    });

    it('is fetched again after the snapshot the server sends a slow seat', () => {
      seated(player);
      snapshot(player, true);
      expect(swap).toHaveBeenCalledTimes(1);
    });

    it('is left alone by any other snapshot, and on the DM’s page, which holds the whole map', () => {
      seated(player);
      snapshot(player);
      seated(ME);
      snapshot(ME, true);
      expect(swap).not.toHaveBeenCalled();
    });
  });
});

describe('the reconnected signal', () => {
  it('fires after the fresh snapshot of a reopened link, when a command can go out, and never on the first join', () => {
    const went: boolean[] = [];
    const stop = onReconnected(() => went.push(trySendCommand('rolls', 'roll', {})));
    const [first] = FakeSocket.all;
    first!.join();
    // A snapshot on the same socket is a refresh, not a reconnect.
    first!.say({ type: 'session-state', state: SNAPSHOT, you: ME });
    expect(went).toEqual([]);
    first!.readyState = 3;
    first!.onclose?.();
    vi.advanceTimersByTime(1000);
    FakeSocket.all[1]!.open();
    expect(went).toEqual([]);
    FakeSocket.all[1]!.say({ type: 'session-state', state: SNAPSHOT, you: ME });
    expect(went).toEqual([true]);
    stop();
  });
});
