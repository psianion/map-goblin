// Table v2 — the player's roll surfaces (boards 5 and 20): the roll bar bottom-centre with its
// privacy (Public or To DM) and the player's own saved rolls, and the result chips that stand
// beside a roller's token for a moment. A request, a trap save and initiative are answered on the
// seat's own pill on the party rail (dice rolls pass, M6), not here.

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FloatBox, Input, SecondaryButton, Seg, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { Plus, X } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import { FORMULA_REFUSED, parseDiceTerms } from '@dnd/core/src/shared/dice-format';
import type { RollEvent, RollMode, RollsState } from '@dnd/mechanics/rolls';
import type { TokensState } from '@dnd/mechanics/tokens';
import { worldToScreen } from '../../renderer/camera';
import { useModuleState, useSessionStore } from '../../session/store';
import { MODE_LABEL, PLAYER_MODES, QUICK_DICE, advantageFits, readsAs, recentResults, rollFormula, sendRolls, tokenOfSeat, type Advantage } from './dice';
import { rollLabel } from './rollKinds';

const CHIP = 'inline-flex h-6 items-center gap-[5px] rounded-pill border border-line bg-panel px-[9px] text-xs whitespace-nowrap text-text-2 transition-[background-color,transform] duration-100 hover:bg-panel-2 active:scale-[.97] motion-reduce:transition-none';

/** B5: the player's own saved rolls, a chip each, and the one place to add or take one away. */
function SavedRow({ mode, adv, onRolled, note }: { mode: RollMode; adv: Advantage; onRolled: () => void; note: { text: string; bad: boolean } }) {
  const rolls = useModuleState<RollsState>('rolls');
  const me = useSessionStore((s) => s.you?.identityId);
  const saved = (rolls?.saved ?? []).filter((s) => s.ownerId === me);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [formula, setFormula] = useState('');
  const save = () => {
    const f = formula.replace(/\s+/g, '');
    if (!name.trim() || !parseDiceTerms(f)) return notify.error(name.trim() ? FORMULA_REFUSED : 'A saved roll needs a name.');
    sendRolls('saved-upsert', { name: name.trim(), formula: f });
    setName('');
    setFormula('');
    setEditing(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] font-medium tracking-[.06em] text-text-3 uppercase">Saved</span>
      {saved.map((s) => (
        <span key={s.id} className="inline-flex items-center">
          <button
            type="button"
            className={CHIP}
            data-testid="roll-bar-saved"
            onClick={() => {
              rollFormula(s.formula, mode, advantageFits(s.formula) ? adv : 'none', s.name);
              onRolled();
            }}
          >
            {s.name} <span className="font-mono text-[11px] text-text-3">{s.formula}</span>
          </button>
          {editing && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <button type="button" aria-label={`Delete ${s.name}`} className="ml-0.5 grid size-5 place-items-center rounded-pill text-text-3 hover:bg-panel-2 hover:text-text" onClick={() => sendRolls('saved-delete', { id: s.id })} />
                }
              >
                <X aria-hidden strokeWidth={2} className="size-3" />
              </TooltipTrigger>
              <TooltipContent>Delete {s.name}</TooltipContent>
            </Tooltip>
          )}
        </span>
      ))}
      {editing ? (
        <span className="inline-flex items-center gap-1">
          <Input className="h-6 w-24 text-xs" placeholder="Name" aria-label="Saved roll name" data-testid="roll-bar-saved-name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
          <Input
            className="h-6 w-24 font-mono text-xs"
            placeholder="1d20+5"
            aria-label="Saved roll formula"
            data-testid="roll-bar-saved-formula"
            value={formula}
            onChange={(e) => setFormula(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') save();
            }}
          />
          <SecondaryButton className="h-6" data-testid="roll-bar-saved-add" onClick={save}>
            Save
          </SecondaryButton>
          <SecondaryButton className="h-6" onClick={() => setEditing(false)}>
            Done
          </SecondaryButton>
        </span>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={<button type="button" aria-label="Save a roll with a name" data-testid="roll-bar-saved-new" className={cn(CHIP, 'border-dashed px-1.5')} onClick={() => setEditing(true)} />}
          >
            <Plus aria-hidden strokeWidth={1.75} className="size-[13px]" />
          </TooltipTrigger>
          <TooltipContent>Save a roll with a name</TooltipContent>
        </Tooltip>
      )}
      <span className={cn('ml-auto pl-2.5 text-[11.5px]', note.bad ? 'text-danger' : 'text-text-3')} data-testid="roll-bar-reads" aria-live="polite">
        {note.text}
      </span>
    </div>
  );
}

export function PlayerRollBar() {
  const [formula, setFormula] = useState('');
  const [adv, setAdv] = useState<Advantage>('none');
  const [mode, setMode] = useState<RollMode>('public');
  // B2: Adv and Dis are lit only for a roll with one d20, and go back to Normal after a roll.
  const fits = advantageFits(formula);
  const shownAdv = fits ? adv : 'none';
  const roll = (f: string) => {
    if (!rollFormula(f, mode, advantageFits(f) ? shownAdv : 'none')) {
      notify.error(FORMULA_REFUSED);
      return false;
    }
    setAdv('none');
    return true;
  };
  return (
    // Below `sm` the bar is held inside the 0.75rem gutters and the dice wrap; from `sm` up it is centred.
    <FloatBox
      className="absolute inset-x-3 bottom-3 z-20 mx-auto flex w-fit flex-col gap-[7px] p-2 sm:right-auto sm:left-1/2 sm:mx-0 sm:w-auto sm:-translate-x-1/2"
      data-testid="player-roll-bar"
      data-chrome
      role="region"
      aria-label="Roll"
    >
      <SavedRow mode={mode} adv={shownAdv} onRolled={() => setAdv('none')} note={readsAs(formula)} />
      <div className="flex flex-wrap items-center justify-center gap-1.5 sm:flex-nowrap">
        <span className="relative inline-flex">
          <Input
            className={cn('w-40 pr-6 font-mono', readsAs(formula).bad && 'border-danger')}
            placeholder="1d20+5"
            aria-label="Formula"
            data-testid="roll-bar-formula"
            data-roll-input
            value={formula}
            onChange={(e) => setFormula(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter' && formula.trim() && roll(formula)) setFormula('');
            }}
          />
          <kbd aria-hidden className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 rounded-[3px] border border-line px-1 font-mono text-[10px] leading-tight text-text-3">
            /
          </kbd>
        </span>
        {QUICK_DICE.map((d) => (
          <SecondaryButton key={d} className="px-2 font-mono" data-testid={`roll-bar-d${d}`} onClick={() => roll(`1d${d}`)}>
            d{d}
          </SecondaryButton>
        ))}
        <Seg
          aria-label="Advantage"
          value={shownAdv}
          onValueChange={(v) => setAdv(v as Advantage)}
          options={[
            { value: 'none', label: 'Normal', testId: 'roll-bar-normal' },
            { value: 'adv', label: 'Adv', testId: 'roll-bar-adv', disabled: !fits },
            { value: 'dis', label: 'Dis', testId: 'roll-bar-dis', disabled: !fits },
          ]}
        />
        <Seg
          aria-label="Who sees it"
          value={mode}
          onValueChange={(v) => setMode(v as RollMode)}
          options={PLAYER_MODES.map((m) => ({ value: m, label: MODE_LABEL[m], testId: `roll-bar-mode-${m}` }))}
        />
      </div>
    </FloatBox>
  );
}

/** What a chip names: what was rolled, when the roll says (M4, A2). */
const chipLabel = (e: RollEvent): string | undefined => (e.kind ? rollLabel({ kind: e.kind, subject: e.subject }) : undefined) ?? e.title?.replace(/, DC \d+$/, '');

/** One chip, kept beside its token as the camera moves. */
function Chip({ event, x, y }: { event: RollEvent; x: number; y: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    let raf = 0;
    const step = () => {
      const el = ref.current;
      const at = worldToScreen(x, y);
      if (el && at) {
        el.style.left = `${at.x}px`;
        el.style.top = `${at.y}px`;
        el.style.visibility = 'visible';
      }
      raf = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(raf);
  }, [x, y]);
  // A3: the server's own mark of the natural die, never a read of the dice text.
  const nat = event.nat;
  const label = chipLabel(event);
  return (
    <span
      ref={ref}
      style={{ visibility: 'hidden' }}
      className={cn(
        'pointer-events-none absolute z-20 flex -translate-x-1/2 -translate-y-full items-baseline gap-1.5 rounded-pill border border-line bg-panel px-2 py-0.5 text-[11.5px] whitespace-nowrap text-text-2 shadow-e',
        nat === 20 && 'border-ink ring-1 ring-ink',
      )}
      data-testid="roll-chip"
      data-nat={nat}
      title={[label, event.formula, event.breakdown].filter(Boolean).join(' · ')}
    >
      <b className={cn('font-mono text-[13px] font-medium', nat === 1 ? 'text-danger' : 'text-text')}>{event.total}</b>
      {label}
    </span>
  );
}

/** Each roll with a total from the last few seconds, beside the roller's token. */
export function RollChips() {
  const rolls = useModuleState<RollsState>('rolls');
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const [now, setNow] = useState(() => Date.now());
  // A roll newer than `now` counts as fresh, so it shows the moment it lands; the tick drops it.
  const recent = recentResults(rolls?.log, now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      {recent.flatMap((e) => {
        const token = tokenOfSeat(tokens, sceneId, e.identityId);
        return token ? [<Chip key={e.id} event={e} x={token.x} y={token.y - 0.6} />] : [];
      })}
    </>
  );
}
