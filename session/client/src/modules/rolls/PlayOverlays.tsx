import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useSessionStore } from '../../session/store';
import { UnderCurtain } from '../../renderer/curtain/UnderCurtain';
import { PlayerRollBar, RollChips } from './PlayerRolls';
import { RollPill } from './RollPill';
import { useSeatPill, type PillSeat } from './rollPills';

// Below Tailwind's `sm`, where the party rail is not shown.
const PHONE = '(max-width: 639.98px)';
const watchPhone = (onChange: () => void): (() => void) => {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener('change', onChange);
  return () => query?.removeEventListener('change', onChange);
};
const isPhone = (): boolean => !!window.matchMedia?.(PHONE).matches;

/**
 * A phone has no party rail, so the player's own pill (a request, a trap save, initiative, and
 * the result) stands where the prompt cards stood: bottom right, over an open sheet, inside the
 * screen. The rail's copy of the seat plays the dice, so this one is quiet.
 */
function PhonePill({ identityId }: { identityId: string }) {
  const seat = useMemo<PillSeat>(() => ({ ids: [identityId], dm: false }), [identityId]);
  const { pill } = useSeatPill(seat, true);
  // The roll bar wraps to more rows on a narrow screen, so the pill stands on the bar's top edge.
  const [bottom, setBottom] = useState(80);
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('[data-testid="player-roll-bar"]');
    const box = bar?.offsetParent;
    if (!bar || !box) return;
    const read = () => setBottom(box.clientHeight - bar.offsetTop + 8);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(bar);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  if (!pill) return null;
  return (
    <div className="pointer-events-none absolute inset-x-3 z-40 flex justify-end" style={{ bottom }} data-testid="phone-pill" data-chrome>
      <div className="pointer-events-auto min-w-0 max-w-full">
        <RollPill pill={pill} d={46} bare />
      </div>
    </div>
  );
}

/** The on-map roll surfaces: result chips for every seat; for players the roll bar. Requests are answered on the party rail, or on a phone on the player's own pill. */
export function PlayOverlays() {
  const player = useSessionStore((s) => s.you?.role === 'player');
  const me = useSessionStore((s) => s.you?.identityId);
  const phone = useSyncExternalStore(watchPhone, isPhone);
  return (
    <>
      <UnderCurtain>
        <RollChips />
      </UnderCurtain>
      {player && <PlayerRollBar />}
      {player && phone && me && <PhonePill identityId={me} />}
    </>
  );
}
