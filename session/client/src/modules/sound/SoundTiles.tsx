import type { ReactElement } from 'react';
import { IconKeyButton, Tile, Tooltip, TooltipContent, TooltipTrigger } from '@dnd/ui';
import { Ban, Flame, Music, Play, Zap, type LucideIcon } from '@dnd/ui/icons';
import type { SoundEntry } from './catalogue';
import { mixer } from './mixer';

const KIND_ICON: Record<SoundEntry['kind'], LucideIcon> = { music: Music, loop: Flame, once: Zap };

/** An icon-only control and its name, shown on hover and on focus. */
export function Tip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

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
  testId,
}: {
  sounds: readonly SoundEntry[];
  value: string | null;
  onPick: (soundId: string | null) => void;
  none?: boolean;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div className="flex flex-wrap gap-2" data-testid={testId}>
      {none ? (
        <Tile name="None" active={value === null} disabled={disabled} data-testid={testId && `${testId}-none`} onClick={() => onPick(null)}>
          <Ban aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-3" />
        </Tile>
      ) : null}
      {sounds.map((s) => {
        const Icon = KIND_ICON[s.kind];
        return (
          <div key={s.id} className="relative">
            <Tile name={s.title} title={s.title} active={value === s.id} disabled={disabled} data-testid={testId && `${testId}-${s.id}`} onClick={() => onPick(s.id)}>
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
          </div>
        );
      })}
    </div>
  );
}
