// The lobby card turning between its two views, the party row and "Your seat", in place. Each
// change is measured once. Before React swaps the view, `capture` copies the view that is leaving
// (without ids, test ids or names, inert) and notes the stage's height and where your token is.
// After the swap, `play` lays that copy over the stage and fades its blocks out, fades the new
// view's blocks in with a small rise, eases the stage's height from old to new, and flies your
// token from its old spot to its new one (a copy of the new token, moved by transform only).
// Reduced motion is a plain crossfade. A change that lands mid-move holds every animation where
// it is first, so the next move starts from there and nothing is left behind.

import { canAnimate, motionToken, prefersReducedMotion } from './motion';

export type LobbyView = 'party' | 'seat';

/** Your token in either view: the face on your tile, or the token picture of the seat view. */
const SHARED = '[data-shared-token], [data-testid="token-art-view"]';
/** A block that fades on its own, in order: a tile, the D&D Beyond panel, a seat section. */
const PART = '[data-morph]';
/** Marks your token in the leaving copy, hidden while its flying copy stands in for it. */
const TOKEN_COPY = 'data-morph-token';

/** How long each move takes, in ms. Going back is a little quicker. */
const MOVE = { seat: 280, party: 220 } as const;

interface Snapshot {
  height: number;
  token: DOMRect | null;
  leaving: HTMLElement;
}

/** A copy that can never be found or used: no ids, no test ids, no form names, inert. */
function lifeless(node: HTMLElement): HTMLElement {
  for (const el of [node, ...node.querySelectorAll<HTMLElement>('*')]) {
    el.removeAttribute('id');
    el.removeAttribute('data-testid');
    el.removeAttribute('name');
  }
  node.removeAttribute('data-view');
  node.setAttribute('inert', '');
  node.setAttribute('aria-hidden', 'true');
  node.style.pointerEvents = 'none';
  return node;
}

export class ViewMorph {
  private running: Animation[] = [];
  /** Live elements an animation touched, to clear what an interrupted one left on them. */
  private touched = new Set<HTMLElement>();
  /** The leaving copy and the flying token, removed when the move ends. */
  private extras: HTMLElement[] = [];
  private flying: HTMLElement | null = null;
  private hidden: HTMLElement | null = null;
  private snapshot: Snapshot | null = null;

  /** Notes the view on screen now, just before it changes. */
  capture(stage: HTMLElement, body: HTMLElement): void {
    if (!canAnimate(body)) return;
    const token = (this.flying ?? body.querySelector<HTMLElement>(SHARED))?.getBoundingClientRect() ?? null;
    const height = stage.getBoundingClientRect().height;
    for (const a of this.running) {
      try {
        a.commitStyles();
      } catch {
        // Its element is no longer rendered; nothing to hold.
      }
      a.cancel();
    }
    this.running = [];
    this.clear(stage);
    const copy = body.cloneNode(true) as HTMLElement;
    copy.querySelector(SHARED)?.setAttribute(TOKEN_COPY, '');
    const leaving = lifeless(copy);
    for (const el of this.touched) {
      el.style.removeProperty('opacity');
      el.style.removeProperty('transform');
    }
    this.touched.clear();
    Object.assign(leaving.style, { position: 'absolute', top: '0', left: '0', right: '0', margin: '0' });
    this.snapshot = { height, token, leaving };
  }

  /** Moves from the captured view to the one now rendered in `body`. */
  play(stage: HTMLElement, body: HTMLElement, view: LobbyView): void {
    const snap = this.snapshot;
    this.snapshot = null;
    if (!snap) return;
    const reduce = prefersReducedMotion();
    const total = MOVE[view];
    const fade = motionToken('--duration-enter');
    const easeIn = motionToken('--ease-enter');
    const easeOut = motionToken('--ease-exit');
    const toSeat = view === 'seat';

    // Measure everything before any animation moves it.
    const height = stage.getBoundingClientRect().height;
    const origin = stage.getBoundingClientRect();
    const dest = reduce || !snap.token ? null : body.querySelector<HTMLElement>(SHARED);
    const box = dest?.getBoundingClientRect() ?? null;

    stage.append(snap.leaving);
    this.extras.push(snap.leaving);
    stage.style.overflow = 'hidden';
    const run = (el: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions) => this.running.push(el.animate(frames, options));

    if (reduce) {
      run(snap.leaving, [{ opacity: 1 }, { opacity: 0 }], { duration: fade, easing: 'linear', fill: 'forwards' });
      run(body, [{ opacity: 0 }, { opacity: 1 }], { duration: fade, easing: 'linear' });
      this.touched.add(body);
    } else {
      snap.leaving.querySelectorAll<HTMLElement>(PART).forEach((el, i) =>
        run(el, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.97)' }], {
          duration: toSeat ? 140 : 110,
          delay: Math.min(i, 4) * 20,
          easing: easeOut,
          fill: 'both',
        }),
      );
      body.querySelectorAll<HTMLElement>(PART).forEach((el, i) => {
        this.touched.add(el);
        run(el, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], {
          duration: toSeat ? 170 : 150,
          delay: (toSeat ? 60 : 50) + Math.min(i, 4) * (toSeat ? 30 : 20),
          easing: easeIn,
          fill: 'backwards',
        });
      });
      if (Math.abs(height - snap.height) >= 1) {
        this.touched.add(stage);
        run(stage, [{ height: `${snap.height}px` }, { height: `${height}px` }], { duration: total, easing: easeIn });
      }
      if (dest && box && snap.token && box.width > 0) {
        const ghost = lifeless(dest.cloneNode(true) as HTMLElement);
        Object.assign(ghost.style, {
          position: 'absolute',
          left: `${box.left - origin.left}px`,
          top: `${box.top - origin.top}px`,
          width: `${box.width}px`,
          height: `${box.height}px`,
          margin: '0',
          zIndex: '1',
          transformOrigin: '0 0',
        });
        stage.append(ghost);
        this.extras.push(ghost);
        this.flying = ghost;
        snap.leaving.querySelector<HTMLElement>(`[${TOKEN_COPY}]`)?.style.setProperty('opacity', '0');
        dest.style.visibility = 'hidden';
        this.hidden = dest;
        const s = snap.token.width / box.width;
        run(ghost, [{ transform: `translate(${snap.token.left - box.left}px, ${snap.token.top - box.top}px) scale(${s})` }, { transform: 'none' }], {
          duration: total,
          easing: easeIn,
        });
      }
    }

    const mine = this.running;
    Promise.all(mine.map((a) => a.finished)).then(
      () => {
        if (this.running === mine) this.clear(stage);
      },
      () => {},
    );
  }

  /** Ends any move at once: on unmount, or before the next one. */
  clear(stage: HTMLElement | null): void {
    for (const a of this.running) a.cancel();
    this.running = [];
    for (const el of this.extras) el.remove();
    this.extras = [];
    this.flying = null;
    this.hidden?.style.removeProperty('visibility');
    this.hidden = null;
    stage?.style.removeProperty('overflow');
    stage?.style.removeProperty('height');
  }
}
