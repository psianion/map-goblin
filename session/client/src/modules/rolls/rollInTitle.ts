// The seat's own roll in the browser tab's title for a moment, for someone rolling on their sheet
// in another tab.

import { useEffect } from 'react';
import { useOwnRoll } from './rollPills';

const TITLE_MS = 6000;

export function useRollInTitle(): void {
  const { roll, arrived } = useOwnRoll();
  useEffect(() => {
    const left = arrived + TITLE_MS - Date.now();
    if (!roll || left <= 0) return;
    const was = document.title;
    const name = roll.label ?? roll.formula ?? 'Roll';
    document.title = `${roll.total === undefined ? `${name} rolled` : `${roll.total} ${name}`} · Good Goblin`;
    const restore = () => {
      document.title = was;
    };
    const timer = setTimeout(restore, left);
    return () => {
      clearTimeout(timer);
      restore();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one landing, one title
  }, [roll?.id]);
}
