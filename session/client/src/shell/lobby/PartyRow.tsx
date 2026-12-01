// The lobby's one row of big tokens (plan 2.1 items 2 to 4): your own seat first, the other
// players, the DM's characters nobody holds, then "Make your own". Your tile carries the map
// download as a ring and turns the card into "Your seat"; a free character claims on a click.
// A seat that joins eases in, one that leaves eases out, and a status that changes fades in.

import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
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
import { arrive, depart, drawIn } from './motion';

/** 96 on a wide screen, 72 on a phone (three to a row). */
const FACE = 'size-[72px] text-xl sm:size-24 sm:text-[28px]';
const TILE = 'flex w-full min-w-0 flex-col items-center gap-2 text-center sm:w-[116px] sm:gap-2.5';
/** A tile you can click lifts a little on hover and focus, and presses in on a click. */
const BUTTON =
  'group rounded-float outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-focus transition-transform duration-150 ease-[var(--ease-enter)] enabled:hover:-translate-y-0.5 focus-visible:-translate-y-0.5 enabled:active:translate-y-0 enabled:active:scale-[0.98] motion-reduce:transform-none motion-reduce:transition-none';
const HOVER_FACE = 'transition-[border-color] duration-150 group-enabled:group-hover:border-ink group-focus-visible:border-ink';

/** A status: it fades in each time `k` changes (and the Ready tick draws itself), never on the first render. */
function Swap({ k, inline, children }: { k: string; inline?: boolean; children: ReactNode }) {
  const [first] = useState(k);
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (k === first) return;
    arrive(ref.current);
    drawIn(ref.current?.querySelector('svg') ?? null);
  }, [k, first]);
  return (
    <span ref={ref} key={k} className={inline ? undefined : 'inline-flex items-center justify-center gap-1'}>
      {children}
    </span>
  );
}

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
        strokeDasharray="100 100"
        strokeDashoffset={100 - pct}
        className="stroke-ink transition-[stroke-dashoffset] duration-500 ease-[var(--ease-enter)] motion-reduce:transition-none"
      />
    </svg>
  );
}

function Words({ name, muted, nameTestId, player, status }: { name: string; muted?: boolean; nameTestId?: string; player: ReactNode; status?: ReactNode }) {
  return (
    <span className="flex w-full min-w-0 flex-col gap-px sm:gap-0.5">
      <span className={cn('line-clamp-2 text-sm leading-tight font-medium break-words sm:text-[15px]', muted ? 'text-text-2' : 'text-text')} data-testid={nameTestId}>
        <Swap k={name} inline>
          {name}
        </Swap>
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
    <li data-testid="lobby-seat" data-ready={ready || undefined} data-morph>
      <button
        ref={ref}
        type="button"
        className={cn(TILE, BUTTON)}
        aria-label={mine ? `Your seat: ${mine.name}. Change token, sound and theme` : 'Your seat: sound and theme'}
        data-testid="lobby-you"
        onClick={onOpen}
      >
        <span className="relative">
          {mine ? (
            <>
              <span data-shared-token className="block rounded-pill">
                <TokenPortrait name={mine.name} assetId={mine.imageAssetId} ring={mine.ring} className={cn(FACE, HOVER_FACE)} />
              </span>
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
              <Swap k={mine ? load.state : 'choosing'}>{status}</Swap>
            </span>
          }
        />
      </button>
    </li>
  );
}

/**
 * Another player's seat. One that joins after the row is up eases in; one that leaves stays
 * only while it eases out, inert and without its test id, then `onGone` drops it.
 */
function SeatTile({
  seat,
  roster,
  pc,
  ready,
  joined,
  onGone,
}: {
  seat: PlayerInfo;
  roster: readonly PlayerInfo[];
  pc: TokenDef | undefined;
  ready: boolean;
  joined?: boolean;
  onGone?: (identityId: string) => void;
}) {
  const away = !seat.connected;
  const status = away ? 'away' : !pc ? 'choosing' : ready ? 'ready' : 'loading';
  const ref = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    if (joined) arrive(ref.current, 'grow');
  }, [joined]);
  const id = seat.identityId;
  useLayoutEffect(() => (onGone ? depart(ref.current, () => onGone(id)) : undefined), [onGone, id]);
  return (
    <li
      ref={ref}
      className={TILE}
      data-testid={onGone ? undefined : 'lobby-seat'}
      data-ready={ready || undefined}
      data-morph={onGone ? undefined : true}
      inert={!!onGone}
      aria-hidden={onGone ? true : undefined}
    >
      {pc ? <TokenPortrait name={pc.name} assetId={pc.imageAssetId} ring={pc.ring} className={cn(FACE, away && 'opacity-55')} /> : <EmptyFace />}
      <Words
        name={pc ? pc.name : 'No character yet'}
        muted={!pc}
        player={<PlayerLine seat={seat} pc={pc} you={false} roster={roster} />}
        status={
          <span className={STATUS}>
            <Swap k={status}>{status === 'away' ? 'Connecting…' : status === 'choosing' ? 'Choosing' : status === 'ready' ? <Ready /> : 'Loading'}</Swap>
          </span>
        }
      />
    </li>
  );
}

/** Another seat as the row shows it: here, or easing out after leaving. */
interface Shown {
  seat: PlayerInfo;
  joined: boolean;
  left: boolean;
}

/**
 * The other seats in their order, keeping one that left on screen while it eases out. A seat
 * already here when the row first shows does not ease in.
 */
function useShownSeats(others: PlayerInfo[]): { shown: Shown[]; drop: (identityId: string) => void } {
  const key = others.map((p) => p.identityId).join(' ');
  const [seen, setSeen] = useState(key);
  const [shown, setShown] = useState<Shown[]>(() => others.map((seat) => ({ seat, joined: false, left: false })));
  if (key !== seen) {
    setSeen(key);
    const here = new Map(others.map((p) => [p.identityId, p]));
    const next = shown.map((s) => {
      const now = here.get(s.seat.identityId);
      return now ? { seat: now, joined: s.joined, left: false } : { ...s, left: true };
    });
    for (const p of others) if (!shown.some((s) => s.seat.identityId === p.identityId)) next.push({ seat: p, joined: true, left: false });
    setShown(next);
  }
  const drop = useCallback((identityId: string) => setShown((list) => list.filter((s) => !(s.left && s.seat.identityId === identityId))), []);
  // Seats still here render from the live roster, so a rename or reconnect shows at once.
  const live = new Map(others.map((p) => [p.identityId, p]));
  return { shown: shown.map((s) => (s.left ? s : { ...s, seat: live.get(s.seat.identityId) ?? s.seat })), drop };
}

/** A character the DM made that no seat here holds: a click claims it while you hold none. */
function PoolTile({ def, claimable }: { def: TokenDef; claimable: boolean }) {
  const players = useRoster();
  const you = useSessionStore((s) => s.you?.identityId);
  const status = pcStatus(def, you, players);
  const open = claimable && status.kind === 'free';
  const player = status.kind === 'saved' ? `Saved for ${status.for}` : status.kind === 'taken' ? `Taken by ${status.by}` : open ? 'Free' : 'Nobody yet';
  return (
    <li data-morph>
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
  const { shown, drop } = useShownSeats(others);
  const seated = new Set(players.map((p) => p.identityId));
  const pool = pcDefs(tokens)
    .filter((d) => !d.ownerIdentityId || !seated.has(d.ownerIdentityId))
    .sort((a, b) => a.name.localeCompare(b.name));
  const mine = pcOf(tokens, you);
  const isReady = (id: string) => !!load.key && ready[id] === load.key;
  return (
    <ul className="grid grid-cols-3 gap-x-2 gap-y-[22px] sm:flex sm:flex-wrap sm:justify-center sm:gap-x-4 sm:gap-y-7" aria-label="At the table">
      {yours && <YourTile seat={yours} roster={roster} load={load} ready={isReady(yours.identityId)} onOpen={onOpenSeat} ref={seatRef} />}
      {shown.map(({ seat, joined, left }) => (
        <SeatTile
          key={seat.identityId}
          seat={seat}
          roster={roster}
          pc={pcOf(tokens, seat.identityId)}
          ready={isReady(seat.identityId)}
          joined={joined}
          onGone={left ? drop : undefined}
        />
      ))}
      {pool.map((def) => (
        <PoolTile key={def.id} def={def} claimable={!mine} />
      ))}
      {playersMakePcs && !mine && !making && (
        <li data-morph>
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
