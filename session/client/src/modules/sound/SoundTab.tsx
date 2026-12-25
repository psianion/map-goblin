import { SecondaryButton, Switch, cn } from '@dnd/ui';
import { Flame, Plus, Volume2, VolumeX } from '@dnd/ui/icons';
import type { MusicSlot } from '@dnd/mechanics/sound';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { countOf } from '../../shell/dock/count';
import { CARD, CARD_NAME, CardRow, Reason, Zone, Zones } from '../../shell/dock/parts';
import { SOUND_CARDS, SOUND_ZONES } from '../../shell/dock/rules';
import { ToggleCard } from '../../shell/dock/ToggleCard';
import { useTableShell } from '../../shell/tableShell';
import { showOnLevel } from '../map/levels';
import { loadCatalogue, useCatalogue, useCatalogueFailed } from './catalogue';
import { soundOf } from './director';
import { KIND_ICON } from './kindIcon';
import { sendSound } from './place';
import { usePlaceBlocked, useSceneSounds, useSoundLevel } from './sceneSounds';
import { SoundTiles } from './SoundTiles';

const SLOTS: { slot: MusicSlot; label: string }[] = [
  { slot: 'lobby', label: 'Lobby' },
  { slot: 'table', label: 'Table' },
  { slot: 'combat', label: 'Combat' },
];

const useSound = () => soundOf(useSessionStore((s) => s.session));

/** The Sound tab: the master switch, the three music slots, and this scene's placed sounds. */
export function SoundBody() {
  const sound = useSound();
  return (
    <Zones data-testid="sound-body">
      <Zone label="Table sound" size={SOUND_ZONES.table}>
        <ToggleCard
          title="Sound"
          caption={sound.on ? 'Everyone hears it' : 'Nobody hears it'}
          on={sound.on}
          icon={VolumeX}
          onIcon={Volume2}
          onClick={() => sendSound('set-on', { on: !sound.on })}
          data-testid="sound-on"
        />
      </Zone>
      <Music />
      <Placed />
    </Zones>
  );
}

/** The three music slots side by side, each a row of tiles with None first. */
function Music() {
  const sound = useSound();
  const music = useCatalogue().filter((s) => s.kind === 'music');
  const failed = useCatalogueFailed();
  // On the zone's own line, so a failed list takes no room from the slots.
  const hint = failed ? (
    <span role="alert" className="text-danger" data-testid="sound-list-failed">
      Could not load the sounds.{' '}
      <button
        type="button"
        className="rounded-key text-text underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
        data-testid="sound-list-retry"
        onClick={() => void loadCatalogue()}
      >
        Try again
      </button>
    </span>
  ) : (
    !sound.on && 'Turn table sound on to pick music.'
  );
  return (
    <Zone label="Music" hint={hint} size={SOUND_ZONES.music}>
      <div className="flex min-h-0 flex-1 gap-6" data-testid="sound-music">
        {SLOTS.map(({ slot, label }) => (
          <div key={slot} role="group" aria-label={`${label} music`} className="flex min-w-0 flex-1 basis-0 flex-col gap-1">
            <span className="text-xs leading-[1.375rem] text-text-2">{label}</span>
            <SoundTiles
              testId={`sound-music-${slot}`}
              sounds={music}
              value={sound.music[slot]}
              none
              row={SOUND_CARDS.track}
              disabled={!sound.on}
              onPick={(soundId) => sendSound('set-music', { slot, soundId })}
            />
          </div>
        ))}
      </div>
    </Zone>
  );
}

/** Place a sound, then every placed one as a card: a click takes the DM to it, its switch turns it on and off. */
function Placed() {
  const sound = useSound();
  const { sceneId, sounds } = useSceneSounds();
  const catalogue = new Map(useCatalogue().map((s) => [s.id, s]));
  const armed = useActiveTool((s) => s.activeTool === 'sound');
  const levelOfSound = useSoundLevel();
  const blocked = usePlaceBlocked();
  return (
    <Zone label="Map sounds" size={SOUND_ZONES.placed}>
      <div className="flex min-h-0 flex-1 gap-2.5">
        <div className="flex w-28 shrink-0 flex-col gap-1.5">
          <SecondaryButton
            icon={Plus}
            active={armed}
            disabled={blocked !== null}
            className="w-full px-1"
            data-testid="sound-place"
            onClick={() => useActiveTool.getState().setActiveTool(armed ? null : 'sound')}
          >
            Place a sound
          </SecondaryButton>
          {blocked ? (
            <Reason data-testid="sound-blocked">{blocked}</Reason>
          ) : (
            <Reason>{sounds.length === 0 ? 'Then click a spot on the map. Each player hears it from their own token.' : 'Each player hears it from their own token.'}</Reason>
          )}
        </div>
        {sounds.length > 0 && (
          <CardRow size={SOUND_CARDS.sound} data-testid="sound-list">
            {sounds.map((s, i) => {
              const entry = catalogue.get(s.soundId);
              const Icon = entry ? KIND_ICON[entry.kind] : Flame;
              const name = `${entry?.title ?? 'Sound'} ${i + 1}`;
              const where = [levelOfSound(s)?.name, `range ${countOf(s.range, 'cell')}`].filter(Boolean).join(' · ');
              return (
                <li key={s.id} className={cn(CARD, 'justify-between')}>
                  {/* The whole card takes the DM to the sound; the switch sits over it. */}
                  <button
                    type="button"
                    className="absolute inset-0 rounded-float outline-none hover:bg-panel-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus disabled:pointer-events-none"
                    aria-label={`${name}, ${where}`}
                    disabled={blocked !== null}
                    onClick={() => {
                      useTableShell.getState().openCard(`sound:${s.id}`);
                      showOnLevel(levelOfSound(s)?.id, s.x, s.y);
                    }}
                  />
                  <span className="pointer-events-none relative flex items-center justify-between">
                    <span aria-hidden className="grid size-7 place-items-center rounded-control bg-bg text-text-2">
                      <Icon strokeWidth={1.75} className="size-4" />
                    </span>
                    <Switch
                      className="pointer-events-auto"
                      aria-label={`${name} on`}
                      data-testid="sound-list-on"
                      checked={s.on}
                      disabled={!sound.on}
                      onCheckedChange={(on: boolean) => sceneId && sendSound('update', { sceneId, id: s.id, patch: { on } })}
                    />
                  </span>
                  <span className={cn('pointer-events-none relative flex min-w-0 flex-col', blocked !== null && 'opacity-[0.38]')}>
                    <span className={cn(CARD_NAME, 'flex min-w-0')} title={name}>
                      <span className="truncate">{entry?.title ?? 'Sound'}</span>
                      <span className="shrink-0 whitespace-pre"> {i + 1}</span>
                    </span>
                    <span className="truncate text-[0.6875rem] leading-[0.875rem] text-text-3" title={where}>
                      {where}
                    </span>
                  </span>
                </li>
              );
            })}
          </CardRow>
        )}
      </div>
    </Zone>
  );
}
