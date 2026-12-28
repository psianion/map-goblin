// What the Library's Prepped chip and the Encounter tab's Prepped zone share: the line that stands
// in for the cards when there are none to show, and a prepared encounter's card with its Spawn.

import { useRef, useState } from 'react';
import { SecondaryButton, cn } from '@dnd/ui';
import { CARD, CARD_NAME, NOTE, Reason } from '../../shell/dock/parts';
import { useWhenHidden } from '../../shell/dock/useWhenHidden';
import { spawnRefusal } from '../triggers/refusals';
import { spawnEncounter, useSpawnedAt, type PreppedEncounter } from './prepped';

/** Loading, failed (with Try again), or none. */
export function PreppedNotice({ loading, error, retry, none }: { loading: boolean; error: string | null; retry: () => void; none: string }) {
  if (loading) return <Reason>Loading…</Reason>;
  if (error) {
    return (
      <div className="flex flex-col items-start gap-1.5" role="alert">
        <Reason danger>Could not load this scene's encounters.</Reason>
        <SecondaryButton data-testid="prepped-retry" onClick={retry}>
          Try again
        </SecondaryButton>
      </div>
    );
  }
  return <Reason>{none}</Reason>;
}

/** A press with no answer yet holds the button this long at most. */
const PRESS_MS = 1000;

/**
 * A prepared encounter: its name, where it is, who is in it, and Spawn. Once it has been spawned
 * the button reads "Spawn again" and asks first, in place of the roster. A press is good for one
 * spawn: until the server's stamp arrives, or a second passes, another does nothing.
 */
export function PreppedCard({ encounter, testId, spawnTestId }: { encounter: PreppedEncounter; testId: string; spawnTestId: string }) {
  const spawnedAt = useSpawnedAt(encounter.roomId);
  const [asking, setAsking] = useState(false);
  const pressed = useRef<{ stamp: number | undefined; at: number } | null>(null);
  useWhenHidden(() => setAsking(false));
  const spawn = () => {
    const last = pressed.current;
    if (last && last.stamp === spawnedAt && Date.now() - last.at < PRESS_MS) return;
    pressed.current = { stamp: spawnedAt, at: Date.now() };
    setAsking(false);
    spawnEncounter(encounter.roomId);
  };
  // One that cannot spawn gives its second line to the reason: where and who share the first.
  const place = encounter.inert ? '' : encounter.place;
  const roster = encounter.inert && encounter.place ? `${encounter.place} · ${encounter.roster}` : encounter.roster;
  const name = (
    <span className={cn(CARD_NAME, 'truncate')} title={encounter.label}>
      {encounter.label}
    </span>
  );
  if (asking && spawnedAt !== undefined && !encounter.inert) {
    return (
      <li className={cn(CARD, 'justify-between')} data-testid={testId}>
        <div className="flex min-h-0 flex-1 flex-col justify-between" data-testid={`${spawnTestId}-ask`}>
          <span className="flex min-w-0 flex-col gap-0.5">
            {name}
            <Reason className="text-text-2">Already spawned. Spawn another wave?</Reason>
          </span>
          <div className="flex gap-1.5">
            <SecondaryButton data-testid={`${spawnTestId}-another`} onClick={spawn}>
              Spawn another
            </SecondaryButton>
            <SecondaryButton data-testid={`${spawnTestId}-cancel`} onClick={() => setAsking(false)}>
              Cancel
            </SecondaryButton>
          </div>
        </div>
      </li>
    );
  }
  return (
    <li className={cn(CARD, 'justify-between')} data-testid={testId}>
      <span className="flex min-w-0 flex-col gap-0.5">
        {name}
        {place && (
          <span className={cn(NOTE, 'truncate')} title={place} data-testid={`${testId}-place`}>
            {place}
          </span>
        )}
        <span className={cn(NOTE, encounter.inert ? 'truncate' : 'line-clamp-2', place && 'text-text-2')} title={roster}>
          {roster}
        </span>
        {encounter.inert && <Reason data-testid={`${spawnTestId}-why`}>{spawnRefusal(encounter.inert)}</Reason>}
      </span>
      <span className="flex items-center gap-1.5">
        <SecondaryButton disabled={!!encounter.inert} data-testid={spawnTestId} onClick={spawnedAt === undefined ? spawn : () => setAsking(true)}>
          {spawnedAt === undefined ? 'Spawn' : 'Spawn again'}
        </SecondaryButton>
        {spawnedAt !== undefined && !encounter.inert && <span className={cn(NOTE, 'min-w-0 truncate')}>Already spawned</span>}
      </span>
    </li>
  );
}
