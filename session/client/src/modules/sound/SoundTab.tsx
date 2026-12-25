import { Button, SecondaryButton, Switch, SwitchRow } from '@dnd/ui';
import { Plus } from '@dnd/ui/icons';
import type { MusicSlot } from '@dnd/mechanics/sound';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { countOf } from '../../shell/dock/count';
import { useTableShell } from '../../shell/tableShell';
import { showOnLevel } from '../map/levels';
import { loadCatalogue, useCatalogue, useCatalogueFailed } from './catalogue';
import { soundOf } from './director';
import { sendSound } from './place';
import { usePlaceBlocked, useSceneSounds, useSoundLevel } from './sceneSounds';
import { SoundTiles } from './SoundTiles';

const SLOTS: { slot: MusicSlot; label: string }[] = [
  { slot: 'lobby', label: 'Lobby' },
  { slot: 'table', label: 'Table' },
  { slot: 'combat', label: 'Combat' },
];

const useSound = () => soundOf(useSessionStore((s) => s.session));

/** Left: the master switch, Place a sound, and this scene's placed sounds with a switch each. */
export function SoundBody() {
  const sound = useSound();
  const { sceneId, sounds } = useSceneSounds();
  const titles = new Map(useCatalogue().map((s) => [s.id, s.title]));
  const armed = useActiveTool((s) => s.activeTool === 'sound');
  const levelOfSound = useSoundLevel();
  const blocked = usePlaceBlocked();
  return (
    <div className="flex flex-col gap-2" data-testid="sound-body">
      <SwitchRow label="Table sound" className="w-full" checked={sound.on} onCheckedChange={(on) => sendSound('set-on', { on })} />
      <div>
        <SecondaryButton
          icon={Plus}
          active={armed}
          disabled={blocked !== null}
          data-testid="sound-place"
          onClick={() => useActiveTool.getState().setActiveTool(armed ? null : 'sound')}
        >
          Place a sound
        </SecondaryButton>
      </div>
      {blocked && (
        <p className="text-xs text-text-3" data-testid="sound-blocked">
          {blocked}
        </p>
      )}
      {sounds.length === 0 ? (
        !blocked && <p className="text-xs text-text-2">Click Place a sound, then a spot on the map. Each player hears it from their own token.</p>
      ) : (
        <ul className="flex flex-col gap-0.5" data-testid="sound-list">
          {sounds.map((s, i) => (
            <li key={s.id} className="flex items-center gap-2">
              <button
                type="button"
                className="min-w-0 flex-1 truncate rounded-control px-1 py-0.5 text-left text-xs text-text hover:bg-panel-2 disabled:pointer-events-none disabled:opacity-[0.38]"
                disabled={blocked !== null}
                onClick={() => {
                  useTableShell.getState().openCard(`sound:${s.id}`);
                  showOnLevel(levelOfSound(s)?.id, s.x, s.y);
                }}
              >
                {titles.get(s.soundId) ?? 'Sound'} {i + 1}
                <span className="ml-1.5 text-[11px] text-text-3">{[levelOfSound(s)?.name, `range ${countOf(s.range, 'cell')}`].filter(Boolean).join(' · ')}</span>
              </button>
              <Switch
                aria-label={`${titles.get(s.soundId) ?? 'Sound'} ${i + 1} on`}
                data-testid="sound-list-on"
                checked={s.on}
                disabled={!sound.on}
                onCheckedChange={(on: boolean) => sceneId && sendSound('update', { sceneId, id: s.id, patch: { on } })}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Right: the three music slots, each a row of tiles with None first. */
export function SoundStrip() {
  const sound = useSound();
  const music = useCatalogue().filter((s) => s.kind === 'music');
  const failed = useCatalogueFailed();
  return (
    <div className="flex flex-col gap-2">
      {failed && (
        <div className="flex items-center gap-2" role="alert" data-testid="sound-list-failed">
          <span className="text-xs text-danger">Could not load the sounds.</span>
          <Button variant="outline" size="sm" data-testid="sound-list-retry" onClick={() => void loadCatalogue()}>
            Try again
          </Button>
        </div>
      )}
      <div className="flex gap-6" data-testid="sound-music">
        {SLOTS.map(({ slot, label }) => (
          <div key={slot} className="flex flex-col gap-1.5">
            <span className="text-[12px] text-text-2">{label} music</span>
            <SoundTiles
              testId={`sound-music-${slot}`}
              sounds={music}
              value={sound.music[slot]}
              none
              disabled={!sound.on}
              onPick={(soundId) => sendSound('set-music', { slot, soundId })}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
