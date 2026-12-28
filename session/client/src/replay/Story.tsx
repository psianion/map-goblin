// What the replay says over the map: the caption line, the card a read-aloud and a roll get, and
// the word for a sitting where nothing happened. Drawn from the moment on screen, never from the
// live pills: those send commands, and their timers run on the wall clock.

import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { Caption as Kicker, FloatBox, cn } from '@dnd/ui';
import { Lock, Sparkles } from '@dnd/ui/icons';
import type { BeatOf, RollLine } from '@dnd/mechanics/record/beats';
import type { TokensState } from '@dnd/mechanics/tokens';
import { TokenPortrait } from '../modules/tokens/TokenPortrait';
import { prefersReducedMotion } from '../session/motion';
import { useModuleState, useSessionStore } from '../session/store';
import { usePlayer } from './player';
import { cueAt } from './storyTime';
import { Tip } from './Tip';

/** Someone's face: their token's picture as it stands now, else their initials. */
export function Face({ name, token, className }: { name: string; token?: string; className?: string }) {
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const placed = token && sceneId ? tokens?.byScene?.[sceneId]?.[token] : undefined;
  return <TokenPortrait name={name === 'The DM' ? 'DM' : name} assetId={placed?.imageAssetId} className={className} />;
}

/** Comes in on a true ramp; the next moment takes its place at once. */
function Appear({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    const a = el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    return () => a.cancel();
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}

/** The lower third, from the left: the party stands in the middle of the frame. */
const LOWER = 'pointer-events-none absolute inset-x-6 bottom-10 z-20 flex flex-col items-start gap-2 max-sm:inset-x-3 max-sm:bottom-4 max-sm:items-center';
/** A roll's card: on the right, or above the strip on a phone. */
const RIGHT = 'absolute top-1/2 right-3 z-20 w-[280px] -translate-y-1/2 max-sm:inset-x-3 max-sm:top-auto max-sm:bottom-3 max-sm:w-auto max-sm:translate-y-0';

function Line({ small, children }: { small?: boolean; children: ReactNode }) {
  return (
    <FloatBox
      role="status"
      data-testid="replay-caption"
      className={cn('text-balance text-center', small ? 'px-3 py-1.5 text-[13px] leading-snug font-medium text-text-2' : 'px-4 py-2.5 text-lg leading-snug font-medium max-sm:px-3.5 max-sm:text-[15px]')}
    >
      {children}
    </FloatBox>
  );
}

/** The number tile, as the live pill marks it: a natural 20 ringed, a natural 1 in red. */
function Total({ roll, small }: { roll: RollLine & { nat?: 20 | 1 }; small?: boolean }) {
  const words = `${roll.nat === 20 ? 'Natural 20' : roll.nat === 1 ? 'Natural 1' : 'Total'} ${roll.total}`;
  return (
    <Tip words={words}>
      <span
        role="img"
        aria-label={words}
        tabIndex={0}
        data-nat={roll.nat}
        className={cn(
          'grid shrink-0 place-items-center font-mono font-medium tracking-[-.03em] text-on-ink outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
          small ? 'size-[30px] rounded-control text-sm' : 'size-9 rounded-float text-base',
          roll.nat === 1 ? 'bg-danger' : 'bg-ink',
          roll.nat === 20 && 'shadow-[0_0_0_2px_var(--panel),0_0_0_4px_var(--ink)]',
        )}
      >
        {roll.total}
      </span>
    </Tip>
  );
}

const Dice = ({ roll }: { roll: RollLine }) => (
  <>
    <span className="ml-auto min-w-0 truncate font-mono text-text-3">{roll.formula}</span>
    {roll.dice && <span className="min-w-0 truncate font-mono text-text-2">{roll.dice}</span>}
  </>
);

function RollCard({ beat, seq }: { beat: BeatOf<'roll'>; seq: number }) {
  const { facts } = beat;
  return (
    <FloatBox className="p-0" role="status" aria-label={`Roll: ${facts.title ?? facts.who}`} data-testid="replay-roll">
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <Face name={facts.who} token={facts.token} className="size-9" />
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <b className="truncate text-[13px] leading-tight font-medium text-text">{facts.who}</b>
          {facts.title && <small className="truncate text-[11px] leading-snug text-text-3">{facts.title}</small>}
        </span>
        <Total roll={facts} />
      </div>
      <div className="flex h-8 items-center gap-2 border-t border-line px-3 text-[11px] text-text-2">
        {facts.dmOnly && (
          <span className="inline-flex shrink-0 items-center gap-1">
            <Lock aria-hidden strokeWidth={2} className="size-[11px]" />
            DM only
          </span>
        )}
        {facts.nat && (
          <span className="inline-flex shrink-0 items-center gap-1">
            {facts.nat === 20 && <Sparkles aria-hidden strokeWidth={2} className="size-[11px]" />}
            Natural {facts.nat}
          </span>
        )}
        <Dice roll={facts} />
      </div>
      {facts.damage
        .filter((d) => d.seq <= seq)
        .map((d) => (
          <div key={d.seq} className="flex h-11 items-center gap-2 border-t border-line px-3 text-[11px] text-text-2" data-testid="replay-damage">
            <span className="truncate">{d.title ?? 'Damage'}</span>
            <Dice roll={d} />
            <Total roll={d} small />
          </div>
        ))}
    </FloatBox>
  );
}

function CallCard({ beat, seq }: { beat: BeatOf<'roll-call'>; seq: number }) {
  const { subject, dc, results } = beat.facts;
  const landed = results.filter((r) => r.seq <= seq);
  return (
    <FloatBox className="p-0" role="status" aria-label={`Roll call: ${subject}`} data-testid="replay-roll-call">
      <div className={cn('flex h-10 items-center gap-2 px-3', landed.length > 0 && 'border-b border-line')}>
        <b className="min-w-0 truncate text-[12px] font-medium text-text">{subject}</b>
        {dc !== undefined && <span className="ml-auto shrink-0 font-mono text-[11px] text-text-3">DC {dc}</span>}
      </div>
      {landed.length > 0 && (
        <ul className="flex flex-col gap-1.5 px-3 py-2.5">
          {landed.map((r) => (
            <li key={r.seq} className="flex items-center gap-2.5" data-testid="replay-answer">
              <Face name={r.who} token={r.token} className="size-[30px]" />
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{r.who}</span>
              <span className="font-mono text-[11px] text-text-3">{r.dice}</span>
              <Total roll={r} small />
            </li>
          ))}
        </ul>
      )}
    </FloatBox>
  );
}

/** The moment on screen, in words. A roll is said by its card, a title by the table's own. */
export function Story() {
  const beat = usePlayer((s) => (s.timeline && !s.ended ? (cueAt(s.timeline.cues, s.t)?.beat ?? null) : null));
  // The last row played: an attack's damage and a call's answers join their card as they land.
  const seq = usePlayer((s) => s.timeline?.rows[s.index]?.seq ?? 0);
  const quiet = usePlayer((s) => s.timeline?.duration === 0);
  if (quiet) {
    return (
      <div className={LOWER}>
        <Line>Nothing happened in this sitting.</Line>
      </div>
    );
  }
  if (!beat) return null;
  if (beat.kind === 'roll' || beat.kind === 'roll-call') {
    return (
      <>
        <Appear key={beat.id} className={RIGHT}>
          {beat.kind === 'roll' ? <RollCard beat={beat} seq={seq} /> : <CallCard beat={beat} seq={seq} />}
        </Appear>
        {/* The card says the roll; the DM's own words for it stand where every caption does, above the card on a phone. */}
        {beat.written && beat.text && (
          <Appear key={`${beat.id} words`} className={cn(LOWER, 'max-sm:top-28 max-sm:bottom-auto')}>
            <Line>{beat.text}</Line>
          </Appear>
        )}
      </>
    );
  }
  if (!beat.text || beat.kind === 'title') return null;
  return (
    <Appear key={beat.id} className={LOWER}>
      <Line small={beat.kind === 'turn'}>{beat.text}</Line>
      {beat.kind === 'read-aloud' && (
        <FloatBox className="w-[560px] max-w-full px-4 py-3" data-testid="replay-read-aloud">
          <Kicker>{beat.facts.kicker}</Kicker>
          <p className="mt-1 line-clamp-3 text-[15px] leading-relaxed text-text">{beat.facts.body}</p>
        </FloatBox>
      )}
    </Appear>
  );
}
