// What the table's home, opened campaign, host and join pages share besides components: the
// classes of their look (on the shared tokens only), the picture addresses, the move into a
// campaign in place, and the wording helpers.

import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { cn } from '@dnd/ui';
import { endpoints } from '../endpoints';
import { warmTable } from '../pages/routeChunks';
import { navigate } from '../router';
import { discordSignInEnabled } from '../session/auth';
import { freshDmToken } from '../session/dmTokens';
import type { HomeRowStatus } from './useHomeStatus';

/** The desk's dot grid: 1px dots every 20px, offset half a step. */
export const DOTS = 'bg-bg bg-[radial-gradient(circle,var(--dot)_1px,transparent_1.6px)] bg-[length:20px_20px] bg-[position:10px_10px]';

/** The same grid at half the step, for small pictures. */
export const SMALL_DOTS = 'bg-bg bg-[radial-gradient(circle,var(--dot)_1px,transparent_1.6px)] bg-[length:10px_10px] bg-[position:5px_5px]';

/** The home pages' focus ring: 2px of ink, 2 off the edge. */
export const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink';

/** A card that lifts a little under the pointer. */
export const LIFT =
  'transition-[transform,border-color,box-shadow] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:-translate-y-0.5 hover:border-line-strong hover:shadow motion-reduce:transition-none motion-reduce:hover:translate-y-0';

const PRESS = 'active:scale-[0.98] motion-reduce:active:scale-100';

/** Page-scale buttons: 44 tall, 14 type. */
export const BIG_INK = cn('h-11 rounded-control border-0 bg-ink px-[22px] text-[14px] font-medium text-on-ink hover:bg-ink-hover', PRESS, FOCUS);
export const BIG_OUTLINE = cn('h-11 rounded-control border border-line-strong bg-panel px-[18px] text-[14px] font-medium text-text hover:bg-panel-2', PRESS, FOCUS);

/** The action at the end of a row: 36 tall, 13 type, above the row's own link. */
export const ROW_ACTION = cn(
  'relative z-[1] h-9 shrink-0 rounded-control border border-line-strong bg-panel px-3.5 text-[13px] font-medium text-text hover:bg-panel-2',
  PRESS,
  FOCUS,
);

/** On a button that goes to the table: its chunks start down as it is pressed or reached, before the click. */
export const WARM = { onPointerDown: warmTable, onFocus: warmTable } as const;

/** The server this page was loaded from, before any flow points `endpoints` elsewhere. */
export const PAGE_SERVER = endpoints.httpBase;

/** The scene picture a DM may see, by map id. */
export const thumbnailSrc = (server: string, mapId: string | undefined): string | null =>
  mapId ? `${server}/api/maps/${encodeURIComponent(mapId)}/thumbnail` : null;

/** The scene picture a player may see, by map id. */
export const backdropSrc = (server: string, mapId: string | undefined): string | null =>
  mapId ? `${server}/api/maps/${encodeURIComponent(mapId)}/backdrop` : null;

/** A seat's character picture, by asset id. */
export const assetSrc = (server: string, assetId: string | undefined): string | null =>
  assetId ? `${server}/api/assets/${encodeURIComponent(assetId)}` : null;

/** The DM token for a campaign, refreshed when it is near its end; null while it loads or when there is none. */
export function useDmToken(campaignId: string | null): string | null {
  const [held, setHeld] = useState<{ campaignId: string; token: string | null } | null>(null);
  useEffect(() => {
    if (!campaignId) return;
    let live = true;
    void freshDmToken(campaignId).then((token) => {
      if (live) setHeld({ campaignId, token });
    });
    return () => {
      live = false;
    };
  }, [campaignId]);
  return held && held.campaignId === campaignId ? held.token : null;
}

/** Whether this server signs DMs in with Discord; false until it says so. */
export function useDiscordSignIn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void discordSignInEnabled().then((yes) => {
      if (live) setOn(yes);
    });
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** The name a campaign's row and its opened card share, so one grows into the other. */
export const morphName = (campaignId: string): string => `campaign-${campaignId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

type Transitioning = Document & { startViewTransition?: (update: () => void) => unknown };

const stillMotion = (): boolean => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The browser draws the move between a row and its opened card itself. */
export const canMorph = (): boolean =>
  typeof document !== 'undefined' && typeof (document as Transitioning).startViewTransition === 'function' && !stillMotion();

/**
 * Between the home page and a campaign opened in place: where the browser can, the row and the
 * card it opens into are one element moving, and the rest of the page fades across.
 */
export function moveInPlace(to: string): void {
  if (!canMorph()) {
    navigate(to);
    return;
  }
  (document as Transitioning).startViewTransition!(() => flushSync(() => navigate(to)));
}

/**
 * Where the browser cannot draw the move, the opened card still arrives: a short fade and
 * settle, none at all under reduced motion.
 */
export function settleIn(el: HTMLElement | null): void {
  if (!el || canMorph() || stillMotion() || typeof el.animate !== 'function') return;
  el.animate(
    [
      { opacity: 0, transform: 'translateY(6px) scale(0.99)' },
      { opacity: 1, transform: 'none' },
    ],
    { duration: 180, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
  );
}

/** A scene the canvas named for a campaign about to open, picked once the campaign's scenes load. */
let pending: { campaignId: string; sceneId: string } | null = null;

/** To a campaign opened in place, with `sceneId` picked on it (the canvas's handoff). */
export function openCampaign(campaignId: string, sceneId?: string): void {
  pending = sceneId ? { campaignId, sceneId } : null;
  navigate(`/campaign/${encodeURIComponent(campaignId)}`);
}

/** The scene to pick on this campaign when it opens; kept until `pickedPendingScene`. */
export const pendingScene = (campaignId: string): string | null => (pending?.campaignId === campaignId ? pending.sceneId : null);

export function pickedPendingScene(): void {
  pending = null;
}

/** "1 campaign", "3 seats". */
export const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The DM's name worth saying: none when it is missing or only the default "DM". */
export function namedDm(name: string | undefined): string | null {
  const trimmed = name?.trim();
  return trimmed && trimmed.toLowerCase() !== 'dm' ? trimmed : null;
}

/** "Pim", "Pim and Ana", "Pim, Ana and Kit". */
export function namesList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "Played today", "Played 3 days ago", "Played last month". */
export function playedAgo(at: number, now = Date.now()): string {
  const days = Math.floor((now - at) / (24 * 60 * 60 * 1000));
  if (days <= 0) return 'Played today';
  if (days === 1) return 'Played yesterday';
  if (days < 30) return `Played ${days} days ago`;
  const months = Math.floor(days / 30);
  if (months === 1) return 'Played last month';
  if (months < 12) return `Played ${months} months ago`;
  return 'Played over a year ago';
}

/** A campaign row's status line; null while its server has not answered. */
export function campaignStatusText(status: HomeRowStatus): string | null {
  switch (status.kind) {
    case 'checking':
      return null;
    case 'live':
      return `Live now, ${status.atTable.length} at the table`;
    case 'not-started':
    case 'ended':
      return 'Not started';
    case 'played':
      return playedAgo(status.lastPlayedAt);
    case 'unreachable':
      return 'Could not check right now';
    case 'unchecked':
      return 'Not checked';
  }
}

/** A link inside the app: a plain click moves without a page load; a modified one opens as usual. */
export function onAppLink(to: string, go: (to: string) => void = navigate) {
  return (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; button: number; preventDefault: () => void }) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    go(to);
  };
}
