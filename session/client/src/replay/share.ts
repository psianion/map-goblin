// Sharing a night: the calls behind the Share panel. The server makes the players' cut from the
// edits it holds, so whatever still waits to be saved goes first.

import type { SittingEdits } from '@dnd/mechanics/record/edits';
import { endpoints } from '../endpoints';
import { useSessionStore } from '../session/store';
import { usePlayer } from './player';
import { saveNow } from './saveEdits';

/** One shared sitting, as the server tells the DM's page. */
export interface ShareInfo {
  key: string;
  /** Absent from a server that does not know its own address. */
  url?: string;
  createdAt: number;
  updatedAt: number;
  /** The edits the link was made with. */
  edits: SittingEdits;
  /** Captions and chapter names the players' cut has no moment for. */
  unmatched: number;
  /** The last row of the sitting when it was made. */
  lastSeq: number;
}

export const linkOf = (share: ShareInfo): string => share.url ?? `${window.location.origin}/watch/${share.key}`;

const shareUrl = (): string => {
  const { session, sitting } = usePlayer.getState();
  return `${endpoints.httpBase}/api/sessions/${encodeURIComponent(session!.id)}/record/share/${sitting!.n}`;
};

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE'): Promise<Response | null> {
  await saveNow();
  return fetch(shareUrl(), { method, headers: { Authorization: `Bearer ${useSessionStore.getState().token}` } }).catch(() => null);
}

/** Makes the link, or the same link again; answers what went wrong, in words, or null. */
export async function shareNight(again: boolean): Promise<string | null> {
  const { sitting } = usePlayer.getState();
  const res = await call(again ? 'PUT' : 'POST');
  if (res?.status === 409 && !again) return 'Nothing was played in this night, so there is nothing to share.';
  if (!res?.ok) return again ? 'The link could not be updated. Try again.' : 'The link could not be made. Try again.';
  const share = (await res.json()) as ShareInfo;
  if (usePlayer.getState().sitting === sitting) usePlayer.setState({ share });
  return null;
}

export async function stopSharing(): Promise<string | null> {
  const { sitting } = usePlayer.getState();
  const res = await call('DELETE');
  if (!res?.ok && res?.status !== 404) return 'The link could not be stopped. Try again.';
  if (usePlayer.getState().sitting === sitting) usePlayer.setState({ share: null });
  return null;
}
