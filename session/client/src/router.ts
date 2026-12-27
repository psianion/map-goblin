import { useSyncExternalStore } from 'react';

// ponytail: ~20 lines of History API instead of react-router. Seven flat routes,
// three params, no loaders/nested layouts/blockers. Swap in react-router
// the day any of those appear.

function subscribe(onChange: () => void): () => void {
  window.addEventListener('popstate', onChange);
  return () => window.removeEventListener('popstate', onChange);
}

export function usePath(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.pathname,
    () => '/',
  );
}

export function useSearch(): string {
  return useSyncExternalStore(
    subscribe,
    () => window.location.search,
    () => '',
  );
}

/** This page's query as the next page takes it: all but the replay's own `sitting`. */
function carriedSearch(): string {
  if (!new URLSearchParams(window.location.search).has('sitting')) return window.location.search;
  const kept = new URLSearchParams(window.location.search);
  kept.delete('sitting');
  return kept.size > 0 ? `?${kept}` : '';
}

export function navigate(to: string): void {
  // Preserve the query string (e.g. e2e helpers' ?e2e=1) — a bare-path pushState
  // drops it before the table route mounts and creates the Pixi engine.
  window.history.pushState(null, '', to.includes('?') ? to : to + carriedSearch());
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export type Route =
  | { name: 'home' }
  /** A campaign opened in place on the home page. */
  | { name: 'campaign'; campaignId: string }
  | { name: 'host' }
  | { name: 'join'; code?: string }
  | { name: 'table' }
  | { name: 'replay'; sessionId: string }
  /** A night the DM shared: the players' cut, for anybody who has the key. */
  | { name: 'watch'; shareKey: string };

export function matchRoute(pathname: string): Route {
  const join = /^\/join(?:\/([^/]+))?\/?$/.exec(pathname);
  if (join) return { name: 'join', code: join[1] };
  const replay = /^\/replay\/([^/]+)\/?$/.exec(pathname);
  if (replay) return { name: 'replay', sessionId: decodeURIComponent(replay[1]!) };
  const watch = /^\/watch\/([^/]+)\/?$/.exec(pathname);
  if (watch) return { name: 'watch', shareKey: decodeURIComponent(watch[1]!) };
  const campaign = /^\/campaign\/([^/]+)\/?$/.exec(pathname);
  if (campaign) return { name: 'campaign', campaignId: decodeURIComponent(campaign[1]!) };
  if (/^\/host\/?$/.test(pathname)) return { name: 'host' };
  if (/^\/table\/?$/.test(pathname)) return { name: 'table' };
  return { name: 'home' };
}
