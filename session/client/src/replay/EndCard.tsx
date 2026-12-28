// The end of the night: who was there, and the night in numbers.

import { useMemo } from 'react';
import { Caption, FloatBox, PrimaryButton, SecondaryButton } from '@dnd/ui';
import { nightStats, type Tally } from '@dnd/mechanics/record/beats';
import type { TokensState } from '@dnd/mechanics/tokens';
import { navigate } from '../router';
import { storedCampaigns } from '../session/dmTokens';
import { useModuleState, useSessionStore } from '../session/store';
import { theirs, usePlayer } from './player';
import { Face } from './Story';

const many = (n: number, one: string, more: string): string => (n === 1 ? one : more);
const times = (n: number): string => (n === 1 ? '' : n === 2 ? ', twice' : n === 3 ? ', three times' : `, ${n} times`);

function Who({ label, list }: { label: string; list: readonly Tally[] }) {
  if (list.length === 0) return null;
  return (
    <div className="flex items-center gap-2 text-xs" data-testid="end-who">
      <span className="shrink-0 text-text-2">{label}</span>
      <span className="ml-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-1 font-medium text-text">
        {list.map((t) => (
          <span key={t.token ?? t.name} className="flex items-center gap-1.5">
            <Face name={t.name} token={t.token} className="size-5 text-[8px]" />
            {t.name}
            {times(t.count)}
          </span>
        ))}
      </span>
    </div>
  );
}

export function EndCard() {
  const beats = usePlayer((s) => s.beats);
  const title = usePlayer((s) => s.edits.title);
  const startedAt = usePlayer((s) => s.timeline!.rows[s.timeline!.first]!.at);
  const campaignId = usePlayer((s) => s.session?.campaignId);
  const { seek, play } = usePlayer.getState();
  const scene = useSessionStore((s) => s.session?.scenes.find((sc) => sc.id === s.session?.activeSceneId));
  const tokens = useModuleState<TokensState>('tokens');
  const stats = useMemo(() => nightStats(beats), [beats]);
  // A shared night says whose it is; the browser it is watched in has no say.
  const shared = usePlayer((s) => s.shared);
  const forPlayers = usePlayer(theirs);
  const campaign = useMemo(() => (shared ? shared.campaign : storedCampaigns().find((c) => c.campaignId === campaignId)?.name), [campaignId, shared]);
  const party = Object.entries((scene && tokens?.byScene?.[scene.id]) ?? {}).filter(([, t]) => t.ownerId);
  const date = (weekday?: 'long') => new Date(startedAt).toLocaleDateString([], { weekday, day: 'numeric', month: 'long', year: 'numeric' });
  const where = campaign ? `${campaign}, ` : '';
  const numbers: [number, string][] = [
    [stats.rooms, many(stats.rooms, 'Room', 'Rooms')],
    [stats.doors, many(stats.doors, 'Door', 'Doors')],
    [stats.walks, many(stats.walks, 'Walk', 'Walks')],
    [stats.fights, many(stats.fights, 'Fight', 'Fights')],
    [stats.rounds, many(stats.rounds, 'Round', 'Rounds')],
    [stats.rolls, many(stats.rolls, 'Roll', 'Rolls')],
  ];
  return (
    <FloatBox
      className="absolute top-1/2 right-6 z-20 flex max-h-[calc(100%-9rem)] w-[360px] -translate-y-1/2 flex-col overflow-y-auto p-0 max-sm:inset-x-3 max-sm:top-auto max-sm:bottom-3 max-sm:w-auto max-sm:translate-y-0"
      role="region"
      aria-label="The end"
      data-testid="replay-end"
      data-chrome
    >
      <div className="flex items-center gap-2 px-4 pt-3.5 pb-3 max-sm:px-3 max-sm:py-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-xl leading-tight font-medium max-sm:text-base">{title || scene?.name || 'Unnamed scene'}</h2>
          <p className="mt-0.5 text-xs text-text-2">
            {where}
            <span className="max-sm:hidden">{date('long')}</span>
            <span className="sm:hidden">{date()}</span>
          </p>
        </div>
        <span className="flex -space-x-1.5 sm:hidden" role="img" aria-label={party.map(([, t]) => t.name).join(', ')}>
          {party.map(([id, t]) => (
            <Face key={id} name={t.name} token={id} className="size-7" />
          ))}
        </span>
      </div>
      {party.length > 0 && (
        <ul className="grid grid-cols-4 gap-2 border-t border-line px-4 py-3 max-sm:hidden" aria-label="The party">
          {party.map(([id, t]) => (
            <li key={id} className="flex min-w-0 flex-col items-center gap-1 text-xs font-medium">
              <Face name={t.name} token={id} className="size-12" />
              <span className="max-w-full truncate">{t.name}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 border-t border-line px-4 py-3 max-sm:px-3 max-sm:py-2">
        <Caption>The night in numbers</Caption>
        <dl className="grid grid-cols-3 gap-1.5 max-sm:grid-cols-6">
          {numbers.map(([n, label]) => (
            <div key={label} className="flex flex-col-reverse rounded-control border border-line px-0.5 pt-1.5 pb-[5px] text-center" data-testid="end-number">
              <dt className="text-[10px] whitespace-nowrap text-text-3">{label}</dt>
              <dd className="font-mono text-sm leading-tight font-medium tabular-nums">{n}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-1.5 empty:hidden sm:pt-1 max-sm:gap-1">
          <Who label="Went down" list={stats.down} />
          <Who label="Healed" list={stats.healed} />
          <Who label="Died" list={stats.died} />
          <Who label="Natural 20" list={stats.nat20} />
          <Who label="Natural 1" list={stats.nat1} />
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-line px-4 py-3 max-sm:px-3 max-sm:py-2">
        <PrimaryButton
          data-testid="end-again"
          onClick={() => {
            seek(0);
            play();
          }}
        >
          Watch again
        </PrimaryButton>
        {!forPlayers && (
          <SecondaryButton className="h-7 px-3 text-[12px]" onClick={() => navigate('/host')}>
            Host page
          </SecondaryButton>
        )}
      </div>
    </FloatBox>
  );
}
