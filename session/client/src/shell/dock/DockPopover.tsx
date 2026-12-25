import { useRef, useState, type ReactElement, type ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger, cn } from '@dnd/ui';
import { NOTE } from './parts';
import { useWhenHidden } from './useWhenHidden';

/** Where it stands: on the button's zone from side to side, on the whole dock from top to bottom, so it covers neither. */
function overDock(button: HTMLElement | null) {
  const zone = (button?.closest('.dock-zone') ?? button)?.getBoundingClientRect();
  const dock = button?.closest('[data-testid="dock"]')?.getBoundingClientRect() ?? zone;
  const { left = 0, right = 0, width = 0 } = zone ?? {};
  const { top = 0, bottom = 0, height = 0 } = dock ?? {};
  return { getBoundingClientRect: () => ({ x: left, y: top, left, right, top, bottom, width, height }) };
}

/**
 * What a zone has no room for, over the dock behind one of its buttons: a name with what it covers
 * beside it, as the Sky popover's parts have, then the content. Closed on Esc, on a press outside,
 * and when its tab is put out of sight.
 */
export function DockPopover({
  button,
  label,
  about,
  align = 'start',
  className,
  children,
  'data-testid': testId,
}: {
  button: ReactElement;
  label: string;
  about?: ReactNode;
  align?: 'start' | 'end';
  className?: string;
  children: ReactNode;
  'data-testid'?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  useWhenHidden(() => setOpen(false));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger ref={trigger} render={button} />
      <PopoverContent
        anchor={() => overDock(trigger.current)}
        side="top"
        align={align}
        sideOffset={8}
        className={cn('w-[19rem] gap-0 p-0', className)}
        aria-label={label}
        data-testid={testId}
        data-keeps-digits
      >
        <div className="flex min-w-0 items-center gap-2.5 border-b border-line px-3.5 py-2.5">
          <span className="shrink-0 text-[0.59375rem] leading-[0.625rem] font-semibold tracking-[0.07em] text-text-3 uppercase">{label}</span>
          {about && <span className={cn(NOTE, 'min-w-0 truncate')}>{about}</span>}
        </div>
        {children}
      </PopoverContent>
    </Popover>
  );
}
