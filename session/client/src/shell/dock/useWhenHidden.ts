import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Runs once a tab's body is put out of sight: another tab opened, the dock folded, or the dock
 * gone. Bodies stay mounted (`Dock.tsx`), so a question left open ("Delete this scene?") would
 * still be waiting there; the tab takes it back here. What was typed is left alone.
 */
export function useWhenHidden(run: () => void): void {
  const latest = useRef(run);
  useLayoutEffect(() => {
    latest.current = run;
  });
  // A hidden body's effects are cleaned up and run again when it shows, as if it were unmounted.
  useEffect(() => () => latest.current(), []);
}
