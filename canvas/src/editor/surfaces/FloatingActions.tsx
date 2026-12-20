import { useEffect, useRef, useState } from 'react';
import { FloatBox } from '@dnd/ui';
import { useStore } from '@/store/store';
import { selectChildById, selectWallById } from '@/store/selectors';
import type { AnyChild } from '@/store/types';
import { getWallBounds, unionChildBounds } from '@dnd/core/src/engine/hitTest';
import { ROTATE_DIAMETER, ROTATE_STEM } from '@dnd/core/src/engine/overlayPalette';
import { getEngineSingleton } from '@/engine/engineSingleton';
import { VerbButton } from './Card';
import { liveVerbs } from './model';
import { useActiveTool, useCardTarget } from './hooks';

/** Space between the bar and the top of what is picked: clear of the rotate handle that stands there. */
const GAP = ROTATE_STEM + ROTATE_DIAMETER + 10;
const EDGE = 12;

/** Where the selection's top centre is on screen, or null while there is nothing to place by. */
function selectionAnchor(): { x: number; y: number } | null {
  const s = useStore.getState();
  const ids = s.selection.selectedIds;
  const children = ids.map((id) => selectChildById(s, id)).filter((c): c is AnyChild => c !== undefined);
  const engine = getEngineSingleton()?.engine;
  if (!engine) return null;
  // Picked walls count too: the bar rides over them as over a child.
  const boxes = [
    unionChildBounds(children),
    ...ids.map((id) => {
      const found = selectWallById(s, id);
      return found ? getWallBounds(found.wall) : null;
    }),
  ].filter((x): x is NonNullable<typeof x> => !!x);
  if (boxes.length === 0) return null;
  const x0 = Math.min(...boxes.map((r) => r.x));
  const y0 = Math.min(...boxes.map((r) => r.y));
  const b = {
    x: x0,
    y: y0,
    width: Math.max(...boxes.map((r) => r.x + r.width)) - x0,
    height: Math.max(...boxes.map((r) => r.y + r.height)) - y0,
  };
  const tl = engine.worldToScreen(b.x, b.y);
  const br = engine.worldToScreen(b.x + b.width, b.y + b.height);
  return { x: (tl.x + br.x) / 2, y: Math.min(tl.y, br.y) };
}

/**
 * The card's verbs again, on a small bar just above what is picked, for the quick ones.
 * Shown while the card is; verbs marked `bar: false` stay on the card only.
 */
export function FloatingActions() {
  const target = useCardTarget();
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  // Beside the card, so only while the tool in hand shows one (Select), and one thing is
  // picked, or several with a verb live that is meant for them (Merge for two walls).
  const tool = useActiveTool();
  const single = useStore((s) => s.selection.selectedIds.length === 1);
  const multi = useStore((s) => !!target && liveVerbs(target.card.verbs).some((v) => v.multi && (!v.when || v.when(s))));

  useEffect(() => {
    if (!target) return;
    let raf = 0;
    const tick = () => {
      const a = selectionAnchor();
      const el = ref.current;
      if (a && el) {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const left = Math.round(Math.max(EDGE, Math.min(a.x - w / 2, window.innerWidth - w - EDGE)));
        const top = Math.round(Math.max(EDGE, a.y - GAP - h));
        setAt((p) => (p && p.left === left && p.top === top ? p : { left, top }));
      } else setAt((p) => (p === null ? p : null));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target]);

  if (!target || !tool?.selectionPanel || !(single || multi)) return null;
  const verbs = liveVerbs(target.card.verbs).filter((v) => v.bar !== false);
  if (verbs.length === 0) return null;
  return (
    <FloatBox
      ref={ref}
      className="absolute flex gap-[2px] p-1"
      style={at ? { left: at.left, top: at.top } : { visibility: 'hidden', left: 0, top: 0 }}
      data-testid="shell-floating-actions"
      data-chrome
      role="toolbar"
      aria-label="Selection actions"
    >
      {verbs.map((v) => (
        <VerbButton key={v.id} verb={v} />
      ))}
    </FloatBox>
  );
}
