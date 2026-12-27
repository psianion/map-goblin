// What passes between the DM's table and the page that draws the players' view (bot step B).
// The table hands the page four strings and gets a picture or a reason back; nothing else of the
// DM's tab crosses, both ways checked against this origin and the one frame.

/** The picture's size: the whole map, or the party's part of it, fitted into it. */
export const VIEW_WIDTH = 1280;
export const VIEW_HEIGHT = 720;

/** The drawing page, served beside the table's own. */
export const VIEW_PAGE = '/view.html';

/** The one thing the table posts to the page. */
export interface ViewJob {
  sessionId: string;
  sceneId: string;
  /** The short player pass the server minted for this drawing. */
  token: string;
  requestId: string;
}

/** The page's answer to one job. */
export type ViewReply = { requestId: string; image: Blob } | { requestId: string; error: string };

/** The page's hello once it can take a job. */
export const isViewReady = (data: unknown): boolean => (data as { ready?: unknown } | null)?.ready === true;

const JOB_KEYS = ['requestId', 'sceneId', 'sessionId', 'token'];

/** Exactly a job: the four fields, each a non-empty string, and no others. */
export function isViewJob(data: unknown): data is ViewJob {
  if (typeof data !== 'object' || data === null) return false;
  const keys = Object.keys(data).sort();
  return (
    keys.length === JOB_KEYS.length &&
    keys.every((key, i) => key === JOB_KEYS[i] && typeof (data as Record<string, unknown>)[key] === 'string' && (data as Record<string, string>)[key] !== '')
  );
}

/** A reply to `requestId`: a picture, or a reason it was not drawn. */
export function isViewReply(data: unknown, requestId: string): data is ViewReply {
  if (typeof data !== 'object' || data === null || (data as { requestId?: unknown }).requestId !== requestId) return false;
  return (data as { image?: unknown }).image instanceof Blob || typeof (data as { error?: unknown }).error === 'string';
}
