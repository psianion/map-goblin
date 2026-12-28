import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { TableLoop } from '@dnd/mechanics/sound';
import { IconKeyButton, SliderRow } from '@dnd/ui';
import { Music, Repeat, Square, Volume2, type LucideIcon } from '@dnd/ui/icons';
import { useSessionStore } from '../../session/store';
import { DockPopover } from '../../shell/dock/DockPopover';
import { NOTE, Reason } from '../../shell/dock/parts';
import { useCatalogue } from './catalogue';
import { liveSlot, soundOf } from './director';
import { sendSound } from './place';
import { Tip } from './SoundTiles';

/** The volume goes to the table this long after the hand stops, as a placed sound's card sends it. */
const COMMIT_MS = 250;

/** One chip for each thing the whole table hears: the music, then the loops. The list scrolls inside itself. */
export function PlayingNow() {
  const sound = soundOf(useSessionStore((s) => s.session));
  const slot = useSessionStore(liveSlot);
  const titles = new Map(useCatalogue().map((s) => [s.id, s.title]));
  const track = sound.music[slot];
  const quiet = !sound.on ? 'Table sound is off, so nobody hears a thing.' : !track && sound.loops.length === 0 ? 'Nothing.' : null;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <span className={NOTE}>Playing now</span>
      {quiet ? (
        <Reason data-testid="sound-playing-none">{quiet}</Reason>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" aria-label="Playing now" data-testid="sound-playing">
          {track && (
            <PlayingChip icon={Music} title={titles.get(track) ?? 'Music'} onStop={() => sendSound('set-music', { slot, soundId: null })} />
          )}
          {sound.loops.map((loop) => (
            <LoopChip key={loop.id} loop={loop} title={titles.get(loop.soundId) ?? 'Sound'} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** What is playing, and its Stop; a loop's volume button stands before it. */
function PlayingChip({ icon: Icon, title, onStop, children }: { icon: LucideIcon; title: string; onStop: () => void; children?: ReactNode }) {
  return (
    <li className="flex h-[1.375rem] shrink-0 items-center gap-1 rounded-pill border border-line pr-0.5 pl-2 text-[0.6875rem] leading-[0.875rem] text-text [&_:focus-visible]:-outline-offset-2">
      <Icon aria-hidden strokeWidth={1.75} className="size-3 shrink-0 text-text-2" />
      <span className="min-w-0 flex-1 truncate" title={title}>
        {title}
      </span>
      {children}
      <Tip label={`Stop ${title}`}>
        <ChipButton icon={Square} label={`Stop ${title}`} onClick={onStop} />
      </Tip>
    </li>
  );
}

const ChipButton = (props: ComponentProps<typeof IconKeyButton>) => <IconKeyButton size={26} className="size-[1.125rem] rounded-pill [&_svg]:size-3" {...props} />;

/** The popover's button: what the popover hands it goes to the button itself, inside its name. */
const VolumeButton = ({ label, ...props }: Omit<ComponentProps<typeof IconKeyButton>, 'icon'>) => (
  <Tip label={label}>
    <ChipButton icon={Volume2} label={label} {...props} />
  </Tip>
);

function LoopChip({ loop, title }: { loop: TableLoop; title: string }) {
  const { volume, set, drop } = useLoopVolume(loop);
  return (
    <PlayingChip
      icon={Repeat}
      title={title}
      onStop={() => {
        drop();
        sendSound('loop-stop', { id: loop.id });
      }}
    >
      <DockPopover label={title} about="For the whole table" button={<VolumeButton label={`${title} volume`} />}>
        <div className="px-3.5 py-2.5">
          <SliderRow label="Volume" className="w-full" value={Math.round(volume * 100)} format={(v) => `${v}%`} onValueChange={(v) => set(v / 100)} />
        </div>
      </DockPopover>
    </PlayingChip>
  );
}

/** Send the volume still held for this loop, and hold nothing after. */
function sendPending(id: string, pending: { current: number | null }): void {
  if (pending.current !== null) sendSound('loop-update', { id, volume: pending.current });
  pending.current = null;
}

/**
 * A loop's volume under the hand: sent once it settles, and shown as set until the table hands
 * back a new copy of the loop, so the slider never jumps back. `drop` forgets what is unsent.
 */
function useLoopVolume(loop: TableLoop): { volume: number; set: (volume: number) => void; drop: () => void } {
  const [draft, setDraft] = useState<{ volume: number; sentOn: TableLoop | null } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<number | null>(null);
  const latest = useRef(loop);
  useLayoutEffect(() => {
    latest.current = loop;
  });
  const drop = (): void => {
    clearTimeout(timer.current);
    pending.current = null;
  };
  // A tab left while the slider is still settling sends what it says, never drops it.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      sendPending(loop.id, pending);
    },
    [loop.id],
  );
  const set = (volume: number): void => {
    clearTimeout(timer.current);
    pending.current = volume;
    setDraft({ volume, sentOn: null });
    timer.current = setTimeout(() => {
      sendPending(loop.id, pending);
      setDraft({ volume, sentOn: latest.current });
    }, COMMIT_MS);
  };
  const spent = !draft || (draft.sentOn !== null && draft.sentOn !== loop);
  return { volume: spent ? loop.volume : draft.volume, set, drop };
}
