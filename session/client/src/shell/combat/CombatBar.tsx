import { FloatBox, IconKeyButton, PrimaryButton, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { ChevronLeft, EyeOff } from '@dnd/ui/icons';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useCombatBar } from '../../modules/initiative/useCombatBar';
import { useTokenInteraction } from '../../modules/tokens/drag';
import { openTokenCard } from '../../modules/tokens/opener';
import { sceneTokens } from '../../modules/tokens/play';
import { useRole, useSessionStore } from '../../session/store';
import { useReplaying } from '../../replay/replaying';
import { TokenPortrait } from '../../modules/tokens/TokenPortrait';
import { seatColour } from '../seatColour';

/** A combatant picked from the bar: one token selected, then the opener, as a click on it. */
function pickCombatant(tokenId: string): void {
  const session = useSessionStore.getState().session;
  const token = sceneTokens(session?.modules.tokens as TokensState | undefined, session?.activeSceneId).find((t) => t.id === tokenId);
  if (!token) return useTokenInteraction.getState().select(tokenId);
  const { selectedIds, select } = useTokenInteraction.getState();
  if (selectedIds.length !== 1 || selectedIds[0] !== tokenId) select(tokenId);
  openTokenCard(token);
}

/**
 * Board 3 and 5: top centre while an encounter runs on this scene. Portrait chips in turn
 * order, the current one enlarged with a ring, the round, the previous arrow and Next for the
 * DM, End turn for the player whose turn it is. The data is the initiative side's
 * (`useCombatBar`); this only draws it.
 */
export function CombatBar() {
  const bar = useCombatBar();
  // A replay shows the order and the round, and none of the buttons that would run the fight.
  const replaying = useReplaying();
  const dm = useRole() === 'dm' && !replaying;
  const canAdvance = bar.canAdvance && !replaying;
  if (!bar.active) return null;
  return (
    <FloatBox
      className="absolute top-3 left-1/2 z-20 flex h-14 max-w-xl -translate-x-1/2 items-center gap-2 px-2 py-0"
      data-testid="combat-bar"
      data-chrome
      role="region"
      aria-label="Combat"
    >
      {canAdvance && !bar.gathering && (
        <IconKeyButton size={28} icon={ChevronLeft} label="Previous turn" data-testid="combat-previous" onClick={bar.previous} />
      )}
      <ol className="flex min-w-0 items-center gap-1.5 overflow-x-auto px-1 py-1.5" aria-label="Turn order">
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
              <TokenPortrait name={c.name} assetId={c.imageAssetId} ring={c.ring} className={c.current ? 'size-10' : 'size-8'} />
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
      <span className="px-1 font-mono text-xs whitespace-nowrap text-text-2" data-testid="combat-round">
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
}
