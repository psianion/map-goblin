// The map draws a token's marks on a canvas that cannot name them, so the table names them
// beside the token the pointer is on: each mark in words, in the tooltip's own look. Nothing
// shows for a token with no marks, nor for the one whose card is open (the card names them).

import { useLayoutEffect, useMemo, useRef } from 'react';
import { SIZE_CELLS, type TokensState } from '@dnd/mechanics/tokens';
import { worldToScreen } from '../../renderer/camera';
import { useModuleState, useSessionStore } from '../../session/store';
import { useTokenInteraction } from './drag';
import { sceneTokens } from './play';
import { markTips } from './tokenMarks';

export function TokenMarkTips() {
  const state = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  // A hover from a party rail portrait is not one: its pill already names the marks.
  const hoveredId = useTokenInteraction((s) => (s.hoverFromRail ? null : s.hoveredId));
  const selected = useTokenInteraction((s) => s.selectedIds);
  const token = useMemo(() => (hoveredId ? sceneTokens(state, sceneId).find((t) => t.id === hoveredId) : undefined), [state, sceneId, hoveredId]);
  const tips = useMemo(() => (token ? markTips(token) : []), [token]);
  const ref = useRef<HTMLDivElement>(null);
  const x = token?.x ?? 0;
  const y = token?.y ?? 0;
  const r = (token ? (SIZE_CELLS[token.size] ?? 1) : 1) / 2;

  // Placed when the token or its marks change, and again whenever the pointer or the wheel moves
  // the view under it (a drag of the map, a zoom): no loop runs between events.
  useLayoutEffect(() => {
    if (tips.length === 0) return;
    const place = () => {
      const el = ref.current;
      const at = worldToScreen(x, y + r);
      if (el && at) {
        el.style.left = `${at.x}px`;
        el.style.top = `${at.y + 8}px`;
        el.style.visibility = 'visible';
      }
    };
    place();
    window.addEventListener('pointermove', place);
    window.addEventListener('wheel', place, { passive: true });
    return () => {
      window.removeEventListener('pointermove', place);
      window.removeEventListener('wheel', place);
    };
  }, [tips.length, x, y, r]);

  if (!token || tips.length === 0 || selected.includes(token.id)) return null;
  return (
    <div
      ref={ref}
      role="tooltip"
      data-testid="token-mark-tips"
      style={{ visibility: 'hidden' }}
      className="pointer-events-none absolute z-30 flex -translate-x-1/2 flex-col gap-0.5 rounded-control bg-ink px-2 py-1.5 text-[11px] leading-tight whitespace-nowrap text-on-ink"
    >
      {tips.map((tip) => (
        <span key={tip}>{tip}</span>
      ))}
    </div>
  );
}
