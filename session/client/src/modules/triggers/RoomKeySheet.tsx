import { useState, type ReactNode } from 'react';
import { roomLabel, type Ability } from '@dnd/core/src/shared/prep';
import { Check, Dice5 } from '@dnd/ui/icons';
import { roomPlace } from '@dnd/core/src/shared/regionGrade';
import { useStore } from '@dnd/core/src/store/store';
import type { Environment } from '@dnd/core/src/shared/world';
import { roomEditsOf, roomShareKey, roomSpawnKey, shareReceiptsOf, type TriggersState } from '@dnd/mechanics/triggers';
import { Button, Caption, PlaceTiles } from '@dnd/ui';
import { frameWorldPoint } from '../../renderer/camera';
import { closeSheet } from '../../shell/sheets/registry';
import { SheetFrame } from '../../shell/sheets/SheetFrame';
import { useModuleState, useSessionStore } from '../../session/store';
import { abilityName, sendRolls, useAskTargets } from '../rolls/dice';
import { useMapRooms, useScenePrep } from './scenePrep';

const send = (action: string, payload: unknown): void => useSessionStore.getState().sendCommand('triggers', action, payload);

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const PLACE_LABEL: Record<Environment, string> = { outdoor: 'Outdoor', indoor: 'Indoor', underground: 'Underground' };

/** The place a room was built as in the editor: its look chain, before any table edit. */
function useBuiltPlace(roomId: string): Environment | null {
  return useStore((s) => {
    for (const layer of s.layers) {
      if (layer.type !== 'dungeon') continue;
      const room = layer.rooms?.find((r) => r.id === roomId);
      if (room) return roomPlace(s, layer, room);
    }
    return null;
  });
}

/**
 * C3: ask for a room's check or a trap's save, with its ability and DC filled in, of the seats
 * picked in the Dice tab's Ask players (everyone by default). It lands on each seat's pill.
 */
function AskButton({ id, ability, dc, save }: { id: string; ability: Ability; dc: number; save: boolean }) {
  const [asked, setAsked] = useState(false);
  const ask = () => {
    const name = abilityName(ability);
    const targets = useAskTargets.getState().targets;
    sendRolls('request', { targets: targets ?? 'all', label: `${name} ${save ? 'save' : 'check'}`, ability: name.toLowerCase(), kind: save ? 'save' : 'check', dc });
    setAsked(true);
  };
  return (
    <Button variant="outline" size="xs" className="shrink-0" disabled={asked} data-testid={`room-ask-${id}`} onClick={ask}>
      {asked ? <Check aria-hidden strokeWidth={1.75} className="size-3" /> : <Dice5 aria-hidden strokeWidth={1.75} className="size-3" />}
      {asked ? 'Asked' : 'Ask'}
    </Button>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <Caption>{title}</Caption>
      {children}
    </section>
  );
}

/**
 * Board 11's Room key sheet (DM): the read-aloud with Share, the encounter with Spawn, the
 * DM's notes, treasure, traps and checks, and the room's place for this scene.
 */
export function RoomKeySheet({ roomId }: { roomId: string }) {
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const triggers = useModuleState<TriggersState>('triggers');
  const { prep, roomVerdicts, error } = useScenePrep();
  const rooms = useMapRooms();
  const room = rooms.get(roomId);
  const key = prep?.rooms?.find((k) => k.roomId === roomId);
  const label = (room ? roomLabel(room) : roomVerdicts[roomId]?.label) || 'Room';
  const receipt = triggers ? shareReceiptsOf(triggers)[roomShareKey(roomId)] : undefined;
  const spawnedAt = sceneId ? triggers?.byScene[sceneId]?.fired[roomSpawnKey(roomId)] : undefined;
  const scene = sceneId ? triggers?.byScene[sceneId] : undefined;
  const place = scene ? roomEditsOf(scene)[roomId]?.place : undefined;
  const built = useBuiltPlace(roomId);
  const readAloud = key?.readAloud.trim() ?? '';
  const encounter = key?.encounter;

  return (
    <SheetFrame
      title="Key"
      path={['Rooms', label]}
      onClose={closeSheet}
      testId="room-key-sheet"
      actions={
        room ? (
          <Button variant="ghost" size="xs" onClick={() => frameWorldPoint(room.anchor[0], room.anchor[1])}>
            Frame
          </Button>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-3 px-3 py-2.5 text-xs">
        {error && <p role="alert" className="text-danger">Could not load this scene's prep: {error}</p>}
        {!key && !error && <p className="text-text-3">This room has no key. Write one in the canvas.</p>}
        {readAloud && (
          <Block title="Read-aloud">
            <p className="border-l-2 border-line-strong pl-2 whitespace-pre-wrap text-text" data-testid="room-read-aloud">
              {readAloud}
            </p>
            {receipt ? (
              <span className="text-text-3">Shared {clock(receipt.at)}</span>
            ) : (
              <Button variant="outline" size="sm" className="self-start" data-testid="room-share" onClick={() => send('share-card', { sceneId, roomId })}>
                Share
              </Button>
            )}
          </Block>
        )}
        {encounter && encounter.monsters.length > 0 && (
          <Block title="Encounter">
            <ul className="flex flex-col gap-0.5 text-text-2" data-testid="room-encounter">
              {encounter.name && <li className="text-text">{encounter.name}</li>}
              {encounter.monsters.map((m, i) => (
                <li key={`${m.name}-${i}`}>{m.count > 1 ? `${m.count} × ${m.name}` : m.name}</li>
              ))}
            </ul>
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              data-testid="room-spawn"
              disabled={!!roomVerdicts[roomId]?.encounterInert}
              onClick={() => send('spawn-encounter', { sceneId, roomId })}
            >
              {spawnedAt !== undefined ? 'Spawn again' : 'Spawn'}
            </Button>
          </Block>
        )}
        {key?.notes.trim() && (
          <Block title="DM notes">
            <p className="whitespace-pre-wrap text-text-2">{key.notes}</p>
          </Block>
        )}
        {key?.treasure.trim() && (
          <Block title="Treasure">
            <p className="whitespace-pre-wrap text-text-2">{key.treasure}</p>
          </Block>
        )}
        {key && key.traps.length > 0 && (
          <Block title="Traps">
            <ul className="flex flex-col gap-1 text-text-2">
              {key.traps.map((t) => (
                <li key={t.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1">
                    {t.text}
                    {t.save && <span className="text-text-3"> · {t.save.ability.toUpperCase()} DC {t.save.dc}</span>}
                    {t.damage && <span className="text-text-3"> · {t.damage}</span>}
                  </span>
                  {t.save && <AskButton id={t.id} ability={t.save.ability} dc={t.save.dc} save />}
                </li>
              ))}
            </ul>
          </Block>
        )}
        {key && key.checks.length > 0 && (
          <Block title="Checks">
            <ul className="flex flex-col gap-1 text-text-2">
              {key.checks.map((c) => (
                <li key={c.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1">
                    <span className="text-text-3">
                      {c.ability.toUpperCase()} DC {c.dc}
                    </span>{' '}
                    {c.text}
                  </span>
                  <AskButton id={c.id} ability={c.ability} dc={c.dc} save={false} />
                </li>
              ))}
            </ul>
          </Block>
        )}
        {room && sceneId && built && (
          <Block title="Place">
            <PlaceTiles
              aria-label="Room place"
              value={place ?? null}
              inherit={{ label: 'As built', resolves: built }}
              onPick={(v) => send('set-room', { sceneId, roomId, patch: { place: v } })}
            />
            <p className="text-text-3" data-testid="room-built-place">
              Built as {PLACE_LABEL[built]}. A change lasts for this scene.
            </p>
          </Block>
        )}
      </div>
    </SheetFrame>
  );
}
