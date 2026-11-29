// Table v2 — the Party sheet: the player characters at a glance, for the DM and players
// alike. Each PC on the live scene with its player (and whether they are here), its hit
// points (as far as `showHp` lets this seat see them), AC and conditions. Picking a row
// frames that token.

import { useMemo } from 'react';
import { Caption, cn } from '@dnd/ui';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { TokensState } from '@dnd/mechanics/tokens';
import { frameWorldPoint } from '../../renderer/camera';
import { useModuleState, useSessionStore } from '../../session/store';
import { SeatRoster } from '../../shell/lobby/SeatRoster';
import { SheetFrame } from '../../shell/sheets/SheetFrame';
import { closeSheet } from '../../shell/sheets/registry';
import { seatColour } from '../../shell/seatColour';
import { useTokenInteraction } from './drag';
import { conditionLabel, hpDanger, hpFraction, kindOf, sceneTokens } from './play';
import { ConditionMarks, DeathDots, LinkMark, TempStrip } from './SheetMarks';
import { classLevel, isDown } from './tokenMarks';
import { TokenPortrait } from './TokenPortrait';

const NO_PLAYERS: readonly PlayerInfo[] = [];

export function PartySheet() {
  const state = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const players = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const isDm = useSessionStore((s) => s.you?.role === 'dm');
  const party = useMemo(() => sceneTokens(state, sceneId).filter((t) => kindOf(t) === 'pc'), [state, sceneId]);

  return (
    <SheetFrame title="Party" onClose={closeSheet} testId="party-sheet">
      {/* The DM's seats once the lobby strip is gone: hand a character over, put it on the map. */}
      {isDm && (
        <section className="flex flex-col gap-1.5 border-b border-line px-3 pt-2.5" data-testid="party-seats">
          <Caption>Seats</Caption>
          <SeatRoster />
        </section>
      )}
      {party.length === 0 ? (
        <p className="px-3 py-3 text-xs text-text-3">No player characters on this scene yet.</p>
      ) : (
        <ul className="flex flex-col">
          {party.map((t) => {
            const player = players.find((p) => p.identityId === t.ownerId);
            const left = hpFraction(t);
            return (
              <li key={t.id} className="border-b border-line">
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-panel-2"
                  data-testid="party-row"
                  onClick={() => {
                    frameWorldPoint(t.x, t.y);
                    if (isDm) useTokenInteraction.getState().select(t.id);
                  }}
                >
                  <TokenPortrait name={t.name} assetId={t.imageAssetId} ring={t.ring} className="size-9" />
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-text">{t.name}</span>
                      {t.sheet && <LinkMark sheet={t.sheet} />}
                      {t.sheet && classLevel(t.sheet) && (
                        <span className="text-xs text-text-3" data-testid="party-class">
                          {classLevel(t.sheet)}
                        </span>
                      )}
                      {t.ac !== undefined && <span className="text-xs text-text-3">AC {t.ac}</span>}
                    </span>
                    <span className="flex items-center gap-1.5 text-xs text-text-3">
                      {player ? (
                        <>
                          <span
                            aria-hidden
                            className={cn('size-2 rounded-pill border', player.connected ? '' : 'bg-transparent')}
                            style={{ borderColor: seatColour(player.identityId), backgroundColor: player.connected ? seatColour(player.identityId) : undefined }}
                          />
                          {player.name}
                          {player.connected ? '' : ' (away)'}
                        </>
                      ) : (
                        'No player yet'
                      )}
                    </span>
                    {left !== null && t.hp && (
                      <span className="flex items-center gap-1.5">
                        <span className="relative h-1 flex-1 rounded-pill bg-panel-3">
                          <span className="block h-full overflow-hidden rounded-pill">
                            <span className={cn('block h-full', hpDanger(t) ? 'bg-danger' : 'bg-text-2')} style={{ width: `${left * 100}%` }} />
                          </span>
                          <TempStrip token={t} />
                        </span>
                        <span className={cn('font-mono text-xs tabular-nums', hpDanger(t) ? 'text-danger' : 'text-text-2')} data-testid="party-hp">
                          {t.hp.current}/{t.hp.max}
                        </span>
                        {t.hp.temp ? <span className="font-mono text-xs text-text-3 tabular-nums">+{t.hp.temp}</span> : null}
                      </span>
                    )}
                    {isDown(t) ? (
                      <span className="flex items-center gap-1.5 text-xs text-text-2" data-testid="party-down">
                        <ConditionMarks token={{ ...t, conditions: [], concentration: undefined }} />
                        Down
                        <DeathDots token={t} />
                      </span>
                    ) : (
                      (t.conditions ?? []).length > 0 || t.concentration ? (
                        <span className="flex min-w-0 items-center gap-1.5 text-xs text-text-2">
                          <ConditionMarks token={t} />
                          <span className="truncate">
                            {[...(t.concentration ? ['Concentrating'] : []), ...(t.conditions ?? []).map((c) => (c === 'exhaustion' && t.sheet?.exhaustion ? `Exhaustion ${t.sheet.exhaustion}` : conditionLabel(c)))].join(', ')}
                          </span>
                        </span>
                      ) : null
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </SheetFrame>
  );
}
