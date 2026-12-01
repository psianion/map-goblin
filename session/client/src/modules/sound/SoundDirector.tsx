import { useEffect } from 'react';
import { Button } from '@dnd/ui';
import { Volume2 } from '@dnd/ui/icons';
import { startSoundDirector } from './director';
import { mixer, useSoundBlocked } from './mixer';

/**
 * Table sound for this tab, lobby and table alike. Shows nothing but, while the browser holds
 * sound back (a reload, a return from Discord) and something should be playing, a small
 * "Turn sound on" chip; any press anywhere does the same.
 */
export function SoundDirector() {
  useEffect(() => startSoundDirector(), []);
  const blocked = useSoundBlocked((s) => s.blocked);
  if (!blocked) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      data-testid="sound-unlock"
      className="fixed top-3 left-1/2 z-50 h-7 -translate-x-1/2 gap-1.5 rounded-pill bg-panel px-3 text-xs shadow-sm"
      onClick={() => mixer.unlock()}
    >
      <Volume2 aria-hidden strokeWidth={1.75} className="size-3.5" />
      Turn sound on
    </Button>
  );
}
