import { Suspense, lazy } from 'react';
import { matchRoute, usePath, useSearch } from './router';
import Home from './pages/Home';
import HostSetup from './pages/HostSetup';
import { loadJoinPage, loadReplayPage, loadSound, loadTablePage, startRouteChunks } from './pages/routeChunks';
import { useSessionStore } from './session/store';
import { TableUpdatedCard } from './shell/TableUpdatedCard';

// The pages that draw the game, and the table's sound, are chunks of their own: the home page
// never loads the renderer. A direct load of one of them starts its chunks here, as the app's
// code first runs, not once React has rendered.
startRouteChunks(window.location.pathname);

const GameTable = lazy(loadTablePage);
const JoinSession = lazy(loadJoinPage);
// Its own chunk: the live table never loads the replay player.
const Replay = lazy(loadReplayPage);
const SoundDirector = lazy(() => loadSound().then((m) => ({ default: m.SoundDirector })));

function Page() {
  const route = matchRoute(usePath());
  // Which evening of a recording; the latest when the address names none.
  const sitting = Number(new URLSearchParams(useSearch()).get('sitting')) || undefined;

  switch (route.name) {
    case 'host':
      return <HostSetup />;
    case 'join':
      return (
        <Suspense fallback={null}>
          {/* Remount on a different code so the link's code is re-resolved. */}
          <JoinSession key={route.code} code={route.code} />
        </Suspense>
      );
    case 'table':
      return (
        <Suspense fallback={null}>
          <GameTable />
        </Suspense>
      );
    case 'replay':
      return (
        <Suspense fallback={null}>
          <Replay key={`${route.sessionId}:${sitting}`} sessionId={route.sessionId} sitting={sitting} />
        </Suspense>
      );
    case 'watch':
      return (
        <Suspense fallback={null}>
          <Replay key={route.shareKey} shareKey={route.shareKey} />
        </Suspense>
      );
    case 'campaign':
      // The same element as the home page's, so the page stays mounted and the row opens in place.
      return <Home campaignId={route.campaignId} />;
    default:
      return <Home campaignId={null} />;
  }
}

/**
 * Table sound runs wherever a table can be: on the pages that lead to one or show one, and from
 * the moment this tab holds a seat's socket, wherever it is (the home page's Rejoin connects
 * before it moves to the table).
 */
function Sound() {
  const route = matchRoute(usePath()).name;
  const seated = useSessionStore((s) => s.token !== null);
  if (!seated && route !== 'table' && route !== 'join' && route !== 'replay' && route !== 'watch') return null;
  return (
    <Suspense fallback={null}>
      <SoundDirector />
    </Suspense>
  );
}

/** Every page, and the card that stops any of them once the server has moved on (12.2). */
export default function App() {
  return (
    <>
      <Page />
      <TableUpdatedCard />
      <Sound />
    </>
  );
}
