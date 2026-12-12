// The small marks a character wears in the DOM surfaces (token card, party rail, character
// sheet): condition icons, the sheet link, the temporary hit points strip, the death save dots
// and the concentration mark. Every one is icon-only or close to it, so every one has its
// words: a tooltip on hover and on keyboard focus, and the same words as its accessible name.

import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { SecondaryButton, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { Brain, Link } from '@dnd/ui/icons';
import type { TokenDef } from '@dnd/mechanics/tokens';
import { BADGE_ICON } from './badgeIcons';
import { badgeKeys, badgeTip, deathSavesOf, deathSaveTip, linkTip, tempShare, tempTip } from './tokenMarks';

/** True inside a row that is itself a button, where a mark cannot be a second tab stop. */
const InRowButton = createContext(false);

/** A button that is a whole row: the marks inside it are not focusable and their words join the
 *  row's own accessible name; hover still shows the tooltip. */
export function RowButton(props: ComponentProps<'button'>) {
  return (
    <InRowButton.Provider value>
      <button type="button" {...props} />
    </InRowButton.Provider>
  );
}

/** An icon-only mark and its words: hover or keyboard focus shows them, and they are its name. */
export function Mark({ words, className, children }: { words: string; className?: string; children: ReactNode }) {
  const inRowButton = useContext(InRowButton);
  return (
    <Tooltip>
      <TooltipTrigger
        render={inRowButton ? <span data-mark={words} /> : <span role="img" aria-label={words} tabIndex={0} data-mark={words} />}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-control text-text-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus',
          className,
        )}
      >
        {children}
        {inRowButton && <span className="sr-only">{words}</span>}
      </TooltipTrigger>
      <TooltipContent>{words}</TooltipContent>
    </Tooltip>
  );
}

type Marked = Pick<TokenDef, 'hp' | 'conditions' | 'concentration' | 'sheet' | 'deathSaves'>;

/** Every condition (and Down, and Concentrating) the character has, as icons with their words, in badge order. */
export function ConditionMarks({ token, className }: { token: Marked; className?: string }) {
  const keys = badgeKeys(token);
  if (keys.length === 0) return null;
  return (
    <span className={cn('inline-flex items-center gap-1', className)} data-testid="condition-marks">
      {keys.map((key) => {
        const Icon = BADGE_ICON[key];
        return (
          <Mark key={key} words={badgeTip(key, token)} className="size-4">
            <Icon aria-hidden strokeWidth={1.75} className="size-3.5" />
          </Mark>
        );
      })}
    </span>
  );
}

/** The link mark: this character follows a D&D Beyond sheet. */
export function LinkMark({ sheet, className }: { sheet: NonNullable<TokenDef['sheet']>; className?: string }) {
  return (
    <Mark words={linkTip(sheet)} className={cn('size-4', className)}>
      <Link aria-hidden strokeWidth={1.75} className="size-3" />
    </Mark>
  );
}

/** Temporary hit points: a dotted strip as long as their share of the maximum, to lay over a bar. */
export function TempStrip({ token }: { token: Pick<TokenDef, 'hp'> }) {
  const share = tempShare(token);
  if (share <= 0 || !token.hp?.temp) return null;
  return (
    <Mark words={tempTip(token.hp.temp)} className="absolute top-0 left-0 h-1.5 w-full justify-start rounded-none">
      <span
        aria-hidden
        data-testid="temp-strip"
        className="block h-0.5 border-t-2 border-dotted border-text"
        style={{ width: `${share * 100}%` }}
      />
    </Mark>
  );
}

/** Three passes to the left, three fails to the right, filled as they are counted. */
export function DeathDots({ token }: { token: Pick<TokenDef, 'hp' | 'deathSaves'> }) {
  const saves = deathSavesOf(token);
  if (!saves) return null;
  const dot = (filled: boolean, fail: boolean, i: number) => (
    <span
      key={`${fail ? 'f' : 'p'}${i}`}
      aria-hidden
      className={cn('size-1.5 rounded-pill border', filled ? (fail ? 'border-danger bg-danger' : 'border-text bg-text') : 'border-text-3')}
    />
  );
  return (
    <Mark words={deathSaveTip(saves)} className="gap-2 px-0.5" >
      <span data-testid="death-dots" className="inline-flex items-center gap-0.5">
        {[0, 1, 2].map((i) => dot(i < saves.passed, false, i))}
      </span>
      <span aria-hidden className="inline-flex items-center gap-0.5">
        {[0, 1, 2].map((i) => dot(i < saves.failed, true, i))}
      </span>
    </Mark>
  );
}

/** What the character concentrates on, with the one action that ends it: the player's own, or the DM's clear. */
export function ConcentrationRow({
  concentration,
  endLabel,
  onEnd,
  testId,
}: {
  concentration: string;
  endLabel: string;
  onEnd: () => void;
  testId: string;
}) {
  return (
    <div className="flex items-center gap-2" data-testid={testId}>
      <Mark words={`Concentrating on ${concentration}`} className="size-4">
        <Brain aria-hidden strokeWidth={1.75} className="size-3.5" />
      </Mark>
      <span className="min-w-0 flex-1 truncate text-xs text-text-2">Concentrating on {concentration}</span>
      <SecondaryButton data-testid={`${testId}-end`} onClick={onEnd}>
        {endLabel}
      </SecondaryButton>
    </div>
  );
}
