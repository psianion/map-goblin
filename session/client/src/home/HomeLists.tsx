// The home page's own blocks: the continue card for the live game entered last, the campaigns
// this browser runs, the seats it holds, and the first visit's two halves.

import { useState, type ReactNode } from 'react';
import { Button, cn } from '@dnd/ui';
import { Plus, Server } from '@dnd/ui/icons';
import { startDiscordSignIn } from '../session/auth';
import { openTableAsDm, rejoinSeat } from './actions';
import {
  BIG_INK,
  BIG_OUTLINE,
  FOCUS,
  LIFT,
  PAGE_SERVER,
  ROW_ACTION,
  WARM,
  assetSrc,
  backdropSrc,
  campaignStatusText,
  counted,
  morphName,
  moveInPlace,
  namedDm,
  namesList,
  onAppLink,
  thumbnailSrc,
  useDmToken,
} from './look';
import { AuthedPicture, CodeForm, CopyLink, StateChip, StatusSkeleton, Tip } from './parts';
import { useAuthedPicture } from './useAuthedPicture';
import type { CampaignRow, ContinueGame, SeatRow } from './useHomeStatus';

const UNREACHABLE = 'Could not reach the game server. Try again in a moment.';

/** A button's work and what went wrong with it, shown beside it. */
function useAction(): { busy: boolean; error: string | null; act: (work: () => Promise<unknown>) => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const act = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void work().then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
  };
  return { busy, error, act };
}

/** Into the table again with the remembered seat; a server that does not answer says so. */
function useRejoin(row: SeatRow) {
  const action = useAction();
  const rejoin = () =>
    action.act(async () => {
      if ((await rejoinSeat(row)) === 'unreachable') throw new Error(UNREACHABLE);
    });
  return { ...action, rejoin };
}

const campaignHref = (campaignId: string): string => `/campaign/${encodeURIComponent(campaignId)}`;

function Alert({ children }: { children: ReactNode }) {
  return (
    <span role="alert" className="text-[12px] text-danger">
      {children}
    </span>
  );
}

/** Rows from another game server, when rows come from more than one. */
function OtherServer() {
  return (
    <Tip label="On another game server">
      <span role="img" aria-label="On another game server" tabIndex={0} data-testid="other-server" className={cn('relative z-[1] flex size-6 shrink-0 items-center justify-center rounded-key text-text-3', FOCUS)}>
        <Server aria-hidden strokeWidth={1.75} className="size-3.5" />
      </span>
    </Tip>
  );
}

function SectionHead({ id, title, count }: { id: string; title: string; count: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t border-line pt-3.5 pb-1.5">
      <h2 id={id} className="m-0 text-[13px] font-medium text-text">
        {title}
      </h2>
      <span className="font-mono text-[11px] text-text-3 tabular-nums">{count}</span>
    </div>
  );
}

// ─── Continue ───────────────────────────────────────────────

function ContinueFrame({ testId, kind, picture, children }: { testId: string; kind: string; picture: ReactNode; children: ReactNode }) {
  return (
    <section
      aria-labelledby="home-continue-title"
      data-testid={testId}
      data-kind={kind}
      className={cn('grid overflow-hidden rounded-float border border-line bg-panel shadow-sm md:grid-cols-2', LIFT)}
    >
      {picture}
      <div className="flex flex-col gap-3.5 px-8 py-7 max-sm:px-5 max-sm:py-6">{children}</div>
    </section>
  );
}

const CONTINUE_PICTURE = 'min-h-[300px] border-line max-md:min-h-[180px] max-md:border-b md:border-r';

function ContinueTitle({ children }: { children: ReactNode }) {
  return (
    <h2 id="home-continue-title" className="m-0 text-[30px] leading-[1.15] font-medium tracking-[-0.015em] break-words max-sm:text-[26px]">
      {children}
    </h2>
  );
}

function DmContinue({ row }: { row: CampaignRow }) {
  const token = useDmToken(row.mapId ? row.campaignId : null);
  const { busy, error, act } = useAction();
  const atTable = row.status.kind === 'live' ? row.status.atTable : [];
  const who = atTable.length === 0 ? 'Nobody is at the table yet.' : `${namesList(atTable)} ${atTable.length === 1 ? 'is' : 'are'} at the table.`;
  return (
    <ContinueFrame testId="home-continue" kind="dm" picture={<AuthedPicture src={thumbnailSrc(row.server, row.mapId)} token={token} className={CONTINUE_PICTURE} />}>
      <div className="flex items-center gap-2.5">
        <StateChip live>Live now</StateChip>
        <span className="text-[12px] text-text-3">You are the DM</span>
      </div>
      <ContinueTitle>{row.name}</ContinueTitle>
      <p className="m-0 text-[14px] leading-[1.55] text-text-2">
        {row.sceneName ? `Scene: ${row.sceneName}. ` : ''}
        {who}
      </p>
      {row.inviteCode && (
        <div className="flex items-baseline gap-2.5 pt-1">
          <span className="text-[12px] text-text-3">Invite code</span>
          <span className="font-mono text-[18px] tracking-[0.16em]" data-testid="home-continue-code">
            {row.inviteCode}
          </span>
        </div>
      )}
      <div className="mt-auto flex flex-wrap gap-2 pt-2">
        <Button
          type="button"
          data-testid="home-continue-open"
          {...WARM}
          disabled={busy || !row.inviteCode}
          className={BIG_INK}
          onClick={() => act(() => openTableAsDm(row, row.inviteCode!))}
        >
          Open table
        </Button>
        {row.inviteCode && <CopyLink code={row.inviteCode} label="Copy invite link" testId="home-continue-copy" className={cn(BIG_OUTLINE, 'bg-transparent')} />}
      </div>
      {error && <Alert>{error}</Alert>}
    </ContinueFrame>
  );
}

function SeatContinue({ row }: { row: SeatRow }) {
  const { busy, error, rejoin } = useRejoin(row);
  const character = row.characterName ?? row.seat.name;
  const dm = namedDm(row.dmName);
  return (
    <ContinueFrame testId="home-continue" kind="seat" picture={<AuthedPicture src={backdropSrc(row.server, row.mapId)} token={row.seat.token} className={CONTINUE_PICTURE} />}>
      <div className="flex items-center gap-2.5">
        <StateChip live>Live now</StateChip>
        <span className="text-[12px] text-text-3">You are a player</span>
      </div>
      <ContinueTitle>{row.campaignName ?? row.seat.name}</ContinueTitle>
      <div className="flex items-center gap-3">
        <SeatRing row={row} size="sm" />
        <p className="m-0 text-[14px] leading-[1.55] text-text-2">
          You play {character}.{dm ? ` ${dm} is the DM.` : ''}
          {row.sceneName ? ` Scene: ${row.sceneName}.` : ''}
        </p>
      </div>
      <div className="mt-auto flex flex-wrap gap-2 pt-2">
        <Button type="button" data-testid="home-continue-rejoin" {...WARM} disabled={busy} className={BIG_INK} onClick={rejoin}>
          {busy ? 'Rejoining…' : 'Rejoin'}
        </Button>
      </div>
      {error && <Alert>{error}</Alert>}
    </ContinueFrame>
  );
}

/** The live game this browser entered most recently, one large card. */
export function ContinueCard({ game }: { game: ContinueGame }) {
  return game.kind === 'dm' ? <DmContinue row={game.row} /> : <SeatContinue row={game.row} />;
}

// ─── Campaigns you run ──────────────────────────────────────

/** The campaign's cover when it has one, else the live scene's picture. */
function CampaignPicture({ row }: { row: CampaignRow }) {
  const token = useDmToken(row.coverAssetId || row.mapId ? row.campaignId : null);
  const src = row.coverAssetId ? assetSrc(row.server, row.coverAssetId) : thumbnailSrc(row.server, row.mapId);
  return <AuthedPicture small src={src} token={token} className="h-14 w-[76px] flex-none rounded-key border border-line" />;
}

function CampaignRowView({ row, marked }: { row: CampaignRow; marked: boolean }) {
  const { busy, error, act } = useAction();
  const status = campaignStatusText(row.status);
  const href = campaignHref(row.campaignId);
  const live = row.status.kind === 'live' && !!row.inviteCode;
  return (
    <div
      data-testid="campaign-row"
      data-campaign-id={row.campaignId}
      data-status={row.status.kind}
      data-morph={morphName(row.campaignId)}
      style={{ viewTransitionName: morphName(row.campaignId) }}
      className={cn('relative flex items-center gap-3.5 rounded-float border border-line bg-panel py-2.5 pr-3.5 pl-2.5 shadow-sm', LIFT)}
    >
      <CampaignPicture row={row} />
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <a
          href={href}
          onClick={onAppLink(href, moveInPlace)}
          className={cn('truncate rounded-key text-[14px] font-medium text-text after:absolute after:inset-0 after:rounded-float', FOCUS)}
        >
          {row.name}
        </a>
        {status === null ? <StatusSkeleton /> : <span className="text-[12px] text-text-3">{status}</span>}
        {error && <Alert>{error}</Alert>}
      </span>
      {marked && <OtherServer />}
      {live ? (
        <Button type="button" data-testid="campaign-open-table" {...WARM} disabled={busy} className={ROW_ACTION} onClick={() => act(() => openTableAsDm(row, row.inviteCode!))}>
          Open table
        </Button>
      ) : (
        <Button type="button" data-testid="campaign-host" className={ROW_ACTION} onClick={() => moveInPlace(href)}>
          Host
        </Button>
      )}
    </div>
  );
}

export function CampaignRows({ rows, manyServers }: { rows: CampaignRow[]; manyServers: boolean }) {
  return (
    <section aria-labelledby="home-run" data-testid="home-campaigns" className="flex flex-col gap-2">
      <SectionHead id="home-run" title="Campaigns you run" count={counted(rows.length, 'campaign', 'campaigns')} />
      {rows.map((row) => (
        <CampaignRowView key={row.campaignId} row={row} marked={manyServers && row.server !== PAGE_SERVER} />
      ))}
      <a
        href="/host"
        data-testid="home-new-campaign"
        onClick={onAppLink('/host')}
        className={cn('flex min-h-14 items-center gap-3 rounded-float border border-dashed border-line-strong px-3.5 text-[13px] font-medium text-text-2 hover:border-ink hover:bg-panel hover:text-text', FOCUS)}
      >
        <Plus aria-hidden strokeWidth={1.75} className="size-4" />
        New campaign
      </a>
    </section>
  );
}

// ─── Games you play in ──────────────────────────────────────

/** The character's token in its ring, or the first letter of its name while it has no picture. */
function SeatRing({ row, size }: { row: SeatRow; size: 'sm' | 'md' }) {
  const url = useAuthedPicture(assetSrc(row.server, row.characterAssetId), row.seat.token);
  const ring = row.characterRing;
  const colour = ring && /^#[0-9a-f]{6}$/i.test(ring) ? ring : undefined;
  const letter = (row.characterName ?? row.seat.name).trim().slice(0, 1).toUpperCase();
  return (
    <span
      aria-hidden
      data-testid="seat-ring"
      data-ring={ring ?? 'default'}
      style={colour ? { borderColor: colour } : undefined}
      className={cn(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-pill border-2 bg-panel-2 font-medium text-text',
        ring === 'none' ? 'border-transparent' : 'border-ink',
        size === 'md' ? 'size-12 text-[17px]' : 'size-9 text-[14px]',
      )}
    >
      {url ? <img src={url} alt="" className="size-full object-cover" /> : letter}
    </span>
  );
}

function seatStatusText(row: SeatRow): string | null {
  const plays = `You play ${row.characterName ?? row.seat.name}`;
  switch (row.status.kind) {
    case 'checking':
      return null;
    case 'live': {
      const dm = namedDm(row.dmName);
      return `Live now. ${plays}${dm ? `, ${dm} is the DM` : ''}.`;
    }
    case 'unreachable':
      return `${plays}. Could not check right now.`;
    case 'unchecked':
      return `${plays}.`;
    default:
      return `${plays}. Opens when your DM hosts.`;
  }
}

function SeatRowView({ row, marked }: { row: SeatRow; marked: boolean }) {
  const { busy, error, rejoin } = useRejoin(row);
  const status = seatStatusText(row);
  // A seat not known to be ended keeps Rejoin: it still works once its server answers.
  const canRejoin = row.status.kind === 'live' || row.status.kind === 'unreachable' || row.status.kind === 'unchecked';
  return (
    <div data-testid="seat-row" data-campaign-id={row.campaignId} data-status={row.status.kind} className="flex items-center gap-3.5 rounded-float border border-line bg-panel px-3.5 py-2.5 shadow-sm">
      <SeatRing row={row} size="md" />
      <span className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <strong className="truncate text-[14px] font-medium text-text">{row.campaignName ?? row.seat.name}</strong>
        {status === null ? <StatusSkeleton /> : <span className="text-[12px] text-text-3">{status}</span>}
        {error && <Alert>{error}</Alert>}
      </span>
      {marked && <OtherServer />}
      {canRejoin && (
        <Button type="button" data-testid="seat-rejoin" {...WARM} disabled={busy} className={ROW_ACTION} onClick={rejoin}>
          {busy ? 'Rejoining…' : 'Rejoin'}
        </Button>
      )}
    </div>
  );
}

export function SeatRows({ rows, manyServers }: { rows: SeatRow[]; manyServers: boolean }) {
  return (
    <section aria-labelledby="home-play" data-testid="home-seats" className="flex flex-col gap-2">
      <SectionHead id="home-play" title="Games you play in" count={counted(rows.length, 'seat', 'seats')} />
      {rows.map((row) => (
        <SeatRowView key={row.campaignId} row={row} marked={manyServers && row.server !== PAGE_SERVER} />
      ))}
      {rows.length === 0 && (
        <p className="m-0 rounded-float border border-dashed border-line-strong px-3.5 py-4 text-[13px] leading-[1.5] text-text-2">
          Games you join on this browser show up here.
        </p>
      )}
      <p className="m-0 mt-1.5 text-[12px] leading-[1.5] text-text-3">A seat stays on this browser for 30 days after you last sat in it.</p>
    </section>
  );
}

// ─── First visit ────────────────────────────────────────────

export function FirstVisit({ discord }: { discord: boolean }) {
  return (
    <>
      <section data-testid="home-first-visit" className="grid overflow-hidden rounded-float border border-line bg-panel shadow-sm md:grid-cols-2">
        <div className="flex flex-col gap-[18px] border-line p-8 max-md:border-b max-sm:p-5 md:border-r">
          <div>
            <h2 className="m-0 text-[24px] leading-[1.2] font-medium tracking-[-0.01em]">Join a game</h2>
            <p className="mt-1.5 mb-0 text-[14px] leading-[1.55] text-text-2">Type the six-character code your DM shared.</p>
          </div>
          <CodeForm large />
        </div>
        <div className="flex flex-col gap-[18px] p-8 max-sm:p-5">
          <div>
            <h2 className="m-0 text-[24px] leading-[1.2] font-medium tracking-[-0.01em]">Host a game</h2>
            <p className="mt-1.5 mb-0 text-[14px] leading-[1.55] text-text-2">Publish a map from the canvas or bring a .ggvtt file, then share the code.</p>
          </div>
          <div className="mt-auto flex flex-wrap gap-2">
            {discord && (
              <Button type="button" data-testid="home-host-discord" className={cn(BIG_OUTLINE, 'h-14 px-[22px] text-[15px]')} onClick={() => startDiscordSignIn({ dm: true })}>
                Sign in with Discord
              </Button>
            )}
            <a href="/host" data-testid="home-host-pass" onClick={onAppLink('/host')} className={cn(BIG_OUTLINE, 'inline-flex h-14 items-center px-[22px] text-[15px]')}>
              Use the host pass
            </a>
          </div>
        </div>
      </section>

      <section aria-labelledby="home-yours" data-testid="home-yours" className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-4 border-t border-line pt-3.5">
          <h2 id="home-yours" className="m-0 text-[13px] font-medium text-text">
            Your games
          </h2>
          <span className="font-mono text-[11px] text-text-3">0 games</span>
        </div>
        <div aria-hidden className="grid gap-3 md:grid-cols-2">
          <span className="h-[76px] rounded-float border border-dashed border-line-strong" />
          <span className="h-[76px] rounded-float border border-dashed border-line-strong max-md:hidden" />
        </div>
        <p className="m-0 max-w-[60ch] text-[13px] leading-[1.55] text-text-2">
          Nothing here yet. Games you join or host on this browser show up here, so next time you are one click from your seat.
        </p>
      </section>
    </>
  );
}
