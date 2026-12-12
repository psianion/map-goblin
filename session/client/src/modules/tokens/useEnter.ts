import { useLayoutEffect, type RefObject } from 'react';

/**
 * A card's arrival: a short slide and fade from `from` (a CSS translate), so it reads as opened
 * from where it stands. None with reduced motion.
 */
export function useEnter(ref: RefObject<HTMLElement | null>, key: unknown, from = '0 4px', delay = 0): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof el.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const a = el.animate([{ opacity: 0, translate: from }, { opacity: 1, translate: '0 0' }], {
      duration: 160,
      delay,
      easing: 'cubic-bezier(.16,1,.3,1)',
      fill: 'backwards',
    });
    return () => a.cancel();
  }, [ref, key, from, delay]);
}
