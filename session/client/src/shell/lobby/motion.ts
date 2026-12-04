// The lobby's small motions, on the Web Animations API and the motion tokens in
// `packages/ui/src/theme/tokens.css`. Nothing here runs on a loop: each helper animates one
// change once. Where the browser cannot animate (or the player asks for less motion) the end
// state simply shows.

export const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether this element can be animated at all here. */
export const canAnimate = (el: Element | null | undefined): el is HTMLElement => !!el && typeof (el as HTMLElement).animate === 'function';

/** A motion token's value, as the Web Animations API takes it (it cannot read `var()`). */
export function motionToken(name: '--ease-enter' | '--ease-exit' | '--ease-spring'): string;
export function motionToken(name: '--duration-enter' | '--duration-exit'): number;
export function motionToken(name: string): string | number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (name.startsWith('--duration')) return parseFloat(raw) || 150;
  return raw || 'ease-out';
}

/** Fades a block in where it now stands, with a slight lift or grow. */
export function arrive(el: HTMLElement | null, from: 'rise' | 'grow' | 'fade' = 'fade'): void {
  if (!canAnimate(el) || prefersReducedMotion()) return;
  const transform = from === 'rise' ? 'translateY(4px)' : from === 'grow' ? 'scale(0.94)' : 'none';
  el.animate([{ opacity: 0, transform }, { opacity: 1, transform: 'none' }], {
    duration: from === 'grow' ? 220 : motionToken('--duration-enter'),
    easing: motionToken('--ease-enter'),
  });
}

/** Fades a block out with a slight shrink, then calls `done`. Returns a cancel. */
export function depart(el: HTMLElement | null, done: () => void): () => void {
  if (!canAnimate(el) || prefersReducedMotion()) {
    done();
    return () => {};
  }
  const a = el.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.94)' }], {
    duration: 180,
    easing: motionToken('--ease-exit'),
    fill: 'forwards',
  });
  a.finished.then(done, () => {});
  return () => a.cancel();
}

/** Grows or shrinks a block from the height it had to the height it has now, with a crossfade. */
export function resize(el: HTMLElement | null, fromHeight: number): void {
  if (!canAnimate(el)) return;
  if (prefersReducedMotion()) {
    el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionToken('--duration-enter'), easing: 'linear' });
    return;
  }
  const to = el.getBoundingClientRect().height;
  const easing = motionToken('--ease-enter');
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionToken('--duration-enter'), delay: 60, easing, fill: 'backwards' });
  if (Math.abs(to - fromHeight) < 1) return;
  el.style.overflow = 'hidden';
  el.animate([{ height: `${fromHeight}px` }, { height: `${to}px` }], { duration: 240, easing }).finished.then(
    () => el.style.removeProperty('overflow'),
    () => el.style.removeProperty('overflow'),
  );
}

/** Draws a tick's stroke in once, from its start to its end. */
export function drawIn(svg: Element | null): void {
  if (!svg || prefersReducedMotion()) return;
  for (const path of svg.querySelectorAll<SVGGeometryElement>('path, polyline')) {
    if (typeof path.animate !== 'function') return;
    path.animate([{ strokeDasharray: '24', strokeDashoffset: '24' }, { strokeDasharray: '24', strokeDashoffset: '0' }], {
      duration: 320,
      easing: motionToken('--ease-enter'),
    });
  }
}
