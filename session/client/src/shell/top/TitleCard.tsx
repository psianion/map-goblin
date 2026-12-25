import { useRef, useState } from 'react';
import { Button, FloatBox, Popover, PopoverContent, PopoverTrigger } from '@dnd/ui';
import { ChevronDown } from '@dnd/ui/icons';
import { useModuleState, useSessionStore } from '../../session/store';
import { WorldBody } from '../../modules/world/WorldTab';
import { ResetMapDialog } from './ResetDialogs';
import { SceneSwitcher } from './SceneSwitcher';
import { setTableSwitch, type TableSwitches } from './sessionActions';
import { useLevelLabel, useWorldChip } from './titleData';

/** A status chip: read-only words in a pill, the world chip's look on a player's seat. */
const CHIP = 'shrink-0 rounded-pill border border-line px-2.5 py-0.5 text-xs text-text-2';

/** From the card's left edge (0.75rem in) to the 4rem line. */
const skyOffset = (): number => 3.25 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);

/**
 * Top left (board 1, 5): the live scene's name, the level, and for the DM the chevron to the
 * scene switcher, the world chip that opens the Sky popover, and while the table is paused a
 * Paused chip that resumes it. On a phone the card stays inside the screen: the level and
 * world chips hide and the name truncates, so the status chips keep their room.
 */
export function TitleCard() {
  const role = useSessionStore((s) => s.you?.role);
  const name = useSessionStore((s) => {
    const session = s.session;
    return session?.scenes.find((sc) => sc.id === session.activeSceneId)?.name ?? null;
  });
  const level = useLevelLabel();
  const world = useWorldChip();
  const table = useModuleState<TableSwitches>('table');
  const paused = table?.paused === true;
  const locked = table?.movementLocked === true;
  const [open, setOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const dm = role === 'dm';
  return (
    <FloatBox
      ref={card}
      className="absolute top-3 left-3 z-20 flex h-11 max-w-[calc(100%-1.5rem)] items-center gap-2 py-0 pr-2 pl-3 sm:max-w-md"
      data-testid="title-card"
      data-chrome
    >
      <span className="min-w-0 truncate text-sm font-medium text-text" data-testid="title-scene">
        {name ?? 'No scene yet'}
      </span>
      {level && (
        <span className="shrink-0 rounded-key border border-line px-1.5 font-mono text-xs text-text-2 max-sm:hidden" data-testid="title-level">
          {level}
        </span>
      )}
      {dm && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <Button variant="ghost" size="icon-xs" aria-label="Switch scene" data-testid="title-switcher">
                <ChevronDown aria-hidden strokeWidth={1.75} className="size-4" />
              </Button>
            }
          />
          <PopoverContent align="start" className="w-96 p-2">
            <SceneSwitcher
              onDone={() => setOpen(false)}
              onReset={() => {
                setOpen(false);
                setResetting(true);
              }}
            />
          </PopoverContent>
        </Popover>
      )}
      {dm && <ResetMapDialog open={resetting} onOpenChange={setResetting} />}
      {dm ? (
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 rounded-pill aria-expanded:border-transparent aria-expanded:bg-transparent aria-expanded:ring-[1.5px] aria-expanded:ring-ink aria-expanded:ring-inset"
                data-testid="title-world"
              />
            }
          >
            {world}
          </PopoverTrigger>
          {/* Under the card, on the line of the tool strip and the dock, wherever the chip stands in the card. */}
          <PopoverContent anchor={card} align="start" alignOffset={skyOffset} sideOffset={8} className="w-[19rem] gap-0 p-0" data-testid="sky-popover" data-keeps-digits>
            <WorldBody />
          </PopoverContent>
        </Popover>
      ) : (
        <span className="shrink-0 rounded-pill border border-line px-2.5 py-0.5 text-xs text-text-2 max-sm:hidden" data-testid="title-world">
          {world}
        </span>
      )}
      {dm && paused && (
        <Button
          variant="outline"
          size="sm"
          className="shrink-0 rounded-pill"
          aria-label="Paused, resume the table"
          data-testid="paused-chip"
          onClick={() => setTableSwitch('pause', false)}
        >
          Paused
        </Button>
      )}
      {/* Table fix pass §4.3 (F13): what the DM is holding, said on every seat. */}
      {!dm && paused && (
        <span className={CHIP} data-testid="paused-chip">
          Paused
        </span>
      )}
      {locked && (
        <span className={CHIP} data-testid="locked-chip">
          Movement locked
        </span>
      )}
    </FloatBox>
  );
}
