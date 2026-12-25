import { useMemo } from 'react';
import { useStore } from '@dnd/core/src/store/store';
import { shownLevelId } from '@dnd/core/src/store/selectors';
import { layersOnLevel } from '@dnd/core/src/shared/visionGate';
import { sceneTriggersOf, type TriggersState } from '@dnd/mechanics/triggers';
import type { TriggerCondition } from '@dnd/core/src/shared/prep';
import type { Level } from '@dnd/core/src/shared/types';
import { Button, Caption, Chip, Seg, SliderRow, Switch, SwitchRow } from '@dnd/ui';
import { frameWorldPoint } from '../../renderer/camera';
import { openSheet } from '../../shell/sheets/registry';
import { useModuleState, useSessionStore } from '../../session/store';
import { withoutSupersededSeats } from '../../shell/top/roster';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { CrossingsFold } from '../crossings/CrossingsFold';
import { DoorActions } from '../doors/DoorActions';
import { doorLabel, doorStatusLabel } from '../doors/doors';
import { useDoorSelection } from '../doors/selection';
import { useLiveDoors } from '../doors/useLiveDoors';
import { serverRooms } from '../fog/fog';
import { switchLightOn, useLightCommit } from '../lights/lightCommit';
import { lightSwitchRows, mapLights, sendSwitch, type LightHit, type SwitchRowModel } from '../lights/lights';
import { useLightSelection } from '../lights/selection';
import { useScenePrep } from '../triggers/scenePrep';
import { countOf } from '../../shell/dock/count';
import { setMapFamily, useMapFamily, type MapFamily } from './family';
import { setLabelsShown } from './labelsPref';
import { showOnLevel, useLevelsById } from './levels';

const FAMILIES: { value: MapFamily; label: string }[] = [
  { value: 'rooms', label: 'Rooms' },
  { value: 'doors', label: 'Doors' },
  { value: 'lights', label: 'Lights' },
  { value: 'triggers', label: 'Triggers' },
  { value: 'levels', label: 'Levels' },
  { value: 'labels', label: 'Labels' },
];

const triggers = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('triggers', action, payload);

/** One empty roster while the session is on its way, so the store never sees a fresh array per read. */
const NO_PLAYERS: readonly PlayerInfo[] = [];

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const CONDITION: Record<TriggerCondition['kind'], string> = {
  'room-revealed': 'When a room is revealed',
  'enter-region': 'When a token enters',
  'within-radius': 'When a token comes near',
};

const card = 'flex w-36 shrink-0 flex-col gap-1 rounded-control border border-line p-1.5';

/** Board 11, left: the family picker and what applies to the whole family. */
export function MapBody() {
  const family = useMapFamily((s) => s.family);
  const labelsHidden = useStore((s) => s.ui.labelsHidden);
  // Every level's lights: what All on and All off reach.
  const lightsCount = useStore((s) => mapLights(s.layers).length);
  const manyLevels = useStore((s) => s.levels.length > 1);
  const doors = useLiveDoors();
  return (
    <div className="flex flex-col gap-2" data-testid="map-body">
      <Seg aria-label="Map family" options={FAMILIES.map((f) => ({ ...f, testId: `map-family-${f.value}` }))} value={family} onValueChange={(v) => setMapFamily(v as MapFamily)} />
      {family === 'rooms' && <p className="text-xs text-text-3">Pick a room's Key for its read-aloud, encounter and notes.</p>}
      {family === 'doors' && (
        <p className="text-xs text-text-3">
          {countOf(doors.length, 'door')} · {doors.filter((d) => d.live.locked).length} locked. Click a door on the map for its card.
        </p>
      )}
      {family === 'lights' && (
        <>
          <p className="text-xs text-text-3">
            {countOf(lightsCount, 'light')}
            {manyLevels && ' on every level'}. Click a light's icon on the map for its card.
          </p>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" onClick={() => triggers('set-lights-all', { on: true })}>
              All on
            </Button>
            <Button variant="outline" size="sm" onClick={() => triggers('set-lights-all', { on: false })}>
              All off
            </Button>
          </div>
          <LightSwitchLists />
        </>
      )}
      {family === 'triggers' && <p className="text-xs text-text-3">Fired triggers narrate into the log.</p>}
      {family === 'levels' && <p className="text-xs text-text-3">Go shows you a level. Seats follow their tokens unless pinned on a level here.</p>}
      {family === 'rooms' && <CrossingsFold />}
      {family === 'labels' && (
        <>
          <SwitchRow label="Show map labels" className="w-full" checked={!labelsHidden} onCheckedChange={setLabelsShown} />
          <p className="text-xs text-text-3">Your own view only. It changes nothing for the players.</p>
        </>
      )}
    </div>
  );
}

/** One switch row: the name (truncated, whole on hover), a muted count, and its switch. Mixed reads off. */
function SwitchListRow({ row }: { row: SwitchRowModel }) {
  const allOn = row.on === row.total;
  return (
    <li className="flex min-h-7 min-w-0 items-center gap-2" data-switch-row={row.key}>
      <span className="min-w-0 flex-1 truncate text-xs text-text" title={row.name}>
        {row.name}
      </span>
      <span className="shrink-0 text-xs text-text-3 tabular-nums">{row.count}</span>
      <Switch aria-label={`Switch ${row.name}`} checked={allOn} onCheckedChange={(on: boolean) => sendSwitch(row.ids, on)} />
    </li>
  );
}

/**
 * A list under its caption. It does not scroll on its own: the Map tab's body is the one
 * scroller, so every group and room is reached by scrolling the family, with no scrollbar
 * laid over a row.
 */
function SwitchList({ title, rows, testId }: { title: string; rows: SwitchRowModel[]; testId: string }) {
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      <p className="text-xs font-medium text-text-2">{title}</p>
      <ul className="flex min-w-0 flex-col">
        {rows.map((r) => (
          <SwitchListRow key={r.key} row={r} />
        ))}
      </ul>
    </div>
  );
}

/** Under All on and All off: the light groups, then the rooms that hold lights, each with its switch. */
function LightSwitchLists() {
  const layers = useStore((s) => s.layers);
  const levels = useStore((s) => s.levels);
  // The level on show at this table: the DM switches its rooms.
  const levelId = useStore((s) => shownLevelId(s));
  const { groups, rooms } = useMemo(() => lightSwitchRows(layers, levels ?? [], levelId || undefined), [layers, levels, levelId]);
  return (
    <>
      {groups.length > 0 ? (
        <SwitchList title="Groups" rows={groups} testId="light-groups" />
      ) : (
        <div className="flex flex-col gap-1" data-testid="light-groups">
          <p className="text-xs font-medium text-text-2">Groups</p>
          <p className="text-xs text-text-3">No groups. Group lights on their card in the editor.</p>
        </div>
      )}
      {rooms.length > 0 && <SwitchList title="Rooms" rows={rooms} testId="light-rooms" />}
    </>
  );
}

/** The level a tile's thing is on; nothing on a one-level scene. */
function LevelLine({ level }: { level: Level | undefined }) {
  if (!level) return null;
  return (
    <span className="truncate text-xs text-text-3" title={level.name} data-testid="tile-level">
      {level.name}
    </span>
  );
}

function RoomsStrip() {
  const mapData = useSessionStore((s) => s.mapData);
  const rooms = useMemo(() => serverRooms(mapData), [mapData]);
  const levelsById = useLevelsById();
  if (rooms.length === 0) return <p className="text-xs text-text-3">No rooms on this map.</p>;
  return (
    <ul className="flex gap-2" data-testid="map-rooms">
      {rooms.map((r) => (
        <li key={r.id} className={card} data-room-id={r.id}>
          <span className="truncate text-xs text-text" title={r.name}>
            {r.name}
          </span>
          <LevelLine level={levelsById.get(r.id)} />
          <div className="flex flex-wrap gap-1">
            <Button variant="outline" size="xs" data-testid="room-key" onClick={() => openSheet('room-key', { roomId: r.id })}>
              Key
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

function DoorsStrip() {
  const doors = useLiveDoors();
  const mapData = useSessionStore((s) => s.mapData);
  const rooms = useMemo(() => serverRooms(mapData), [mapData]);
  const levelsById = useLevelsById();
  if (doors.length === 0) return <p className="text-xs text-text-3">No doors on this scene.</p>;
  return (
    <ul className="flex gap-2" data-testid="map-doors">
      {doors.map((d, i) => (
        <li key={d.door.id} className={`${card} w-44`} data-door-id={d.door.id} data-open={d.live.open} data-locked={d.live.locked}>
          <button
            type="button"
            className="truncate text-left text-xs text-text hover:underline"
            onClick={() => {
              useDoorSelection.getState().select(d.door.id);
              showOnLevel(levelsById.get(d.door.id)?.id, d.door.position[0], d.door.position[1]);
            }}
          >
            {doorLabel(d.door, i, rooms)}
          </button>
          <LevelLine level={levelsById.get(d.door.id)} />
          <Caption>{doorStatusLabel(d.door, d.live)}</Caption>
          <DoorActions entry={d} frame={false} />
        </li>
      ))}
    </ul>
  );
}

/** `nth`: its place in the list, which names a light the map left unnamed. */
function LightTile({ hit, nth, level }: { hit: LightHit; nth: number; level: Level | undefined }) {
  const commit = useLightCommit(hit.light.id);
  const { light } = hit;
  const name = light.name || `Light ${nth}`;
  return (
    <li className={`${card} w-44`} data-light-id={light.id}>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          className="min-w-0 flex-1 truncate text-left text-xs text-text hover:underline"
          onClick={() => {
            useLightSelection.getState().select(light.id);
            frameWorldPoint(light.position.x, light.position.y);
          }}
        >
          {name}
        </button>
        <Switch aria-label={`${name} on`} checked={light.visible !== false} onCheckedChange={(on: boolean) => switchLightOn(light, commit, on)} />
      </div>
      <LevelLine level={level} />
      <SliderRow label="Brightness" className="w-full" value={Math.round(light.intensity * 100)} min={0} max={100} format={(v) => `${v}%`} onValueChange={(v) => commit({ intensity: v / 100 })} />
    </li>
  );
}

function LightsStrip() {
  const layers = useStore((s) => s.layers);
  const levels = useStore((s) => s.levels);
  // The shown level's lights only: another floor's are not on this map.
  const levelId = useStore((s) => shownLevelId(s));
  const lights = useMemo(() => mapLights(layersOnLevel({ levels }, layers, levelId)), [layers, levels, levelId]);
  if (lights.length === 0) return <p className="text-xs text-text-3">No lights on this map.</p>;
  return (
    <ul className="flex gap-2" data-testid="map-lights">
      {lights.map((hit, i) => (
        <LightTile key={hit.light.id} hit={hit} nth={i + 1} level={levels.length > 1 ? levels.find((l) => l.id === levelId) : undefined} />
      ))}
    </ul>
  );
}

function TriggersStrip() {
  const { prep, loading, error, retry } = useScenePrep();
  const state = useModuleState<TriggersState>('triggers');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const scene = state && sceneId ? sceneTriggersOf(state, sceneId) : undefined;
  const list = prep?.triggers ?? [];
  if (loading) return <p className="text-xs text-text-3">Loading…</p>;
  if (error) {
    return (
      <div className="flex flex-col items-start gap-1.5" role="alert">
        <p className="text-xs text-danger">Could not load this scene's notes.</p>
        <Button variant="outline" size="sm" data-testid="prep-retry" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (list.length === 0) return <p className="text-xs text-text-3">No triggers on this scene.</p>;
  return (
    <ul className="flex gap-2" data-testid="map-triggers">
      {list.map((t) => {
        const firedAt = scene?.fired[t.id];
        const enabled = t.enabled && !scene?.disabled[t.id];
        return (
          <li key={t.id} className={`${card} w-44`} data-trigger-id={t.id} data-fired={firedAt !== undefined || undefined}>
            <div className="flex items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate text-xs text-text">{t.name}</span>
              <Switch
                aria-label={`${t.name}: enabled`}
                checked={enabled}
                disabled={!t.enabled}
                onCheckedChange={(on: boolean) => triggers('set-enabled', { triggerId: t.id, enabled: on })}
              />
            </div>
            {!t.enabled && <p className="text-xs text-text-3">Switched off in the map file. Turn it on in the editor.</p>}
            <Caption>{firedAt !== undefined ? `Fired ${clock(firedAt)}` : CONDITION[t.when.kind]}</Caption>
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
    </ul>
  );
}

function LevelsStrip() {
  const levels = useStore((s) => s.levels);
  // The level the DM's own map is on (worldSync installs it), start level included.
  const mine = useStore((s) => shownLevelId(s));
  const state = useModuleState<TriggersState>('triggers');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const roster = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  if (levels.length < 2) return <p className="text-xs text-text-3">This map has one level.</p>;
  const scene = state && sceneId ? sceneTriggersOf(state, sceneId) : undefined;
  const seats = withoutSupersededSeats(roster).filter((p) => p.role !== 'dm');
  return (
    <ul className="flex gap-2" data-testid="map-levels">
      {levels.map((l) => {
        const pinned = seats.filter((p) => scene?.seatLevel?.[p.identityId] === l.id).map((p) => p.name);
        return (
          <li key={l.id} className={card} data-level-id={l.id}>
            <span className="truncate text-xs text-text">{l.name}</span>
            <Caption>{pinned.length ? `Seats see: ${pinned.join(', ')}` : 'No seat pinned'}</Caption>
            <Button variant="outline" size="xs" disabled={l.id === mine} data-testid="level-go" onClick={() => triggers('set-dm-level', { levelId: l.id })}>
              {l.id === mine ? 'Showing' : 'Go'}
            </Button>
            {seats.length > 0 && (
              <div className="flex flex-wrap gap-1" data-testid="level-seats">
                {seats.map((p) => {
                  const on = scene?.seatLevel?.[p.identityId] === l.id;
                  return (
                    <Chip
                      key={p.identityId}
                      pressed={on}
                      aria-label={`Pin ${p.name} to ${l.name}`}
                      data-testid={`level-seat-${p.identityId}`}
                      onPressedChange={() => triggers('set-seat-level', { identity: p.identityId, levelId: on ? null : l.id })}
                    >
                      {p.name}
                    </Chip>
                  );
                })}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/** Board 11, right: the chosen family's things. */
export function MapStrip() {
  const family = useMapFamily((s) => s.family);
  switch (family) {
    case 'rooms':
      return <RoomsStrip />;
    case 'doors':
      return <DoorsStrip />;
    case 'lights':
      return <LightsStrip />;
    case 'triggers':
      return <TriggersStrip />;
    case 'levels':
      return <LevelsStrip />;
    case 'labels':
      return <p className="text-xs text-text-3">Labels show as the map authored them.</p>;
  }
}
