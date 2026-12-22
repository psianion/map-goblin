import { notify } from '@dnd/ui/toast';
import { endpoints } from '../../endpoints';
import { useSessionStore } from '../../session/store';

/**
 * Opens Handouts in a new tab, linked to this campaign, on `card` when one is named. The tab is
 * opened before the request so the browser counts it as the click's, not as a popup.
 */
export async function openHandouts(card?: string): Promise<void> {
  const { token, session } = useSessionStore.getState();
  if (!token || !session) return;
  const tab = window.open('', '_blank');
  try {
    const res = await fetch(`${endpoints.httpBase}/api/campaigns/${encodeURIComponent(session.campaignId)}/handoff`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'handouts', card }),
    });
    if (res.status === 503) {
      tab?.close();
      notify.error('Handouts is not set up on this server.');
      return;
    }
    const { handoutsUrl } = (await res.json()) as { handoutsUrl?: string };
    if (!res.ok || !handoutsUrl) throw new Error('no address');
    if (tab) {
      tab.opener = null;
      tab.location.href = handoutsUrl;
    } else {
      window.open(handoutsUrl, '_blank', 'noopener');
    }
  } catch {
    tab?.close();
    notify.error("Couldn't open Handouts. Try again.");
  }
}
