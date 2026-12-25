// Table v2 — the DM dock's Encounter tab (board 16). Left: run the fight (Start, Roll for
// NPCs, Previous, Next, the round, End behind a confirm), hit points and conditions for the
// selection with Half on save, and effect timers that tick down each round. Right: the turn
// order with each combatant's number, and the room keys' prepped encounters with Spawn.

import { useEffect, useMemo, useState } from 'react';
import { Caption, Checkbox, IconKeyButton, Input, PrimaryButton, SecondaryButton, cn } from '@dnd/ui';
import { ChevronLeft, ChevronRight, SquareDashed, X } from '@dnd/ui/icons';
import { onLevel } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import { INITIATIVE_MAX, INITIATIVE_MIN, MAX_ENTRIES, type InitiativeState } from '@dnd/mechanics/initiative';
import type { PartyStartArea, Token, TokensState } from '@dnd/mechanics/tokens';
import { useModuleState, useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { useTokenInteraction } from '../tokens/drag';
import { NumberedName } from '../tokens/NumberedName';
import { activeLevel } from '../world/worldSync';
import { useEncounterPick } from './selection';
import { EFFECTS_MAX, EFFECT_NAME_MAX, ROUNDS_MAX, parseWhole, sceneTokens, sendTokens } from '../tokens/play';
import { usePreppedEncounters } from '../tokens/prepped';
import { PreppedNotice, SpawnButton } from '../tokens/SpawnButton';
import { countOf } from '../../shell/dock/count';
import { ConditionChips, HpControls } from '../tokens/TokenCard';
import { addToCombat, rollForNpcs, sendInitiative } from './combat';
import { useCombatBar } from './useCombatBar';

function useScene() {
  const state = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const tokens = useMemo(() => sceneTokens(state, sceneId), [state, sceneId]);
  return { tokens, sceneId };
}

/** The tokens the selection names, in selection order. */
function useSelection(tokens: readonly Token[]): Token[] {
  const ids = useTokenInteraction((s) => s.selectedIds);
  return useMemo(() => {
    const byId = new Map(tokens.map((t) => [t.id, t]));
    return ids.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
  }, [tokens, ids]);
}

/** Whether a token stands in a marked area, by the cell it is in. */
const inArea = (t: Token, a: PartyStartArea): boolean => {
  const x = Math.floor(t.x);
  const y = Math.floor(t.y);
  return x >= a.x0 && x <= a.x1 && y >= a.y0 && y <= a.y1;
};

/**
 * Start while no fight is on. Mark an area drags a box on the map (the party start's gesture,
 * kept on this seat), and Start turns into a tick list in place: the shown tokens on the floor
 * being viewed, inside the box when there is one, every one ticked. A hidden token never joins
 * from here; its own card adds it.
 */
function StartPick({ tokens, state, sceneId }: { tokens: Token[]; state: InitiativeState | undefined; sceneId: string | null }) {
  const area = useEncounterPick((s) => s.area);
  const picked = useEncounterPick((s) => s.picked);
  const marking = useActiveTool((s) => s.activeTool === 'encounter-area');
  const levels = useStore((s) => s.levels);
  const floor = useSessionStore(() => activeLevel());
  const listing = useEncounterPick((s) => s.listing);
  const { listed, hidden } = useMemo(() => {
    const there = tokens.filter((t) => (!floor || onLevel({ levels }, t, floor)) && (!area || inArea(t, area)));
    return { listed: there.filter((t) => !t.hidden), hidden: there.filter((t) => t.hidden).length };
  }, [tokens, floor, levels, area]);
  const ticked = listed.filter((t) => picked[t.id] ?? true);
  const mark = () => useActiveTool.getState().setActiveTool(marking ? null : 'encounter-area');
  const close = () => useEncounterPick.getState().clear();
  const leftOut = hidden > 0 && `${countOf(hidden, 'hidden token')} left out. Add one from its own card.`;
  const markButton = (
    <SecondaryButton data-testid="encounter-mark" aria-pressed={marking} onClick={mark}>
      <SquareDashed aria-hidden className="size-3.5" />
      {area ? 'Mark again' : 'Mark an area'}
    </SecondaryButton>
  );

  if (!listing && !area) {
    return (
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-1.5">
          <PrimaryButton data-testid="encounter-start" disabled={listed.length === 0} onClick={() => useEncounterPick.setState({ listing: true })}>
            Start encounter
          </PrimaryButton>
          {markButton}
        </div>
        <span className="text-xs text-text-3" data-testid="encounter-start-with">
          {marking
            ? 'Drag a box on the map around who fights.'
            : listed.length > 0
              ? 'With the tokens shown on this floor, or mark an area.'
              : hidden > 0
                ? 'Every token on this floor is hidden. Show one to start.'
                : 'No token stands on this floor. Place one to start.'}
        </span>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5" data-testid="encounter-pick">
      <span className="text-xs text-text-3">{area ? 'In the marked area.' : 'Shown on this floor.'} Untick who sits this out.</span>
      {leftOut && (
        <span className="text-xs text-text-3" data-testid="encounter-pick-hidden">
          {leftOut}
        </span>
      )}
      {listed.length === 0 ? (
        <span className="text-xs text-text-3">No shown token stands there.</span>
      ) : (
        <ul className="flex max-h-40 flex-col gap-0.5 overflow-y-auto">
          {listed.map((t) => (
            <li key={t.id}>
              <label className="flex items-center gap-2 rounded-control px-1.5 py-1 text-xs text-text hover:bg-panel-2" data-testid="encounter-pick-row">
                <Checkbox checked={picked[t.id] ?? true} onCheckedChange={() => useEncounterPick.getState().togglePicked(t.id)} />
                <NumberedName name={t.name} className="min-w-0 flex-1" />
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-1.5">
        <PrimaryButton
          data-testid="encounter-pick-start"
          disabled={ticked.length === 0 || ticked.length > MAX_ENTRIES}
          onClick={() => {
            addToCombat(ticked, state, sceneId);
            close();
          }}
        >
          Start with {ticked.length}
        </PrimaryButton>
        {markButton}
        <SecondaryButton className="ml-auto" data-testid="encounter-pick-cancel" onClick={close}>
          Cancel
        </SecondaryButton>
      </div>
      {listed.length > 0 && ticked.length === 0 && <span className="text-xs text-text-3">Tick at least one to start.</span>}
      {ticked.length > MAX_ENTRIES && <span className="text-xs text-danger">An encounter holds at most {MAX_ENTRIES}. Untick some.</span>}
    </div>
  );
}

/** The name of the scene a fight was left running on, when that is not the live one; else null. */
function useFightElsewhere(): string | null {
  const state = useModuleState<InitiativeState>('initiative');
  return useSessionStore((s) => {
    if (!state || state.status === 'idle' || state.sceneId === (s.session?.activeSceneId ?? null)) return null;
    return s.session?.scenes.find((x) => x.id === state.sceneId)?.name ?? 'another scene';
  });
}

function Controls() {
  const state = useModuleState<InitiativeState>('initiative');
  const bar = useCombatBar();
  const { tokens, sceneId } = useScene();
  const [confirmEnd, setConfirmEnd] = useState(false);
  const status = state?.status ?? 'idle';
  const elsewhere = useFightElsewhere();
  // A fight begun some other way (a spawn) leaves no half-made list to come back to once it ends.
  useEffect(() => {
    if (status !== 'idle') useEncounterPick.setState({ listing: false });
  }, [status]);

  if (status === 'idle') return <StartPick tokens={tokens} state={state} sceneId={sceneId} />;

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1.5">
        {elsewhere !== null ? null : status === 'gathering' ? (
          <>
            <SecondaryButton data-testid="encounter-roll-npcs" onClick={() => rollForNpcs(state)}>
              Roll for NPCs
            </SecondaryButton>
            <PrimaryButton data-testid="encounter-begin" onClick={() => sendInitiative('begin')}>
              Lock the order
            </PrimaryButton>
          </>
        ) : (
          <>
            <IconKeyButton size={28} icon={ChevronLeft} label="Previous turn" shortcut="⇧N" disabled={!bar.canGoBack} data-testid="encounter-previous" onClick={bar.previous} />
            <span className="font-mono text-xs whitespace-nowrap text-text-2" data-testid="encounter-round">
              Round {state?.round ?? 0}
              {/* Why Previous is off, beside it and in the row it already has. */}
              {elsewhere === null && status === 'running' && !bar.canGoBack && !confirmEnd && (
                <span className="font-sans text-text-3" data-testid="encounter-first-turn">
                  {' · first turn'}
                </span>
              )}
            </span>
            <PrimaryButton data-testid="encounter-next" onClick={bar.next}>
              Next
              <ChevronRight aria-hidden className="size-3.5" />
            </PrimaryButton>
          </>
        )}
        {confirmEnd ? (
          <span className="ml-auto flex items-center gap-1">
            <SecondaryButton className="text-danger" data-testid="encounter-end-confirm" onClick={() => (sendInitiative('end'), setConfirmEnd(false))}>
              End it
            </SecondaryButton>
            <SecondaryButton onClick={() => setConfirmEnd(false)}>Keep going</SecondaryButton>
          </span>
        ) : (
          <SecondaryButton className={elsewhere === null ? 'ml-auto shrink-0' : 'min-w-0 shrink'} data-testid="encounter-end" onClick={() => setConfirmEnd(true)}>
            <span className="truncate">{elsewhere === null ? 'End' : `End the encounter on ${elsewhere}`}</span>
          </SecondaryButton>
        )}
      </div>
    </div>
  );
}

function Effects({ tokens, selection }: { tokens: Token[]; selection: Token[] }) {
  const [name, setName] = useState('');
  const [rounds, setRounds] = useState('');
  const n = parseWhole(rounds, 1, ROUNDS_MAX);
  const badRounds = rounds.trim() !== '' && n === undefined;
  const longName = name.trim().length > EFFECT_NAME_MAX;
  const running = tokens.flatMap((t) => (t.effects ?? []).map((e) => ({ token: t, effect: e })));
  const full = selection.find((t) => (t.effects ?? []).filter((e) => e.name !== name.trim()).length >= EFFECTS_MAX);
  const why =
    selection.length === 0
      ? 'Select a token first'
      : longName
        ? `A name is at most ${EFFECT_NAME_MAX} characters`
        : badRounds
          ? `Rounds from 1 to ${ROUNDS_MAX}`
          : full
            ? `${full.name} already has ${EFFECTS_MAX} effects, the most it can hold`
            : !name.trim() || n === undefined
              ? 'Name the effect and give its rounds'
              : null;
  const add = () => {
    if (why) return;
    sendTokens('set-effect', { targets: selection.map((t) => t.id), name: name.trim(), rounds: n });
    setName('');
    setRounds('');
  };
  return (
    <div className="flex flex-col gap-1">
      <Caption>Effect timers</Caption>
      <div className="flex items-center gap-1.5">
        <Input className="min-w-0 flex-1" placeholder="Bless" aria-label="Effect" data-testid="effect-name" value={name} maxLength={EFFECT_NAME_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <Input className="w-14 font-mono" inputMode="numeric" placeholder="10" aria-label="Rounds" data-testid="effect-rounds" value={rounds} aria-invalid={badRounds} onChange={(e) => setRounds(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <SecondaryButton data-testid="effect-add" disabled={why !== null} onClick={add}>
          Add
        </SecondaryButton>
      </div>
      {why && (
        <span className={cn('text-xs', badRounds || longName || full ? 'text-danger' : 'text-text-3')} data-testid="effect-why">
          {why}
        </span>
      )}
      {running.length > 0 && (
        <ul className="flex flex-col" data-testid="effect-list">
          {running.map(({ token, effect }) => (
            <li key={`${token.id}:${effect.name}`} className="flex items-center gap-1.5 text-xs text-text-2" data-testid="effect-row">
              <span className="min-w-0 flex-1 truncate">
                {effect.name} · {token.name}
              </span>
              <span className="font-mono text-text-3">{effect.roundsLeft} rd</span>
              <IconKeyButton
                size={26}
                icon={X}
                label={`End ${effect.name} on ${token.name}`}
                onClick={() => sendTokens('set-effect', { target: token.id, name: effect.name, rounds: 0 })}
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function EncounterBody() {
  const { tokens } = useScene();
  const selection = useSelection(tokens);
  return (
    <div className="flex flex-col gap-2.5" data-testid="encounter-body">
      <Controls />
      <div className="flex flex-col gap-1">
        <Caption>{selection.length > 0 ? `To the ${selection.length} selected` : 'To the selection'}</Caption>
        {selection.length > 0 ? (
          <>
            <HpControls targets={selection} testId="encounter" />
            <ConditionChips targets={selection} testId="encounter" />
          </>
        ) : (
          <span className="text-xs text-text-3">Pick tokens on the map (Shift+click for more than one).</span>
        )}
      </div>
      <Effects tokens={tokens} selection={selection} />
    </div>
  );
}

function OrderRow({ index }: { index: number }) {
  const state = useModuleState<InitiativeState>('initiative');
  const bar = useCombatBar();
  const chip = bar.order[index];
  const [draft, setDraft] = useState<string | null>(null);
  const entry = state?.entries[index];
  if (!chip || !entry) return null;
  const v = draft === null ? undefined : parseWhole(draft, INITIATIVE_MIN, INITIATIVE_MAX);
  // Blank is nothing typed: it goes back to the number there was. Anything else stays to be fixed.
  const bad = draft !== null && draft.trim() !== '' && v === undefined;
  const commit = () => {
    if (bad) return;
    setDraft(null);
    if (v !== undefined && v !== entry.initiative) sendInitiative('set', { key: entry.key, value: v });
  };
  return (
    <li
      className={cn('flex flex-wrap items-center gap-1.5 rounded-control px-1.5 py-1', chip.current && 'ring-1 ring-inset ring-ink', chip.down && 'opacity-50')}
      data-testid="order-row"
      data-current={chip.current ? 'true' : undefined}
    >
      <Input
        className="w-12 font-mono"
        inputMode="numeric"
        aria-label={`${chip.name}'s initiative`}
        value={draft ?? (entry.initiative === null ? '' : String(entry.initiative))}
        aria-invalid={bad}
        placeholder="—"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
      <NumberedName name={chip.name} className="min-w-0 flex-1 text-xs text-text" />
      {chip.floor && (
        <span className="max-w-20 shrink-0 truncate rounded-key border border-line px-1 font-mono text-[10px] leading-tight text-text-2" data-testid="order-row-floor">
          {chip.floor}
        </span>
      )}
      <IconKeyButton size={26} icon={X} label={`Remove ${chip.name}`} onClick={() => sendInitiative('remove', { key: entry.key })} />
      {bad && (
        <span className="w-full text-xs text-danger" data-testid="order-row-range">
          From {INITIATIVE_MIN} to {INITIATIVE_MAX}
        </span>
      )}
    </li>
  );
}

export function EncounterStrip() {
  const bar = useCombatBar();
  const elsewhere = useFightElsewhere();
  const { list: prepped, loading, error, retry } = usePreppedEncounters();
  return (
    <div className="flex min-w-0 flex-1 gap-4" data-testid="encounter-strip">
      <div className="flex w-56 shrink-0 flex-col gap-1">
        <Caption>Turn order</Caption>
        {bar.order.length === 0 ? (
          <span className="text-xs text-text-3" data-testid="order-empty">
            {elsewhere === null ? 'No encounter running.' : `The encounter is still running on ${elsewhere}.`}
          </span>
        ) : (
          <ol className="flex flex-col gap-0.5 overflow-y-auto">
            {bar.order.map((c, i) => (
              <OrderRow key={c.key} index={i} />
            ))}
          </ol>
        )}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <Caption>Prepped encounters</Caption>
        {prepped.length === 0 ? (
          <PreppedNotice loading={loading} error={error} retry={retry} none="No room on this scene has an encounter prepared." />
        ) : (
          <div className="flex gap-2 overflow-x-auto">
            {prepped.map((p) => (
              <div key={p.roomId} className="flex w-40 shrink-0 flex-col gap-1 rounded-control border border-line p-2" data-testid="encounter-prepped">
                <span className="truncate text-xs font-medium text-text">{p.label}</span>
                <span className="line-clamp-2 text-xs text-text-3">{p.roster}</span>
                <SpawnButton encounter={p} testId="encounter-prepped-spawn" />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
