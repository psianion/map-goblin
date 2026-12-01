// The lobby's one row of big tokens (plan 2.1 items 2 to 4): your own seat first, the other
// players, the DM's characters nobody holds, then "Make your own". Your tile carries the map
// download as a ring and opens the "Your seat" card; a free character claims on a click.

import type { ReactNode, Ref } from 'react';
import { cn, progressFraction } from '@dnd/ui';
import { Check, Pencil, Plus, UserRound } from '@dnd/ui/icons';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { TokenDef, TokensState } from '@dnd/mechanics/tokens';
import { useTableAssets } from '../../renderer/assetLoading';
import { useModuleState, useSessionStore } from '../../session/store';
import { classLevel } from '../../modules/tokens/tokenMarks';
import { LinkMark } from '../../modules/tokens/SheetMarks';
import { TokenPortrait } from '../../modules/tokens/TokenPortrait';
import { DiscordAvatar } from '../top/DiscordAvatar';
import { isGuest, withoutSupersededSeats } from '../top/roster';
import { pcDefs, pcOf, pcStatus, sendCommand, useRoster, useTable } from './lobbyState';
import type { LobbyLoad } from './loading';

/** 96 on a wide screen, 72 on a phone (three to a row). */
const FACE = 'size-[72px] text-xl sm:size-24 sm:text-[28px]';
const TILE = 'flex w-full min-w-0 flex-col items-center gap-2 text-center sm:w-[116px] sm:gap-2.5';
const BUTTON =
  'group rounded-float outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-focus enabled:active:scale-[0.98] transition-transform duration-100';
const HOVER_FACE = 'transition-[border-color] duration-150 group-enabled:group-hover:border-ink';

function EmptyFace({ children }: { children?: ReactNode }) {
  return (
    <span aria-hidden className={cn(FACE, HOVER_FACE, 'flex shrink-0 items-center justify-center rounded-pill border-[1.5px] border-dashed border-line-strong text-text-3')}>
      {children}
    </span>
  );
}

/** The map download as a ring just outside the face, filling as it comes in. */
function DownloadRing({ fraction }: { fraction: number | null }) {
  const pct = Math.round((fraction ?? 0.04) * 100);
  return (
    <svg
      aria-hidden
      viewBox="0 0 108 108"
      className="pointer-events-none absolute -rotate-90"
      style={{ left: '-9.375%', top: '-9.375%', width: '118.75%', height: '118.75%' }}
    >
      <circle cx="54" cy="54" r="51" fill="none" strokeWidth="3" className="stroke-line" />
      <circle
        cx="54"
        cy="54"
        r="51"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        pathLength={100}
        strokeDasharray={`${pct} 100`}
        className="stroke-ink transition-[stroke-dasharray] duration-300 ease-out motion-reduce:transition-none"
      />
    </svg>
  );
}

function Words({ name, muted, nameTestId, player, status }: { name: string; muted?: boolean; nameTestId?: string; player: ReactNode; status?: ReactNode }) {
  return (
    <span className="flex w-full min-w-0 flex-col gap-px sm:gap-0.5">
      <span className={cn('line-clamp-2 text-sm leading-tight font-medium break-words sm:text-[15px]', muted ? 'text-text-2' : 'text-text')} data-testid={nameTestId}>
        {name}
      </span>
      <span className="flex min-w-0 items-center justify-center gap-1 text-xs text-text-2">{player}</span>
      {status}
    </span>
  );
}

const STATUS = 'inline-flex items-center justify-center gap-1 text-xs text-text-3';

function Ready() {
  return (
    <>
      <Check aria-hidden strokeWidth={2} className="size-3.5" />
      Ready
    </>
  );
}

/** "Ola · guest · Rogue 3", the seat's Discord picture before it and the sheet link after it. */
function PlayerLine({ seat, pc, you, roster }: { seat: PlayerInfo; pc: TokenDef | undefined; you: boolean; roster: readonly PlayerInfo[] }) {
  const parts = [`${seat.name}${you ? ' (you)' : ''}`, isGuest(seat, roster) && 'guest', pc?.sheet && classLevel(pc.sheet)].filter(Boolean);
  return (
    <>
      <DiscordAvatar src={seat.discord?.avatar} className="size-4" fallback={null} />
      <span className="truncate">{parts.join(' · ')}</span>
      {pc?.sheet && <LinkMark sheet={pc.sheet} />}
    </>
  );
}

function YourTile({ seat, roster, load, ready, onOpen, ref }: { seat: PlayerInfo; roster: readonly PlayerInfo[]; load: LobbyLoad; ready: boolean; onOpen: () => void; ref: Ref<HTMLButtonElement> }) {
  const tokens = useModuleState<TokensState>('tokens');
  const fraction = progressFraction(useTableAssets((s) => s.map?.progress));
  const mine = pcOf(tokens, seat.identityId);
  const status = !mine ? (
    'Choosing'
  ) : load.state === 'ready' ? (
    <Ready />
  ) : load.state === 'failed' ? (
    'Map loads at Start'
  ) : (
    <>
      Getting the map
      {fraction !== null && <span className="font-mono tabular-nums">{Math.round(fraction * 100)}%</span>}
    </>
  );
  return (
    <li data-testid="lobby-seat" data-ready={ready || undefined}>
      <button
        ref={ref}
        type="button"
        className={cn(TILE, BUTTON)}
        aria-label={mine ? `Your seat: ${mine.name}. Change token, sound and theme` : 'Your seat: sound and theme'}
        aria-haspopup="dialog"
        data-testid="lobby-you"
        onClick={onOpen}
      >
        <span className="relative">
          {mine ? (
            <>
              <TokenPortrait name={mine.name} assetId={mine.imageAssetId} ring={mine.ring} className={cn(FACE, HOVER_FACE)} />
              {load.state === 'loading' && <DownloadRing fraction={fraction} />}
              <span aria-hidden className="absolute -right-1.5 -bottom-1.5 flex size-7 items-center justify-center rounded-pill border border-line bg-panel text-text-2 sm:-right-1 sm:-bottom-1 sm:size-[30px]">
                <Pencil strokeWidth={1.75} className="size-3.5" />
              </span>
            </>
          ) : (
            <EmptyFace>
              <UserRound strokeWidth={1.5} className="size-7" />
            </EmptyFace>
          )}
        </span>
        <Words
          name={mine ? mine.name : 'No character yet'}
          nameTestId={mine ? 'lobby-mine' : undefined}
          player={<PlayerLine seat={seat} pc={mine} you roster={roster} />}
          status={
            <span className={STATUS} role="status" aria-live="polite" data-testid="lobby-loading" data-state={load.state}>
              {status}
            </span>
          }
        />
      </button>
    </li>
  );
}

function SeatTile({ seat, roster, pc, ready }: { seat: PlayerInfo; roster: readonly PlayerInfo[]; pc: TokenDef | undefined; ready: boolean }) {
  const away = !seat.connected;
  return (
    <li className={TILE} data-testid="lobby-seat" data-ready={ready || undefined}>
      {pc ? <TokenPortrait name={pc.name} assetId={pc.imageAssetId} ring={pc.ring} className={cn(FACE, away && 'opacity-55')} /> : <EmptyFace />}
      <Words
        name={pc ? pc.name : 'No character yet'}
        muted={!pc}
        player={<PlayerLine seat={seat} pc={pc} you={false} roster={roster} />}
        status={<span className={STATUS}>{away ? 'Connecting…' : !pc ? 'Choosing' : ready ? <Ready /> : 'Loading'}</span>}
      />
    </li>
  );
}

/** A character the DM made that no seat here holds: a click claims it while you hold none. */
function PoolTile({ def, claimable }: { def: TokenDef; claimable: boolean }) {
  const players = useRoster();
  const you = useSessionStore((s) => s.you?.identityId);
  const status = pcStatus(def, you, players);
  const open = claimable && status.kind === 'free';
  const player = status.kind === 'saved' ? `Saved for ${status.for}` : status.kind === 'taken' ? `Taken by ${status.by}` : open ? 'Free' : 'Nobody yet';
  return (
    <li>
      <button
        type="button"
        disabled={!open}
        className={cn(TILE, BUTTON, !open && 'cursor-default')}
        data-testid="lobby-pc"
        data-state={status.kind}
        onClick={() => sendCommand('tokens', 'pc-claim', { defId: def.id })}
      >
        <TokenPortrait name={def.name} assetId={def.imageAssetId} ring={def.ring} className={cn(FACE, HOVER_FACE, !open && 'opacity-55')} />
        <Words
          name={def.name}
          muted={!open}
          player={player}
          status={open ? <span className={STATUS}>Click to play</span> : status.kind === 'free' ? <span className={STATUS}>Free</span> : undefined}
        />
      </button>
    </li>
  );
}

export function PartyRow({
  load,
  making,
  onMake,
  onOpenSeat,
  seatRef,
}: {
  load: LobbyLoad;
  making: boolean;
  onMake: () => void;
  onOpenSeat: () => void;
  seatRef: Ref<HTMLButtonElement>;
}) {
  const roster = useRoster();
  const you = useSessionStore((s) => s.you?.identityId);
  const tokens = useModuleState<TokensState>('tokens');
  const { ready, playersMakePcs } = useTable();
  const players = withoutSupersededSeats(roster).filter((p) => p.role === 'player');
  const yours = players.find((p) => p.identityId === you);
  const others = players.filter((p) => p.identityId !== you);
  const seated = new Set(players.map((p) => p.identityId));
  const pool = pcDefs(tokens)
    .filter((d) => !d.ownerIdentityId || !seated.has(d.ownerIdentityId))
    .sort((a, b) => a.name.localeCompare(b.name));
  const mine = pcOf(tokens, you);
  const isReady = (id: string) => !!load.key && ready[id] === load.key;
  return (
    <ul className="grid grid-cols-3 gap-x-2 gap-y-[22px] sm:flex sm:flex-wrap sm:justify-center sm:gap-x-4 sm:gap-y-7" aria-label="At the table">
      {yours && <YourTile seat={yours} roster={roster} load={load} ready={isReady(yours.identityId)} onOpen={onOpenSeat} ref={seatRef} />}
      {others.map((p) => (
        <SeatTile key={p.identityId} seat={p} roster={roster} pc={pcOf(tokens, p.identityId)} ready={isReady(p.identityId)} />
      ))}
      {pool.map((def) => (
        <PoolTile key={def.id} def={def} claimable={!mine} />
      ))}
      {playersMakePcs && !mine && !making && (
        <li>
          <button type="button" className={cn(TILE, BUTTON)} data-testid="lobby-make-own" onClick={onMake}>
            <EmptyFace>
              <Plus strokeWidth={1.5} className="size-6" />
            </EmptyFace>
            <Words name="Make your own" player="Name it, add a picture" />
          </button>
        </li>
      )}
    </ul>
  );
}
