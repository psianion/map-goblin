// The death saves of a character at 0 hit points on a card: three dots each for passes and fails,
// which the DM and the character's own player set by pressing them, and the word once they are
// settled. Everyone else who is sent them reads the same row.

import { Tooltip, TooltipContent, TooltipTrigger, cn } from '@dnd/ui';
import type { TokenDef } from '@dnd/mechanics/tokens';
import { useSessionStore } from '../../session/store';
import { sendTokens } from './play';
import { isDown } from './tokenMarks';

type Saves = NonNullable<TokenDef['deathSaves']>;

function Dots({ saves, of, onSet }: { saves: Saves; of: keyof Saves; onSet: ((saves: Saves) => void) | null }) {
  const count = saves[of];
  const fail = of === 'failed';
  const noun = (n: number) => `${n} ${fail ? (n === 1 ? 'fail' : 'fails') : n === 1 ? 'pass' : 'passes'}`;
  const dot = (n: number) => (
    <span aria-hidden className={cn('size-2 rounded-pill border', n <= count ? (fail ? 'border-danger bg-danger' : 'border-text bg-text') : 'border-text-3')} />
  );
  return (
    <span className="inline-flex items-center gap-1" role="group" aria-label={noun(count)} data-testid={`death-${of}`} data-count={count}>
      <span className="text-text-3">{fail ? 'Fails' : 'Passes'}</span>
      <span className="inline-flex items-center">
        {[1, 2, 3].map((n) =>
          onSet ? (
            <Tooltip key={n}>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={noun(n)}
                    aria-pressed={n <= count}
                    className="grid size-5 place-items-center rounded-pill outline-none hover:bg-panel-3 focus-visible:outline-2 focus-visible:outline-focus"
                    // The last filled one is taken back.
                    onClick={() => onSet({ ...saves, [of]: n === count ? n - 1 : n })}
                  />
                }
              >
                {dot(n)}
              </TooltipTrigger>
              <TooltipContent>{noun(n)}</TooltipContent>
            </Tooltip>
          ) : (
            <span key={n} className="grid size-3 place-items-center">
              {dot(n)}
            </span>
          ),
        )}
      </span>
    </span>
  );
}

/** `token` is the character's token on the map, or its library row when it is not on it. */
export function DeathSaves({ token }: { token: TokenDef }) {
  const you = useSessionStore((s) => s.you);
  if (!isDown(token) || (token.kind !== 'pc' && !token.deathSaves)) return null;
  const saves = token.deathSaves ?? { passed: 0, failed: 0 };
  const placed = 'defId' in token;
  const holder = placed ? (token as { ownerId?: string | null }).ownerId : token.ownerIdentityId;
  const may = you?.role === 'dm' || (!!you && holder === you.identityId);
  const set = (next: Saves) => sendTokens('set-death-saves', { ...(placed ? { id: token.id } : { defId: token.id }), ...next });
  const word = saves.failed >= 3 ? 'Dead' : saves.passed >= 3 ? 'Stable' : null;
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-text-2" data-testid="death-saves">
      Death saves
      <Dots saves={saves} of="passed" onSet={may ? set : null} />
      <Dots saves={saves} of="failed" onSet={may ? set : null} />
      {word && <b className={cn('font-medium', word === 'Dead' ? 'text-danger' : 'text-text')}>{word}</b>}
    </div>
  );
}
