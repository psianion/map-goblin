import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PlacedSound } from '@dnd/mechanics/sound';
import { Button, SliderRow, SwitchRow } from '@dnd/ui';
import { MapCard } from '../../shell/MapCard';
import { countOf } from '../../shell/dock/count';
import { useTableShell } from '../../shell/tableShell';
import { useCatalogue } from './catalogue';
import { sendSound } from './place';
import { SoundTiles } from './SoundTiles';

type Patch = Partial<Pick<PlacedSound, 'soundId' | 'volume' | 'range' | 'throughWalls' | 'on'>>;

/** A slider's value goes to the table this long after the hand stops. */
const COMMIT_MS = 250;

/** Range in cells, with feet beside it. */
const cellsAndFeet = (n: number): string => `${countOf(n, 'cell')} · ${n * 5} ft`;

/** Send whatever the dials still hold for this sound, and hold nothing after. */
function sendPending(to: { sceneId: string; id: string }, pending: { current: Patch }): void {
  if (Object.keys(pending.current).length === 0) return;
  sendSound('update', { ...to, patch: pending.current });
  pending.current = {};
}

/**
 * Sends a patch once the dial settles; until the table echoes it back the card shows the draft,
 * so a slider never jumps back under the hand.
 */
function useSoundEdit(sceneId: string, sound: PlacedSound): [PlacedSound, (patch: Patch, now?: boolean) => void] {
  // `sentOn`: the copy of the sound the draft was sent against; once the table hands back a
  // new copy, the draft is spent and the table's copy shows.
  const [draft, setDraft] = useState<{ patch: Patch; sentOn: PlacedSound | null }>({ patch: {}, sentOn: null });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Patch>({});
  const latest = useRef(sound);
  const target = useRef({ sceneId, id: sound.id });
  useLayoutEffect(() => {
    latest.current = sound;
    target.current = { sceneId, id: sound.id };
  });
  // A card closed while a dial is still settling sends what the dial says, never drops it.
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      sendPending(target.current, pending);
    },
    [],
  );
  const spent = draft.sentOn !== null && draft.sentOn !== sound;
  const edit = (patch: Patch, now = false): void => {
    setDraft((d) => ({ patch: { ...(d.sentOn !== null && d.sentOn !== latest.current ? {} : d.patch), ...patch }, sentOn: null }));
    pending.current = { ...pending.current, ...patch };
    clearTimeout(timer.current);
    const flush = (): void => {
      sendPending(target.current, pending);
      setDraft((d) => ({ ...d, sentOn: latest.current }));
    };
    if (now) flush();
    else timer.current = setTimeout(flush, COMMIT_MS);
  };
  return [spent ? sound : { ...sound, ...draft.patch }, edit];
}

/** The card of one placed sound: which sound, how loud, how far, through walls, on, delete. */
export function SoundCard({ sceneId, sound, at }: { sceneId: string; sound: PlacedSound; at: () => { x: number; y: number } }) {
  const loops = useCatalogue().filter((s) => s.kind === 'loop');
  const [shown, edit] = useSoundEdit(sceneId, sound);
  const close = () => useTableShell.getState().closeCard();
  return (
    <MapCard testId="sound-card" title="Sound" at={at} onClose={close} className="w-[272px]">
      <SoundTiles testId="sound-card-tiles" sounds={loops} value={shown.soundId} onPick={(soundId) => soundId && edit({ soundId }, true)} />
      <SliderRow
        label="Volume"
        value={Math.round(shown.volume * 100)}
        format={(v) => `${v}%`}
        onValueChange={(v) => edit({ volume: v / 100 })}
      />
      <SliderRow label="Range" value={shown.range} min={1} max={60} format={cellsAndFeet} onValueChange={(range) => edit({ range })} />
      <SwitchRow label="Heard through walls" className="w-full" checked={shown.throughWalls} onCheckedChange={(throughWalls) => edit({ throughWalls }, true)} />
      <SwitchRow label="On" className="w-full" checked={shown.on} onCheckedChange={(on) => edit({ on }, true)} />
      <div className="flex justify-start">
        <Button
          variant="destructive"
          size="sm"
          data-testid="sound-delete"
          onClick={() => {
            sendSound('remove', { sceneId, id: sound.id });
            close();
          }}
        >
          Delete
        </Button>
      </div>
    </MapCard>
  );
}
