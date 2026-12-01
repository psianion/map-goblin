// The DM's side of the players' view picture (bot step B). The server asks this tab
// (`view-request`); the picture is drawn by a hidden page of its own, which loads the table as a
// player from the server's own player cut. This tab hands it four strings, takes back a picture,
// and uploads it. The DM's store, map and screen are never read from or drawn into: the page is a
// separate document with separate stores, and nothing of this one is passed in.

import { endpoints } from '../endpoints';
import { useSessionStore } from '../session/store';
import { VIEW_HEIGHT, VIEW_PAGE, VIEW_WIDTH, isViewReady, isViewReply, type ViewJob } from './messages';

/** A page left unasked this long is taken down; the next ask boots a fresh one. */
export const IDLE_MS = 10 * 60_000;

/** Under the server's 10 s wait: an answer later than that would be drawn for nobody. */
export const CAPTURE_MS = 9_500;

let frame: HTMLIFrameElement | null = null;
let opened: Promise<Window> | null = null;
let idle: ReturnType<typeof setTimeout> | null = null;
let unwatch: (() => void) | null = null;
let queue: Promise<unknown> = Promise.resolve();

/** A message from the drawing page: this origin, and that frame's own window. */
const fromFrame = (e: MessageEvent): boolean =>
  frame !== null && e.source === frame.contentWindow && e.origin === window.location.origin;

/** The drawing page, created on first ask and kept warm until it sits idle. */
function openFrame(): Promise<Window> {
  if (opened) return opened;
  const el = document.createElement('iframe');
  el.src = VIEW_PAGE;
  el.title = 'Players view';
  el.tabIndex = -1;
  el.setAttribute('aria-hidden', 'true');
  // Laid out at the picture's size (the renderer sizes to its page) but off screen and unseen.
  Object.assign(el.style, {
    position: 'fixed',
    left: '-20000px',
    top: '0',
    width: `${VIEW_WIDTH}px`,
    height: `${VIEW_HEIGHT}px`,
    border: '0',
    visibility: 'hidden',
    pointerEvents: 'none',
  });
  frame = el;
  let onReady: ((e: MessageEvent) => void) | null = null;
  opened = new Promise<Window>((resolve) => {
    onReady = (e: MessageEvent): void => {
      if (!fromFrame(e) || !isViewReady(e.data)) return;
      window.removeEventListener('message', onReady!);
      resolve(el.contentWindow!);
    };
    window.addEventListener('message', onReady);
  });
  // Only while the page is up: it goes when the table ends, the DM leaves or the socket drops.
  const unsubscribe = useSessionStore.subscribe((s) => {
    if (s.sessionEnded || s.connection !== 'open' || s.you?.role !== 'dm') closeFrame();
  });
  // A page taken down before its hello must not take the next page's hello as its own.
  unwatch = () => {
    unsubscribe();
    if (onReady) window.removeEventListener('message', onReady);
  };
  document.body.appendChild(el);
  return opened;
}

/** Take the page down. The next ask boots a fresh one. */
export function closeFrame(): void {
  if (idle) clearTimeout(idle);
  idle = null;
  unwatch?.();
  unwatch = null;
  frame?.remove();
  frame = null;
  opened = null;
}

function keepWarm(): void {
  if (idle) clearTimeout(idle);
  idle = setTimeout(closeFrame, IDLE_MS);
}

/** One drawing, from posting the job to the page's answer. */
function drawOnce(job: ViewJob): Promise<Blob> {
  keepWarm();
  return new Promise<Blob>((resolve, reject) => {
    const done = (error: Error | null, image?: Blob): void => {
      clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      if (error) reject(error);
      else resolve(image!);
    };
    const onMessage = (e: MessageEvent): void => {
      if (!fromFrame(e) || !isViewReply(e.data, job.requestId)) return;
      if ('image' in e.data) done(null, e.data.image);
      else done(new Error(e.data.error));
    };
    // A page that never got ready, or stuck mid-drawing, is not kept: the next ask boots a fresh one.
    const timer = setTimeout(() => {
      closeFrame();
      done(new Error('the players view took too long'));
    }, CAPTURE_MS);
    window.addEventListener('message', onMessage);
    openFrame().then(
      (page) => {
        // The four fields, spelled out: whatever else `job` carries stays here.
        const message: ViewJob = { sessionId: job.sessionId, sceneId: job.sceneId, token: job.token, requestId: job.requestId };
        page.postMessage(message, window.location.origin);
      },
      (err: unknown) => {
        closeFrame();
        done(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

/** Draw the players' view; one drawing at a time. */
export function drawPlayersView(job: ViewJob): Promise<Blob> {
  const run = queue.then(() => drawOnce(job));
  queue = run.catch(() => {});
  return run;
}

/**
 * Answer the server's `view-request`: draw, then `PUT /api/sessions/:id/view/:requestId` with the
 * DM's own pass. Quiet on failure: the bot's ask runs out and says "not available".
 */
export async function answerViewRequest(
  request: { requestId: string; sceneId: string; viewToken: string },
  table: { sessionId: string; dmToken: string },
): Promise<void> {
  try {
    const image = await drawPlayersView({
      sessionId: table.sessionId,
      sceneId: request.sceneId,
      token: request.viewToken,
      requestId: request.requestId,
    });
    const url = `${endpoints.httpBase}/api/sessions/${encodeURIComponent(table.sessionId)}/view/${encodeURIComponent(request.requestId)}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${table.dmToken}`, 'Content-Type': image.type || 'image/webp' },
      body: image,
    });
    if (!res.ok) console.warn('[view] upload refused:', res.status);
  } catch (err) {
    console.warn('[view] the players view was not drawn:', err);
  }
}
