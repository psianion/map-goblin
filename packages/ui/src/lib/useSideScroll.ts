import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from 'react';

/** How deep an edge fades at most: 32 at 100%. */
const FADE = '2rem';

/**
 * A row that scrolls sideways: a soft fade on a side that has more, as deep as what is hidden
 * there up to its full depth, and a plain mouse wheel turned sideways while there is somewhere to
 * go. Written straight to the node, on scroll and when a size changes; nothing renders.
 */
export function useSideScroll<T extends HTMLElement>(): RefObject<T | null> {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fade = (): void => {
      const left = el.scrollLeft;
      const right = el.scrollWidth - el.clientWidth - left;
      // Under a pixel is rounding, not a hidden card.
      el.toggleAttribute('data-more', left >= 1 || right >= 1);
      el.style.setProperty('--fade-left', left >= 1 ? `min(${FADE}, ${left}px)` : '0px');
      el.style.setProperty('--fade-right', right >= 1 ? `min(${FADE}, ${right}px)` : '0px');
    };
    const wheel = (e: WheelEvent): void => {
      if (e.defaultPrevented || e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const room = el.scrollWidth - el.clientWidth;
      const to = Math.max(0, Math.min(room, el.scrollLeft + e.deltaY));
      if (room < 1 || to === el.scrollLeft) return;
      e.preventDefault();
      el.scrollLeft = to;
    };
    fade();
    el.addEventListener('scroll', fade, { passive: true });
    el.addEventListener('wheel', wheel, { passive: false });
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        el.removeEventListener('scroll', fade);
        el.removeEventListener('wheel', wheel);
      };
    }
    // The row's own width, its cards', and a card added or taken away.
    const sizes = new ResizeObserver(fade);
    const watch = (): void => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of el.children) sizes.observe(child);
    };
    const cards = new MutationObserver(watch);
    cards.observe(el, { childList: true });
    watch();
    return () => {
      el.removeEventListener('scroll', fade);
      el.removeEventListener('wheel', wheel);
      sizes.disconnect();
      cards.disconnect();
    };
  }, []);
  return ref;
}

/**
 * A scrolling row's `onFocus`: brings the whole of what Tab lands on into view, clear of the row's
 * `scroll-padding`. A browser leaves a control that shows in part where it is. Not on a click: the
 * control would move from under the pointer.
 */
export function scrollToFocused(e: FocusEvent<HTMLElement>): void {
  if (e.target.matches(':focus-visible')) e.target.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
}
