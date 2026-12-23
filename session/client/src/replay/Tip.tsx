import type { ReactElement, ReactNode } from 'react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@dnd/ui';

/** An icon-only control or a mark, and its name, on hover and on keyboard focus. */
export function Tip({ words, children }: { words: ReactNode; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{words}</TooltipContent>
    </Tooltip>
  );
}
