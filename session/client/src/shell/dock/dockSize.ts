// How tall the DM's dock is right now, for what has to keep clear of it: the camera, the toasts,
// an open sheet. One observer on the dock itself, so every reader hears an open, a fold, the chip
// row and a UI scale change, and nothing polls.

import { useLayoutEffect, type RefObject } from 'react';

const listeners = new Set<() => void>();

/** Told each time the dock's height has changed. */
export function onDockResize(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The dock's height in px, off the page; 0 on a seat with no dock. */
export const dockHeight = (): number => document.querySelector('[data-testid="dock"]')?.getBoundingClientRect().height ?? 0;

/** The distance from the window's bottom edge to `gap` (a CSS length) above the dock, which itself stands 0.75rem off it. */
export const aboveDock = (gap: string): string => `calc(var(--dock-height, 2.875rem) + 0.75rem + ${gap})`;

/** Says the dock's height to CSS as `--dock-height` and to `onDockResize`. Called once, by the dock. */
export function useDockSize(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let said = -1;
    const say = (): void => {
      const height = el.getBoundingClientRect().height;
      if (height === said) return;
      said = height;
      document.documentElement.style.setProperty('--dock-height', `${height}px`);
      for (const l of listeners) l();
    };
    say();
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(say);
    watch?.observe(el);
    return () => {
      watch?.disconnect();
      document.documentElement.style.removeProperty('--dock-height');
    };
  }, [ref]);
}
