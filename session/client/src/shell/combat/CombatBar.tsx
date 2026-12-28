import { useLayoutEffect, useRef } from 'react';
import { FloatBox, IconKeyButton, PrimaryButton, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { ChevronLeft, EyeOff } from '@dnd/ui/icons';
import { useCombatBar } from '../../modules/initiative/useCombatBar';
import { pickCombatant } from '../../modules/tokens/opener';
import { useRole } from '../../session/store';
import { useReplaying } from '../../replay/replaying';
import { TokenPortrait } from '../../modules/tokens/TokenPortrait';
import { seatColour } from '../seatColour';
import { FeetChip } from './FeetChip';

/**
 * Board 3 and 5: top centre while an encounter runs on this scene. Portrait chips in turn
 * order, the current one enlarged with a ring, the round, the previous arrow and Next for the
 * DM, End turn for the player whose turn it is. The data is the initiative side's
 * (`useCombatBar`); this only draws it.
 *
 * `railed`: on the table, where a desktop has the turn bar (`TurnBar`) and the party rail for the
 * order. There this one shows only on a phone. The replay page leaves it out.
 */
export function CombatBar({ railed = false }: { railed?: boolean }) {
  const bar = useCombatBar();
  // A replay shows the order and the round, and none of the buttons that would run the fight.
  const replaying = useReplaying();
  const dm = useRole() === 'dm' && !replaying;
  const canAdvance = bar.canAdvance && !replaying;
  const row = useRef<HTMLOListElement>(null);
  const turn = bar.order.find((c) => c.current)?.key;
  // Nobody scrolls the order of a replay, so it keeps whoever's turn it is in view itself; before the first turn it stands at its start.
  useLayoutEffect(() => {
    const list = row.current;
    if (!replaying || !list) return;
    const chip = bar.gathering ? null : list.querySelector<HTMLElement>('[data-current]');
    list.scrollLeft = chip ? chip.offsetLeft - list.offsetLeft - (list.clientWidth - chip.offsetWidth) / 2 : 0;
  }, [replaying, bar.active, bar.gathering, turn]);
  if (!bar.active) return null;
  const box = (
    <FloatBox
      className={cn('absolute top-3 left-1/2 z-20 flex h-14 max-w-xl -translate-x-1/2 items-center gap-2 px-2 py-0', railed && 'sm:hidden', replaying && 'w-max max-w-[calc(100%-1.5rem)] sm:max-w-xl max-sm:top-[116px]')}
      data-testid="combat-bar"
      data-chrome
      role="region"
      aria-label="Combat"
    >
      {canAdvance && !bar.gathering && (
        <IconKeyButton size={28} icon={ChevronLeft} label="Previous turn" disabled={!bar.canGoBack} data-testid="combat-previous" onClick={bar.previous} />
      )}
      {canAdvance && !bar.gathering && !bar.canGoBack && <span className="shrink-0 text-xs text-text-3">First turn</span>}
      <ol ref={row} className={cn('flex min-w-0 items-center gap-1.5 overflow-x-auto px-1 py-1.5', replaying && 'max-sm:gap-1')} aria-label="Turn order">
        {bar.order.map((c) => (
          <li
            key={c.key}
            data-testid="combat-chip"
            data-current={c.current ? 'true' : undefined}
            title={c.floor ? `${c.name} · ${c.floor}` : c.name}
            aria-current={c.current ? 'true' : undefined}
            className={cn('relative shrink-0 rounded-pill', c.current && 'ring-2 ring-ink ring-offset-2 ring-offset-panel', c.down && 'opacity-40')}
            style={c.identityId ? { boxShadow: `0 0 0 2px ${seatColour(c.identityId)}` } : undefined}
          >
            {dm && c.tokenId ? (
              // The DM picks a combatant from the bar: the one opener opens what a click on its token would.
              <button
                type="button"
                aria-label={`Select ${c.name}`}
                data-testid="combat-chip-select"
                className="block rounded-pill"
                onClick={() => pickCombatant(c.tokenId!)}
              >
                <TokenPortrait name={c.name} assetId={c.imageAssetId} ring={c.ring} className={c.current ? 'size-10' : 'size-8'} />
              </button>
            ) : (
              <TokenPortrait
                name={c.name}
                assetId={c.imageAssetId}
                ring={c.ring}
                className={cn(c.current ? 'size-10' : 'size-8', replaying && (c.current ? 'max-sm:size-8' : 'max-sm:size-7'))}
              />
            )}
            {c.floor && (
              // Standing on another floor than the one being viewed: which.
              <span
                data-testid="combat-chip-floor"
                className="pointer-events-none absolute -bottom-1.5 left-1/2 max-w-12 -translate-x-1/2 truncate rounded-key border border-line bg-panel px-1 font-mono text-[9px] leading-tight text-text-2"
              >
                {c.floor}
              </span>
            )}
            {dm && c.unseen && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span
                      tabIndex={0}
                      aria-label="Not shown to players"
                      data-testid="combat-chip-unseen"
                      className="absolute -top-1 -right-1 grid size-4 place-items-center rounded-pill border border-line bg-panel text-text-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
                    >
                      <EyeOff aria-hidden strokeWidth={2} className="size-2.5" />
                    </span>
                  }
                />
                <TooltipContent>Not shown to players</TooltipContent>
              </Tooltip>
            )}
          </li>
        ))}
      </ol>
      <span className={cn('px-1 font-mono text-xs whitespace-nowrap text-text-2', replaying && 'shrink-0')} data-testid="combat-round">
        {bar.gathering ? 'Rolling initiative' : `Round ${bar.round}`}
      </span>
      {canAdvance && !bar.gathering && (
        <PrimaryButton className="h-8 px-3 text-xs" data-testid="combat-next" onClick={bar.next}>
          Next
        </PrimaryButton>
      )}
      {bar.isMyTurn && !replaying && (
        <PrimaryButton className="h-8 px-3 text-xs" data-testid="combat-end-turn" onClick={bar.endTurn}>
          End turn
        </PrimaryButton>
      )}
    </FloatBox>
  );
  if (!railed) return box;
  return (
    <>
      {box}
      {!bar.gathering && <FeetChip className="absolute top-[76px] left-1/2 z-20 -translate-x-1/2 sm:hidden" />}
    </>
  );
}
