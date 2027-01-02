import { useLayoutEffect, useRef } from 'react';
import { Button } from '../primitives/button';
import { cn } from '../lib/utils';

export type LevelListItem = { id: string; label: string };

type LevelListProps = {
  levels: LevelListItem[];
  value: string;
  onValueChange: (id: string) => void;
  className?: string;
};

/**
 * The dock's Level column: mono 10 rows, radius 4, 2 apart, the current one panel-3. Three rows
 * show; a longer list scrolls a whole row at a time, the current one kept in view. A name runs
 * 140 wide at most, whole in its tip.
 */
function LevelList({ levels, value, onValueChange, className }: LevelListProps) {
  const list = useRef<HTMLDivElement>(null);
  const at = levels.findIndex((l) => l.id === value);
  useLayoutEffect(() => {
    const el = list.current;
    const row = el?.children[at] as HTMLElement | undefined;
    if (!el || !row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [at, levels.length]);
  // While the list has rows to go to, the wheel is the list's; at its end the dock's row gets it.
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const wheel = (e: WheelEvent): void => {
      const room = el.scrollHeight - el.clientHeight;
      if (e.deltaY < 0 ? el.scrollTop > 0 : el.scrollTop < room - 1) e.stopPropagation();
    };
    el.addEventListener('wheel', wheel, { passive: true });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  return (
    <div
      ref={list}
      data-composite="level-list"
      className={cn('relative flex max-h-[61px] snap-y snap-mandatory flex-col gap-[2px] overflow-x-hidden overflow-y-auto [&_:focus-visible]:-outline-offset-2', className)}
    >
      {levels.map((l) => {
        const on = l.id === value;
        return (
          <Button
            key={l.id}
            variant="ghost"
            aria-pressed={on}
            data-tip={l.label}
            data-active={on ? '' : undefined}
            onClick={() => onValueChange(l.id)}
            className="h-auto w-full snap-start justify-start rounded-key border-0 px-1.5 py-0.5 font-mono text-[10px] leading-normal text-text-3 hover:bg-panel-2 hover:text-text data-[active]:bg-panel-3 data-[active]:text-text"
          >
            <span className="max-w-[140px] truncate">{l.label}</span>
          </Button>
        );
      })}
    </div>
  );
}

export { LevelList };
