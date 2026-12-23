import type { MouseEvent } from 'react';

export type Jump = ((at: number) => void) | null | undefined;

/** In a replay a log line is a link to its moment; at a live table it gets nothing. */
export const jumpProps = (at: number, onJump: Jump) =>
  onJump
    ? {
        onClick: (e: MouseEvent<HTMLElement>) => {
          // The line's own buttons keep their clicks.
          if (!(e.target as HTMLElement).closest('button:not([data-jump]), summary')) onJump(at);
        },
      }
    : {};

export const jumpClass = (onJump: Jump): string | false => !!onJump && 'cursor-pointer rounded-control hover:bg-panel-2';
