// The roll pill (dice rolls pass, R1 to R10, A2, A4, C2): the same pill shape as the rail's name
// pill, shown by the table when a seat rolls or is asked to. Rolling, then the result; a request,
// a trap save, a room check or an initiative call on the seat that owes it, with Roll on your
// own. Its bonus and advantage unfold in place below it, never in a second card. What it says
// comes from `rollPills.ts`; this file only draws it and sends the one roll it is asked for.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Input, PrimaryButton, SecondaryButton, Seg, Tooltip, TooltipContent, TooltipTrigger, IconKeyButton, cn } from '@dnd/ui';
import { Check, ChevronDown, Dices, EyeOff, Lock, RotateCcw, Sparkles, X } from '@dnd/ui/icons';
import type { RollMode } from '@dnd/mechanics/rolls';
import { ownPcOf, type TokensState } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { rollInitiative } from '../../session/initiativeView';
import { prefersReducedMotion } from '../../session/motion';
import { trySendCommand, useModuleState, useSessionStore } from '../../session/store';
import { Mark } from '../tokens/SheetMarks';
import { bonusFor, rollFormula, typedKey, withMod, type Advantage } from './dice';
import type { Asked, Badge, Pill, ShownRoll } from './rollPills';
import { sendOrKeep, useUnsent } from './unsent';

const sign = (n: number): string => (n >= 0 ? `+${n}` : `${n}`);

/** An icon-only control and its name, on hover and on keyboard focus. */
function Tip({ words, children }: { words: string; children: React.ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{words}</TooltipContent>
    </Tooltip>
  );
}

/** A mark with no control behind it, named the same way. */
function MarkTip({ words, className, children }: { words: string; className?: string; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span role="img" aria-label={words} tabIndex={0} />} className={cn('outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus', className)}>
        {children}
      </TooltipTrigger>
      <TooltipContent>{words}</TooltipContent>
    </Tooltip>
  );
}

/** The number tile: the total, a natural 20 ringed, a natural 1 in red; lands with a spring. */
function Tile({ roll, small }: { roll: ShownRoll; small: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    const a = el.animate([{ transform: 'scale(.5)', opacity: 0.3 }, { transform: 'scale(1)', opacity: 1 }], { duration: 360, easing: 'cubic-bezier(.34,1.56,.64,1)' });
    return () => a.cancel();
  }, [roll.id]);
  const words = roll.nat === 20 ? 'Natural 20' : roll.nat === 1 ? 'Natural 1' : 'Total';
  return (
    <MarkTip words={`${words} ${roll.total}`} className="shrink-0">
      <span
        ref={ref}
        data-testid="pill-total"
        data-nat={roll.nat}
        className={cn(
          'grid place-items-center font-mono font-medium tracking-[-.03em] text-on-ink',
          small ? 'size-[30px] rounded-control text-sm' : 'size-9 rounded-float text-base',
          roll.nat === 1 ? 'bg-danger' : 'bg-ink',
          roll.nat === 20 && 'shadow-[0_0_0_2px_var(--panel),0_0_0_4px_var(--ink)]',
        )}
      >
        {roll.total}
      </span>
    </MarkTip>
  );
}

/** The question-mark tile: no number yet, or none this seat may know. */
function QTile({ words, small, spin }: { words: string; small: boolean; spin?: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!spin || !el || typeof el.animate !== 'function' || prefersReducedMotion()) return;
    const a = el.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 620, iterations: Infinity, easing: 'cubic-bezier(.5,0,.5,1)' });
    return () => a.cancel();
  }, [spin]);
  return (
    <MarkTip words={words} className="shrink-0">
      <span
        className={cn(
          'grid place-items-center font-mono font-medium',
          small ? 'size-[30px] rounded-control text-sm' : 'size-9 rounded-float text-base',
          spin ? 'bg-ink text-on-ink' : 'border border-dashed border-line-strong bg-panel-2 text-text-2',
        )}
      >
        {spin ? <Dices ref={ref} aria-hidden strokeWidth={1.75} className="size-4" /> : '?'}
      </span>
    </MarkTip>
  );
}

const Sep = () => <i aria-hidden className="mx-0.5 h-[9px] w-px bg-line-strong" />;

const MODE_MARK: Partial<Record<RollMode, { words: string; blind: boolean }>> = {
  dm: { words: 'To DM', blind: false },
  gmonly: { words: 'GM only', blind: false },
  blind: { words: 'Blind', blind: true },
};

/** R2 to R7, R10, A4: what was rolled, its marks, the formula over the dice. */
function Result({ roll, small }: { roll: ShownRoll; small: boolean }) {
  const bits: ReactNode[] = [];
  if (roll.nat === 20)
    bits.push(
      <span key="n20" className="inline-flex items-center gap-1">
        <Sparkles aria-hidden strokeWidth={2} className="size-[11px]" />
        Natural 20
      </span>,
    );
  if (roll.nat === 1) bits.push(<span key="n1">Natural 1</span>);
  if (roll.verdict)
    bits.push(
      <span key="v" data-testid="pill-verdict">
        <span className={cn('font-medium', roll.verdict === 'fail' ? 'text-danger' : 'text-text')}>{roll.verdict === 'pass' ? 'Pass' : 'Fail'}</span>
        {roll.dc !== undefined && `, DC ${roll.dc}`}
      </span>,
    );
  if (roll.sub)
    bits.push(
      <span key="sub" className="truncate">
        {roll.sub}
      </span>,
    );
  const mark = !roll.answer ? MODE_MARK[roll.mode] : undefined;
  if (mark) {
    const Icon = mark.blind ? EyeOff : Lock;
    bits.push(
      <span key="mode" className="inline-flex items-center gap-1" data-testid="pill-private">
        <Icon aria-hidden strokeWidth={2} className="size-[11px]" />
        {mark.words}
      </span>,
    );
  }
  if (roll.sent)
    bits.push(
      <span key="sent" className="inline-flex items-center gap-1">
        <Check aria-hidden strokeWidth={2} className="size-[11px]" />
        Sent to the DM
      </span>,
    );
  const named = !!roll.label;
  const plain = roll.again?.formula ?? roll.formula ?? '';
  return (
    <>
      <Tile roll={roll} small={small} />
      <span className="flex min-w-0 flex-col gap-px">
        <b className={cn('truncate text-[13px] leading-tight font-medium text-text', !named && 'font-mono')}>{roll.label ?? roll.formula}</b>
        {bits.length > 0 && (
          <small className="flex items-center gap-1 text-[11px] leading-snug text-text-3">
            {bits.map((b, i) => (
              <span key={i} className="contents">
                {i > 0 && <Sep />}
                {b}
              </span>
            ))}
          </small>
        )}
      </span>
      <span className="ml-auto flex flex-col items-end pl-2 font-mono text-[11px] leading-[1.35] text-text-3" data-testid="pill-dice">
        {named && roll.formula && <span className="max-w-[150px] truncate">{roll.formula}</span>}
        {roll.dice && (
          <span className="max-w-[150px] truncate text-text-2">
            {roll.dropped !== undefined && (
              <>
                <s className="text-text-3 decoration-[1.5px]" aria-label={`dropped ${roll.dropped}`}>
                  {roll.dropped}
                </s>{' '}
              </>
            )}
            {roll.dice}
          </span>
        )}
      </span>
      {roll.again && (
        <span className="flex items-center pl-1.5">
          <Tip words="Roll again">
            <IconKeyButton
              size={26}
              icon={RotateCcw}
              label={`Roll ${plain} again`}
              data-testid="pill-again"
              onClick={() => rollFormula(roll.again!.formula, roll.mode, 'none', roll.again!.title)}
            />
          </Tip>
        </span>
      )}
    </>
  );
}

const UNSEEN = 'Not seen on your sheet yet';

const sendTriggers = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('triggers', action, payload);

/** R8, R9, C2, D5: the seat's own request, with Roll and the bonus filled in; the arrow unfolds the rest. */
function Ask({ ask, small, bare, open, onOpen }: { ask: Asked; small: boolean; bare: boolean; open: boolean; onOpen: (open: boolean) => void }) {
  const tokens = useModuleState<TokensState>('tokens');
  const me = useSessionStore((s) => s.you?.identityId);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const connected = useDetectedSheet((s) => s.connected);
  const def = me && tokens?.library ? ownPcOf(tokens, me) : undefined;
  const dmOnly = ask.kind === 'prompt' && ask.dmOnly;
  // A death save is a plain d20: nothing to add, nothing to unfold.
  const deathSave = ask.kind === 'death-save';
  const plain = dmOnly || deathSave;
  const [check, kind] = ask.kind === 'initiative' || deathSave ? (['initiative', 'initiative'] as const) : ([ask.check, ask.save ? 'save' : 'check'] as const);
  const { bonus, from, proficiency }: ReturnType<typeof bonusFor> = plain ? { bonus: 0, from: 'none' } : bonusFor(def, check, kind);
  /** What the player typed over the offered bonus; null until they do. */
  const [typed, setTyped] = useState<string | null>(null);
  const [adv, setAdv] = useState<Advantage>('none');
  const [busy, setBusy] = useState(false);
  const key = `${ask.kind}:${ask.id}`;
  const unsent = useUnsent((s) => s.kept.some((k) => k.key === key));
  const n = Number(typed?.trim().replace(/^\+/, '').replace('−', '-') || NaN);
  const use = open && Number.isInteger(n) ? Math.max(-40, Math.min(40, n)) : bonus;
  const advantage = open && adv !== 'none' ? adv : undefined;

  const roll = () => {
    // Roll stays shut only once the roll went; a kept one is replaced by another press.
    const send = () => {
      const adv = advantage ? { adv: advantage } : {};
      const went =
        ask.kind === 'request'
          ? trySendCommand('rolls', 'roll-result', { requestId: ask.id, formula: withMod(20, use), ...adv })
          : ask.kind === 'prompt'
            ? trySendCommand('triggers', 'roll-prompt', { ...(sceneId ? { sceneId } : {}), promptId: ask.id, modifier: use, ...adv })
            : deathSave
              ? trySendCommand('rolls', 'roll', { formula: '1d20', mode: 'public', title: ask.label, kind: 'death-save', ...(def ? { characterName: def.name } : {}) })
              : rollInitiative(ask.id, withMod(20, use), advantage);
      setBusy(went);
      // Another number than the one offered is the character's from now on.
      if (went && def && use !== bonus) trySendCommand('tokens', 'pc-set-bonus', { key: typedKey(check, kind), bonus: use });
      return went;
    };
    sendOrKeep({ label: ask.label, key, send });
    onOpen(false);
  };
  const head = ask.kind === 'initiative' ? 'Roll initiative' : ask.kind === 'death-save' ? ask.label : `${ask.label}${ask.dc !== undefined ? `, DC ${ask.dc}` : ''}`;
  const linked = !!def?.sheet && connected;
  // A linked sheet knows the real bonus; until one of its rolls has shown it, this number is a guess.
  const guess = !plain && !!def?.sheet && from !== 'seen' && from !== 'typed';
  const guessed = guess && use === bonus;
  // Only a sheet this browser hears can answer.
  const sheetFirst = guess && connected;
  const source =
    ask.kind === 'initiative'
      ? 'The fight is starting'
      : ask.kind === 'prompt'
        ? ask.source
        : linked
          ? 'Roll here or on your sheet'
          : deathSave
            ? '10 or more is a pass'
            : 'The DM asks';
  const hint = guess
    ? UNSEEN
    : from === 'typed'
      ? 'You typed this'
      : from === 'seen'
        ? `Seen in your rolls${proficiency ? ` · ${proficiency}` : ''}`
        : 'No bonus on your sheet';
  const RollButton = sheetFirst ? SecondaryButton : PrimaryButton;
  return (
    <>
      <QTile words="Waiting for your roll" small={small} />
      <span className="flex min-w-0 flex-col gap-px">
        <b className="truncate text-[13px] leading-tight font-medium text-text" data-testid="pill-ask-title">
          {head}
        </b>
        <small className={cn('truncate text-[11px] leading-snug', sheetFirst && !unsent ? 'font-medium text-text' : 'text-text-3')} data-testid="pill-ask-source">
          {unsent ? 'Not sent yet' : sheetFirst ? 'Roll on your sheet' : source}
        </small>
      </span>
      <span className="ml-auto flex items-center gap-0.5 pl-1.5">
        {guessed ? (
          <Tip words={UNSEEN}>
            <RollButton className="h-[26px]" disabled={busy} data-testid="pill-roll" onClick={roll}>
              {sheetFirst ? 'Roll here' : 'Roll'} <span className="font-mono">{sign(use).replace('-', '−')}?</span>
            </RollButton>
          </Tip>
        ) : (
          <RollButton className="h-[26px]" disabled={busy} data-testid="pill-roll" onClick={roll}>
            {sheetFirst ? 'Roll here' : 'Roll'} {!deathSave && <span className="font-mono">{sign(use)}</span>}
          </RollButton>
        )}
        {dmOnly ? (
          <Tip words="Dismiss">
            <IconKeyButton size={26} icon={X} label={`Dismiss ${ask.label}`} data-testid="pill-dismiss" onClick={() => sendTriggers('dismiss-prompt', { ...(sceneId ? { sceneId } : {}), promptId: ask.id })} />
          </Tip>
        ) : deathSave ? null : (
          <Tip words="Bonus and advantage">
            <IconKeyButton
              size={26}
              icon={ChevronDown}
              label="Change the bonus or roll with advantage"
              aria-expanded={open}
              data-testid="pill-unfold"
              className={cn('[&_svg]:transition-transform [&_svg]:duration-200 [&_svg]:ease-[var(--ease-enter)] motion-reduce:[&_svg]:transition-none', open && '[&_svg]:rotate-180')}
              onClick={() => onOpen(!open)}
            />
          </Tip>
        )}
      </span>
      {!plain && (
        // Unfolds in place under the pill (over it on a phone, where the pill sits low): a grid row
        // from 0fr to 1fr, a true ramp, no second card.
        <div
          className={cn(
            'absolute z-[2] grid w-[244px] transition-[grid-template-rows] duration-[260ms] ease-[var(--ease-enter)] motion-reduce:transition-none',
            bare ? 'bottom-[calc(100%+6px)] max-w-full' : 'top-[calc(100%+6px)]',
            open ? 'grid-rows-[1fr]' : 'pointer-events-none grid-rows-[0fr]',
          )}
          style={{ right: bare ? 0 : small ? 54 : 68 }}
          data-testid="pill-more"
          data-open={open || undefined}
          inert={!open}
        >
          <div className={cn('min-h-0 overflow-hidden transition-opacity duration-150 motion-reduce:transition-none', open ? 'opacity-100' : 'opacity-0')}>
            <div className={cn('mx-px flex flex-col gap-2 rounded-[10px] border border-line bg-panel p-2.5 shadow', bare ? 'mt-3.5' : 'mb-3.5')}>
              <div className="flex items-center gap-1.5 text-xs text-text-2">
                <span className="font-mono">1d20</span>
                <Input
                  className="w-[52px] font-mono text-xs"
                  aria-label="Bonus"
                  data-testid="pill-bonus"
                  value={typed ?? sign(bonus)}
                  onChange={(e) => setTyped(e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') roll();
                  }}
                />
                <small className="text-[11px] text-text-3">{hint}</small>
              </div>
              <Seg
                aria-label="Advantage"
                value={adv}
                onValueChange={(v) => setAdv(v as Advantage)}
                options={[
                  { value: 'none', label: 'Normal' },
                  { value: 'adv', label: 'Adv', testId: 'pill-adv' },
                  { value: 'dis', label: 'Dis', testId: 'pill-dis' },
                ]}
              />
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The pill itself, at the size of the seat's disc (60 for the DM, 46 for a player). `bare` is the
 * pill with no portrait to sit under: a phone, where the rail is not shown.
 */
export function RollPill({ pill, d, bare = false }: { pill: Pill; d: number; bare?: boolean }) {
  const small = d < 50;
  const t = small ? 30 : 36;
  const [open, setOpen] = useState(false);
  const askId = pill.st === 'ask' ? pill.ask.id : null;
  // A new request closes what the last one unfolded.
  const [heldAsk, setHeldAsk] = useState(askId);
  if (heldAsk !== askId) {
    setHeldAsk(askId);
    setOpen(false);
  }
  const label = pill.st === 'rolling' || pill.st === 'wait' || pill.st === 'unsent' ? pill.label : pill.st === 'ask' ? pill.ask.label : pill.roll.label;
  return (
    <div
      role="status"
      aria-label={label ? `Roll: ${label}` : 'Roll'}
      data-testid="roll-pill"
      data-state={pill.st}
      className={cn('relative flex items-center rounded-pill border border-line bg-panel whitespace-nowrap shadow', small ? 'min-w-[208px] gap-2' : 'min-w-[246px] gap-2.5')}
      style={{ height: d, maxWidth: bare ? '100%' : 430, paddingRight: bare ? 8 : d + 8, paddingLeft: (d - t) / 2 }}
    >
      {pill.st === 'rolling' && (
        <>
          <QTile words="Rolling" small={small} spin />
          <span className="flex min-w-0 flex-col gap-px">
            <b className="text-[13px] leading-tight font-medium text-text">Rolling…</b>
            {pill.label && <small className="truncate text-[11px] text-text-3">{pill.label}</small>}
          </span>
        </>
      )}
      {pill.st === 'wait' && (
        <>
          <QTile words="No roll yet" small={small} />
          <span className="flex min-w-0 flex-col gap-px">
            <b className="truncate text-[13px] leading-tight font-medium text-text">{pill.label}</b>
            <small className="text-[11px] text-text-3">Roll requested{pill.dc !== undefined ? `, DC ${pill.dc}` : ''}</small>
          </span>
        </>
      )}
      {pill.st === 'unsent' && (
        <>
          <QTile words="Waiting for the connection" small={small} />
          <span className="flex min-w-0 flex-col gap-px">
            <b className="truncate text-[13px] leading-tight font-medium text-text">{pill.label}</b>
            <small className="text-[11px] text-text-3">Not sent yet</small>
          </span>
        </>
      )}
      {pill.st === 'blind' && (
        <>
          <QTile words="Hidden from you" small={small} />
          <span className="flex min-w-0 flex-col gap-px">
            <b className="truncate text-[13px] leading-tight font-medium text-text">{pill.roll.label ?? pill.roll.formula ?? 'Roll'}</b>
            <small className="inline-flex items-center gap-1 text-[11px] text-text-3">
              <EyeOff aria-hidden strokeWidth={2} className="size-[11px]" />
              Blind: only the DM sees it
            </small>
          </span>
        </>
      )}
      {pill.st === 'result' && <Result roll={pill.roll} small={small} />}
      {pill.st === 'ask' && <Ask key={pill.ask.id} ask={pill.ask} small={small} bare={bare} open={open} onOpen={setOpen} />}
    </div>
  );
}

/** R12: the last total, left on the portrait once the pill has folded, until the seat's next roll. */
export function RollBadge({ badge }: { badge: Badge }) {
  return (
    <Mark
      words={`Last roll: ${badge.label} ${badge.total}`}
      className={cn(
        'absolute -top-1 -left-1.5 z-[4] h-[18px] min-w-5 rounded-key px-1 font-mono text-[10.5px] leading-none font-medium text-on-ink',
        badge.nat === 1 ? 'bg-danger' : 'bg-ink',
      )}
    >
      <span data-testid="rail-badge">{badge.total}</span>
    </Mark>
  );
}
