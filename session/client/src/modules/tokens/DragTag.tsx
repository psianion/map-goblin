// The feet by the pointer while a token is dragged on its turn: how far it would walk, and what
// that leaves of its speed. Beside the token for a mouse, over the finger for a touch. The path
// itself is on the map (`ReachLayer`).

import { useLayoutEffect, useMemo, useRef } from 'react';
import { FloatBox, cn } from '@dnd/ui';
import { worldToScreen } from '../../renderer/camera';
import { shownSceneId, useSessionStore } from '../../session/store';
import { useDragPoint } from './drag';
import { liveGuide, widthOf } from './reachPath';

const EDGE = 8;

export function DragTag() {
  // By square, not by pointer: the words change with the square under the token.
  const id = useDragPoint((s) => s.drag?.id);
  const x = useDragPoint((s) => s.drag?.x);
  const y = useDragPoint((s) => s.drag?.y);
  const session = useSessionStore((s) => (id ? s.session : null));
  const sceneId = useSessionStore((s) => shownSceneId(s));
  const role = useSessionStore((s) => s.you?.role);
  const live = useMemo(
    () => (id === undefined || x === undefined || y === undefined ? null : liveGuide(session, sceneId, role, useDragPoint.getState().drag)),
    [session, sceneId, role, id, x, y],
  );
  const ref = useRef<HTMLDivElement>(null);
  const half = live ? widthOf(live.token.size) / 2 : 0.5;
  const tag = live?.guide.tag;

  useLayoutEffect(() => {
    if (!tag) return;
    const place = (): void => {
      const { drag } = useDragPoint.getState();
      const el = ref.current;
      if (!drag || !el) return;
      const { offsetWidth: w, offsetHeight: h } = el;
      const [frameW, frameH] = [el.offsetParent?.clientWidth || window.innerWidth, el.offsetParent?.clientHeight || window.innerHeight];
      const from = worldToScreen(drag.x - half, drag.y - half) ?? drag.pointer;
      const to = worldToScreen(drag.x + half, drag.y + half) ?? drag.pointer;
      let [left, top] = [Math.max(drag.pointer.x + 20, to.x + 10), drag.pointer.y - h / 2];
      if (drag.touch) [left, top] = [drag.pointer.x - w / 2, Math.min(drag.pointer.y - 48, from.y - 10) - h];
      else if (left + w > frameW - EDGE) left = Math.min(drag.pointer.x - 20, from.x - 10) - w;
      const within = (at: number, room: number): number => Math.max(EDGE, Math.min(at, room - EDGE));
      el.style.transform = `translate(${Math.round(within(left, frameW - w))}px, ${Math.round(within(top, frameH - h))}px)`;
      el.style.visibility = 'visible';
    };
    place();
    return useDragPoint.subscribe(place);
  }, [tag, half]);

  if (!tag) return null;
  return (
    <FloatBox
      ref={ref}
      role="tooltip"
      data-testid="drag-tag"
      data-tone={tag.tone}
      style={{ visibility: 'hidden' }}
      className="pointer-events-none absolute top-0 left-0 z-30 flex flex-col px-3 pt-[7px] pb-2 whitespace-nowrap tabular-nums will-change-transform"
    >
      <span className={cn('text-[21px] leading-[1.1] font-semibold tracking-tight', tag.tone === 'danger' && 'text-danger', tag.tone === 'amber' && !tag.small && 'text-amber')}>
        {tag.big}
      </span>
      {tag.small && <span className={cn('mt-0.5 text-[13px] leading-tight', tag.tone === 'amber' ? 'font-medium text-amber' : 'text-text-2')}>{tag.small}</span>}
    </FloatBox>
  );
}
