// The home page's two ways straight into a table: the DM's "Open table" on a campaign that is
// live, and a player's "Rejoin" on a seat whose table is live.

import { setServerUrl } from '../endpoints';
import { mixer } from '../modules/sound/mixer';
import { loadJoinPrep } from '../pages/routeChunks';
import { navigate } from '../router';
import { renewSeat } from '../session/auth';
import { forgetDmToken, freshDmToken } from '../session/dmTokens';
import { rememberSeat } from '../session/seatMemory';
import { useSessionStore } from '../session/store';
import type { SeatRow } from './useHomeStatus';

/** Said when a remembered DM pass has run out. */
export const passRanOut = (name: string): string => `The pass for ${name} has run out. Sign in as the DM again.`;

/** Into a live table as its DM, on the code it is running under. */
export async function openTableAsDm(campaign: { campaignId: string; name: string; server: string }, inviteCode: string): Promise<void> {
  setServerUrl(campaign.server);
  const token = await freshDmToken(campaign.campaignId);
  if (!token) {
    forgetDmToken(campaign.campaignId);
    throw new Error(passRanOut(campaign.name));
  }
  const store = useSessionStore.getState();
  store.setInviteCode(inviteCode);
  store.connect(token);
  navigate('/table');
}

/**
 * Back into a live table with the remembered seat, on a fresh token. A seat the server will not
 * take again goes to the join page for its code, which offers it by name or through Discord;
 * a server that does not answer leaves the page where it is.
 */
export async function rejoinSeat(row: SeatRow): Promise<'unreachable' | 'moved'> {
  // Still inside the click, before any await: the browser lets sound start from here.
  mixer.unlock();
  setServerUrl(row.server);
  const renewed = await renewSeat(row.seat.token);
  if (renewed === 'unreachable') return 'unreachable';
  if (renewed === 'refused') {
    navigate(row.inviteCode ? `/join/${row.inviteCode}` : '/join');
    return 'moved';
  }
  rememberSeat(row.campaignId, { ...row.seat, token: renewed.token });
  useSessionStore.getState().connect(renewed.token);
  // Not imported up top: it reaches the renderer's pack loading, which the home page leaves to the
  // table. The home page has warmed it by now (`warmTable`).
  const { prepareTableForJoin } = await loadJoinPrep();
  await prepareTableForJoin(renewed.token);
  navigate('/table');
  return 'moved';
}
