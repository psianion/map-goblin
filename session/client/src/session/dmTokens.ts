// The DM tokens this browser holds for the table, one per campaign (4.3): the token itself
// under `gg.table.dm.<campaignId>`, and a small index of campaign names and servers beside it
// so the host flow can offer them without asking for the admin pass again.

import { refreshDmToken } from './auth';
import { stampSeatOpened } from './seatMemory';

const tokenKey = (campaignId: string): string => `gg.table.dm.${campaignId}`;
const INDEX_KEY = 'gg.table.dm.campaigns';

/** A DM token is refreshed once it has less than this left (decision 12). */
export const REFRESH_WITHIN_MS = 7 * 24 * 60 * 60 * 1000;

export interface StoredCampaign {
  campaignId: string;
  name: string;
  /** The game server the token was minted by. */
  server: string;
  /** When this browser last entered the table as this campaign's DM, epoch ms; entries kept before it have none. */
  lastOpenedAt?: number;
}

/** When a token runs out, ms since epoch, read off its JSON half; null if it does not read as one. */
export function tokenExp(token: string): number | null {
  try {
    const payload = token.split('.')[0]!.replace(/-/g, '+').replace(/_/g, '/');
    const exp = (JSON.parse(atob(payload)) as { exp?: unknown }).exp;
    return typeof exp === 'number' ? exp : null;
  } catch {
    return null;
  }
}

/** Whose seat a token is, read off its JSON half the same way; null if it does not read as one. */
export function tokenSeat(token: string): { role: string; campaignId: string } | null {
  try {
    const payload = token.split('.')[0]!.replace(/-/g, '+').replace(/_/g, '/');
    const { role, campaignId } = JSON.parse(atob(payload)) as { role?: unknown; campaignId?: unknown };
    return typeof role === 'string' && typeof campaignId === 'string' ? { role, campaignId } : null;
  } catch {
    return null;
  }
}

function readIndex(): StoredCampaign[] {
  try {
    const raw = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw as StoredCampaign[]).filter((c) => typeof c?.campaignId === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(list: StoredCampaign[]): void {
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(list));
  } catch {
    /* private mode: the token lasts the tab */
  }
}

export function getDmToken(campaignId: string): string | null {
  try {
    return localStorage.getItem(tokenKey(campaignId));
  } catch {
    return null;
  }
}

export function saveDmToken(campaign: StoredCampaign, token: string): void {
  try {
    localStorage.setItem(tokenKey(campaign.campaignId), token);
  } catch {
    /* ditto */
  }
  const index = readIndex();
  // A save names the campaign afresh; when it was last opened is kept, not forgotten.
  const opened = campaign.lastOpenedAt ?? index.find((c) => c.campaignId === campaign.campaignId)?.lastOpenedAt;
  const saved = opened === undefined ? campaign : { ...campaign, lastOpenedAt: opened };
  writeIndex([saved, ...index.filter((c) => c.campaignId !== campaign.campaignId)]);
}

/** Entering the table as this campaign's DM: the home page offers the latest first. */
export function stampCampaignOpened(campaignId: string, now = Date.now()): void {
  const index = readIndex();
  if (!index.some((c) => c.campaignId === campaignId)) return;
  writeIndex(index.map((c) => (c.campaignId === campaignId ? { ...c, lastOpenedAt: now } : c)));
}

/** Entering the table with `token`: stamps the DM campaign or the remembered seat it is for. */
export function stampTableOpened(token: string | null, now = Date.now()): void {
  const seat = token ? tokenSeat(token) : null;
  if (!seat) return;
  if (seat.role === 'dm') stampCampaignOpened(seat.campaignId, now);
  else stampSeatOpened(seat.campaignId, now);
}

export function forgetDmToken(campaignId: string): void {
  try {
    localStorage.removeItem(tokenKey(campaignId));
  } catch {
    /* ditto */
  }
  writeIndex(readIndex().filter((c) => c.campaignId !== campaignId));
}

/** The campaigns this browser holds a DM token for that has not run out, newest first. */
export function storedCampaigns(now = Date.now()): StoredCampaign[] {
  return readIndex().filter((c) => {
    const token = getDmToken(c.campaignId);
    const exp = token ? tokenExp(token) : null;
    return exp !== null && exp > now;
  });
}

/**
 * The campaign's token, refreshed first when it has under a week left. A failed refresh keeps
 * the token it had (it still works until it runs out); null when there is none, or it is spent.
 */
export async function freshDmToken(campaignId: string, now = Date.now()): Promise<string | null> {
  const token = getDmToken(campaignId);
  const exp = token ? tokenExp(token) : null;
  if (!token || exp === null || exp <= now) return null;
  if (exp - now >= REFRESH_WITHIN_MS) return token;
  try {
    const fresh = await refreshDmToken(campaignId, token);
    const known = readIndex().find((c) => c.campaignId === campaignId);
    if (known) saveDmToken(known, fresh.token);
    return fresh.token;
  } catch {
    return token;
  }
}
