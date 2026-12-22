import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Handout } from '@dnd/mechanics/story';
import { Button, IconKeyButton, cn } from '@dnd/ui';
import { X } from '@dnd/ui/icons';
import { usePortraitUrl } from '../../shell/portrait';
import { Tip } from '../sound/SoundTiles';
import { WORDS_UNDER, hasWords, useSides } from './sides';

/** One side's picture with no box around it; a quiet shape holds its place while it loads. */
export function HandoutPicture({ assetId, alt, className }: { assetId: string; alt: string; className?: string }) {
  const url = usePortraitUrl(assetId);
  if (!url) return <span aria-hidden className="block aspect-[2/3] h-80 max-h-full max-w-full rounded-control bg-panel/40" />;
  return <img src={url} alt={alt} draggable={false} className={cn('block max-w-full drop-shadow-lg', className)} />;
}

/** What a handout says, on a quiet panel. */
export function HandoutWords({ handout, className }: { handout: Handout; className?: string }) {
  return (
    <div className={cn('overflow-y-auto rounded-float border border-line bg-panel px-4 py-3', className)}>
      {handout.text && <p className="text-sm whitespace-pre-wrap text-text-2">{handout.text}</p>}
      {handout.from && <span className="text-xs text-text-3">{handout.from}</span>}
    </div>
  );
}

/** How far a press may wander and still be a click, in screen pixels. */
const CLICK_SLACK = 4;

/**
 * A handout filling the space it is given, under a bar with its name. A click on the picture
 * goes between the whole of it and as wide as the space allows, where it is dragged or scrolled.
 */
export function HandoutView({
  handout,
  startTurned,
  actions,
  onOutside,
}: {
  handout: Handout;
  startTurned?: boolean;
  /** The bar's buttons after "Turn over". */
  actions?: ReactNode;
  /** A press on the dimmed area around the handout. */
  onOutside?: () => void;
}) {
  const side = useSides(handout, startTurned);
  const [close, setClose] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const press = useRef({ x: 0, y: 0, left: 0, top: 0, down: false, pan: false, moved: false });
  const words = hasWords(handout);

  const onPointerDown = (e: PointerEvent): void => {
    const { scrollLeft: left, scrollTop: top } = stage.current!;
    // A finger scrolls by itself, and dragging over words selects them.
    const pan = e.pointerType !== 'touch' && (e.target as Element).closest('[data-picture]') !== null;
    press.current = { x: e.clientX, y: e.clientY, left, top, down: true, pan, moved: false };
  };
  const onPointerMove = (e: PointerEvent): void => {
    const p = press.current;
    if (!p.down || (!p.moved && Math.hypot(e.clientX - p.x, e.clientY - p.y) < CLICK_SLACK)) return;
    p.moved = true;
    if (!p.pan) return;
    stage.current!.setPointerCapture(e.pointerId);
    stage.current!.scrollLeft = p.left - (e.clientX - p.x);
    stage.current!.scrollTop = p.top - (e.clientY - p.y);
  };
  const onPointerEnd = (): void => {
    press.current.down = false;
  };

  return (
    <div className="flex h-full w-full flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line bg-panel pr-2 pl-4 text-text">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{handout.caption}</span>
        {side.turn && (
          <Button variant="outline" size="sm" data-testid="handout-turn-over" onClick={side.turn}>
            Turn over
          </Button>
        )}
        {actions}
      </div>
      <div
        ref={stage}
        className="min-h-0 flex-1 overflow-auto [container-type:size]"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        // The click that ends a drag is not a click. One from the keyboard has no press behind it.
        onClickCapture={(e) => {
          if (press.current.moved && e.detail > 0) e.stopPropagation();
        }}
        onClick={(e) => {
          if (!(e.target as Element).closest('[data-handout]')) onOutside?.();
        }}
      >
        <div className="flex min-h-full p-4">
          {handout.assetId === undefined ? (
            <div data-handout className="m-auto w-full max-w-2xl">
              <HandoutWords handout={handout} className="px-6 py-5" />
            </div>
          ) : (
            <div data-handout className={cn('m-auto flex w-fit max-w-full flex-col items-center gap-2', words && 'min-w-[18rem]')}>
              <button
                type="button"
                data-picture
                data-testid="handout-reader-picture"
                aria-pressed={close}
                className={cn(
                  'max-w-full touch-manipulation outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                  close ? 'cursor-zoom-out' : 'cursor-zoom-in',
                )}
                onClick={() => setClose(!close)}
              >
                <HandoutPicture
                  assetId={side.assetId ?? handout.assetId}
                  alt={handout.caption}
                  className={cn(!close && (words ? 'sm:max-h-[60cqh]' : 'sm:max-h-[calc(100cqh-2rem)]'))}
                />
              </button>
              {words && <HandoutWords handout={handout} className={cn(WORDS_UNDER, !close && 'sm:max-h-[calc(40cqh-2.5rem)]')} />}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The reader a viewer opened for themselves, over everything on the table. It is drawn on the
 * document body because tiles and Journal entries sit inside clipped, scrolling boxes. It goes
 * with whatever opened it, so with the handout too.
 */
export function HandoutReader({ handout, startTurned, onClose }: { handout: Handout; startTurned?: boolean; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    box.current?.querySelector<HTMLElement>('[data-testid="handout-reader-close"]')?.focus();
    return () => {
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);
  // On the way down, so no key reaches the table under the reader: Esc closes this and nothing else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
      if (e.key !== 'Tab' || !box.current) return;
      const stops = [...box.current.querySelectorAll('button')];
      const end = e.shiftKey ? stops[0] : stops[stops.length - 1];
      if (document.activeElement !== end && box.current.contains(document.activeElement)) return;
      e.preventDefault();
      (e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  return createPortal(
    <div ref={box} role="dialog" aria-modal="true" aria-label={handout.caption} data-testid="handout-reader" className="fixed inset-0 z-50 bg-bg/90">
      <HandoutView
        handout={handout}
        startTurned={startTurned}
        onOutside={onClose}
        actions={
          <Tip label="Close">
            <IconKeyButton size={26} icon={X} label="Close" data-testid="handout-reader-close" onClick={onClose} />
          </Tip>
        }
      />
    </div>,
    document.body,
  );
}
