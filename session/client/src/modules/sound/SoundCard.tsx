import { useEffect, useRef, useState } from 'react';
import type { PlacedSound } from '@dnd/mechanics/sound';
import { Button, SliderRow, SwitchRow } from '@dnd/ui';
import { MapCard } from '../../shell/MapCard';
import { useTableShell } from '../../shell/tableShell';
import { useCatalogue } from './catalogue';
import { sendSound } from './place';
import { SoundTiles } from './SoundTiles';

type Patch = Partial<Pick<PlacedSound, 'soundId' | 'volume' | 'range' | 'throughWalls' | 'on'>>;

/** A slider's value goes to the table this long after the hand stops. */
const COMMIT_MS = 250;

/** Range in cells, with feet beside it. */
const cellsAndFeet = (n: number): string => `${n} sq · ${n * 5} ft`;

/**
 * Sends a patch once the dial settles; until the table echoes it back the card shows the draft,
 * so a slider never jumps back under the hand.
 */
function useSoundEdit(sceneId: string, sound: PlacedSound): [PlacedSound, (patch: Patch, now?: boolean) => void] {
  const [draft, setDraft] = useState<Patch>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pending = useRef<Patch>({});
  useEffect(() => () => clearTimeout(timer.current), []);
  // Drop what the table has taken.
  useEffect(() => {
    setDraft((d) => {
      const left = Object.fromEntries(Object.entries(d).filter(([k, v]) => sound[k as keyof Patch] !== v));
      return Object.keys(left).length === Object.keys(d).length ? d : left;
    });
  }, [sound]);
  const edit = (patch: Patch, now = false): void => {
    setDraft((d) => ({ ...d, ...patch }));
    pending.current = { ...pending.current, ...patch };
    clearTimeout(timer.current);
    const flush = (): void => {
      sendSound('update', { sceneId, id: sound.id, patch: pending.current });
      pending.current = {};
    };
    if (now) flush();
    else timer.current = setTimeout(flush, COMMIT_MS);
  };
  return [{ ...sound, ...draft }, edit];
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
