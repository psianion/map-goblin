import type { ReactElement } from 'react';
import { IconKeyButton, Tile, Tooltip, TooltipContent, TooltipTrigger } from '@dnd/ui';
import { Ban, Play } from '@dnd/ui/icons';
import { CardRow } from '../../shell/dock/parts';
import type { CardSize } from '../../shell/dock/rules';
import type { SoundEntry } from './catalogue';
import { KIND_ICON } from './kindIcon';
import { mixer } from './mixer';

/** An icon-only control and its name, shown on hover and on focus. */
export function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** A tile as wide as its place in a dock row, its picture 64 tall. */
const IN_ROW = 'w-full [&>[data-slot=tile-name]]:max-w-full [&>[data-slot=tile-thumb]]:h-16 [&>[data-slot=tile-thumb]]:w-full';

/**
 * Sounds as tiles, never a name list: each tile picks its sound, and its play button lets the
 * DM hear it first. `none` adds a None tile at the front (a music slot left silent).
 */
export function SoundTiles({
  sounds,
  value,
  onPick,
  none,
  disabled,
  row,
  testId,
}: {
  sounds: readonly SoundEntry[];
  value: string | null;
  onPick: (soundId: string | null) => void;
  none?: boolean;
  disabled?: boolean;
  /** One dock row of tiles between these widths, instead of tiles that wrap. */
  row?: CardSize;
  testId?: string;
}) {
  const wide = row && IN_ROW;
  const items: { id: string; tile: ReactElement }[] = sounds.map((s) => {
    const Icon = KIND_ICON[s.kind];
    return {
      id: s.id,
      tile: (
        <>
          <Tile name={s.title} title={s.title} active={value === s.id} disabled={disabled} className={wide} data-testid={testId && `${testId}-${s.id}`} onClick={() => onPick(s.id)}>
            <Icon aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-2" />
          </Tile>
          <Tip label={`Play ${s.title}`}>
            <IconKeyButton
              size={26}
              icon={Play}
              label={`Play ${s.title}`}
              disabled={disabled}
              data-testid={testId && `${testId}-${s.id}-play`}
              className="absolute top-0.5 right-0.5 size-5 rounded-pill bg-panel/90 [&_svg]:size-3"
              onClick={() => mixer.previewSound(s)}
            />
          </Tip>
        </>
      ),
    };
  });
  if (none) {
    items.unshift({
      id: 'none',
      tile: (
        <Tile name="None" active={value === null} disabled={disabled} className={wide} data-testid={testId && `${testId}-none`} onClick={() => onPick(null)}>
          <Ban aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-3" />
        </Tile>
      ),
    });
  }
  if (row) {
    return (
      <CardRow size={row} data-testid={testId}>
        {items.map((i) => (
          <li key={i.id} className="relative">
            {i.tile}
          </li>
        ))}
      </CardRow>
    );
  }
  return (
    <div className="flex flex-wrap gap-2" data-testid={testId}>
      {items.map((i) => (
        <div key={i.id} className="relative">
          {i.tile}
        </div>
      ))}
    </div>
  );
}
