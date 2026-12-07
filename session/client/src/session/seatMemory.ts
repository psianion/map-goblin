// Table fix pass F2 — the seat this browser last sat in, per campaign, so a player who closed the
// tab (or whose table was reopened) is offered "Continue as Pim" instead of starting over. Kept
// in localStorage, unlike the per-tab `mg-seat`, because it has to outlive the tab.

export interface RememberedSeat {
  name: string;
  identityId: string;
  token: string;
  sessionId: string;
  /** The invite code the seat was taken with; seats remembered before it was kept have none. */
  code?: string;
  /** A seat taken by signing in with Discord: the name and picture it signed in with. */
  discord?: { name: string; avatar?: string };
  /** When this browser last entered the table with this seat, epoch ms; seats kept before it have none. */
  lastOpenedAt?: number;
  /** The campaign's name, so the home page can show it before its server answers; older seats have none. */
  campaignName?: string;
  /** The game server the seat was taken on; older seats have none and are asked about on the page's own. */
  server?: string;
}

const PREFIX = 'gg.table.seat.';
const keyOf = (campaignId: string): string => `${PREFIX}${campaignId}`;

/** The seat last taken at this campaign's table in this browser, or null. */
export function rememberedSeat(campaignId: string): RememberedSeat | null {
  try {
    const raw = JSON.parse(localStorage.getItem(keyOf(campaignId)) ?? 'null') as Partial<RememberedSeat> | null;
    if (!raw || typeof raw.name !== 'string' || typeof raw.token !== 'string' || typeof raw.sessionId !== 'string') return null;
    return {
      name: raw.name,
      identityId: String(raw.identityId ?? ''),
      token: raw.token,
      sessionId: raw.sessionId,
      ...(typeof raw.code === 'string' ? { code: raw.code } : {}),
      ...(raw.discord && typeof raw.discord.name === 'string'
        ? { discord: { name: raw.discord.name, ...(typeof raw.discord.avatar === 'string' ? { avatar: raw.discord.avatar } : {}) } }
        : {}),
      ...(typeof raw.lastOpenedAt === 'number' ? { lastOpenedAt: raw.lastOpenedAt } : {}),
      ...(typeof raw.campaignName === 'string' ? { campaignName: raw.campaignName } : {}),
      ...(typeof raw.server === 'string' ? { server: raw.server } : {}),
    };
  } catch {
    return null;
  }
}

/** Every seat this browser remembers, one per campaign, in no particular order. */
export function rememberedSeats(): (RememberedSeat & { campaignId: string })[] {
  const seats: (RememberedSeat & { campaignId: string })[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      const campaignId = key.slice(PREFIX.length);
      const seat = rememberedSeat(campaignId);
      if (seat) seats.push({ ...seat, campaignId });
    }
  } catch {
    /* storage unavailable: nothing was kept */
  }
  return seats;
}

/** Entering the table with this campaign's seat: the home page offers the latest first. */
export function stampSeatOpened(campaignId: string, now = Date.now()): void {
  const seat = rememberedSeat(campaignId);
  if (seat) rememberSeat(campaignId, { ...seat, lastOpenedAt: now });
}

/** "Not you? Sign out": this browser stops offering the seat. */
export function forgetSeat(campaignId: string): void {
  try {
    localStorage.removeItem(keyOf(campaignId));
  } catch {
    /* storage unavailable: nothing was kept */
  }
}

export function rememberSeat(campaignId: string, seat: RememberedSeat): void {
  try {
    localStorage.setItem(keyOf(campaignId), JSON.stringify(seat));
  } catch {
    /* storage unavailable: the next visit asks for a name again */
  }
}
