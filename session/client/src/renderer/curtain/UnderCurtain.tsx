import type { ReactNode } from 'react';
import { useCurtain } from './controller';

/**
 * Overlays pinned to places on the map that sit above the table's canvas in the page (marks,
 * pins, map cards, roll chips): they go while the scene-change clouds are up, so nothing of
 * either map shows on top of them, and come back when the clouds have parted. Kept mounted, so
 * an open card or a mark still running comes back as it was. The clouds are only ever up on a
 * seat that has them, so everywhere else this is a box that is not there.
 */
export function UnderCurtain({ children }: { children: ReactNode }) {
  const up = useCurtain((s) => s.phase !== 'idle');
  return (
    <div style={{ display: up ? 'none' : 'contents' }} data-testid="under-curtain">
      {children}
    </div>
  );
}
