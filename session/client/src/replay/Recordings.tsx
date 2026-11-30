import { useEffect, useState } from 'react';
import { Caption } from '@dnd/ui';
import { endpoints } from '../endpoints';
import { navigate } from '../router';

/** One line of `GET /api/campaigns/:id/records`. */
interface Recording {
  sessionId: string;
  createdAt: number;
  active: boolean;
  rows: number;
  firstAt: number;
  lastAt: number;
  /** How long the table was in play: not the setup, the lobby or a pause. Absent from an older server. */
  playedMs?: number;
}

/** How long a session was played, in the words a person says it. */
function ran(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  const rest = min % 60;
  return rest === 0 ? `${Math.floor(min / 60)} h` : `${Math.floor(min / 60)} h ${rest} min`;
}

/**
 * The host page's recordings (session-replay plan §5.5): one line per recorded session of the
 * campaign, newest first, each opening its replay. Nothing at all while there are none, or
 * while the server will not say.
 */
export function Recordings({ campaignId, token }: { campaignId: string; token: string }) {
  const [list, setList] = useState<Recording[]>([]);

  useEffect(() => {
    let live = true;
    fetch(`${endpoints.httpBase}/api/campaigns/${encodeURIComponent(campaignId)}/records`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((res) => (res.ok ? (res.json() as Promise<unknown>) : []))
      .then((body) => {
        if (live) setList(Array.isArray(body) ? (body as Recording[]) : []);
      })
      .catch(() => {
        if (live) setList([]);
      });
    return () => {
      live = false;
    };
  }, [campaignId, token]);

  if (list.length === 0) return null;
  return (
    <section className="flex flex-col gap-1 px-1" data-testid="host-recordings">
      <Caption>Recordings</Caption>
      <ul className="flex flex-col">
        {list.map((r) => (
          <li key={r.sessionId}>
            <a
              href={`/replay/${encodeURIComponent(r.sessionId)}`}
              data-testid="host-recording"
              className="-mx-2 flex items-center gap-3 rounded-control px-2 py-1.5 text-xs hover:bg-panel-2"
              onClick={(e) => {
                e.preventDefault();
                navigate(`/replay/${encodeURIComponent(r.sessionId)}`);
              }}
            >
              <span className="text-text">
                {new Date(r.firstAt).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
              </span>
              <span className="font-mono text-text-3">{ran(r.playedMs ?? r.lastAt - r.firstAt)}</span>
              {r.active && <span className="rounded-pill border border-line px-2 py-px text-text-2">live</span>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
