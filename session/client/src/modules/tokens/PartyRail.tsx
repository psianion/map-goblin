// The party rail (plan 6): a column of portraits under the right column's tab buttons, hit
// points as a ring, a pill on hover or focus, and for the DM a card on click. The pill and the
// card sit in their own layer beside the rail, so the rail can scroll without clipping them.
// Geometry is the mock's (`ring`, `marks`, `discInner`); every length that follows the chrome
// around it (the tab column above, the dock or the zoom pill below, an open sheet beside) is
// measured and written straight to the node, as the token card's `useBeside` does.

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { Check, Crown, Dice5, ExternalLink, EyeOff, LocateFixed, MapPinPlus, SlidersHorizontal, UserRoundPlus } from '@dnd/ui/icons';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { RollsState } from '@dnd/mechanics/rolls';
import { speedOf, type Token, type TokensState } from '@dnd/mechanics/tokens';
import { frameWorldPoint } from '../../renderer/camera';
import { useModuleState, useRole, useSessionStore } from '../../session/store';
import { liveSceneKey, useRoster, useTable } from '../../shell/lobby/lobbyState';
import { openSheet, useSheet } from '../../shell/sheets/registry';
import { seatColour } from '../../shell/seatColour';
import { isGuest } from '../../shell/top/roster';
import { useCombatBar } from '../initiative/useCombatBar';
import { askSeatForRoll } from '../rolls/dice';
import { RollBadge, RollPill } from '../rolls/RollPill';
import { useSeatPill, type Pill, type PillSeat } from '../rolls/rollPills';
import { prefersReducedMotion } from '../../session/motion';
import { useTableShell } from '../../shell/tableShell';
import { BADGE_ICON } from './badgeIcons';
import { CardAction, ConditionsSection, HeadText, HpShort, HpSection, LightSection, Sec, SpeedSection } from './cardParts';
import { useTokenInteraction } from './drag';
import { pickCombatant } from './opener';
import {
  ABILITY_ORDER,
  classLine,
  fightRail,
  railEntries,
  railMarks,
  railSubject,
  ringArcs,
  seatRolls,
  seenWords,
  signedText,
  since,
  type FightSeat,
  type RailEntry,
} from './railData';
import { railMotion } from './railMotion';
import { sendTokens } from './play';
import { DEFAULT_LIGHT } from './sight';
import { ConditionMarks, Mark, RowButton } from './SheetMarks';
import { badgeTip, deathSavesOf, deathSaveTip, isDown, overflowTip } from './tokenMarks';
import { TokenPortrait } from './TokenPortrait';
import { ringHex } from './TokenRenderer';
import { openTokensTab } from './tokensTabState';
import { useEnter } from './useEnter';

/** Where the tab column's centre sits from the right edge (`right-3`, `w-11`): the rail centres under it. */
const COLUMN_CENTRE = 12 + 22;
/** The scroller's own room around the discs, so the marks that stick out are not clipped. */
const PAD = 8;
/** The sheet in the right column: `right-16`, `w-80`; the pill and card open clear of it. */
const SHEET_EDGE = 64 + 320 + 8;
const GAP = 10;
/** Between the pill and the card, and between the card and the dock under it. */
const CARD_GAP = 6;
const ABOVE_DOCK_REM = 0.75;
/** From the top edge to the chrome's second row: a card that opens upward stops there. */
const UNDER_TOP_BAR_REM = 4.25;
/** Less room than this under a portrait, and its card opens upward when there is more above. */
const SHORT = 160;
/** How deep the card's bottom fades while there is more under it. */
const CARD_FADE = 36;
/** The hairline between the fight and the rest. */
const RULE_KEY = 'rail:rule';

const hpWords = (e: RailEntry): string => {
  const t = railSubject(e);
  return t?.hp ? `${t.hp.current} of ${t.hp.max} hit points` : '';
};

/** The disc: plate, the hit point ring, the portrait and the marks a seat reads without opening anything. */
function Disc({ entry, d, showHp, you }: { entry: RailEntry; d: number; showHp: boolean; you: boolean }) {
  const t = railSubject(entry);
  const away = !!entry.seat && !entry.seat.connected;
  const empty = !t;
  const offMap = !empty && !entry.token;
  const arcs = showHp && t ? ringArcs(t) : null;
  const down = showHp && !!t && isDown(t);
  const { shown, more } = t ? railMarks(showHp ? t : { ...t, hp: undefined }) : { shown: [], more: [] };
  const saves = showHp && t ? deathSavesOf(t) : null;
  const markBox = cn('-mr-[5px] flex items-center justify-center rounded-pill border border-line-strong bg-panel text-text', d > 50 ? 'size-[19px]' : 'size-4');
  return (
    <>
      <svg viewBox="0 0 60 60" aria-hidden className="absolute inset-0 size-full overflow-visible">
        <circle cx="30" cy="30" r="27.5" strokeWidth="1" strokeDasharray={empty || offMap ? '4 4' : undefined} className={cn('fill-panel', empty || offMap ? 'stroke-line-strong' : 'stroke-line')} />
        {arcs && (
          <>
            <circle cx="30" cy="30" r="24.5" strokeWidth="3" strokeDasharray={away ? '3 4' : undefined} className="fill-none stroke-panel-3" />
            <circle
              cx="30"
              cy="30"
              r="24.5"
              strokeWidth="3"
              strokeLinecap="round"
              strokeDasharray={arcs.arc}
              strokeOpacity={arcs.empty ? 0 : undefined}
              transform="rotate(-90 30 30)"
              data-testid="rail-arc"
              data-danger={arcs.danger || undefined}
              className={cn('fill-none transition-[stroke-dasharray,stroke] duration-500 ease-out motion-reduce:transition-none', arcs.danger ? 'stroke-danger' : 'stroke-text-2')}
            />
            {arcs.temp && (
              <circle cx="30" cy="30" r="29" strokeWidth="1.6" strokeLinecap="round" strokeDasharray={arcs.temp} transform="rotate(-90 30 30)" data-testid="rail-temp" className="fill-none stroke-text-3" />
            )}
          </>
        )}
      </svg>
      {empty ? (
        <span className="absolute inset-[15%] flex items-center justify-center text-text-3">
          <UserRoundPlus aria-hidden strokeWidth={1.75} className="size-4" />
        </span>
      ) : (
        <TokenPortrait
          name={t.name}
          assetId={t.imageAssetId}
          ring={ringHex(t)}
          className={cn(
            'absolute inset-[15%] text-xs font-semibold transition-transform duration-100 group-active/disc:scale-[.96]',
            away && 'opacity-[.45] grayscale',
            down && 'brightness-75 grayscale',
            offMap && 'opacity-50',
          )}
        />
      )}
      {(shown.length > 0 || more.length > 0) && t && (
        <span className="absolute -bottom-[3px] -left-[5px] z-[4] flex" data-testid="rail-marks">
          {shown.map((key) => {
            const Icon = BADGE_ICON[key];
            return (
              <Mark key={key} words={badgeTip(key, t)} className={markBox}>
                <Icon aria-hidden strokeWidth={2} className="size-[11px]" />
              </Mark>
            );
          })}
          {more.length > 0 && (
            <Mark words={overflowTip(more, t)} className={cn(markBox, 'font-mono text-[9px] font-medium')}>
              +{more.length}
            </Mark>
          )}
        </span>
      )}
      {saves && (
        <Mark words={deathSaveTip(saves)} className="absolute -bottom-2 left-1/2 z-[4] -translate-x-1/2 gap-0.5 rounded-pill border border-line-strong bg-panel px-[5px] py-0.5">
          <span aria-hidden data-testid="rail-saves" className="flex items-center gap-0.5">
            {[0, 1, 2].map((i) => (
              <span key={`p${i}`} className={cn('size-[5px] rounded-pill border', i < saves.passed ? 'border-text-2 bg-text-2' : 'border-text-3')} />
            ))}
            <span className="mx-px h-[7px] w-px bg-line-strong" />
            {[0, 1, 2].map((i) => (
              <span key={`f${i}`} className={cn('size-[5px] rounded-pill border', i < saves.failed ? 'border-danger bg-danger' : 'border-text-3')} />
            ))}
          </span>
        </Mark>
      )}
      {offMap && (
        <Mark words="Not on the map" className="absolute -right-1 -bottom-[3px] z-[4] size-[19px] rounded-pill border border-line-strong bg-panel">
          <MapPinPlus aria-hidden strokeWidth={2} className="size-[11px]" />
        </Mark>
      )}
      {you && (
        <span className="absolute -top-1 -right-1 z-[4] rounded-pill bg-ink px-[5px] py-0.5 text-[9px] leading-none font-medium text-on-ink" data-testid="rail-you">
          You
        </span>
      )}
    </>
  );
}

/** A number tile: the value large, its name small. */
function Tile({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="rounded-control border border-line px-0.5 pt-1.5 pb-[5px] text-center">
      <b className="block font-mono text-sm leading-tight font-medium tabular-nums">{value}</b>
      <span className="block text-[10px] whitespace-nowrap text-text-3">{label}</span>
    </div>
  );
}

/**
 * A character's light goes through its type, so it follows them to other scenes. The token itself
 * is written when it has no type, or when only it disagrees with its type.
 */
function setCarriedLight(entry: RailEntry, defId: string | null | undefined, on: boolean): void {
  const tokens = useSessionStore.getState().session?.modules.tokens as TokensState | undefined;
  const def = defId ? tokens?.library?.[defId] : undefined;
  const light = on ? DEFAULT_LIGHT : null;
  if (def && !!def.light !== on) sendTokens('library-upsert', { id: def.id, light });
  else if (entry.token) sendTokens('update', { id: entry.token.id, light });
}

/** The DM's card body (plan 6.3), top to bottom: who, hit points, numbers, abilities, conditions, rolls, light, actions. */
function RailCardBody({ entry }: { entry: RailEntry }) {
  const t = railSubject(entry)!;
  const rolls = useModuleState<RollsState>('rolls');
  const roster = useRoster();
  const { ready } = useTable();
  const readyKey = useSessionStore((s) => liveSceneKey(s.session));
  const stats = t.sheet?.stats;
  const seat = entry.seat;
  const token = entry.token;
  const defId = entry.def?.id ?? token?.defId;
  const recent = seat ? seatRolls(rolls?.log, seat.identityId) : [];
  const seen = seenWords(stats?.seen);
  const casting = stats?.spellcasting ?? [];
  return (
    <>
      <Sec testId="rail-card-who">
        <div className="flex flex-wrap items-center gap-x-[7px] gap-y-1 text-xs text-text-2">
          {seat ? (
            <>
              <span aria-hidden className="size-[9px] shrink-0 rounded-pill" style={{ backgroundColor: seatColour(seat.identityId) }} />
              <span>
                {seat.name}
                {isGuest(seat, roster) && <span className="text-text-3"> · guest</span>}
              </span>
              {!seat.connected ? (
                <span className="text-text-3">Away</span>
              ) : readyKey && ready[seat.identityId] === readyKey ? (
                <span className="inline-flex items-center gap-[3px] text-text-3">
                  <Check aria-hidden strokeWidth={2} className="size-3.5" />
                  Ready
                </span>
              ) : (
                <span className="text-text-3">Loading</span>
              )}
            </>
          ) : (
            <span>No player holds this character.</span>
          )}
          {t.sheet?.syncedAt !== undefined && <span className="ml-auto text-[11px] text-text-3">Synced {since(t.sheet.syncedAt)}</span>}
        </div>
      </Sec>
      <HpSection token={t} targets={token ? [token] : []} testId="rail-card" />
      <Sec testId="rail-card-numbers">
        <div className="grid grid-cols-[repeat(auto-fit,minmax(44px,1fr))] gap-[5px]">
          {t.ac !== undefined && <Tile value={t.ac} label="AC" />}
          {(t.speed !== undefined || token?.speedOverride !== undefined) && <Tile value={speedOf(token ?? t)} label="Speed" />}
          {t.passive !== undefined && <Tile value={t.passive} label="Passive" />}
          {stats?.proficiency !== undefined && <Tile value={signedText(stats.proficiency)} label="Prof" />}
          {casting.map((c) => (
            <span key={c.name} className="contents">
              {c.dc !== undefined && <Tile value={c.dc} label={casting.length > 1 ? `${c.name} DC` : 'Spell DC'} />}
              {c.attack !== undefined && <Tile value={signedText(c.attack)} label={casting.length > 1 ? `${c.name} hit` : 'Spell hit'} />}
            </span>
          ))}
        </div>
        {!t.sheet &&
          (t.ac === undefined && t.speed === undefined && t.passive === undefined ? (
            <p className="text-xs text-text-3">No sheet linked, and no AC, speed or passive set on this token.</p>
          ) : (
            <p className="mt-2 text-xs text-text-3">No sheet linked. These are the numbers set on the token.</p>
          ))}
      </Sec>
      {stats?.abilities && (
        <Sec title="Abilities" testId="rail-card-abilities">
          <div className="grid grid-cols-6 rounded-control border border-line">
            {ABILITY_ORDER.map((key) => {
              const a = stats.abilities?.[key];
              return (
                <div key={key} className="border-l border-line pt-[5px] pb-1 text-center first:border-l-0">
                  <small className="block text-[10px] tracking-[.05em] text-text-3 uppercase">{key}</small>
                  <b className="block font-mono text-[13px] leading-tight font-medium">{a ? signedText(a.mod) : '-'}</b>
                  <span className="block font-mono text-[10.5px] leading-tight text-text-3">{a ? a.score : ''}</span>
                </div>
              );
            })}
          </div>
        </Sec>
      )}
      <ConditionsSection token={t} targets={token ? [token] : []} defId={defId} testId="rail-card" />
      {seat && (
        <Sec title="Rolls" testId="rail-card-rolls">
          {recent.length > 0 ? (
            <div className="grid grid-cols-[1fr_auto_auto] gap-x-2.5 gap-y-1 text-xs text-text-2">
              {recent.map((r) => (
                <span key={r.id} className="contents">
                  <span className="truncate">{r.what}</span>
                  <b className="text-right font-mono font-medium text-text tabular-nums">{r.total}</b>
                  <small className="text-right text-[11px] text-text-3">{since(r.at)}</small>
                </span>
              ))}
            </div>
          ) : (
            <p className="text-xs text-text-3">No rolls yet.</p>
          )}
          {seen.length > 0 && (
            <p className="mt-2 text-[11.5px] leading-normal text-text-3" data-testid="rail-card-seen">
              Bonuses seen: <span className="text-text-2">{seen.join(', ')}</span>
            </p>
          )}
        </Sec>
      )}
      {token && <SpeedSection token={token} testId="rail-card" />}
      <LightSection on={!!t.light} onChange={(on) => setCarriedLight(entry, defId, on)} testId="rail-card" />
      <Sec>
        <div className="grid grid-cols-2 gap-1.5">
          {token ? (
            <CardAction icon={LocateFixed} data-testid="rail-card-find" onClick={() => frameWorldPoint(token.x, token.y)}>
              Find on map
            </CardAction>
          ) : (
            <CardAction icon={MapPinPlus} disabled={!entry.def} data-testid="rail-card-place" onClick={() => entry.def && sendTokens('place-pc', { defId: entry.def.id })}>
              Put on the map
            </CardAction>
          )}
          <CardAction icon={Dice5} disabled={!seat} data-testid="rail-card-ask" onClick={() => seat && askSeatForRoll(seat.identityId)}>
            Ask for a roll
          </CardAction>
          <CardAction icon={ExternalLink} disabled={!t.sheet?.url} data-testid="rail-card-sheet" onClick={() => t.sheet?.url && window.open(t.sheet.url, '_blank', 'noopener')}>
            Open sheet
          </CardAction>
          <CardAction
            icon={SlidersHorizontal}
            data-testid="rail-card-settings"
            onClick={() => (seat ? openTokensTab('party', { seatId: seat.identityId, seatPanel: 'edit' }) : token && openTokensTab('map', { tokenId: token.id }))}
          >
            Token settings
          </CardAction>
        </div>
      </Sec>
    </>
  );
}

/** The pill's text: the DM's full read, a player's short one, or an empty seat's words. */
function PillText({ entry, dm }: { entry: RailEntry; dm: boolean }) {
  const t = railSubject(entry);
  if (!t) {
    return (
      <>
        <b className="truncate text-[13px] font-medium text-text">{entry.seat?.name}</b>
        <span className="truncate text-[11.5px] text-text-2">{dm ? 'No character. Click to choose.' : 'No character yet.'}</span>
      </>
    );
  }
  if (dm) return <HeadText token={t} />;
  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <b className="max-w-[62%] shrink-0 truncate text-[13px] font-medium text-text">{t.name}</b>
        <span className="min-w-0 truncate text-[11px] text-text-3">{classLine(t)}</span>
      </div>
      <div className="flex items-center gap-2.5 text-[11.5px] text-text-2">
        <HpShort token={t} />
        <span className="truncate">
          {entry.mine ? 'You' : (entry.seat?.name ?? 'No player')}
          {entry.seat && !entry.seat.connected ? ', away' : ''}
        </span>
        <ConditionMarks token={t} />
      </div>
    </>
  );
}

/** A fighter's pill (turn-rail plan 3): the DM's full read of its token, a player's name only; then the floor. */
function FighterText({ seat, token, dm }: { seat: FightSeat; token: Token | undefined; dm: boolean }) {
  const c = seat.chip;
  const note = [c.floor, dm && c.unseen ? 'Not shown to players' : null].filter(Boolean).join(' · ');
  return (
    <>
      {dm && token ? <HeadText token={token} /> : <b className="truncate text-[13px] font-medium text-text">{c.name}</b>}
      {note && <span className="truncate text-[11px] text-text-3">{note}</span>}
    </>
  );
}

/** The pill beside a portrait, and under it the DM's card when it is open. */
function Fly({
  flyKey,
  text,
  card,
  d,
  size,
  dm,
  aside,
  flyRef,
  bodyRef,
  scrollRef,
  onScroll,
  onEnter,
  onLeave,
}: {
  flyKey: string;
  text: ReactNode;
  /** The DM's card body, when it is open. */
  card: ReactNode;
  d: number;
  /** The portrait's own size: a fighter's is smaller than the party's `d`. */
  size: number;
  dm: boolean;
  aside: number | null;
  flyRef: RefObject<HTMLDivElement | null>;
  bodyRef: RefObject<HTMLDivElement | null>;
  /** What scrolls inside the card, once it has more than its room. */
  scrollRef: RefObject<HTMLDivElement | null>;
  onScroll: () => void;
  onEnter: () => void;
  onLeave: () => void;
}) {
  const pill = useRef<HTMLDivElement>(null);
  const open = !!card;
  useEnter(pill, flyKey, aside === null ? '12px 0' : '0 4px', 70);
  useEnter(bodyRef, open ? flyKey : null);
  // The card is 328 wide and clear of the portrait; beside an open sheet nothing is to its right.
  const width = open ? (aside === null ? 400 : 328) : dm ? 292 : 226;
  const party = size === d;
  return (
    <div
      ref={flyRef}
      className="absolute z-0 flex flex-col gap-1.5"
      style={{ right: aside ?? PAD, width, visibility: 'hidden' }}
      data-testid="rail-fly"
      data-key={flyKey}
      data-chrome
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <div
        ref={pill}
        className={cn('flex shrink-0 flex-col justify-center gap-0.5 rounded-pill border border-line bg-panel pl-4 shadow', !party && 'py-1.5')}
        style={{ height: party ? d : undefined, minHeight: size, paddingRight: aside === null ? (d + size) / 2 + 6 : 16 }}
        data-testid="rail-pill"
      >
        {text}
      </div>
      {open && (
        <div
          ref={bodyRef}
          className="flex min-h-0 flex-col overflow-hidden rounded-float border border-line bg-panel shadow-[var(--shadow-lg)]"
          style={{ marginRight: aside === null ? d + 12 : 0 }}
          data-testid="rail-card"
        >
          <div ref={scrollRef} className="min-h-0 overflow-y-auto overscroll-contain [mask-image:linear-gradient(to_bottom,black_calc(100%-var(--fade-bottom,0px)),transparent)] [scrollbar-width:none]" onScroll={onScroll} data-testid="rail-card-scroll">
            <div>{card}</div>
          </div>
        </div>
      )}
    </div>
  );
}

/** What a seat on the rail hands back to the rail: hover, pick, where its pill sits, whether one shows. */
interface SeatHooks {
  enter: (key: string) => void;
  leave: () => void;
  pick: (key: string) => void;
  disc: (key: string, el: HTMLElement | null) => void;
  pill: (key: string, el: HTMLElement | null) => void;
  showing: (key: string, on: boolean) => void;
}

/**
 * A seat's roll pill, beside its portrait in the pill layer (outside the scrolling list, so it is
 * never clipped). Opens with `--ease-enter`, folds with `--ease-exit`; with reduced motion it is
 * simply there and simply gone.
 */
function PillSlot({ seatKey, pill, d, layer, hooks }: { seatKey: string; pill: Pill | null; d: number; layer: HTMLElement | null; hooks: SeatHooks }) {
  const ref = useRef<HTMLDivElement>(null);
  // The last pill shown, kept through its fold.
  const [held, setHeld] = useState<Pill | null>(pill);
  if (pill && pill !== held) setHeld(pill);
  const [folded, setFolded] = useState<Pill | null>(null);
  const shown = pill ?? (held !== folded ? held : null);
  const on = !!shown;

  // `layer` too: a pill owed when the rail mounts has no element until its layer exists.
  useLayoutEffect(() => {
    hooks.pill(seatKey, on ? ref.current : null);
    hooks.showing(seatKey, on);
  }, [on, seatKey, hooks, layer]);
  useLayoutEffect(() => () => hooks.showing(seatKey, false), [seatKey, hooks]);

  const live = !!pill;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!live || !el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    el.animate([{ opacity: 0, transform: 'translateX(10px) scaleX(.9)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(.16,1,.3,1)' });
  }, [live]);
  useLayoutEffect(() => {
    const target = held;
    if (live || !target || target === folded) return;
    const el = ref.current;
    const done = () => setFolded(target);
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return done();
    const a = el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(10px) scaleX(.9)' }], { duration: 300, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' });
    a.onfinish = done;
    return () => a.cancel();
  }, [live, held, folded]);

  if (!shown || !layer) return null;
  return createPortal(
    <div
      ref={ref}
      className="absolute right-0 origin-right"
      style={{ visibility: 'hidden' }}
      data-testid="rail-roll"
      data-seat={seatKey}
      data-chrome
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      <RollPill pill={shown} d={d} />
    </div>,
    layer,
  );
}

/**
 * The current turn: an ink ring outside the disc, clear of the hit point ring, the temporary arc
 * and a token's own ring colour. It settles as its portrait arrives: slightly large to size, with
 * a fade (turn-rail plan 6.3).
 */
function TurnRing() {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    const a = el.animate([{ opacity: 0, scale: 1.18 }, { opacity: 1, scale: 1 }], { duration: 260, delay: 120, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' });
    return () => a.cancel();
  }, []);
  return <span ref={ref} aria-hidden data-testid="rail-turn" className="pointer-events-none absolute -inset-[3.5px] z-[3] rounded-pill border-2 border-ink" />;
}

/** The floor a fighter stands on, when it is not the one being viewed: bottom right, raised over a down PC's death saves. */
function FloorTag({ floor, raised }: { floor: string; raised: boolean }) {
  return (
    <span
      data-testid="rail-floor"
      className={cn(
        'pointer-events-none absolute -right-1.5 z-[4] max-w-12 truncate rounded-key border border-line bg-panel px-1 font-mono text-[9px] leading-tight text-text-2',
        raised ? 'bottom-2.5' : '-bottom-1',
      )}
    >
      {floor}
    </span>
  );
}

/** The DM's mark on a fighter no seated player is sent: top right, words on hover and focus. */
function UnseenMark() {
  return (
    <Mark words="Not shown to players" className="absolute -top-1 -right-1 z-[4] size-4 rounded-pill border border-line bg-panel">
      <EyeOff aria-hidden strokeWidth={2} className="size-2.5" />
    </Mark>
  );
}

/** What a seat in a fight adds to its portrait (turn-rail plan 3). */
interface InFight {
  current: boolean;
  floor: string | null;
  unseen: boolean;
}

/** One portrait on the rail, with its roll pill and the last total's badge (A1, R12). */
function RailSeat({
  entry,
  d,
  dm,
  railOpen,
  suppressed,
  layer,
  hooks,
  fight,
  dim = false,
}: {
  entry: RailEntry;
  d: number;
  dm: boolean;
  railOpen: string | null;
  suppressed: boolean;
  layer: HTMLElement | null;
  hooks: SeatHooks;
  /** In the fight: its turn, its floor, unseen. */
  fight?: InFight;
  /** On the rail during a fight it is not in. */
  dim?: boolean;
}) {
  const e = entry;
  const t = railSubject(e);
  const showHp = !!t?.hp;
  const down = showHp && !!t && isDown(t);
  const seatId = e.seat?.identityId;
  const seat = useMemo<PillSeat>(() => ({ ids: seatId ? [seatId] : [], dm: false }), [seatId]);
  const { pill, badge } = useSeatPill(seat);
  const disc = <Disc entry={e} d={d} showHp={showHp} you={!dm && e.mine} />;
  return (
    <>
      <RowButton
        ref={(el: HTMLButtonElement | null) => hooks.disc(e.key, el)}
        aria-expanded={dm ? railOpen === e.key : undefined}
        aria-current={fight?.current ? 'true' : undefined}
        data-testid="rail-seat"
        data-key={e.key}
        data-away={(e.seat && !e.seat.connected) || undefined}
        data-down={down || undefined}
        data-empty={!t || undefined}
        data-off-map={(t && !e.token) || undefined}
        data-dim={dim || undefined}
        className="group/disc relative shrink-0 rounded-pill outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
        style={{ width: d, height: d }}
        onPointerEnter={() => hooks.enter(e.key)}
        onPointerLeave={() => hooks.leave()}
        onFocus={() => hooks.enter(e.key)}
        onBlur={() => hooks.leave()}
        onClick={() => hooks.pick(e.key)}
      >
        <span className="sr-only">
          {t ? `${t.name}${showHp ? `, ${hpWords(e)}` : ''}` : `${e.seat?.name} has no character`}
          {fight?.floor ? `, on ${fight.floor}` : ''}
          {dm && fight?.unseen ? ', not shown to players' : ''}
        </span>
        {/* Dimmed inside, so the button's own opacity stays free for the moves. */}
        {dim ? <span className="absolute inset-0 opacity-50">{disc}</span> : disc}
        {fight?.current && <TurnRing />}
        {fight?.floor && <FloorTag floor={fight.floor} raised={down} />}
        {dm && fight?.unseen && <UnseenMark />}
        {badge && <RollBadge badge={badge} />}
      </RowButton>
      <PillSlot seatKey={e.key} pill={suppressed ? null : pill} d={d} layer={layer} hooks={hooks} />
    </>
  );
}

/** A face with no hit points or marks: the plate and the portrait, or the name's initials; dimmed when down. */
function Plate({ name, assetId, ring, down }: { name: string; assetId: string | null; ring?: string; down: boolean }) {
  return (
    <>
      <svg viewBox="0 0 60 60" aria-hidden className="absolute inset-0 size-full overflow-visible">
        <circle cx="30" cy="30" r="27.5" strokeWidth="1" className="fill-panel stroke-line" />
      </svg>
      <TokenPortrait name={name} assetId={assetId} ring={ring} className={cn('absolute inset-[15%] text-[10px] font-semibold', down && 'opacity-40')} />
    </>
  );
}

/**
 * A fighter that is not on the party rail (turn-rail plan 3): smaller, on the same axis. The DM
 * gets the same disc as the party, so the hit point ring, conditions and down state come along,
 * and a click picks it as its chip on the bar did; a player sees its portrait and down state
 * only, and a click does nothing. Without a token it is the name's initials, and not a button.
 */
function FighterSeat({ seat, size, dm, token, hooks }: { seat: FightSeat; size: number; dm: boolean; token: Token | undefined; hooks: SeatHooks }) {
  const c = seat.chip;
  const words = [c.name, c.floor ? `on ${c.floor}` : '', dm && c.unseen ? 'not shown to players' : ''].filter(Boolean).join(', ');
  const face = (
    <>
      {dm && token ? (
        <Disc entry={{ key: seat.key, seat: null, def: undefined, token, mine: false }} d={size} showHp={!!token.hp} you={false} />
      ) : (
        <Plate name={c.name} assetId={c.imageAssetId} ring={c.ring} down={c.down} />
      )}
      {seat.current && <TurnRing />}
      {c.floor && <FloorTag floor={c.floor} raised={false} />}
      {dm && c.unseen && <UnseenMark />}
    </>
  );
  const props = {
    ref: (el: HTMLElement | null) => hooks.disc(seat.key, el),
    'aria-current': seat.current ? ('true' as const) : undefined,
    'data-testid': 'rail-fighter',
    'data-key': seat.key,
    'data-down': c.down || undefined,
    className: 'group/disc relative block shrink-0 rounded-pill outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
    style: { width: size, height: size },
    onPointerEnter: () => hooks.enter(seat.key),
    onPointerLeave: () => hooks.leave(),
    onFocus: () => hooks.enter(seat.key),
    onBlur: () => hooks.leave(),
  };
  if (dm && c.tokenId) {
    return (
      <RowButton {...props} onClick={() => hooks.pick(seat.key)}>
        <span className="sr-only">{`Select ${words}`}</span>
        {face}
      </RowButton>
    );
  }
  return (
    <span {...props} role="img" aria-label={words} tabIndex={0}>
      {face}
    </span>
  );
}

/** R11: the DM's portrait at the rail's foot, where the DM's own rolls and an unclaimed token's trap land. */
function DmSeat({ dmIds, d, dm, layer, hooks }: { dmIds: string; d: number; dm: boolean; layer: HTMLElement | null; hooks: SeatHooks }) {
  const seat = useMemo<PillSeat>(() => ({ ids: dmIds ? dmIds.split(',') : [], dm: true }), [dmIds]);
  const { pill, badge } = useSeatPill(seat);
  const face = (
    <>
      <svg viewBox="0 0 60 60" aria-hidden className="absolute inset-0 size-full overflow-visible">
        <circle cx="30" cy="30" r="27.5" strokeWidth="1" className="fill-panel stroke-line" />
      </svg>
      <span aria-hidden className="absolute inset-[15%] flex items-center justify-center rounded-pill border-2 border-line-strong bg-panel-2 text-text-2">
        <Crown strokeWidth={1.75} className="size-4" />
      </span>
    </>
  );
  // The crown is icon-only: its name shows on hover and on keyboard focus.
  const disc = dm ? (
    <RowButton
      aria-label="The DM. Open the Dice tab"
      data-testid="rail-dm"
      className="relative shrink-0 rounded-pill outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      style={{ width: d, height: d }}
      onClick={() => useTableShell.getState().pickDockTab('dice')}
    />
  ) : (
    <span role="img" aria-label="The DM" tabIndex={0} data-testid="rail-dm" className="relative block shrink-0 rounded-pill outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" style={{ width: d, height: d }} />
  );
  return (
    <>
      <div ref={(el) => hooks.disc(DM_KEY, el)} className="relative shrink-0" style={{ width: d, height: d }}>
        <Tooltip>
          <TooltipTrigger render={disc}>{face}</TooltipTrigger>
          <TooltipContent>The DM</TooltipContent>
        </Tooltip>
        {badge && <RollBadge badge={badge} />}
      </div>
      <PillSlot seatKey={DM_KEY} pill={pill} d={d} layer={layer} hooks={hooks} />
    </>
  );
}

const DM_KEY = 'dm:';
const NO_DM_IDS: string[] = [];
const dmIdsOf = (players: readonly PlayerInfo[]): string[] => {
  const ids = players.filter((p) => p.role === 'dm').map((p) => p.identityId);
  return ids.length > 0 ? ids : NO_DM_IDS;
};

/** Mounted in GameTable for both roles; shown once the table has started, never on a phone. */
export function PartyRail() {
  const role = useRole();
  const { started } = useTable();
  if (!role || !started) return null;
  return <Rail dm={role === 'dm'} />;
}

function Rail({ dm }: { dm: boolean }) {
  const players = useRoster();
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const me = useSessionStore((s) => s.you?.identityId);
  const railOpen = useTokenInteraction((s) => s.railOpen);
  const railPeek = useTokenInteraction((s) => s.railPeek);
  const sheet = useSheet();
  const [hover, setHover] = useState<string | null>(null);
  const d = dm ? 60 : 46;
  const entries = railEntries(players, tokens, sceneId, me);
  const dmIds = dmIdsOf(players);
  const pills = useRef(new Map<string, HTMLElement>());
  const rolled = useRef(new Set<string>());
  const [layer, setLayer] = useState<HTMLDivElement | null>(null);
  // M5: the hovered seat while it shows a roll pill, whose name pill therefore stays shut.
  const [blocked, setBlocked] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fly = useRef<HTMLDivElement | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const cardScroll = useRef<HTMLDivElement>(null);
  const discs = useRef(new Map<string, HTMLElement>());
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Turn-rail plan: during a fight the rail is the turn order, the current turn on top.
  const bar = useCombatBar();
  const [motion] = useState(railMotion);
  // One function for the list's whole life: a new one per render would leave `scroller` empty while
  // the seats' own effects run, and a pill arriving in that commit would never be placed.
  const setList = useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el;
      motion.setList(el);
    },
    [motion],
  );
  const fight = fightRail(entries, bar, motion.remember(bar));
  /** A fighter that is not a rail entry: smaller, on the same axis. */
  const small = dm ? 46 : 38;
  const scene = sceneId ? tokens?.byScene?.[sceneId] : undefined;
  const items: { key: string; size: number; entry?: RailEntry; seat?: FightSeat; dim?: boolean }[] = fight
    ? [
        ...fight.fighters.map((f) => ({ key: f.key, size: f.entry ? d : small, entry: f.entry, seat: f })),
        ...(fight.fighters.length > 0 && fight.rest.length > 0 ? [{ key: RULE_KEY, size: 1 }] : []),
        ...fight.rest.map((e) => ({ key: e.key, size: d, entry: e, dim: true })),
      ]
    : entries.map((e) => ({ key: e.key, size: d, entry: e }));
  // Positions are measured, and anything moves, only when the order, the sizes or the set changes.
  const sig = [...items.map((i) => `${i.key}#${i.size}`), DM_KEY].join('|');
  motion.look(
    sig,
    [...items.map((i) => i.key), DM_KEY],
    fight ? fight.fighters.map((f) => f.key) : [],
  );
  const fighting = !!fight;

  const open = dm ? entries.find((e) => e.key === railOpen && railSubject(e)) : undefined;
  const hovered = hover !== blocked ? hover : null;
  const active = open ?? entries.find((e) => e.key === railPeek) ?? (railOpen && dm ? undefined : entries.find((e) => e.key === hovered));
  const fighterOf = (key: string | null) => fight?.fighters.find((f) => !f.entry && f.key === key);
  const activeFighter = active || (railOpen && dm) ? undefined : fighterOf(hovered);
  // Right of the rail's own box, in its coordinates, where a pill opens clear of an open sheet.
  const aside = sheet ? SHEET_EDGE - (COLUMN_CENTRE - d / 2 - PAD) : null;
  const activeKey = active?.key ?? activeFighter?.key ?? null;
  const activeSize = activeFighter ? small : d;
  const openKey = open?.key ?? null;

  /** The latest `place`, for the list's scroll. */
  const placeNow = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    /** Fits the rail between the tab column and the dock or zoom pill, then puts the pill beside its portrait. */
    const place = () => {
      const el = root.current;
      const parent = el?.offsetParent as HTMLElement | null;
      const list = scroller.current;
      if (!el || !parent || !list) return;
      const frame = parent.getBoundingClientRect();
      const tabs = document.querySelector('[data-testid="sheet-tabs"]')?.getBoundingClientRect();
      const floor = (document.querySelector('[data-testid="dock"]') ?? document.querySelector('[data-testid="zoom-pill"]'))?.getBoundingClientRect().top ?? frame.bottom;
      const top = (tabs ? tabs.bottom : frame.top + 64) - frame.top + 12 - PAD;
      el.style.top = `${top}px`;
      list.style.maxHeight = `${Math.max(0, floor - frame.top - top - 12 + PAD)}px`;
      // A true ramp at whichever edge the list is cut.
      const cutTop = list.scrollTop > 0;
      const cutBottom = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      list.style.maskImage =
        cutTop || cutBottom
          ? `linear-gradient(to bottom, ${cutTop ? 'transparent 0, black 28px' : 'black 0'}, ${cutBottom ? 'black calc(100% - 28px), transparent 100%' : 'black 100%'})`
          : '';
      // Each roll pill beside its own portrait, as the list scrolls; one whose portrait is
      // scrolled out of the list goes with it.
      for (const [key, pillEl] of pills.current) {
        const seatDisc = discs.current.get(key);
        if (!seatDisc) continue;
        const y = seatDisc.offsetTop - list.scrollTop;
        pillEl.style.top = `${y}px`;
        pillEl.style.visibility = y + d < 0 || y > list.clientHeight ? 'hidden' : 'visible';
      }
      const f = fly.current;
      const disc = activeKey ? discs.current.get(activeKey) : undefined;
      if (!f || !disc) return;
      // A fighter's pill may be taller than its smaller portrait: centred on it.
      const pillEl = f.firstElementChild as HTMLElement | null;
      const lift = activeSize !== d && pillEl ? (activeSize - pillEl.offsetHeight) / 2 : 0;
      const y = disc.offsetTop - list.scrollTop;
      f.style.visibility = 'visible';
      const card = body.current;
      const inner = cardScroll.current;
      if (!card || !inner || !openKey) {
        f.style.flexDirection = '';
        f.style.top = `${y + lift}px`;
        return;
      }
      // The card opens downward, ends just above the dock and scrolls inside itself past that. From
      // a portrait with next to no room under it, it opens upward instead.
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const below = floor - ABOVE_DOCK_REM * rem - frame.top - top - y - d - CARD_GAP;
      const above = top + y - CARD_GAP - UNDER_TOP_BAR_REM * rem;
      const up = below < SHORT && above > below;
      card.style.maxHeight = `${Math.max(0, up ? above : below)}px`;
      f.style.flexDirection = up ? 'column-reverse' : '';
      f.style.top = `${up ? y - CARD_GAP - card.offsetHeight : y}px`;
      // A true ramp at the bottom while there is more under it, as deep as what is hidden.
      const more = Math.min(CARD_FADE, inner.scrollHeight - inner.clientHeight - inner.scrollTop);
      inner.style.setProperty('--fade-bottom', `${more >= 1 ? more : 0}px`);
    };
    placeNow.current = place;
    place();
    window.addEventListener('resize', place);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    for (const id of ['sheet-tabs', 'dock', 'zoom-pill']) {
      const el = document.querySelector(`[data-testid="${id}"]`);
      if (el) watch?.observe(el);
    }
    if (scroller.current) watch?.observe(scroller.current);
    // What the card holds grows and shrinks while it is open (a condition added, a form unfolded).
    if (cardScroll.current?.firstElementChild) watch?.observe(cardScroll.current.firstElementChild);
    return () => {
      window.removeEventListener('resize', place);
      watch?.disconnect();
    };
  }, [activeKey, activeSize, openKey, d, sig, sheet]);

  // After the commit that changed the order, the sizes or the set: everyone glides to their new
  // place, and a portrait's pills and open card go with it.
  useLayoutEffect(() => {
    motion.play((key) => [pills.current.get(key), fly.current?.dataset.key === key ? fly.current : null]);
  }, [motion, sig]);

  // A turn change brings the list back to its top, where the current turn is.
  const turnKey = fight && bar.current >= 0 ? (fight.fighters[0]?.key ?? null) : null;
  useLayoutEffect(() => {
    if (!turnKey) return;
    scroller.current?.scrollTo?.({ top: 0, behavior: prefersReducedMotion() ? 'instant' : 'smooth' });
  }, [turnKey]);

  const enter = (key: string) => {
    clearTimeout(leaving.current);
    setHover(key);
    setBlocked(rolled.current.has(key) ? key : null);
    const token = entries.find((e) => e.key === key)?.token?.id ?? fighterOf(key)?.chip.tokenId;
    useTokenInteraction.getState().setHovered(token ?? null, true);
  };
  const leave = () => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => {
      setHover(null);
      useTokenInteraction.getState().setHovered(null);
    }, 80);
  };
  /** What the seats' callbacks reach for at the time they run. */
  const latest = useRef<{ enter: (key: string) => void; leave: () => void; pick: (key: string) => void; hover: string | null } | null>(null);
  // The seats call back through one object that never changes, so a seat renders only for its own rolls.
  const [hooks] = useState<SeatHooks>(() => ({
    enter: (key) => latest.current?.enter(key),
    leave: () => latest.current?.leave(),
    pick: (key) => latest.current?.pick(key),
    disc: (key, el) => {
      if (el) discs.current.set(key, el);
      else discs.current.delete(key);
      motion.track(key, el);
    },
    pill: (key, el) => {
      if (el) pills.current.set(key, el);
      else pills.current.delete(key);
      placeNow.current();
    },
    showing: (key, on) => {
      if (on === rolled.current.has(key)) return;
      if (on) rolled.current.add(key);
      else rolled.current.delete(key);
      // M5: a showing roll pill is not swapped for the name pill on hover, and the name pill
      // comes back once it folds, under a pointer that never left.
      if (key === latest.current?.hover) setBlocked(on ? key : null);
    },
  }));
  const pick = (e: RailEntry) => {
    const ui = useTokenInteraction.getState();
    if (dm) {
      if (!railSubject(e)) {
        if (e.seat) openTokensTab('party', { seatId: e.seat.identityId, seatPanel: 'pick' });
        return;
      }
      if (ui.railOpen === e.key) return ui.setRailOpen(null);
      // Opening the card selects the character's token, with no card beside it.
      if (e.token) ui.select(e.token.id);
      return ui.setRailOpen(e.key);
    }
    if (e.mine) return openSheet('character');
    if (e.token) frameWorldPoint(e.token.x, e.token.y);
  };
  useLayoutEffect(() => {
    latest.current = {
      enter,
      leave,
      pick: (key) => {
        const e = entries.find((x) => x.key === key);
        if (e) return pick(e);
        // Another fighter: what its chip on the bar did. A player's click on one does nothing.
        const tokenId = fighterOf(key)?.chip.tokenId;
        if (dm && tokenId) pickCombatant(tokenId);
      },
      hover,
    };
  });

  return (
    <div
      ref={root}
      className="absolute z-20 max-sm:hidden"
      style={{ right: COLUMN_CENTRE - d / 2 - PAD, width: d + PAD * 2 }}
      data-testid="party-rail"
      data-role={dm ? 'dm' : 'player'}
      data-chrome
    >
      {active ? (
        <Fly
          key={active.key}
          flyKey={active.key}
          text={<PillText entry={active} dm={dm} />}
          card={active === open ? <RailCardBody entry={active} /> : null}
          d={d}
          size={d}
          dm={dm}
          aside={aside}
          flyRef={fly}
          bodyRef={body}
          scrollRef={cardScroll}
          onScroll={() => placeNow.current()}
          onEnter={() => enter(active.key)}
          onLeave={leave}
        />
      ) : (
        activeFighter && (
          <Fly
            key={activeFighter.key}
            flyKey={activeFighter.key}
            text={<FighterText seat={activeFighter} token={activeFighter.chip.tokenId ? scene?.[activeFighter.chip.tokenId] : undefined} dm={dm} />}
            card={null}
            d={d}
            size={small}
            dm={dm}
            aside={aside}
            flyRef={fly}
            bodyRef={body}
            scrollRef={cardScroll}
            onScroll={() => placeNow.current()}
            onEnter={() => enter(activeFighter.key)}
            onLeave={leave}
          />
        )
      )}
      {/* The roll pills, beside their portraits and clear of the list's clip; under the name pill's layer. */}
      <div ref={setLayer} className="absolute top-0 z-0" style={{ right: aside ?? PAD }} data-testid="rail-rolls" />
      <div
        ref={setList}
        className="relative z-[1] flex flex-col items-center overflow-y-auto [scrollbar-width:none]"
        style={{ gap: GAP, padding: PAD }}
        onScroll={() => placeNow.current()}
        aria-label={fighting ? 'Turn order' : undefined}
        role={fighting ? 'group' : undefined}
      >
        {items.map((i) =>
          i.key === RULE_KEY ? (
            <span key={i.key} ref={(el) => hooks.disc(i.key, el)} aria-hidden data-testid="rail-rule" className="h-px w-7 shrink-0 bg-line-strong" />
          ) : i.entry ? (
            <RailSeat
              key={i.key}
              entry={i.entry}
              d={d}
              dm={dm}
              railOpen={railOpen}
              suppressed={i.key === openKey}
              layer={layer}
              hooks={hooks}
              fight={i.seat && { current: i.seat.current, floor: i.seat.chip.floor, unseen: i.seat.chip.unseen }}
              dim={i.dim}
            />
          ) : (
            i.seat && <FighterSeat key={i.key} seat={i.seat} size={small} dm={dm} token={i.seat.chip.tokenId ? scene?.[i.seat.chip.tokenId] : undefined} hooks={hooks} />
          ),
        )}
        <DmSeat dmIds={dmIds.join(',')} d={d} dm={dm} layer={layer} hooks={hooks} />
      </div>
    </div>
  );
}
