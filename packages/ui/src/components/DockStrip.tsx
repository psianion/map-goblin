import { useLayoutEffect } from 'react';
import { useSideScroll } from '../lib/useSideScroll';
import { cn } from '../lib/utils';

type DockStripProps = React.ComponentProps<'div'> & {
  /** The strip's name for a reader that sees no caption. */
  label: string;
  /** When the dock runs out of room: before the other strips, or only once those are at their smallest. */
  gives?: 'first' | 'last';
  /** The least it shrinks to, in px: two tiles and their gap, and whatever else stands between them. */
  least?: number;
};

const PICKED = '[data-composite="tile"][data-active]';

/** Scrolls a picked tile into the strip when none shows. The strip alone moves, never the dock. */
function reveal(row: HTMLElement): void {
  const s = row.getBoundingClientRect();
  const picked = [...row.querySelectorAll(PICKED)].map((t) => t.getBoundingClientRect());
  if (picked.length === 0 || picked.some((t) => t.left >= s.left - 1 && t.right <= s.right + 1)) return;
  row.scrollLeft += picked[0].left < s.left ? picked[0].left - s.left : picked[0].right - s.right;
}

/**
 * A dock column's pictures in one row. It is the part of a dock that gives way: down to two
 * tiles, scrolling inside itself by its bar or a plain wheel, the picked tile kept in view. A
 * strip of one or two tiles is as wide as they are, never wider and never scrolled.
 */
function DockStrip({ label, gives = 'first', least = 118, className, children, ...props }: DockStripProps) {
  const row = useSideScroll<HTMLDivElement>();
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    // The tiles may be drawn by components of their own, so they are counted where they land.
    const count = () => el.parentElement?.toggleAttribute('data-few', el.querySelectorAll('[data-slot="tile-thumb"]').length < 3);
    count();
    reveal(el);
    // A pick, or a picked tile that arrives late (the packs load after boot). One only moved by a reorder is not new.
    const tiles = new MutationObserver((records) => {
      count();
      const moved = new Set(records.flatMap((r) => [...r.removedNodes]));
      const arrived = (n: Node) => n instanceof Element && !moved.has(n) && (n.matches(PICKED) || n.querySelector(PICKED) !== null);
      if (records.some((r) => r.type === 'attributes' || [...r.addedNodes].some(arrived))) reveal(el);
    });
    tiles.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-active'] });
    const width = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => reveal(el));
    width?.observe(el);
    return () => {
      tiles.disconnect();
      width?.disconnect();
    };
  }, [row]);
  return (
    // The grid is as wide as its tiles and asks for none of it, so `least` is all the column holds out for.
    <div
      data-composite="dock-strip"
      data-gives={gives}
      className="grid min-w-[var(--strip-least)] grid-cols-[minmax(0,max-content)] data-[few]:min-w-max"
      style={{ '--strip-least': `${least}px` } as React.CSSProperties}
    >
      <div
        ref={row}
        role="group"
        aria-label={label}
        // It clips what sticks out of it, so focus is drawn inside the tile.
        className={cn('flex gap-1.5 overflow-x-auto overflow-y-hidden [&_:focus-visible]:-outline-offset-2', className)}
        {...props}
      >
        {children}
      </div>
    </div>
  );
}

export { DockStrip };
