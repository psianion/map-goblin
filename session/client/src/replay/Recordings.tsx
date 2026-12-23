import { useEffect, useState } from 'react';
import { Caption } from '@dnd/ui';
import { endpoints } from '../endpoints';
import { navigate } from '../router';
import { ran, replayPath, sittingDate, type Sitting } from './sittings';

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
  /** Its evenings, where something happened. Absent from an older server. */
  sittings?: Sitting[];
}

interface Line {
  href: string;
  firstAt: number;
  playedMs: number;
  live: boolean;
}

/** One line per evening; a record from an older server is one line. */
const linesOf = (r: Recording): Line[] =>
  r.sittings?.map((s, i, all) => ({
    href: replayPath(r.sessionId, s.n),
    firstAt: s.firstAt,
    playedMs: s.playedMs,
    live: r.active && i === all.length - 1,
  })) ?? [{ href: replayPath(r.sessionId), firstAt: r.firstAt, playedMs: r.playedMs ?? r.lastAt - r.firstAt, live: r.active }];

/**
 * The host page's recordings (session-replay plan §5.5): one line per evening played in the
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

  const lines = list.flatMap(linesOf).sort((a, b) => b.firstAt - a.firstAt);
  if (lines.length === 0) return null;
  return (
    <section className="flex flex-col gap-1 px-1" data-testid="host-recordings">
      <Caption>Recordings</Caption>
      <ul className="flex flex-col">
        {lines.map((line) => (
          <li key={line.href}>
            <a
              href={line.href}
              data-testid="host-recording"
              className="-mx-2 flex items-center gap-3 rounded-control px-2 py-1.5 text-xs hover:bg-panel-2"
              onClick={(e) => {
                e.preventDefault();
                navigate(line.href);
              }}
            >
              <span className="min-w-[108px] text-text">{sittingDate(line.firstAt)}</span>
              <span className="font-mono text-text-3">{ran(line.playedMs)}</span>
              {line.live && <span className="rounded-pill border border-line px-2 py-px text-text-2">live</span>}
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
