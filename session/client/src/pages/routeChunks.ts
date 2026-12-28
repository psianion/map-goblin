// The pages that bring the game renderer and Pixi with them, each fetched once, so the home
// page's chunk never carries them. A direct load of one of those pages starts its download as
// the app's code first runs, before React renders; the home page warms the table's once it is
// idle and again as Open table or Rejoin is pressed, so the press never waits on it.

import { matchRoute } from '../router';

type Loader<T> = () => Promise<T>;

/** One fetch per chunk; a failed one is asked for again next time. */
function once<T>(load: Loader<T>): Loader<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((err: unknown) => {
      pending = null;
      throw err;
    });
    return pending;
  };
}

/**
 * The scene-graph probe the browser specs read (`window.__testProbe`). It reaches the renderer,
 * so it comes with the pages that draw a scene instead of with the app.
 */
const loadProbe = once(() => import('../testProbe').then((m) => m.installTestProbe()));

export const loadTablePage = once(() => {
  void loadProbe().catch(() => {});
  return import('./GameTable');
});

export const loadReplayPage = once(() => {
  void loadProbe().catch(() => {});
  return import('./Replay');
});

export const loadJoinPage = once(() => import('./JoinSession'));

/** The table's sound director: it reads the table's pack loading, which sits with the renderer. */
export const loadSound = once(() => import('../modules/sound/SoundDirector'));

/** What a seat runs between sitting down and the table: the map's download, started early. */
export const loadJoinPrep = once(() => import('../session/prepareTableForJoin'));

/** The table and its sound, ahead of a press that goes to the table. Failures wait for the real load. */
export function warmTable(): void {
  void loadTablePage().catch(() => {});
  void loadSound().catch(() => {});
  void loadJoinPrep().catch(() => {});
}

/** A direct load or refresh of a page that needs the renderer: its chunks start now. */
export function startRouteChunks(pathname: string): void {
  const route = matchRoute(pathname).name;
  if (route === 'table') {
    warmTable();
  } else if (route === 'join') {
    void loadJoinPage().catch(() => {});
    // Where the join page leads, fetched beside it.
    warmTable();
  } else if (route === 'replay' || route === 'watch') {
    void loadReplayPage().catch(() => {});
    void loadSound().catch(() => {});
  }
}
