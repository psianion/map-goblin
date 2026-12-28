import { useState } from 'react';
import { Button, SecondaryButton, Seg, Switch, SwitchRow, cn } from '@dnd/ui';
import { Flame, Plus, Square, VolumeX } from '@dnd/ui/icons';
import type { MusicSlot } from '@dnd/mechanics/sound';
import { useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { countOf } from '../../shell/dock/count';
import { CARD, CARD_NAME, CardRow, Reason, SEG_WIDE, Zone, Zones } from '../../shell/dock/parts';
import { SOUND_CARDS, SOUND_ZONES } from '../../shell/dock/rules';
import { useTableShell } from '../../shell/tableShell';
import { showOnLevel } from '../map/levels';
import { loadCatalogue, useCatalogue, useCatalogueFailed } from './catalogue';
import { liveSlot, soundOf } from './director';
import { KIND_ICON } from './kindIcon';
import { sendSound } from './place';
import { PlayingNow } from './PlayingNow';
import { usePlaceBlocked, useSceneSounds, useSoundLevel } from './sceneSounds';
import { SoundTiles, Tip } from './SoundTiles';

const SLOTS: { value: MusicSlot; label: string }[] = [
  { value: 'lobby', label: 'Lobby' },
  { value: 'table', label: 'Table' },
  { value: 'combat', label: 'Combat' },
];

const useSound = () => soundOf(useSessionStore((s) => s.session));

/** The Sound tab: the master switch and what is playing, the music, the Board, and this scene's placed sounds. */
export function SoundBody() {
  const sound = useSound();
  return (
    <div className="relative h-full min-w-0">
      <Zones data-testid="sound-body">
        <Zone label="Table sound" size={SOUND_ZONES.table}>
          <SwitchRow label="Sound" className="w-full shrink-0" checked={sound.on} onCheckedChange={(on) => sendSound('set-on', { on })} />
          <PlayingNow />
        </Zone>
        <Music />
        <Board />
        <Placed />
      </Zones>
      {!sound.on && <SoundOffLine />}
    </div>
  );
}

/**
 * Table sound off, said across every zone it silences, over their dimmed tiles: the body has no
 * height to spare for a line of its own. It starts past the first zone, whose switch and chips work on.
 */
function SoundOffLine() {
  return (
    <div
      role="status"
      data-testid="sound-off-line"
      className="absolute top-1/2 right-0 left-[13.125rem] flex h-8 -translate-y-1/2 items-center justify-center gap-2.5 rounded-control bg-ink px-3 text-xs text-on-ink"
    >
      <VolumeX aria-hidden strokeWidth={1.75} className="size-4 shrink-0" />
      <span className="min-w-0 truncate">Table sound is off. Nobody hears anything.</span>
      <button
        type="button"
        className="shrink-0 rounded-key font-medium underline underline-offset-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-on-ink"
        onClick={() => sendSound('set-on', { on: true })}
      >
        Turn it on
      </button>
    </div>
  );
}

/** One music slot's tiles with None first, and the switch between the three: the slot playing now, until the DM picks another. */
function Music() {
  const sound = useSound();
  const music = useCatalogue().filter((s) => s.kind === 'music');
  const failed = useCatalogueFailed();
  const live = useSessionStore(liveSlot);
  const [picked, setPicked] = useState<MusicSlot | null>(null);
  const slot = picked ?? live;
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
      <Seg
        aria-label="Music for"
        className={cn(SEG_WIDE, 'shrink-0')}
        options={SLOTS.map((s) => ({ ...s, testId: `sound-slot-${s.value}` }))}
        value={slot}
        onValueChange={(v) => setPicked(v as MusicSlot)}
      />
      <SoundTiles
        testId={`sound-music-${slot}`}
        sounds={music}
        value={sound.music[slot]}
        none
        row={SOUND_CARDS.track}
        disabled={!sound.on}
        onPick={(soundId) => sendSound('set-music', { slot, soundId })}
      />
    </Zone>
  );
}

/** Every repeating sound and one-shot, one press each for the whole table: a loop starts or stops, a one-shot plays. */
function Board() {
  const sound = useSound();
  const catalogue = useCatalogue();
  const loopOf = (soundId: string) => sound.loops.find((l) => l.soundId === soundId);
  const press = (soundId: string | null): void => {
    const entry = catalogue.find((s) => s.id === soundId);
    if (!entry) return;
    if (entry.kind === 'once') return sendSound('play', { soundId });
    const loop = loopOf(entry.id);
    if (loop) sendSound('loop-stop', { id: loop.id });
    else sendSound('loop-add', { soundId });
  };
  const why = (): string | null => (sound.on ? null : 'Table sound is off');
  const hint = sound.on ? 'One press, and everyone hears it.' : 'Turn table sound on to play these.';
  const stopAll = (
    <Tip label="Stops the loops and one-shots for everyone. Music and map sounds play on.">
      <Button
        variant="outline"
        size="sm"
        className="h-[1.125rem] gap-1 rounded-pill px-2 [&_svg]:size-2.5"
        data-testid="sound-stop-all"
        disabled={sound.loops.length === 0 && sound.shots.length === 0}
        onClick={() => sendSound('stop-all', {})}
      >
        <Square aria-hidden strokeWidth={1.75} />
        Stop all
      </Button>
    </Tip>
  );
  return (
    <Zone label="Board" hint={hint} action={stopAll} size={SOUND_ZONES.board}>
      <SoundTiles
        testId="sound-board"
        sounds={[...catalogue.filter((s) => s.kind === 'loop'), ...catalogue.filter((s) => s.kind === 'once')]}
        pressed={(s) => (s.kind === 'loop' ? !!loopOf(s.id) : undefined)}
        why={why}
        disabled={!sound.on}
        row={SOUND_CARDS.track}
        rows={2}
        onPick={press}
      />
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
