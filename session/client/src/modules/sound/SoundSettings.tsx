import { SecondaryButton, SliderRow, SwitchRow } from '@dnd/ui';
import { Volume2 } from '@dnd/ui/icons';
import { mixer } from './mixer';
import { setSoundSettings, useSoundSettings } from './settings';

const pct = (v: number): string => `${v}%`;

/** Mute, the Music and Sounds levels, and a Test button that plays a short sound at those levels. */
export function SoundSettings({ className }: { className?: string }) {
  const s = useSoundSettings();
  return (
    <div data-testid="sound-settings" className={className ?? 'flex flex-col gap-2'}>
      <SwitchRow label="Mute everything" checked={s.muted} onCheckedChange={(muted) => setSoundSettings({ muted })} />
      <SliderRow
        label="Music"
        value={Math.round(s.music * 100)}
        format={pct}
        disabled={s.muted}
        onValueChange={(v) => setSoundSettings({ music: v / 100 })}
      />
      <SliderRow
        label="Sounds"
        value={Math.round(s.sounds * 100)}
        format={pct}
        disabled={s.muted}
        onValueChange={(v) => setSoundSettings({ sounds: v / 100 })}
      />
      <div>
        <SecondaryButton icon={Volume2} data-testid="sound-test" disabled={s.muted} onClick={() => mixer.test()}>
          Test
        </SecondaryButton>
      </div>
    </div>
  );
}
