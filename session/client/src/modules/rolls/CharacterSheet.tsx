// Table v2 — the player's Character sheet (board 5), in the right column: their PC's face and
// name, hit points with quick damage and heal for their own token, AC, speed, passive
// Perception, conditions, whether Beyond20 is talking to this tab, and Find my token.

import { useMemo } from 'react';
import { Caption, PrimaryButton, SecondaryButton, StatusChip, cn } from '@dnd/ui';
import { LocateFixed } from '@dnd/ui/icons';
import { speedOf, type TokensState } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useModuleState, useSessionStore } from '../../session/store';
import { findMyToken } from '../../shell/findMyToken';
import { reopenPickCharacter, useNeedsCharacter } from '../../shell/lobby/pickCharacter';
import { SheetFrame } from '../../shell/sheets/SheetFrame';
import { closeSheet } from '../../shell/sheets/registry';
import { conditionLabel, hpDanger, hpFraction, sceneTokens } from '../tokens/play';
import { DeathSaves } from '../tokens/DeathSaves';
import { ConcentrationRow, ConditionMarks, LinkMark, TempStrip } from '../tokens/SheetMarks';
import { classLevel } from '../tokens/tokenMarks';
import { HpControls } from '../tokens/TokenCard';
import { TokenPortrait } from '../tokens/TokenPortrait';
import { beyond20State } from './dice';
import { endConcentration } from './sheetLink';

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-1 flex-col items-center rounded-control border border-line py-1.5">
      <span className="font-mono text-sm text-text tabular-nums">{value}</span>
      <span className="text-xs text-text-3">{label}</span>
    </div>
  );
}

export function CharacterSheet() {
  const state = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const you = useSessionStore((s) => s.you?.identityId);
  const detected = useDetectedSheet((s) => s.sheet?.name);
  const mine = useMemo(() => sceneTokens(state, sceneId).filter((t) => t.ownerId === you), [state, sceneId, you]);
  const token = mine.find((t) => t.kind === 'pc') ?? mine[0];
  const connected = useDetectedSheet((s) => s.connected);
  const b20 = beyond20State(token?.sheet?.name, detected, connected);
  // The way back to the "Pick your character" card after "Not now" (finishing pass 12.3).
  const needsCharacter = useNeedsCharacter();

  return (
    <SheetFrame title={token?.name ?? 'Character'} onClose={closeSheet} testId="character-sheet">
      {!token && needsCharacter ? (
        <div className="flex flex-col items-start gap-2.5 px-3 py-3">
          <p className="text-xs text-text-2">You have no character yet. Pick one to join the party on the map.</p>
          <PrimaryButton data-testid="character-pick" onClick={reopenPickCharacter}>
            Pick your character
          </PrimaryButton>
        </div>
      ) : !token ? (
        <p className="px-3 py-3 text-xs text-text-3">You have no token on this scene yet. The DM can hand you one, or claim yours on the map.</p>
      ) : (
        <div className="flex flex-col gap-3 px-3 py-3">
          <div className="flex items-center gap-3">
            <TokenPortrait name={token.name} assetId={token.imageAssetId} ring={token.ring} className="size-14" />
            <div className="flex flex-col">
              <span className="flex items-center gap-1.5 text-sm font-medium text-text">
                {token.name}
                {token.sheet && <LinkMark sheet={token.sheet} />}
              </span>
              {token.sheet && [token.sheet.race, classLevel(token.sheet)].some(Boolean) && (
                <span className="text-xs text-text-3" data-testid="character-class">
                  {[token.sheet.race, classLevel(token.sheet)].filter(Boolean).join(' ')}
                </span>
              )}
              {token.hp ? (
                <span className={cn('font-mono text-sm tabular-nums', hpDanger(token) ? 'text-danger' : 'text-text-2')} data-testid="character-hp">
                  {token.hp.current} / {token.hp.max} HP
                  {token.hp.temp ? <span className="text-text-3" data-testid="character-temp">{` +${token.hp.temp} temp`}</span> : null}
                </span>
              ) : (
                <span className="text-xs text-text-3">HP kept by the DM</span>
              )}
            </div>
          </div>
          {token.hp && (
            <>
              <span className="relative h-1 rounded-pill bg-panel-3">
                <span className="block h-full overflow-hidden rounded-pill">
                  <span className={cn('block h-full', hpDanger(token) ? 'bg-danger' : 'bg-text-2')} style={{ width: `${(hpFraction(token) ?? 0) * 100}%` }} />
                </span>
                <TempStrip token={token} />
              </span>
              <DeathSaves token={token} />
              <HpControls targets={[token]} testId="character" />
            </>
          )}
          <div className="flex gap-1.5">
            <Stat label="AC" value={token.ac !== undefined ? String(token.ac) : '—'} />
            <Stat label="Speed" value={`${speedOf(token)} ft`} />
            <Stat label="Passive" value={token.passive !== undefined ? String(token.passive) : '—'} />
          </div>
          <div className="flex flex-col gap-1">
            <Caption>Conditions</Caption>
            <span className="flex items-center gap-1.5 text-xs text-text-2" data-testid="character-conditions">
              <ConditionMarks token={{ ...token, concentration: undefined }} />
              {(token.conditions ?? []).length
                ? (token.conditions ?? []).map((c) => (c === 'exhaustion' && token.sheet?.exhaustion ? `Exhaustion ${token.sheet.exhaustion}` : conditionLabel(c))).join(', ')
                : 'None'}
            </span>
            {token.concentration && (
              <ConcentrationRow
                testId="character-concentration"
                concentration={token.concentration}
                endLabel="End"
                onEnd={() => token.sheet?.id && endConcentration(token.sheet.id)}
              />
            )}
            {(token.effects ?? []).map((e) => (
              <span key={e.name} className="text-xs text-text-3">
                {e.name}: {e.roundsLeft} round{e.roundsLeft === 1 ? '' : 's'} left
              </span>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StatusChip
              className={cn(b20.wide && 'h-auto basis-full items-start whitespace-normal py-1')}
              data-testid="character-beyond20"
              data-live={b20.live ? 'true' : undefined}
            >
              <span aria-hidden className={cn('size-2 shrink-0 rounded-pill border border-line-strong', b20.wide && 'mt-1', b20.live && 'bg-text-2')} />
              {b20.label}
            </StatusChip>
            <SecondaryButton icon={LocateFixed} data-testid="character-find" onClick={() => findMyToken()}>
              Find my token
            </SecondaryButton>
          </div>
        </div>
      )}
    </SheetFrame>
  );
}
