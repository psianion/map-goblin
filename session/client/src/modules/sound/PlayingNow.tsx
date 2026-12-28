import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { TableLoop } from '@dnd/mechanics/sound';
import { Button, IconKeyButton, SliderRow, cn } from '@dnd/ui';
import { Music, Repeat, Square, VolumeX, type LucideIcon } from '@dnd/ui/icons';
import { useSessionStore } from '../../session/store';
import { DockPopover } from '../../shell/dock/DockPopover';
import { NOTE, Reason } from '../../shell/dock/parts';
import { useCatalogue } from './catalogue';
import { liveSlot, soundOf } from './director';
import { sendSound } from './place';
import { useSoundSettings } from './settings';
import { Tip } from './SoundTiles';

/** The volume goes to the table this long after the hand stops, as a placed sound's card sends it. */
const COMMIT_MS = 250;

/** Under this a volume is as good as off, and a number alone would not say so. */
const NEARLY_SILENT = 0.05;
const volumeWords = (volume: number): string => (volume < NEARLY_SILENT ? 'nearly silent' : `${Math.round(volume * 100)}%`);

/** One chip for each thing the whole table hears: the music, then the loops, each marked muted while table sound is off. The list scrolls inside itself. */
export function PlayingNow() {
  const sound = soundOf(useSessionStore((s) => s.session));
  const slot = useSessionStore(liveSlot);
  const titles = new Map(useCatalogue().map((s) => [s.id, s.title]));
  const track = sound.music[slot];
  // Music has no volume of its own at the table: this is how loud the DM's browser plays it.
  const own = useSoundSettings().music;
  const quiet = !track && sound.loops.length === 0;
  const muted = !sound.on;
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1">
      <span className={NOTE}>Playing now</span>
      {quiet ? (
        <Reason data-testid="sound-playing-none">Nothing.</Reason>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto" aria-label="Playing now" data-testid="sound-playing">
          {track && (
            <PlayingChip icon={Music} title={titles.get(track) ?? 'Music'} muted={muted} onStop={() => sendSound('set-music', { slot, soundId: null })}>
              <Tip label="Your own Music level. Each player sets theirs.">
                <span tabIndex={0} className="shrink-0 rounded-key px-1 text-text-2 tabular-nums outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
                  {volumeWords(own)}
                </span>
              </Tip>
            </PlayingChip>
          )}
          {sound.loops.map((loop) => (
            <LoopChip key={loop.id} loop={loop} title={titles.get(loop.soundId) ?? 'Sound'} muted={muted} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** What is playing, its volume, and its Stop. Muted, the mark stands where its kind's icon does and the rest is dimmed. */
function PlayingChip({ icon: Icon, title, muted, onStop, children }: { icon: LucideIcon; title: string; muted: boolean; onStop: () => void; children: ReactNode }) {
  return (
    <li className="flex h-[1.375rem] shrink-0 items-center gap-1 rounded-pill border border-line pr-0.5 pl-2 text-[0.6875rem] leading-[0.875rem] text-text [&_:focus-visible]:-outline-offset-2">
      {muted ? (
        <Tip label="Muted, table sound is off">
          <span role="img" aria-label="Muted, table sound is off" tabIndex={0} className="shrink-0 rounded-key text-danger outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus">
            <VolumeX aria-hidden strokeWidth={1.75} className="size-3" />
          </span>
        </Tip>
      ) : (
        <Icon aria-hidden strokeWidth={1.75} className="size-3 shrink-0 text-text-2" />
      )}
      <span className={cn('min-w-0 flex-1 truncate', muted && 'text-text-3')} title={title}>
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

/** The volume itself is the popover's button: what the popover hands it goes to the button, inside its name. */
const VolumeButton = ({ title, volume, ...props }: { title: string; volume: number } & ComponentProps<typeof Button>) => (
  <Tip label={`${title} volume`}>
    <Button
      variant="ghost"
      size="sm"
      aria-label={`${title} volume, ${volumeWords(volume)}`}
      className="h-[1.125rem] rounded-pill px-1 font-normal text-text-2 tabular-nums underline decoration-dotted underline-offset-2"
      {...props}
    >
      {volumeWords(volume)}
    </Button>
  </Tip>
);

function LoopChip({ loop, title, muted }: { loop: TableLoop; title: string; muted: boolean }) {
  const { volume, set, drop } = useLoopVolume(loop);
  return (
    <PlayingChip
      icon={Repeat}
      title={title}
      muted={muted}
      onStop={() => {
        drop();
        sendSound('loop-stop', { id: loop.id });
      }}
    >
      <DockPopover label={title} about="For the whole table" button={<VolumeButton title={title} volume={volume} />}>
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
