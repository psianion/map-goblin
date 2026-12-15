// The party rail's moves during a fight (turn-rail plan 6). Transform and opacity only, through
// the Web Animations API. `look` runs while the rail renders, before the DOM changes, and only
// when the order, the sizes or the set of portraits changed: it notes where each portrait is on
// screen right then (a running move included, so a quick Next takes over from there). `play`
// runs after the commit and glides each one from there to its new place. With reduced motion,
// or no `animate`, nothing moves and nothing is measured.

import { prefersReducedMotion } from '../../session/motion';

const SLIDE_MS = 260;
const STEP_MS = 18;
/** The whole move, stagger included, even for a fight of 20. */
const ALL_MS = 440;
const EASE_ENTER = 'cubic-bezier(.16,1,.3,1)';
const EASE_EXIT = 'cubic-bezier(.4,0,1,1)';

const canMove = (): boolean => typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function' && !prefersReducedMotion();

/** Who went round the end: the one who just acted on Next, the one coming back on Previous. */
export function wrapped(was: readonly string[], now: readonly string[]): string | null {
  const n = now.length;
  if (n < 2 || was.length !== n) return null;
  if (now.every((k, i) => k === was[(i + 1) % n])) return was[0]!;
  if (now.every((k, i) => k === was[(i + n - 1) % n])) return was[n - 1]!;
  return null;
}

export function railMotion() {
  let box: HTMLElement | null = null;
  const els = new Map<string, HTMLElement>();
  let sig = '';
  let order: string[] = [];
  let fighters: string[] = [];
  let before: string[] = [];
  let from = new Map<string, { y: number; opacity: number; scale: number }>();
  let running: Animation[] = [];
  let remembered: string | null = null;
  /** Top of a portrait in the list's content, as it is on screen (a running move included). */
  const yOf = (el: HTMLElement, list: HTMLElement) => el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;

  return {
    /** The scrolling list the portraits sit in. */
    setList(el: HTMLElement | null) {
      box = el;
    },
    track(key: string, el: HTMLElement | null) {
      if (el) els.set(key, el);
      else els.delete(key);
    },
    /** The entry key that last had the turn while this fight runs (plan 2, hidden turn). */
    remember(bar: { active: boolean; current: number; order: readonly { key: string }[] }): string | null {
      if (!bar.active) remembered = null;
      else if (bar.current >= 0) remembered = bar.order[bar.current]?.key ?? null;
      return remembered;
    },
    look(next: string, keys: string[], fighterKeys: string[]) {
      if (next === sig) return;
      sig = next;
      order = keys;
      before = fighters;
      fighters = fighterKeys;
      from = new Map();
      if (!box || !canMove()) return;
      for (const [key, el] of els) {
        // Mid-fade only while a move runs on it; at rest a portrait is fully there.
        const style = el.getAnimations?.().length ? getComputedStyle(el) : null;
        const opacity = style ? Number(style.opacity) : 1;
        const scale = style ? Number.parseFloat(style.scale) : 1;
        from.set(key, { y: yOf(el, box), opacity: Number.isFinite(opacity) ? opacity : 1, scale: Number.isFinite(scale) ? scale : 1 });
      }
    },
    /** `follow` names what moves with a portrait: its roll pill, its name pill or card. */
    play(follow: (key: string) => (HTMLElement | null | undefined)[]) {
      for (const a of running) a.cancel();
      running = [];
      const seen = from;
      from = new Map();
      const list = box;
      if (!list || seen.size === 0 || !canMove()) return;
      const round = wrapped(before, fighters);
      // Previous mirrors Next: the stagger runs up the column, so nobody runs into the one below.
      const back = round !== null && fighters.length > 2 && round === before[before.length - 1];
      const step = order.length > 1 ? Math.min(STEP_MS, (ALL_MS - SLIDE_MS) / (order.length - 1)) : 0;
      order.forEach((key, i) => {
        const el = els.get(key);
        if (!el) return;
        const was = seen.get(key);
        const y = yOf(el, list);
        let frames: Keyframe[];
        let timing: KeyframeAnimationOptions = { duration: SLIDE_MS, delay: (back ? order.length - 1 - i : i) * step, easing: EASE_ENTER, fill: 'backwards' };
        if (!was) {
          // A newcomer comes in from the right.
          frames = [{ opacity: 0, translate: '8px 0' }, { opacity: 1, translate: '0 0' }];
        } else if (key === round || was.opacity < 1) {
          // Not the length of the column: it fades and shrinks where it was, then fades in at its new
          // place. One caught mid-way round by a quick Next finishes its fade from where it is, and
          // never crosses the column while it can be seen.
          const dy = `0 ${was.y - y}px`;
          frames = [
            { translate: dy, scale: was.scale, opacity: was.opacity, easing: EASE_EXIT },
            { translate: dy, scale: 0.85, opacity: 0, offset: 0.25 },
            { translate: dy, scale: 0.85, opacity: 0, offset: 0.5 },
            { translate: '0 0', scale: 0.85, opacity: 0, offset: 0.5, easing: EASE_ENTER },
            { translate: '0 0', scale: 1, opacity: 1 },
          ];
          timing = { duration: ALL_MS, easing: 'linear', fill: 'backwards' };
        } else if (Math.abs(was.y - y) >= 0.5) {
          frames = [{ translate: `0 ${was.y - y}px` }, { translate: '0 0' }];
        } else return;
        running.push(el.animate(frames, timing));
        // Pills and the card go with their portrait, never apart from it; they do not shrink.
        const plain = frames.map(({ scale: _scale, ...f }) => f);
        for (const t of follow(key)) if (t) running.push(t.animate(plain, timing));
      });
    },
  };
}
