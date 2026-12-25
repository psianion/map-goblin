// What the Library's Prepped chip and the Encounter tab's prepped row share: the line that stands
// in for the cards when there are none to show, and Spawn.

import { useRef, useState } from 'react';
import { SecondaryButton } from '@dnd/ui';
import { spawnRefusal } from '../triggers/refusals';
import { spawnEncounter, useSpawnedAt, type PreppedEncounter } from './prepped';

/** Loading, failed (with Try again), or none. */
export function PreppedNotice({ loading, error, retry, none }: { loading: boolean; error: string | null; retry: () => void; none: string }) {
  if (loading) return <p className="text-xs text-text-3">Loading…</p>;
  if (error) {
    return (
      <div className="flex flex-col items-start gap-1.5" role="alert">
        <p className="text-xs text-danger">Could not load this scene's encounters.</p>
        <SecondaryButton data-testid="prepped-retry" onClick={retry}>
          Try again
        </SecondaryButton>
      </div>
    );
  }
  return <p className="text-xs text-text-3">{none}</p>;
}

/** A press with no answer yet holds the button this long at most. */
const PRESS_MS = 1000;

/**
 * Spawn on a prepped card. Once the encounter has been spawned it reads "Spawn again" and asks in
 * place first. A press is good for one spawn: until the server's stamp arrives, or a second
 * passes, another does nothing.
 */
export function SpawnButton({ encounter, testId }: { encounter: PreppedEncounter; testId: string }) {
  const spawnedAt = useSpawnedAt(encounter.roomId);
  const [asking, setAsking] = useState(false);
  const pressed = useRef<{ stamp: number | undefined; at: number } | null>(null);
  const spawn = () => {
    const last = pressed.current;
    if (last && last.stamp === spawnedAt && Date.now() - last.at < PRESS_MS) return;
    pressed.current = { stamp: spawnedAt, at: Date.now() };
    setAsking(false);
    spawnEncounter(encounter.roomId);
  };

  if (encounter.inert) {
    return (
      <>
        <SecondaryButton className="self-start" disabled data-testid={testId}>
          Spawn
        </SecondaryButton>
        <p className="text-xs text-text-3" data-testid={`${testId}-why`}>
          {spawnRefusal(encounter.inert)}
        </p>
      </>
    );
  }
  if (asking && spawnedAt !== undefined) {
    return (
      <div className="flex flex-col gap-1" data-testid={`${testId}-ask`}>
        <p className="text-xs text-text-2">Already spawned. Spawn another wave?</p>
        <div className="flex flex-wrap gap-1">
          <SecondaryButton data-testid={`${testId}-another`} onClick={spawn}>
            Spawn another
          </SecondaryButton>
          <SecondaryButton data-testid={`${testId}-cancel`} onClick={() => setAsking(false)}>
            Cancel
          </SecondaryButton>
        </div>
      </div>
    );
  }
  return (
    <SecondaryButton className="self-start" data-testid={testId} onClick={spawnedAt === undefined ? spawn : () => setAsking(true)}>
      {spawnedAt === undefined ? 'Spawn' : 'Spawn again'}
    </SecondaryButton>
  );
}
