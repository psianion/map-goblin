// The pieces every dock tab is laid out with: zones, card rows, column lists, the header line and
// the reason under a control. Widths and row counts come from rules.ts.

import type { CSSProperties, ReactNode } from 'react';
import { cn } from '@dnd/ui';
import { rem, type CardSize, type ColumnSize, type ZoneSize } from './rules';
import { useSideScroll } from './useSideScroll';
import './dock.css';

/** Grey 11 px text on a 14 px line: hints, reasons, captions. */
export const NOTE = 'text-[0.6875rem] leading-[0.875rem] text-text-3';

/** A plain card's outline; `CARD_ON` marks the picked one. */
export const CARD = 'relative flex flex-col rounded-float border border-line bg-panel p-2';
export const CARD_ON = 'border-transparent ring-[1.5px] ring-ink ring-inset';
/** A card's name: 13 on a 16 line. */
export const CARD_NAME = 'text-[0.8125rem] leading-4 font-medium text-text';

/** An ink button as tall as the hairline ones beside it. */
export const SMALL_PRIMARY = 'h-6 px-2.5 text-[0.6875rem]';

/** A segmented control as wide as its zone: its cells share the width, none narrower than its word. */
export const SEG_WIDE =
  'w-full [&>[data-slot=toggle-group-item]]:min-w-max [&>[data-slot=toggle-group-item]]:flex-1 [&>[data-slot=toggle-group-item]]:px-1';

/** A select as wide as its place, what it holds cut with an ellipsis. */
const FULL_SELECT =
  '[&>[data-slot=select-trigger]]:w-full [&>[data-slot=select-trigger]]:min-w-0 [&>[data-slot=select-trigger]>[data-slot=select-value]]:block [&>[data-slot=select-trigger]>[data-slot=select-value]]:truncate [&>[data-slot=select-trigger]>[data-slot=select-value]]:leading-4';
/** A setting row with its label over its field, both as wide as their place. */
export const STACKED = cn(
  'w-full grid-cols-1 content-start gap-y-[0.1875rem] [&>label]:leading-[0.875rem] [&>input]:w-full [&>input]:min-w-0',
  FULL_SELECT,
);
/** A setting row on one line, a short label then its select, so rows under each other line up. */
export const INLINE_SELECT = cn('min-h-6 w-full grid-cols-[2.375rem_minmax(0,1fr)]', FULL_SELECT);
/** A select alone, its label for a screen reader only. */
export const BARE_SELECT = cn('relative min-h-6 w-full grid-cols-1 [&>label]:sr-only', FULL_SELECT);

/** The zones of a body, side by side with a hairline between each two. */
export function Zones({ children, className, ...props }: { children: ReactNode; className?: string; 'data-testid'?: string; 'data-fog'?: string }) {
  return (
    <div className={cn('dock-zones', className)} {...props}>
      {children}
    </div>
  );
}

/** One zone: its small uppercase name, an optional hint beside it that shortens and a small button at the line's end, and what it holds. */
export function Zone({
  label,
  hint,
  action,
  size,
  className,
  children,
  'data-testid': testId,
}: {
  label: string;
  hint?: ReactNode;
  /** No taller than 18: it stands out of the 10 px line without moving what is under it. */
  action?: ReactNode;
  size: ZoneSize;
  className?: string;
  children: ReactNode;
  'data-testid'?: string;
}) {
  const style = {
    '--zone-wide-min': rem(size.min),
    ...(size.narrowMin === undefined ? {} : { '--zone-narrow-min': rem(size.narrowMin) }),
    '--zone-max': size.max === 'content' ? 'max-content' : rem(size.max),
    '--zone-grow': size.first ? 1000 : 1,
  } as CSSProperties;
  return (
    <section aria-label={label} className={cn('dock-zone', className)} style={style} data-testid={testId}>
      <div className="flex h-2.5 min-w-0 shrink-0 items-center gap-2.5">
        <span className="max-w-full shrink-0 truncate text-[0.59375rem] leading-[0.625rem] font-semibold tracking-[0.07em] text-text-3 uppercase">{label}</span>
        {hint && <span className={cn(NOTE, '-my-0.5 min-w-0 truncate')}>{hint}</span>}
        {action && <span className="-my-1 ml-auto flex shrink-0">{action}</span>}
      </div>
      {children}
    </section>
  );
}

/**
 * A row of cards between a smallest and a largest width: they shrink together, then the row
 * scrolls sideways. Buttons that belong to the row stand outside it. `rows={2}` stacks them two high.
 */
export function CardRow({ size, rows, className, children, ...props }: { size: CardSize; rows?: 2; className?: string; children: ReactNode; 'data-testid'?: string; 'aria-label'?: string }) {
  const ref = useSideScroll<HTMLUListElement>();
  return (
    <ul
      ref={ref}
      className={cn('dock-row dock-scroll dock-cards', className)}
      data-rows={rows}
      style={{ '--card-min': rem(size.min), '--card-max': rem(size.max) } as CSSProperties}
      {...props}
    >
      {children}
    </ul>
  );
}

/** A list that fills a column of `size.rows`, then the next, and scrolls sideways once columns run out. */
export function ColumnList({ size, className, children, ...props }: { size: ColumnSize; className?: string; children: ReactNode; 'data-testid'?: string; 'aria-label'?: string }) {
  const ref = useSideScroll<HTMLUListElement>();
  return (
    <ul
      ref={ref}
      className={cn('dock-row dock-scroll dock-columns', className)}
      data-wide={size.wide ? '' : undefined}
      style={
        {
          '--column-rows': size.rows,
          '--row-height': rem(size.height),
          '--row-gap': rem(size.rowGap),
          '--column-gap': rem(size.columnGap),
        } as CSSProperties
      }
      {...props}
    >
      {children}
    </ul>
  );
}

/** One line over a body's zones: its controls from the left, whole, then a hint, the only part that shortens. */
export function HeaderLine({ hint, className, children, ...props }: { hint?: ReactNode; className?: string; children: ReactNode; 'data-testid'?: string }) {
  return (
    <div className={cn('mb-2.5 flex min-w-0 shrink-0 items-center gap-2 [&>*]:shrink-0', className)} {...props}>
      {children}
      {hint && <span className={cn(NOTE, 'min-w-0 !shrink truncate')}>{hint}</span>}
    </div>
  );
}

/** Why a control is off, or what it does: two lines at most, beside or under it. */
export function Reason({ danger, className, children, ...props }: { danger?: boolean; className?: string; children: ReactNode; 'data-testid'?: string }) {
  return (
    <p className={cn(NOTE, 'text-pretty', danger && 'text-danger', className)} {...props}>
      {children}
    </p>
  );
}
