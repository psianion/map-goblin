// A trigger's "Play a sound": the sound as tiles from the table's sound list, each with a
// play button to hear it here, then how loud it starts, how far it carries, and whether walls
// stop it. The table plays it once at the trigger's spot when it fires.

import { useEffect, useState } from 'react';
import { AudioLines, Play } from 'lucide-react';
import { Caption, IconKeyButton, SliderRow, SwitchRow, Tile } from '@dnd/ui';
import type { TriggerAction } from '@/store/types';
import { Note, Tag } from './sheetFields';

type SoundAction = Extract<TriggerAction, { kind: 'sound' }>;

interface PackSound {
  id: string;
  title: string;
  kind: 'music' | 'loop' | 'once';
  file: string;
}

let index: Promise<PackSound[]> | null = null;

/** The table's sound list, fetched once. A failed fetch is tried again next time. */
function loadSounds(): Promise<PackSound[]> {
  index ??= fetch('/sounds/index.json')
    .then((r) => (r.ok ? (r.json() as Promise<{ sounds: PackSound[] }>) : Promise.reject(new Error(String(r.status)))))
    .then((j) => j.sounds)
    .catch((err: unknown) => {
      index = null;
      throw err;
    });
  return index;
}

function useSounds(): PackSound[] | 'loading' | 'failed' {
  const [sounds, setSounds] = useState<PackSound[] | 'loading' | 'failed'>('loading');
  useEffect(() => {
    let live = true;
    loadSounds().then(
      (all) => live && setSounds(all.filter((s) => s.kind !== 'music')),
      () => live && setSounds('failed'),
    );
    return () => {
      live = false;
    };
  }, []);
  return sounds;
}

export function SoundFields({ action, patch }: { action: SoundAction; patch: (p: Partial<SoundAction>) => void }) {
  const sounds = useSounds();
  return (
    <>
      <Caption className="mt-1">Sound</Caption>
      {sounds === 'loading' && <Note>Loading sounds…</Note>}
      {sounds === 'failed' && <Note>The sound list could not be loaded.</Note>}
      {Array.isArray(sounds) && (
        <>
          <div role="group" aria-label="Sound" className="flex flex-wrap gap-2" data-testid="zone-sound-tiles">
            {sounds.map((s) => (
              <span key={s.id} className="relative">
                <Tile name={s.title} active={action.soundId === s.id} onClick={() => patch({ soundId: s.id })}>
                  <AudioLines aria-hidden strokeWidth={1.75} className="absolute bottom-1.5 left-1.5 size-4 text-text-3" />
                </Tile>
                {/* Beside the tile's button, not inside it: one button never holds another. */}
                <IconKeyButton
                  size={26}
                  icon={Play}
                  label={`Play ${s.title}`}
                  data-tip={`Play ${s.title}`}
                  className="absolute top-px right-px"
                  onClick={() => void new Audio(`/sounds/${s.file}`).play().catch(() => {})}
                />
              </span>
            ))}
          </div>
          {!sounds.some((s) => s.id === action.soundId) && <Tag>Sound not found</Tag>}
        </>
      )}
      <SliderRow
        label="Volume"
        className="w-full"
        value={Math.round(action.volume * 100)}
        min={0}
        max={100}
        format={(v) => `${v}%`}
        onValueChange={(v) => patch({ volume: v / 100 })}
      />
      <SliderRow
        label="Range"
        className="w-full"
        value={action.range}
        min={1}
        max={60}
        format={(v) => `${v} sq`}
        onValueChange={(range) => patch({ range })}
      />
      <SwitchRow label="Heard through walls" className="w-full" checked={action.throughWalls} onCheckedChange={(throughWalls) => patch({ throughWalls })} />
    </>
  );
}
