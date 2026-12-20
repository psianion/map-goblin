import { useEffect, useRef, useState } from 'react';
import { cn } from '@dnd/ui';
import { CampaignRows, ContinueCard, FirstVisit, SeatRows } from '../home/HomeLists';
import { DOTS, useDiscordSignIn } from '../home/look';
import { OpenedCampaign } from '../home/OpenedCampaign';
import { BackHome, CodeForm, HomeFooter, ThemeToggle } from '../home/parts';
import { useHomeStatus, type CampaignRow } from '../home/useHomeStatus';
import { warmTable } from './routeChunks';

/** The row with the cover its DM set or removed on this page since its server last answered. */
function withCover(row: CampaignRow, covers: ReadonlyMap<string, string | null>): CampaignRow {
  return covers.has(row.campaignId) ? { ...row, coverAssetId: covers.get(row.campaignId) ?? undefined } : row;
}

function Title({ line }: { line: string }) {
  return (
    <div className="min-w-0">
      <h1 className="m-0 text-[length:clamp(40px,3.4vw_+_14px,56px)] leading-[1.1] font-normal tracking-[-0.025em] text-balance text-text">
        Good Goblin <em>Table</em>
      </h1>
      <p className="mt-3 mb-0 max-w-[44ch] text-[15px] leading-[1.55] text-pretty text-text-2">{line}</p>
    </div>
  );
}

/**
 * The table's home: what this browser remembers, painted at once and filled in as each game
 * server answers. "Resume first": the live game entered last as one large card, then the
 * campaigns this browser runs and the seats it holds. Nothing remembered is the first visit.
 * `campaignId` opens one campaign in place, the row growing into its card.
 */
export default function Home({ campaignId }: { campaignId: string | null }) {
  const home = useHomeStatus();
  const [removedSeats, setRemovedSeats] = useState<ReadonlySet<string>>(new Set());
  const [covers, setCovers] = useState<ReadonlyMap<string, string | null>>(new Map());
  const campaigns = covers.size === 0 ? home.campaigns : home.campaigns.map((row) => withCover(row, covers));
  const discord = useDiscordSignIn();
  const page = useRef<HTMLDivElement>(null);

  // Opening a campaign, or coming back from one, starts at the top.
  useEffect(() => {
    page.current?.scrollTo?.({ top: 0 });
  }, [campaignId]);

  // Once the page has painted and the browser is idle, the table's chunks come down, so Open
  // table and Rejoin never wait on them. A first visit has neither, and leaves them be.
  const hasGames = !home.nothingRemembered || campaignId !== null;
  useEffect(() => {
    if (!hasGames) return;
    const idle = window.requestIdleCallback;
    if (typeof idle === 'function') {
      const id = idle(warmTable, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = setTimeout(warmTable, 500);
    return () => clearTimeout(id);
  }, [hasGames]);

  let body;
  if (campaignId) {
    body = (
      <div className="flex flex-col gap-5">
        <div className="flex items-center justify-between gap-4">
          <BackHome />
          <ThemeToggle />
        </div>
        <OpenedCampaign
          key={campaignId}
          campaignId={campaignId}
          row={campaigns.find((c) => c.campaignId === campaignId) ?? null}
          removed={removedSeats}
          onSeatRemoved={(id) => setRemovedSeats((was) => new Set(was).add(id))}
          onCoverChanged={(id) => setCovers((was) => new Map(was).set(campaignId, id))}
        />
      </div>
    );
  } else if (home.nothingRemembered) {
    body = (
      <>
        <header className="flex items-start justify-between gap-6">
          <Title line="One map, one table, everyone looking at it." />
          <ThemeToggle />
        </header>
        <FirstVisit discord={discord} />
        <HomeFooter firstVisit discord={discord} />
      </>
    );
  } else {
    body = (
      <>
        <header className="flex flex-wrap items-end justify-between gap-6">
          <Title line="Pick up the game you left, or start a new one." />
          <div className="flex items-end gap-2">
            <CodeForm />
            <ThemeToggle />
          </div>
        </header>
        {home.continueGame && <ContinueCard game={home.continueGame} />}
        <div className="grid items-start gap-10 md:grid-cols-2">
          <CampaignRows rows={campaigns} manyServers={home.manyServers} />
          <SeatRows rows={home.seats} manyServers={home.manyServers} />
        </div>
        <HomeFooter firstVisit={false} discord={discord} />
      </>
    );
  }

  return (
    <div ref={page} data-page="home" className={cn('h-full overflow-y-auto font-sans text-text antialiased', DOTS)}>
      <div
        className={cn(
          'mx-auto flex max-w-[1056px] flex-col px-8 max-sm:px-4',
          campaignId ? 'pt-12 pb-[72px] max-sm:pt-6 max-sm:pb-12' : 'gap-11 pt-16 pb-20 max-sm:gap-8 max-sm:pt-10 max-sm:pb-14',
        )}
      >
        {body}
      </div>
    </div>
  );
}
