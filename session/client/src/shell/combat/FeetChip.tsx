import { FloatBox, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { Footprints } from '@dnd/ui/icons';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useDragPoint } from '../../modules/tokens/drag';
import { feetLeft, turnOf } from '../../modules/tokens/reachPath';
import { isDown } from '../../modules/tokens/tokenMarks';
import { useSessionStore } from '../../session/store';

/**
 * The feet of its speed left to the token whose turn it is, for the seats that are sent its walk:
 * its owner and the DM; none at 0 hit points. Through this seat's own drag it stays what it was at the press; the tag
 * by the pointer counts the walk.
 */
function useFeetLeft(): number | null {
  // By token, not by pointer move: the chip stands still through a drag.
  const dragged = useDragPoint((s) => s.drag?.id);
  return useSessionStore((s) => {
    const sceneId = s.session?.activeSceneId ?? null;
    const id = turnOf(s.session, sceneId)?.tokenId;
    const tokens = s.session?.modules.tokens as TokensState | undefined;
    const token = id ? tokens?.byScene?.[sceneId!]?.[id] : undefined;
    const held = id && dragged === id ? useDragPoint.getState().drag : null;
    const reach = held?.held ?? (id ? tokens?.reach?.[id] : undefined);
    return token && reach && !isDown(token) ? feetLeft(reach, token.size, held?.from ?? token) : null;
  });
}

/** Beside the turn bar, or under the combat bar on a phone: how far the token whose turn it is can still go. */
export function FeetChip({ className }: { className?: string }) {
  const left = useFeetLeft();
  if (left === null) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <FloatBox
            tabIndex={0}
            className={cn('flex h-11 shrink-0 items-center gap-1.5 px-3.5 py-0 text-xs whitespace-nowrap tabular-nums outline-none focus-visible:ring-3 focus-visible:ring-focus', className)}
            data-testid="feet-left"
            data-chrome
          >
            <Footprints aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-text-2" />
            <span>
              <span className="font-semibold">{Math.round(left * 10) / 10} ft</span> left
            </span>
          </FloatBox>
        }
      />
      <TooltipContent side="bottom">Movement left this turn</TooltipContent>
    </Tooltip>
  );
}
