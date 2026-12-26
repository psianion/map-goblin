import { useId, useMemo, type ReactNode } from 'react';
import { useStore } from '@dnd/core/src/store/store';
import { shownLevelId } from '@dnd/core/src/store/selectors';
import { defaultCrossingKinds } from '@dnd/core/src/shared/crossingKinds';
import { roomKeyOf, type RoomKey, type TriggerCondition } from '@dnd/core/src/shared/prep';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { Level } from '@dnd/core/src/shared/types';
import { layersOnLevel } from '@dnd/core/src/shared/visionGate';
import { sceneCrossings, type CrossingsState } from '@dnd/mechanics/crossings';
import { levelSpotOf, type TokensState } from '@dnd/mechanics/tokens';
import { sceneTriggersOf, type TriggersState } from '@dnd/mechanics/triggers';
import { Button, Chip, SecondaryButton, Slider, Switch, SwitchRow, Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import { BookOpen, DoorOpen, Ellipsis, Footprints, KeyRound, Layers, Lightbulb, NotebookPen, SquareDashed, Swords, Type, Zap, type LucideIcon } from '@dnd/ui/icons';
import { frameWorldPoint } from '../../renderer/camera';
import { useModuleState, useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { countOf } from '../../shell/dock/count';
import { CARD, CARD_NAME, CardRow, ColumnList, NOTE, Reason, Zone, Zones } from '../../shell/dock/parts';
import { MAP_CARDS, MAP_COLUMNS, MAP_ZONES } from '../../shell/dock/rules';
import { armLevelSpot, sendBring, useLevelSpotTarget } from '../../shell/lobby/lobbyState';
import { openSheet } from '../../shell/sheets/registry';
import { withoutSupersededSeats } from '../../shell/top/roster';
import { DoorActions } from '../doors/DoorActions';
import { doorLabel, doorStatusLabel } from '../doors/doors';
import { useDoorSelection } from '../doors/selection';
import { useLiveDoors } from '../doors/useLiveDoors';
import { serverRooms } from '../fog/fog';
import { switchLightOn, useLightCommit } from '../lights/lightCommit';
import { lightSwitchRows, mapLights, sendSwitch, type LightHit, type SwitchRowModel } from '../lights/lights';
import { useLightSelection } from '../lights/selection';
import { useTokenInteraction } from '../tokens/drag';
import { sceneTokens } from '../tokens/play';
import { useScenePrep, type ScenePrepRead } from '../triggers/scenePrep';
import { setMapFamily, useMapFamily, type MapFamily } from './family';
import { setLabelsShown } from './labelsPref';
import { showOnLevel, useLevelsById } from './levels';

/** Down the first column, then the second. */
const FAMILIES: { value: MapFamily; label: string; icon: LucideIcon }[] = [
  { value: 'rooms', label: 'Rooms', icon: SquareDashed },
  { value: 'doors', label: 'Doors', icon: DoorOpen },
  { value: 'lights', label: 'Lights', icon: Lightbulb },
  { value: 'triggers', label: 'Triggers', icon: Zap },
  { value: 'levels', label: 'Levels', icon: Layers },
  { value: 'crossings', label: 'Crossings', icon: Footprints },
  { value: 'labels', label: 'Labels', icon: Type },
];

const send = (module: string, action: string, payload: unknown): void => useSessionStore.getState().sendCommand(module, action, payload);
const triggers = (action: string, payload: unknown): void => send('triggers', action, payload);

/** One empty roster while the session is on its way, so the store never sees a fresh array per read. */
const NO_PLAYERS: readonly PlayerInfo[] = [];

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const CONDITION: Record<TriggerCondition['kind'], string> = {
  'room-revealed': 'When a room is revealed',
  'enter-region': 'When a token enters',
  'within-radius': 'When a token comes near',
};

const useRooms = () => {
  const mapData = useSessionStore((s) => s.mapData);
  return useMemo(() => serverRooms(mapData), [mapData]);
};
const useCrossingKinds = () => useStore((s) => s.mapSettings.crossingKinds) ?? defaultCrossingKinds();

/** The Map tab: what to show, and the picked family's things beside it. */
export function MapBody() {
  const family = useMapFamily((s) => s.family);
  const prep = useScenePrep();
  return (
    <Zones data-testid="map-body">
      <FamilyList family={family} prep={prep} />
      <Family family={family} prep={prep} />
    </Zones>
  );
}

function Family({ family, prep }: { family: MapFamily; prep: ScenePrepRead }) {
  switch (family) {
    case 'rooms':
      return <Rooms prep={prep} />;
    case 'doors':
      return <Doors />;
    case 'lights':
      return <Lights />;
    case 'triggers':
      return <Triggers prep={prep} />;
    case 'levels':
      return <Levels />;
    case 'crossings':
      return <Crossings />;
    case 'labels':
      return <Labels />;
  }
}

/** Show: every family of the map's things with how many there are, down two columns. */
function FamilyList({ family, prep }: { family: MapFamily; prep: ScenePrepRead }) {
  const labelsHidden = useStore((s) => s.ui.labelsHidden);
  const counts: Record<MapFamily, ReactNode> = {
    rooms: useRooms().length,
    doors: useLiveDoors().length,
    // Every level's, as All on and All off reach them.
    lights: useStore((s) => mapLights(s.layers).length),
    // Blank until the notes are in: "0" would say there are none.
    triggers: prep.prep?.triggers.length ?? null,
    levels: useStore((s) => s.levels.length),
    crossings: useCrossingKinds().length,
    labels: labelsHidden ? 'off' : 'on',
  };
  return (
    <Zone label="Show" size={MAP_ZONES.show}>
      <div role="group" aria-label="Map family" className="grid auto-cols-fr grid-flow-col grid-rows-[repeat(4,1.75rem)] gap-x-2 gap-y-[0.1875rem]">
        {FAMILIES.map((f) => {
          const on = family === f.value;
          return (
            <Button
              key={f.value}
              variant="ghost"
              aria-pressed={on}
              data-testid={`map-family-${f.value}`}
              className={cn('h-7 min-w-0 justify-start gap-[0.4375rem] px-2 text-xs', on && 'text-text ring-[1.5px] ring-ink ring-inset')}
              onClick={() => setMapFamily(f.value)}
            >
              <f.icon aria-hidden strokeWidth={1.75} className="size-3.5" />
              <span className="min-w-0 truncate">{f.label}</span>
              <span className="ml-auto shrink-0 font-mono text-[0.6875rem] text-text-3" data-testid={`map-count-${f.value}`}>
                {counts[f.value]}
              </span>
            </Button>
          );
        })}
      </div>
    </Zone>
  );
}

/** The level a card's thing is on; nothing on a one-level scene. */
function LevelLine({ level }: { level: Level | undefined }) {
  if (!level) return null;
  return (
    <span className="truncate text-[0.6875rem] leading-[0.875rem] text-text-3" title={level.name} data-testid="tile-level">
      {level.name}
    </span>
  );
}

/** The scene's notes could not be fetched: said, with a way to ask again. */
function PrepFailed({ retry }: { retry: () => void }) {
  return (
    <div className="flex flex-col items-start gap-1.5" role="alert">
      <Reason danger>Could not load this scene's notes.</Reason>
      <Button variant="outline" size="sm" data-testid="prep-retry" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

/** What a room's key holds, one mark each. The rarer parts share the last. */
function keyMarks(key: RoomKey | undefined): { icon: LucideIcon; words: string }[] {
  if (!key) return [];
  const rest = [key.treasure.trim() && 'Treasure', key.traps.length > 0 && 'Traps', key.checks.length > 0 && 'Checks'].filter((w): w is string => !!w);
  return [
    ...(key.readAloud.trim() ? [{ icon: BookOpen, words: 'Read-aloud' }] : []),
    ...(key.encounter ? [{ icon: Swords, words: 'Encounter' }] : []),
    ...(key.notes.trim() ? [{ icon: NotebookPen, words: 'Notes' }] : []),
    ...(rest.length > 0 ? [{ icon: Ellipsis, words: rest.join(', ') }] : []),
  ];
}

function KeyMarks({ roomKey }: { roomKey: RoomKey | undefined }) {
  const marks = keyMarks(roomKey);
  if (marks.length === 0) return <Reason>Nothing in its key yet</Reason>;
  return (
    <div className="flex gap-1">
      {marks.map((m) => (
        <Tooltip key={m.words}>
          <TooltipTrigger
            render={
              <span
                role="img"
                tabIndex={0}
                aria-label={m.words}
                data-testid="room-key-mark"
                className="grid size-[1.625rem] shrink-0 place-items-center rounded-pill border border-line text-text-2 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
              />
            }
          >
            <m.icon aria-hidden strokeWidth={1.75} className="size-3.5" />
          </TooltipTrigger>
          <TooltipContent>{m.words}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

function Rooms({ prep }: { prep: ScenePrepRead }) {
  const rooms = useRooms();
  const levelsById = useLevelsById();
  return (
    <Zone label="Rooms" hint="A room's key holds its read-aloud, encounter and notes." size={MAP_ZONES.family}>
      {rooms.length === 0 ? (
        <Reason>No rooms on this map.</Reason>
      ) : (
        <CardRow size={MAP_CARDS.family} data-testid="map-rooms">
          {prep.error && (
            <li className={CARD}>
              <PrepFailed retry={prep.retry} />
            </li>
          )}
          {rooms.map((r) => (
            <li key={r.id} className={cn(CARD, 'justify-between')} data-room-id={r.id}>
              <span className="flex min-w-0 flex-col">
                <span className={cn(CARD_NAME, 'truncate')} title={r.name}>
                  {r.name}
                </span>
                <LevelLine level={levelsById.get(r.id)} />
              </span>
              {prep.loading ? <Reason>Loading…</Reason> : !prep.error && <KeyMarks roomKey={roomKeyOf(prep.prep, r.id)} />}
              <SecondaryButton icon={KeyRound} className="self-start" data-testid="room-key" onClick={() => openSheet('room-key', { roomId: r.id })}>
                Key
              </SecondaryButton>
            </li>
          ))}
        </CardRow>
      )}
    </Zone>
  );
}

function Doors() {
  const doors = useLiveDoors();
  const rooms = useRooms();
  const levelsById = useLevelsById();
  const locked = doors.filter((d) => d.live.locked).length;
  return (
    <Zone label="Doors" hint={doors.length > 0 && `${locked} locked. Click a door on the map for its card.`} size={MAP_ZONES.family}>
      {doors.length === 0 ? (
        <Reason>No doors on this scene.</Reason>
      ) : (
        <CardRow size={MAP_CARDS.family} data-testid="map-doors">
          {doors.map((d, i) => (
            <li key={d.door.id} className={cn(CARD, 'justify-between')} data-door-id={d.door.id} data-open={d.live.open} data-locked={d.live.locked}>
              <span className="flex min-w-0 flex-col items-start">
                <button
                  type="button"
                  className={cn(CARD_NAME, 'max-w-full truncate text-left hover:underline')}
                  title={doorLabel(d.door, i, rooms)}
                  onClick={() => {
                    useDoorSelection.getState().select(d.door.id);
                    showOnLevel(levelsById.get(d.door.id)?.id, d.door.position[0], d.door.position[1]);
                  }}
                >
                  {doorLabel(d.door, i, rooms)}
                </button>
                <LevelLine level={levelsById.get(d.door.id)} />
                <span className="max-w-full truncate text-[0.6875rem] leading-[0.875rem] text-text-2" title={doorStatusLabel(d.door, d.live)}>
                  {doorStatusLabel(d.door, d.live)}
                </span>
              </span>
              <DoorActions entry={d} frame={false} />
            </li>
          ))}
        </CardRow>
      )}
    </Zone>
  );
}

/** One switch row: the name (truncated, whole on hover), a muted count, and its switch. Mixed reads off. */
function SwitchListRow({ row }: { row: SwitchRowModel }) {
  const allOn = row.on === row.total;
  return (
    <li className="flex min-w-0 items-center gap-2" data-switch-row={row.key}>
      <span className="min-w-0 flex-1 truncate text-xs text-text" title={row.name}>
        {row.name}
      </span>
      <span className="shrink-0 text-[0.6875rem] text-text-3 tabular-nums">{row.count}</span>
      <Switch aria-label={`Switch ${row.name}`} checked={allOn} onCheckedChange={(on: boolean) => sendSwitch(row.ids, on)} />
    </li>
  );
}

/** One light: its name, its switch and its brightness. `nth`: its place in the list, which names a light the map left unnamed. */
function LightTile({ hit, nth }: { hit: LightHit; nth: number }) {
  const commit = useLightCommit(hit.light.id);
  const label = useId();
  const { light } = hit;
  const name = light.name || `Light ${nth}`;
  const brightness = Math.round(light.intensity * 100);
  return (
    <li className={cn(CARD, 'min-h-0 justify-between')} data-light-id={light.id}>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-xs leading-4 text-text hover:underline"
          title={name}
          onClick={() => {
            useLightSelection.getState().select(light.id);
            frameWorldPoint(light.position.x, light.position.y);
          }}
        >
          {name}
        </button>
        <Switch aria-label={`${name} on`} checked={light.visible !== false} onCheckedChange={(on: boolean) => switchLightOn(light, commit, on)} />
      </div>
      <div className="flex items-center gap-2">
        <span id={label} className="sr-only">
          {name} brightness
        </span>
        <Slider
          className="min-w-0 flex-1"
          aria-labelledby={label}
          value={[brightness]}
          min={0}
          max={100}
          onValueChange={(next: number | readonly number[]) => commit({ intensity: (typeof next === 'number' ? next : next[0]!) / 100 })}
        />
        <span className="w-8 shrink-0 text-right font-mono text-[0.6875rem] text-text tabular-nums">{brightness}%</span>
      </div>
    </li>
  );
}

/** The lights: all at once, by group and by room, then the shown level's one by one. */
function Lights() {
  const layers = useStore((s) => s.layers);
  const levels = useStore((s) => s.levels);
  // The shown level's rooms and lights only: another floor's are not on this map.
  const levelId = useStore((s) => shownLevelId(s));
  const { groups, rooms } = useMemo(() => lightSwitchRows(layers, levels ?? [], levelId || undefined), [layers, levels, levelId]);
  const all = useMemo(() => mapLights(layers).length, [layers]);
  const lights = useMemo(() => mapLights(layersOnLevel({ levels }, layers, levelId)), [layers, levels, levelId]);
  const level = levels.length > 1 ? levels.find((l) => l.id === levelId) : undefined;
  return (
    <>
      <Zone label="All" size={MAP_ZONES.lightsAll}>
        <div className="flex flex-col">
          <span className={CARD_NAME}>{countOf(all, 'light')}</span>
          {levels.length > 1 && <Reason>on every level</Reason>}
        </div>
        <div className="flex gap-1.5">
          <Button variant="outline" size="sm" onClick={() => triggers('set-lights-all', { on: true })}>
            All on
          </Button>
          <Button variant="outline" size="sm" onClick={() => triggers('set-lights-all', { on: false })}>
            All off
          </Button>
        </div>
        {groups.length === 0 && <Reason className="mt-auto">No groups. Group lights on their card in the editor.</Reason>}
      </Zone>
      {groups.length > 0 && (
        <Zone label="By group" size={MAP_ZONES.lightsByGroup}>
          <ColumnList size={MAP_COLUMNS.lightSwitches} data-testid="light-groups">
            {groups.map((r) => (
              <SwitchListRow key={r.key} row={r} />
            ))}
          </ColumnList>
        </Zone>
      )}
      {rooms.length > 0 && (
        <Zone label="By room" size={MAP_ZONES.lightsByRoom}>
          <ColumnList size={MAP_COLUMNS.lightSwitches} data-testid="light-rooms">
            {rooms.map((r) => (
              <SwitchListRow key={r.key} row={r} />
            ))}
          </ColumnList>
        </Zone>
      )}
      <Zone label="Lights" hint={lights.length > 0 && `${level ? `On ${level.name}. ` : ''}Click a light's icon on the map for its card.`} size={MAP_ZONES.lights}>
        {lights.length === 0 ? (
          <Reason>{level ? `No lights on ${level.name}.` : 'No lights on this map.'}</Reason>
        ) : (
          <CardRow size={MAP_CARDS.light} rows={2} data-testid="map-lights">
            {lights.map((hit, i) => (
              <LightTile key={hit.light.id} hit={hit} nth={i + 1} />
            ))}
          </CardRow>
        )}
      </Zone>
    </>
  );
}

function Triggers({ prep: { prep, loading, error, retry } }: { prep: ScenePrepRead }) {
  const state = useModuleState<TriggersState>('triggers');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const scene = state && sceneId ? sceneTriggersOf(state, sceneId) : undefined;
  const list = prep?.triggers ?? [];
  return (
    <Zone label="Triggers" hint="Fired triggers narrate into the log." size={MAP_ZONES.family}>
      {loading ? (
        <Reason>Loading…</Reason>
      ) : error ? (
        <PrepFailed retry={retry} />
      ) : list.length === 0 ? (
        <Reason>No triggers on this scene.</Reason>
      ) : (
        <CardRow size={MAP_CARDS.family} data-testid="map-triggers">
          {list.map((t) => {
            const firedAt = scene?.fired[t.id];
            const enabled = t.enabled && !scene?.disabled[t.id];
            return (
              <li key={t.id} className={cn(CARD, 'justify-between')} data-trigger-id={t.id} data-fired={firedAt !== undefined || undefined}>
                <div className="flex min-w-0 flex-col">
                  <div className="flex items-center gap-1.5">
                    <span className={cn(CARD_NAME, 'min-w-0 flex-1 truncate')} title={t.name}>
                      {t.name}
                    </span>
                    <Switch
                      aria-label={`${t.name}: enabled`}
                      checked={enabled}
                      disabled={!t.enabled}
                      onCheckedChange={(on: boolean) => triggers('set-enabled', { triggerId: t.id, enabled: on })}
                    />
                  </div>
                  <Reason>{firedAt !== undefined ? `Fired ${clock(firedAt)}` : CONDITION[t.when.kind]}</Reason>
                </div>
                {!t.enabled && <Reason>Off in the map file. Turn it on in the editor.</Reason>}
                <div className="flex gap-1">
                  <Button variant="outline" size="xs" data-testid="trigger-fire" disabled={firedAt !== undefined} onClick={() => triggers('fire', { triggerId: t.id })}>
                    Fire
                  </Button>
                  <Button variant="ghost" size="xs" data-testid="trigger-rearm" disabled={firedAt === undefined} onClick={() => triggers('rearm', { triggerId: t.id })}>
                    Re-arm
                  </Button>
                </div>
              </li>
            );
          })}
        </CardRow>
      )}
    </Zone>
  );
}

function Levels() {
  const levels = useStore((s) => s.levels);
  // The level the DM's own map is on (worldSync installs it), start level included.
  const mine = useStore((s) => shownLevelId(s));
  const state = useModuleState<TriggersState>('triggers');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const roster = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const scene = state && sceneId ? sceneTriggersOf(state, sceneId) : undefined;
  const seats = withoutSupersededSeats(roster).filter((p) => p.role !== 'dm');
  const many = levels.length > 1;
  const tokens = useModuleState<TokensState>('tokens');
  const onScene = sceneTokens(tokens, sceneId);
  const selectedIds = useTokenInteraction((s) => s.selectedIds);
  const selected = selectedIds.filter((id) => onScene.some((t) => t.id === id));
  const armedFor = useLevelSpotTarget((s) => s.target?.levelId);
  const armed = useActiveTool((s) => s.activeTool === 'level-spot');
  const who = selected.length > 0 ? selected : 'party';
  const nobody = who === 'party' && !onScene.some((t) => t.kind === 'pc');
  const hint = nobody
    ? 'No character on this map to bring. Set spot marks where tokens land on a level.'
    : 'Go shows you a level. Seats follow their tokens unless pinned on a level here. Set spot marks where tokens land, and Bring puts them there.';
  const show = (levelId: string) => {
    if (levelId !== mine) triggers('set-dm-level', { levelId });
  };
  const mark = (l: Level, thenBring?: string[] | 'party') => {
    show(l.id);
    armLevelSpot({ levelId: l.id, ...(thenBring ? { thenBring } : {}) }, l.name);
  };
  return (
    <Zone label="Levels" hint={many && hint} size={MAP_ZONES.family}>
      {!many ? (
        <Reason>This map has one level.</Reason>
      ) : (
        <CardRow size={MAP_CARDS.level} data-testid="map-levels">
          {levels.map((l) => {
            const spot = levelSpotOf(tokens, sceneId ?? '', l.id);
            const marking = armed && armedFor === l.id;
            return (
              <li key={l.id} className={cn(CARD, 'gap-1')} data-level-id={l.id}>
                <div className="flex items-center gap-1.5">
                  <span className={cn(CARD_NAME, 'min-w-0 flex-1 truncate')} title={l.name}>
                    {l.name}
                  </span>
                  {spot && spot === tokens?.partyStart?.[sceneId ?? ''] && (
                    <span className={cn(NOTE, 'shrink-0')} data-testid="level-party-start">
                      Party start
                    </span>
                  )}
                  <Button variant="outline" size="xs" disabled={l.id === mine} data-testid="level-go" onClick={() => triggers('set-dm-level', { levelId: l.id })}>
                    {l.id === mine ? 'Showing' : 'Go'}
                  </Button>
                </div>
                <div className="flex gap-1">
                  <Button
                    variant="outline"
                    size="xs"
                    aria-pressed={marking}
                    data-testid="level-spot"
                    onClick={() => (marking ? useActiveTool.getState().setActiveTool(null) : mark(l))}
                  >
                    {spot ? 'Move spot' : 'Set spot'}
                  </Button>
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={nobody}
                    data-testid="level-bring"
                    onClick={() => {
                      if (!spot) return mark(l, who);
                      sendBring(l.id, who);
                      show(l.id);
                    }}
                  >
                    {who === 'party' ? 'Bring party' : `Bring ${who.length} selected`}
                  </Button>
                </div>
                {seats.length > 0 && (
                  <ColumnList size={MAP_COLUMNS.levelSeats} className="mt-auto" data-testid="level-seats">
                    {seats.map((p) => {
                      const on = scene?.seatLevel?.[p.identityId] === l.id;
                      return (
                        <li key={p.identityId}>
                          <Chip
                            pressed={on}
                            aria-label={`Pin ${p.name} to ${l.name}`}
                            data-testid={`level-seat-${p.identityId}`}
                            onPressedChange={() => triggers('set-seat-level', { identity: p.identityId, levelId: on ? null : l.id })}
                          >
                            {p.name}
                          </Chip>
                        </li>
                      );
                    })}
                  </ColumnList>
                )}
              </li>
            );
          })}
        </CardRow>
      )}
    </Zone>
  );
}

/** Which crossing kinds refuse a player's move, switched live (`crossings.set-blocks`). */
function Crossings() {
  const kinds = useCrossingKinds();
  const state = useModuleState<CrossingsState>('crossings');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const live = sceneCrossings(state, sceneId);
  return (
    <Zone label="Crossings" hint="A kind switched on refuses a player's move across it. Right-click a cliff to change its kind." size={MAP_ZONES.family}>
      <CardRow size={MAP_CARDS.family} data-testid="map-crossings">
        {kinds.map((k) => {
          const blocks = live.blocks[k.id] ?? k.blocks;
          return (
            <li key={k.id} className={cn(CARD, 'justify-between')} data-crossing-id={k.id}>
              <div className="flex items-center gap-1.5">
                <span className={cn(CARD_NAME, 'min-w-0 flex-1 truncate')} title={k.name}>
                  {k.name}
                </span>
                <Switch
                  aria-label={`${k.name} refuses moves`}
                  checked={blocks}
                  onCheckedChange={(on: boolean) => send('crossings', 'set-blocks', { kindId: k.id, blocks: on })}
                />
              </div>
              <Reason>{blocks ? 'Refuses a player’s move' : 'Players can cross it'}</Reason>
            </li>
          );
        })}
      </CardRow>
    </Zone>
  );
}

function Labels() {
  const hidden = useStore((s) => s.ui.labelsHidden);
  return (
    <Zone label="Labels" size={MAP_ZONES.labels}>
      <SwitchRow label="Show map labels" className="w-full" checked={!hidden} onCheckedChange={setLabelsShown} />
      <Reason>Your own view only. It changes nothing for the players.</Reason>
      <Reason>Labels show as the map authored them.</Reason>
    </Zone>
  );
}
