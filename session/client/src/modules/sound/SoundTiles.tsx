import type { ReactElement } from 'react';
import { IconKeyButton, Tile, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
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

/** A tile as wide as its place in a dock row, its picture 64 tall, or 40 where the row is two high. */
const IN_ROW = 'w-full [&>[data-slot=tile-name]]:max-w-full [&>[data-slot=tile-thumb]]:w-full';
/** A greyed tile that says why: it takes the pointer and the focus, so its tooltip shows. */
const SAYS_WHY = 'aria-disabled:cursor-default aria-disabled:opacity-[0.38]';

/**
 * Sounds as tiles, never a name list: each tile picks its sound, and its play button lets the
 * DM hear it first. `none` adds a None tile at the front (a music slot left silent). On the
 * Board `pressed` says which are playing, in place of the one `value`.
 */
export function SoundTiles({
  sounds,
  value = null,
  pressed = (s) => value === s.id,
  why,
  onPick,
  none,
  disabled,
  row,
  rows,
  playLabel = (s) => `Play ${s.title}`,
  testId,
}: {
  sounds: readonly SoundEntry[];
  value?: string | null;
  /** Undefined for a tile that is never on: it fires and is done. */
  pressed?: (sound: SoundEntry) => boolean | undefined;
  /** Why a tile is greyed, as its tooltip; null for one that works. */
  why?: (sound: SoundEntry) => string | null;
  onPick: (soundId: string | null) => void;
  none?: boolean;
  disabled?: boolean;
  /** One dock row of tiles between these widths, instead of tiles that wrap. */
  row?: CardSize;
  /** That row two tiles high. */
  rows?: 2;
  /** The play button's name. */
  playLabel?: (sound: SoundEntry) => string;
  testId?: string;
}) {
  const wide = row && cn(IN_ROW, rows === 2 ? '[&>[data-slot=tile-thumb]]:h-10' : '[&>[data-slot=tile-thumb]]:h-16');
  const items: { id: string; tile: ReactElement }[] = sounds.map((s) => {
    const Icon = KIND_ICON[s.kind];
    const reason = why?.(s) ?? null;
    const tile = (
      <Tile
        name={s.title}
        title={reason ? undefined : s.title}
        active={pressed(s)}
        disabled={disabled || reason !== null}
        focusableWhenDisabled={reason !== null}
        className={cn(wide, reason && SAYS_WHY)}
        data-testid={testId && `${testId}-${s.id}`}
        onClick={() => onPick(s.id)}
      >
        <Icon aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-2" />
      </Tile>
    );
    return {
      id: s.id,
      tile: (
        <>
          {reason ? <Tip label={reason}>{tile}</Tip> : tile}
          <Tip label={playLabel(s)}>
            <IconKeyButton
              size={26}
              icon={Play}
              label={playLabel(s)}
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
      <CardRow size={row} rows={rows} data-testid={testId}>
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
