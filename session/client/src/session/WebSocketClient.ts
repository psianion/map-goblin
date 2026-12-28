import { PROTOCOL_VERSION, SEAT_TAKEN_CLOSE_CODE } from '@dnd/core/src/shared/protocol';
import type { ClientMessage, ServerMessage } from '@dnd/core/src/shared/protocol';
import { endpoints } from '../endpoints';

export type ConnectionStatus = 'connecting' | 'open' | 'reconnecting' | 'closed';

export interface WebSocketClientOptions {
  /** Session token — presented at WS upgrade and reused verbatim on every retry. */
  token: string;
  /** Defaults to `endpoints.wsBase` (D9). Tests and C2 override it. */
  url?: string;
  onMessage?: (msg: ServerMessage) => void;
  onStatus?: (status: ConnectionStatus) => void;
  onLatency?: (ms: number) => void;
  /** Keepalive ping period; 0 disables. */
  pingIntervalMs?: number;
  /**
   * Asked when a socket closes without ever having opened: is this seat one the server will
   * never take again? The browser hides the upgrade's 401, so this is how an expired or
   * ended seat is told apart from a server that is down. The retry is scheduled either way.
   */
  isRefused?: () => Promise<boolean>;
  /** Called once when `isRefused` says yes; the client has stopped for good by then. */
  onRefused?: () => void;
  /**
   * Called when a newer socket on the same seat (another tab or device) took it. The client has
   * stopped by then: retrying would take the seat back and start the two fighting. `connect()`
   * takes it back on purpose.
   */
  onSeatTaken?: () => void;
}

const BACKOFF_MIN_MS = 500;
const BACKOFF_MAX_MS = 8000;
const DEFAULT_PING_MS = 10_000;
/** No message of any kind for this long, with pings going out: the link is dead whatever the browser says. */
const SILENT_MS = 25_000;
const SILENCE_CHECK_MS = 1000;
/** Nothing at all for this long after something was sent: the link is asked at once… */
const UNANSWERED_MS = 5000;
/** …and is dead when this long brings nothing either. */
const LAST_WORD_MS = 2000;
/** The least time between two acknowledgements, while the page is looked at. */
const ACK_EVERY_MS = 250;

/**
 * What every join of the table says. `patches`: a module's changes arrive as what changed, folded in
 * by the session store. `acks`: this client says which numbered frames it has applied, so a seat that
 * falls behind is sent the latest instead of every step.
 */
export const JOIN = { type: 'join', protocolVersion: PROTOCOL_VERSION, patches: true, acks: true } as const satisfies ClientMessage;

export class WebSocketClient {
  readonly #opts: WebSocketClientOptions;
  #ws: WebSocket | null = null;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #silenceTimer: ReturnType<typeof setInterval> | null = null;
  /** When the last message of any kind arrived, and whether the link was asked once more since. */
  #heardAt = 0;
  #doubted = false;
  /** Runs from something sent to the next word from the server; and whether this socket has said any. */
  #answerTimer: ReturnType<typeof setTimeout> | null = null;
  #spoke = false;
  /** The number of the last frame applied; when one was last acknowledged, and the timer to say the next. */
  #applied = 0;
  #ackedAt = 0;
  #ackTimer: ReturnType<typeof setTimeout> | null = null;
  /** The page's animation frames: the loop's handle, when the last one ran, and the widest gap since the last ping. */
  #frame = 0;
  #framedAt: number | null = null;
  #stallMs = 0;
  #attempt = 0;
  #stopped = false;
  /** Bumped by `close()` and by every socket that opens, so a late refusal answer can tell it is stale. */
  #epoch = 0;
  #asking = false;

  status: ConnectionStatus = 'closed';
  latencyMs: number | null = null;

  constructor(opts: WebSocketClientOptions) {
    this.#opts = opts;
  }

  connect(): void {
    if (this.#ws) return;
    this.#stopped = false;
    this.#attempt = 0;
    this.#open('connecting');
  }

  /** Deliberate teardown: no retry follows. */
  close(): void {
    this.#stopped = true;
    this.#epoch += 1;
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#stopPing();
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.#setStatus('closed');
  }

  /** Whether the message went out: false when the socket is down. Dropped rather than queued, see below. */
  send(msg: ClientMessage): boolean {
    if (!this.#ws || this.#ws.readyState !== WebSocket.OPEN) return false;
    // ponytail: no outbound queue. Reconnect replays nothing because the server
    // answers `join` with a full snapshot (§2.5), so a dropped command is a
    // no-op the user is told of (the store's `transmit`) and retries.
    this.#ws.send(JSON.stringify(msg));
    if (msg.type !== 'ping' && msg.type !== 'join' && msg.type !== 'ack') this.#expectAnswer();
    return true;
  }

  /**
   * Someone at work notices a dead link sooner than a quiet table does. Not before the socket's
   * first word: the snapshot may be long on its way, and a link dropped for that would never join.
   */
  #expectAnswer(): void {
    if (!this.#spoke || !this.#silenceTimer || this.#answerTimer) return;
    const after = (ms: number, then: () => void): void => {
      this.#answerTimer = setTimeout(then, ms);
    };
    after(UNANSWERED_MS, () => {
      this.ping();
      // In two halves: a page that stood still through the first still reads what was waiting.
      after(LAST_WORD_MS / 2, () => after(LAST_WORD_MS / 2, () => this.#replace()));
    });
  }

  #stopExpecting(): void {
    if (this.#answerTimer) clearTimeout(this.#answerTimer);
    this.#answerTimer = null;
  }

  /** Said a few times a second at most; at once in a hidden tab, whose timers the browser holds back. */
  #acknowledge(n: number): void {
    this.#applied = n;
    const wait = this.#ackedAt + ACK_EVERY_MS - Date.now();
    if (wait <= 0 || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) this.#sayApplied();
    else this.#ackTimer ??= setTimeout(() => this.#sayApplied(), wait);
  }

  #sayApplied(): void {
    this.#stopAcks();
    this.#ackedAt = Date.now();
    this.send({ type: 'ack', n: this.#applied });
  }

  #stopAcks(): void {
    if (this.#ackTimer) clearTimeout(this.#ackTimer);
    this.#ackTimer = null;
  }

  ping(): void {
    this.send({ type: 'ping', t: Date.now(), ...(this.latencyMs === null ? {} : { rtt: this.latencyMs }), ...this.#page() });
  }

  /** What the ping says of the page itself; nothing where there is no page. */
  #page(): { hidden?: boolean; stall?: number } {
    if (typeof document === 'undefined') return {};
    // The gap still open counts: after a stall this timer may run before the next frame does.
    this.#sawFrame();
    const stall = Math.round(this.#stallMs);
    this.#stallMs = 0;
    return document.visibilityState === 'hidden' ? { hidden: true } : { hidden: false, stall };
  }

  #sawFrame(): void {
    const now = performance.now();
    if (this.#framedAt !== null) this.#stallMs = Math.max(this.#stallMs, now - this.#framedAt);
    this.#framedAt = document.visibilityState === 'hidden' ? null : now;
  }

  /** A hidden tab runs no frames: the time it was away is no stall. */
  readonly #turned = (): void => {
    this.#framedAt = null;
  };

  #watchFrames(): void {
    if (typeof document === 'undefined') return;
    document.addEventListener('visibilitychange', this.#turned);
    this.#framedAt = null;
    this.#stallMs = 0;
    const tick = (): void => {
      this.#sawFrame();
      this.#frame = requestAnimationFrame(tick);
    };
    this.#frame = requestAnimationFrame(tick);
  }

  #stopFrames(): void {
    if (typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', this.#turned);
    cancelAnimationFrame(this.#frame);
  }

  #url(): string {
    const base = this.#opts.url ?? endpoints.wsBase;
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}token=${encodeURIComponent(this.#opts.token)}`;
  }

  #open(status: ConnectionStatus): void {
    this.#setStatus(status);
    const ws = new WebSocket(this.#url());
    this.#ws = ws;
    let opened = false;
    this.#spoke = false;

    ws.onopen = () => {
      opened = true;
      this.#epoch += 1;
      this.#attempt = 0;
      this.#setStatus('open');
      this.#ackedAt = 0;
      this.send(JOIN);
      this.#startPing();
    };
    ws.onmessage = (ev: MessageEvent) => this.#receive(ev.data);
    // No onerror: browsers always follow error with close, and onclose does the retrying.
    ws.onclose = (ev?: CloseEvent) => {
      if (this.#ws !== ws) return; // superseded by close()/reconnect
      this.#ws = null;
      this.#stopPing();
      if (ev?.code === SEAT_TAKEN_CLOSE_CODE) {
        this.close();
        this.#opts.onSeatTaken?.();
        return;
      }
      this.#scheduleRetry();
      if (!opened) this.#askIfRefused();
    };
  }

  /** One question at a time; a yes stops the client unless it was closed or got back in meanwhile. */
  #askIfRefused(): void {
    const ask = this.#opts.isRefused;
    if (!ask || this.#asking) return;
    this.#asking = true;
    const epoch = this.#epoch;
    void ask().then((refused) => {
      this.#asking = false;
      if (!refused || epoch !== this.#epoch) return;
      this.close();
      this.#opts.onRefused?.();
    });
  }

  #scheduleRetry(): void {
    if (this.#stopped) {
      this.#setStatus('closed');
      return;
    }
    const base = Math.min(BACKOFF_MAX_MS, BACKOFF_MIN_MS * 2 ** this.#attempt);
    this.#attempt += 1;
    // Equal jitter: half the window fixed, half random. Keeps a restarted server
    // from being hit by every client in the same millisecond.
    const delay = base / 2 + Math.random() * (base / 2);
    this.#setStatus('reconnecting');
    this.#retryTimer = setTimeout(() => this.#open('reconnecting'), delay);
  }

  #receive(data: unknown): void {
    this.#heardAt = Date.now();
    this.#doubted = false;
    this.#spoke = true;
    this.#stopExpecting();
    if (typeof data !== 'string') return; // ponytail: text frames only; no binary protocol exists
    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return; // malformed frame — drop it, the connection is still fine
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    if (typeof (parsed as { type?: unknown }).type !== 'string') return;

    const msg = parsed as ServerMessage;
    if (msg.type === 'pong') {
      this.latencyMs = Date.now() - msg.t;
      this.#opts.onLatency?.(this.latencyMs);
    }
    this.#opts.onMessage?.(msg);
    // After it was folded in: the server is told what this page has, not what reached the machine.
    const { n } = msg as { n?: number };
    if (n !== undefined) this.#acknowledge(n);
  }

  #setStatus(status: ConnectionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.#opts.onStatus?.(status);
  }

  #startPing(): void {
    const period = this.#opts.pingIntervalMs ?? DEFAULT_PING_MS;
    if (period <= 0) return;
    this.#heardAt = Date.now();
    this.#doubted = false;
    this.#watchFrames();
    this.ping();
    this.#pingTimer = setInterval(() => this.ping(), period);
    this.#silenceTimer = setInterval(() => this.#checkSilence(), SILENCE_CHECK_MS);
  }

  /**
   * A dead link can look open for minutes. Past the limit it is asked once more and given one more
   * check to answer: after a page that itself stood still, or a hidden tab whose timers run once a
   * minute, the answer is already waiting. Then the socket is replaced.
   */
  #checkSilence(): void {
    if (Date.now() - this.#heardAt < SILENT_MS) return;
    if (!this.#doubted) {
      this.#doubted = true;
      this.ping();
      return;
    }
    this.#replace();
  }

  /** Without waiting for the close, which a dead link would never answer; the retry's `join` brings a fresh snapshot. */
  #replace(): void {
    const ws = this.#ws;
    this.#ws = null;
    this.#stopPing();
    ws?.close();
    this.#scheduleRetry();
  }

  #stopPing(): void {
    if (this.#pingTimer) clearInterval(this.#pingTimer);
    this.#pingTimer = null;
    if (this.#silenceTimer) clearInterval(this.#silenceTimer);
    this.#silenceTimer = null;
    this.#stopFrames();
    this.#stopExpecting();
    this.#stopAcks();
  }
}
