import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Button, FloatBox, IconKeyButton, PrimaryButton, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { ChevronLeft } from '@dnd/ui/icons';
import { sendInitiative } from '../../modules/initiative/combat';
import { useCombatBar, type CombatBar } from '../../modules/initiative/useCombatBar';
import { NumberedName } from '../../modules/tokens/NumberedName';
import { useEnter } from '../../modules/tokens/useEnter';
import { useRole } from '../../session/store';
import { FeetChip } from './FeetChip';

/** Clear of the title card and the top right bar on each side. */
const GAP = 12;
/** The least of a cut name that still tells who it is. */
const NAME_LEAST = 48;

/**
 * Keeps the bar, with the chip beside it, in the middle of the gap between the title card and the
 * top right bar, both of which grow and shrink, and no wider than it. Should the gap not hold even
 * a cut name, the bar takes the row under them, in the middle of the window, rather than lose a button.
 */
function useInGap(): { row: RefObject<HTMLDivElement | null>; bar: RefObject<HTMLDivElement | null>; name: RefObject<HTMLSpanElement | null> } {
  const row = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = row.current;
    const frame = el?.offsetParent;
    if (!el || !frame) return;
    const sides = ['title-card', 'top-right'].map((id) => document.querySelector(`[data-testid="${id}"]`));
    const place = (): void => {
      const { left, width } = frame.getBoundingClientRect();
      const from = (sides[0]?.getBoundingClientRect().right ?? left) - left + GAP;
      const to = (sides[1]?.getBoundingClientRect().left ?? left + width) - left - GAP;
      el.style.left = `${(from + to) / 2}px`;
      el.style.maxWidth = `${Math.max(0, to - from)}px`;
      el.style.top = '';
      const cut = name.current?.querySelector('.truncate');
      const unread = !!cut && cut.scrollWidth > cut.clientWidth && cut.clientWidth < NAME_LEAST;
      const spills = [el, bar.current].some((box) => box && box.scrollWidth > box.clientWidth + 1);
      if (!spills && !unread) return;
      el.style.left = '50%';
      el.style.maxWidth = `calc(100% - ${2 * GAP}px)`;
      el.style.top = '4rem';
    };
    place();
    window.addEventListener('resize', place);
    const watch = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    for (const side of [...sides, el]) if (side) watch?.observe(side);
    return () => {
      window.removeEventListener('resize', place);
      watch?.disconnect();
    };
  }, []);
  return { row, bar, name };
}

/** Previous, Next and End for the DM; End asks first, in place. */
function DmControls({ bar }: { bar: CombatBar }) {
  const [asking, setAsking] = useState(false);
  if (asking) {
    return (
      <>
        <span className="shrink-0 text-text-2">End the encounter?</span>
        <Button variant="outline" className="shrink-0 text-danger hover:text-danger" data-testid="turn-end-confirm" onClick={() => (sendInitiative('end'), setAsking(false))}>
          End it
        </Button>
        <Button variant="outline" className="shrink-0" data-testid="turn-end-cancel" onClick={() => setAsking(false)}>
          Keep going
        </Button>
      </>
    );
  }
  return (
    <>
      {!bar.gathering && (
        <>
          <Tooltip>
            <TooltipTrigger render={<IconKeyButton size={28} icon={ChevronLeft} label="Previous turn" data-testid="turn-previous" disabled={!bar.canGoBack} onClick={bar.previous} />} />
            <TooltipContent>Previous turn</TooltipContent>
          </Tooltip>
          {!bar.canGoBack && <span className="shrink-0 text-[0.6875rem] text-text-3">First turn</span>}
          <PrimaryButton data-testid="turn-next" onClick={bar.next}>
            Next
          </PrimaryButton>
        </>
      )}
      <Button variant="outline" data-testid="turn-end" onClick={() => setAsking(true)}>
        End
      </Button>
    </>
  );
}

/**
 * The turn bar on a desktop, for every seat: the round and whose turn it is, with the DM's
 * Previous, Next and End, or End turn for the player whose turn it is; while initiative is rolled,
 * how many have. No portraits: the party rail is the turn order. A phone has `CombatBar`.
 */
export function TurnBar() {
  const bar = useCombatBar();
  return bar.active ? <Bar bar={bar} /> : null;
}

function Bar({ bar }: { bar: CombatBar }) {
  const dm = useRole() === 'dm';
  const words = useRef<HTMLSpanElement>(null);
  const label = bar.gathering ? 'Rolling initiative' : `Round ${bar.round}`;
  const { row, bar: box, name } = useInGap();
  useEnter(words, label, '0 6px');
  // Not named to a seat that is not sent the combatant whose turn it is.
  const now = bar.gathering ? undefined : bar.order.find((c) => c.current)?.name;
  const rolled = bar.order.filter((c) => c.initiative !== null).length;
  return (
    <div ref={row} className="absolute top-3 z-20 flex w-max -translate-x-1/2 gap-2 max-sm:hidden" data-testid="turn-bar" data-chrome role="region" aria-label="Combat">
      <FloatBox ref={box} className="flex h-11 min-w-0 items-center gap-2 py-0 pr-2 pl-3.5 text-xs whitespace-nowrap">
        <span ref={words} className={cn('shrink-0', bar.gathering ? 'font-medium text-text' : 'text-text-2 tabular-nums')} data-testid="turn-round" aria-live="polite">
          {bar.gathering ? (
            label
          ) : (
            <>
              Round <span className="font-mono">{bar.round}</span>
            </>
          )}
        </span>
        {bar.gathering && (
          <span className="shrink-0 text-text-2 tabular-nums" data-testid="turn-rolled">
            {rolled} of {bar.order.length} have rolled
          </span>
        )}
        {now !== undefined && (
          <span className="flex min-w-0 items-center gap-2">
            <span aria-hidden className="h-4 w-px shrink-0 bg-line" />
            <span ref={name} className="flex min-w-0 overflow-hidden font-medium text-text" data-testid="turn-name">
              <NumberedName name={now} className="min-w-0" />
              <span className="shrink-0">{'\'s turn'}</span>
            </span>
          </span>
        )}
        {(dm || bar.isMyTurn) && <span className="w-1 shrink-0" />}
        {dm && <DmControls bar={bar} />}
        {bar.isMyTurn && (
          <PrimaryButton data-testid="turn-end-turn" onClick={bar.endTurn}>
            End turn
          </PrimaryButton>
        )}
      </FloatBox>
      {!bar.gathering && <FeetChip />}
    </div>
  );
}
