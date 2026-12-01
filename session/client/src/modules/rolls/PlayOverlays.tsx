import { cn } from '@dnd/ui';
import { useSessionStore } from '../../session/store';
import { useSheet } from '../../shell/sheets/registry';
import { UnderCurtain } from '../../renderer/curtain/UnderCurtain';
import { InitiativePromptCard, PlayerRollBar, RollChips, RollPromptCard } from './PlayerRolls';

/** The on-map roll surfaces: result chips for every seat; for players the roll bar, the DM's roll prompt and the initiative prompt. */
export function PlayOverlays() {
  const player = useSessionStore((s) => s.you?.role === 'player');
  const sheetOpen = useSheet() !== null;
  return (
    <>
      <UnderCurtain>
        <RollChips />
      </UnderCurtain>
      {player && (
        <>
          <PlayerRollBar />
          {/* F23: one prompt stack, bottom-right, so a check card and the initiative prompt
              never land on each other. Initiative on top: the whole table waits on it. An open
              sheet fills the right column (a 20rem frame beside the 4rem tab column), so the
              stack stands clear of it; on a phone the sheet takes the width, so the stack
              rides over it instead. */}
          <div
            className={cn(
              'absolute bottom-20 z-30 flex max-w-[calc(100%-1.5rem)] flex-col items-end gap-2',
              sheetOpen ? 'right-[24.75rem] max-sm:right-3 max-sm:z-40' : 'right-3',
            )}
            data-testid="prompt-stack"
          >
            <InitiativePromptCard />
            <RollPromptCard />
          </div>
        </>
      )}
    </>
  );
}
