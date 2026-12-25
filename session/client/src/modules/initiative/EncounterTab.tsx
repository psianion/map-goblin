// Table v2: the DM dock's Encounter tab, in zones. Before a fight: who fights (ticks, a marked
// area), Start, and the room keys' prepared encounters. While one runs: the fight itself (roll,
// lock, the round, End behind a question) and the turn order as cards; Previous and Next are the
// turn bar's. Always: hit points and conditions for the selection, and effect timers that tick
// down each round.

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Button, Checkbox, IconKeyButton, Input, PrimaryButton, SecondaryButton, cn } from '@dnd/ui';
import { Dice5, SquareDashed, X } from '@dnd/ui/icons';
import { onLevel } from '@dnd/core/src/shared/visionGate';
import { useStore } from '@dnd/core/src/store/store';
import { INITIATIVE_MAX, INITIATIVE_MIN, MAX_ENTRIES, type InitiativeState } from '@dnd/mechanics/initiative';
import type { PartyStartArea, Token, TokensState } from '@dnd/mechanics/tokens';
import { useModuleState, useSessionStore } from '../../session/store';
import { useActiveTool } from '../../session/tools';
import { countOf } from '../../shell/dock/count';
import { DockPopover } from '../../shell/dock/DockPopover';
import { CARD, CARD_NAME, CARD_ON, CardRow, ColumnList, NOTE, Reason, SMALL_PRIMARY, Zone, Zones } from '../../shell/dock/parts';
import { ENCOUNTER_CARDS, ENCOUNTER_COLUMNS, ENCOUNTER_ZONES } from '../../shell/dock/rules';
import { useWhenHidden } from '../../shell/dock/useWhenHidden';
import { BADGE_ICON } from '../tokens/badgeIcons';
import { HpShort } from '../tokens/cardParts';
import { useTokenInteraction } from '../tokens/drag';
import { NumberedName } from '../tokens/NumberedName';
import { CATALOGUE, EFFECTS_MAX, EFFECT_NAME_MAX, ROUNDS_MAX, conditionsOn, hpDanger, hpFraction, parseWhole, sceneTokens, sendTokens } from '../tokens/play';
import { usePreppedEncounters } from '../tokens/prepped';
import { railMarks } from '../tokens/railData';
import { Mark } from '../tokens/SheetMarks';
import { PreppedCard, PreppedNotice } from '../tokens/SpawnButton';
import { ConditionChip, HpControls } from '../tokens/TokenCard';
import { badgeTip, overflowTip } from '../tokens/tokenMarks';
import { activeLevel } from '../world/worldSync';
import { addToCombat, rollForNpcs, sendInitiative } from './combat';
import { useEncounterPick } from './selection';
import { useCombatBar, type CombatBar } from './useCombatBar';

const ZONE = ENCOUNTER_ZONES;
/** A zone's title line: 13 on 16. */
const TITLE = 'text-[0.8125rem] leading-4 font-semibold text-text';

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

/** A column that spreads its rows over the zone's height. */
const Spread = ({ children }: { children: ReactNode }) => <div className="flex min-h-0 flex-1 flex-col justify-between">{children}</div>;

/**
 * Who fights and Start, while no fight is on: the shown tokens on the floor being viewed, every one
 * ticked. Mark an area drags a box on the map (the party start's gesture, kept on this seat) and
 * leaves only who stands in it; Whole floor goes back. A hidden token never joins from here; its
 * own card adds it.
 */
function BeforeFight({ tokens, state, sceneId }: { tokens: Token[]; state: InitiativeState | undefined; sceneId: string | null }) {
  const area = useEncounterPick((s) => s.area);
  const picked = useEncounterPick((s) => s.picked);
  const marking = useActiveTool((s) => s.activeTool === 'encounter-area');
  const levels = useStore((s) => s.levels);
  const floor = useSessionStore(() => activeLevel());
  const { listed, hidden } = useMemo(() => {
    const there = tokens.filter((t) => (!floor || onLevel({ levels }, t, floor)) && (!area || inArea(t, area)));
    return { listed: there.filter((t) => !t.hidden), hidden: there.filter((t) => t.hidden).length };
  }, [tokens, floor, levels, area]);
  const ticked = listed.filter((t) => picked[t.id] ?? true);
  const nobody = area
    ? 'No shown token stands there.'
    : hidden > 0
      ? 'Every token on this floor is hidden. Show one to start.'
      : 'No token stands on this floor. Place one to start.';
  const line = marking
    ? 'Drag a box on the map around who fights.'
    : listed.length === 0
      ? 'Nobody to start with.'
      : ticked.length === 0
        ? 'Tick at least one to start.'
        : ticked.length > MAX_ENTRIES
          ? `At most ${MAX_ENTRIES} fight at once. Untick some.`
          : `With the ${ticked.length} ticked.`;
  return (
    <>
      <Zone label="Who fights" hint={listed.length > 0 && `${area ? 'In the marked area.' : 'Shown on this floor.'} Untick who sits this out.`} size={ZONE.fighters} data-testid="encounter-pick">
        <Spread>
          {listed.length === 0 ? (
            <Reason data-testid="encounter-pick-none">{nobody}</Reason>
          ) : (
            <ColumnList size={ENCOUNTER_COLUMNS.fighters}>
              {listed.map((t) => {
                const on = picked[t.id] ?? true;
                return (
                  <li key={t.id} className="rounded-pill">
                    <label
                      className={cn(
                        'flex h-[1.625rem] cursor-pointer items-center gap-[0.4375rem] rounded-pill border border-line pr-[0.6875rem] pl-[0.4375rem] text-[0.6875rem] leading-none hover:bg-panel-2',
                        on ? 'text-text' : 'text-text-2',
                      )}
                      data-testid="encounter-pick-row"
                    >
                      <Checkbox checked={on} onCheckedChange={() => useEncounterPick.getState().togglePicked(t.id)} />
                      <NumberedName name={t.name} className="max-w-[12rem] leading-4" />
                    </label>
                  </li>
                );
              })}
            </ColumnList>
          )}
          <div className="flex items-center gap-1.5">
            <SecondaryButton icon={SquareDashed} data-testid="encounter-mark" active={marking} onClick={() => useActiveTool.getState().setActiveTool(marking ? null : 'encounter-area')}>
              {area ? 'Mark again' : 'Mark an area'}
            </SecondaryButton>
            {area && (
              <SecondaryButton data-testid="encounter-whole-floor" onClick={() => useEncounterPick.getState().clear()}>
                Whole floor
              </SecondaryButton>
            )}
            {hidden > 0 && (
              <Reason className="ml-1 min-w-0 flex-1" data-testid="encounter-pick-hidden">
                {/* Beside two buttons there is room for half of it. */}
                {`${countOf(hidden, 'hidden token')} left out.`}
                {!area && ` Add ${hidden === 1 ? 'it from its own card' : 'one from its own card'}.`}
              </Reason>
            )}
          </div>
        </Spread>
      </Zone>
      <Zone label="Start" size={ZONE.start}>
        <Spread>
          <div className="flex flex-col items-start gap-[0.3125rem]">
            <PrimaryButton
              className="px-3"
              data-testid="encounter-start"
              disabled={ticked.length === 0 || ticked.length > MAX_ENTRIES}
              onClick={() => {
                addToCombat(ticked, state, sceneId);
                useEncounterPick.getState().clear();
              }}
            >
              Start encounter
            </PrimaryButton>
            <Reason danger={!marking && ticked.length > MAX_ENTRIES} data-testid="encounter-start-with">
              {line}
            </Reason>
          </div>
          <div className="flex flex-col items-start gap-[0.3125rem]">
            <SecondaryButton icon={Dice5} disabled data-testid="encounter-roll-npcs">
              Roll for NPCs
            </SecondaryButton>
            <Reason>Once the encounter has started.</Reason>
          </div>
        </Spread>
      </Zone>
    </>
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

/** The fight that is on: how far it is, the two steps of rolling initiative, and End, which asks first. */
function Fight({ state, bar, elsewhere }: { state: InitiativeState; bar: CombatBar; elsewhere: string | null }) {
  const [asking, setAsking] = useState(false);
  useWhenHidden(() => setAsking(false));
  const rolling = elsewhere === null && state.status === 'gathering';
  const rolled = bar.order.filter((c) => c.initiative !== null).length;
  // The narrow zone of a fight in rounds has the two answers under each other.
  const answers = (
    <div className={cn('flex gap-1.5', !rolling && elsewhere === null && 'flex-col items-start')}>
      <SecondaryButton className="text-danger hover:text-danger" data-testid="encounter-end-confirm" onClick={() => (sendInitiative('end'), setAsking(false))}>
        End it
      </SecondaryButton>
      <SecondaryButton data-testid="encounter-end-cancel" onClick={() => setAsking(false)}>
        Keep going
      </SecondaryButton>
    </div>
  );
  const end = (
    <SecondaryButton className="self-start" data-testid="encounter-end" onClick={() => setAsking(true)}>
      End
    </SecondaryButton>
  );
  return (
    <Zone label="Fight" size={rolling || elsewhere !== null ? ZONE.rolling : ZONE.fight}>
      <Spread>
        <div className="flex min-w-0 flex-col gap-px">
          <span className={TITLE} data-testid="encounter-round">
            {elsewhere !== null ? 'On another scene' : rolling ? 'Rolling initiative' : `Round ${state.round}`}
          </span>
          {asking ? (
            <Reason>End the encounter?</Reason>
          ) : elsewhere !== null ? (
            <Reason className="line-clamp-3" data-testid="order-empty">
              The encounter is still running on {elsewhere}.
            </Reason>
          ) : (
            <Reason>{rolling ? `${rolled} of ${bar.order.length} have rolled` : `${bar.order.length} in the order`}</Reason>
          )}
        </div>
        {rolling && (
          <SecondaryButton icon={Dice5} className="self-start" data-testid="encounter-roll-npcs" onClick={() => rollForNpcs(state)}>
            Roll for NPCs
          </SecondaryButton>
        )}
        {asking ? (
          answers
        ) : rolling ? (
          <div className="flex gap-1.5">
            <PrimaryButton className={SMALL_PRIMARY} data-testid="encounter-begin" onClick={() => sendInitiative('begin')}>
              Lock the order
            </PrimaryButton>
            {end}
          </div>
        ) : (
          end
        )}
      </Spread>
    </Zone>
  );
}

/** One combatant: initiative, name, hit points, conditions. A click anywhere else on the card selects its token. */
function OrderCard({ index, bar, state, token }: { index: number; bar: CombatBar; state: InitiativeState; token: Token | undefined }) {
  const chip = bar.order[index];
  const entry = state.entries[index];
  const [draft, setDraft] = useState<string | null>(null);
  const selected = useTokenInteraction((s) => !!token && s.selectedIds.includes(token.id));
  if (!chip || !entry) return null;
  const v = draft === null ? undefined : parseWhole(draft, INITIATIVE_MIN, INITIATIVE_MAX);
  // Blank is nothing typed: it goes back to the number there was. Anything else stays to be fixed.
  const bad = draft !== null && draft.trim() !== '' && v === undefined;
  const commit = () => {
    if (bad) return;
    setDraft(null);
    if (v !== undefined && v !== entry.initiative) sendInitiative('set', { key: entry.key, value: v });
  };
  const pool = { hp: token?.hp ?? entry.hp };
  const { shown, more } = token ? railMarks(token) : { shown: [], more: [] };
  return (
    <li
      className={cn(CARD, 'justify-between', chip.current && CARD_ON, chip.down && 'opacity-50')}
      data-testid="order-row"
      data-current={chip.current ? 'true' : undefined}
    >
      {token && (
        <button
          type="button"
          aria-label={`Select ${chip.name}`}
          aria-pressed={selected}
          data-testid="order-row-select"
          className="absolute inset-0 rounded-float outline-none hover:bg-panel-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
          onClick={() => useTokenInteraction.getState().select(token.id)}
        />
      )}
      <span className="pointer-events-none relative flex items-center justify-between">
        <Input
          className={cn('pointer-events-auto w-10 min-w-0 px-1.5 font-mono text-xs', entry.initiative === null && draft === null && 'border-dashed border-line-strong')}
          inputMode="numeric"
          aria-label={`${chip.name}'s initiative`}
          value={draft ?? (entry.initiative === null ? '' : String(entry.initiative))}
          aria-invalid={bad}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        <IconKeyButton size={26} icon={X} className="pointer-events-auto size-6" label={`Remove ${chip.name}`} onClick={() => sendInitiative('remove', { key: entry.key })} />
      </span>
      <NumberedName name={chip.name} className="pointer-events-none relative text-xs leading-4 font-medium text-text" />
      <span className="pointer-events-none relative flex flex-col gap-1">
        <span className="flex h-[0.8125rem] items-center justify-between gap-1.5 leading-none">
          <HpShort token={pool} />
          {chip.floor && (
            <span className={cn(NOTE, 'min-w-0 truncate')} title={chip.floor} data-testid="order-row-floor">
              {chip.floor}
            </span>
          )}
        </span>
        <span className={cn('h-1 overflow-hidden rounded-pill', pool.hp && 'bg-panel-3')}>
          {pool.hp && <span className={cn('block h-full rounded-pill', hpDanger(pool) ? 'bg-danger' : 'bg-text-2')} style={{ width: `${(hpFraction(pool) ?? 0) * 100}%` }} />}
        </span>
      </span>
      <span className="pointer-events-none relative flex h-[1.125rem] items-center gap-[0.1875rem]">
        {bad ? (
          <span role="alert" className={cn(NOTE, 'truncate text-danger')} data-testid="order-row-range">
            From {INITIATIVE_MIN} to {INITIATIVE_MAX}
          </span>
        ) : (
          <>
            {bar.gathering && <span className={cn(NOTE, 'min-w-0 flex-1 truncate', entry.initiative !== null && 'text-text-2')}>{entry.initiative === null ? 'Not rolled yet' : 'Rolled'}</span>}
            {token &&
              shown.map((key) => {
                const Icon = BADGE_ICON[key];
                return (
                  <Mark key={key} words={badgeTip(key, token)} className="pointer-events-auto size-[1.125rem] rounded-pill border border-line-strong bg-panel text-text">
                    <Icon aria-hidden strokeWidth={1.75} className="size-3" />
                  </Mark>
                );
              })}
            {token && more.length > 0 && (
              <Mark words={overflowTip(more, token)} className="pointer-events-auto h-[1.125rem] px-0.5 font-mono text-[0.625rem]">
                +{more.length}
              </Mark>
            )}
          </>
        )}
      </span>
    </li>
  );
}

function TurnOrder({ state, bar, tokens }: { state: InitiativeState; bar: CombatBar; tokens: Token[] }) {
  return (
    <Zone label="Turn order" size={ZONE.order}>
      <CardRow size={ENCOUNTER_CARDS.order} data-testid="encounter-order">
        {bar.order.map((c, i) => (
          <OrderCard key={c.key} index={i} bar={bar} state={state} token={tokens.find((t) => t.id === c.tokenId)} />
        ))}
      </CardRow>
    </Zone>
  );
}

/** The selection: hit points and conditions for one token or many. Add opens every condition there is, over the dock. */
function Selected({ selection }: { selection: Token[] }) {
  if (selection.length === 0) {
    return (
      <Zone label="Selected" size={ZONE.selected}>
        <p className="text-xs leading-4 text-pretty text-text-3">Pick tokens on the map to damage, heal or add a condition. Shift+click for more than one.</p>
      </Zone>
    );
  }
  const has = conditionsOn(selection);
  const who = selection.length === 1 ? selection[0]!.name : countOf(selection.length, 'token');
  return (
    <Zone label="Selected" size={ZONE.selected}>
      <Spread>
        {selection.length === 1 ? (
          <NumberedName name={who} className={CARD_NAME} />
        ) : (
          <span className={cn(CARD_NAME, 'truncate')} title={selection.map((t) => t.name).join(', ')}>
            {who}
          </span>
        )}
        <HpControls targets={selection} testId="encounter" zone />
        <div className="flex min-w-0 items-center gap-1.5" data-testid="encounter-conditions">
          {has.length > 0 && (
            <ColumnList size={ENCOUNTER_COLUMNS.conditions}>
              {has.map((c) => (
                <li key={c} className="rounded-pill">
                  <ConditionChip condition={c} targets={selection} testId="encounter" />
                </li>
              ))}
            </ColumnList>
          )}
          <DockPopover
            label="Conditions"
            about={`On ${who}. A click puts one on or takes it off.`}
            className="w-[21.5rem]"
            data-testid="encounter-condition-picker"
            button={
              <Button
                variant="outline"
                size="xs"
                className="rounded-pill px-2.5 aria-expanded:border-transparent aria-expanded:bg-transparent aria-expanded:ring-[1.5px] aria-expanded:ring-ink aria-expanded:ring-inset"
                data-testid="encounter-condition-add"
              >
                {has.length > 0 ? 'Add' : 'Add condition'}
              </Button>
            }
          >
            <ul className="grid grid-cols-3 gap-1.5 px-3.5 py-3">
              {CATALOGUE.map((c) => (
                <li key={c} className="flex">
                  <ConditionChip condition={c} targets={selection} testId="encounter-pick" className="w-full justify-start" />
                </li>
              ))}
            </ul>
          </DockPopover>
        </div>
      </Spread>
    </Zone>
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
      ? 'Select a token first.'
      : longName
        ? `A name is at most ${EFFECT_NAME_MAX} characters.`
        : badRounds
          ? `Rounds from 1 to ${ROUNDS_MAX}.`
          : full
            ? `${full.name} already has ${EFFECTS_MAX} effects, the most it can hold.`
            : !name.trim() || n === undefined
              ? 'Name the effect and give its rounds.'
              : null;
  const add = () => {
    if (why) return;
    sendTokens('set-effect', { targets: selection.map((t) => t.id), name: name.trim(), rounds: n });
    setName('');
    setRounds('');
  };
  return (
    <Zone label="Effects" size={ZONE.effects}>
      <div className="flex items-center gap-1.5">
        <Input className="min-w-0 flex-1 text-ellipsis" placeholder="Bless" aria-label="Effect" data-testid="effect-name" value={name} maxLength={EFFECT_NAME_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <Input className="w-11 min-w-0 font-mono" inputMode="numeric" placeholder="10" aria-label="Rounds" data-testid="effect-rounds" value={rounds} aria-invalid={badRounds} onChange={(e) => setRounds(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <SecondaryButton data-testid="effect-add" disabled={why !== null} onClick={add}>
          Add
        </SecondaryButton>
      </div>
      {why && (
        <Reason danger={badRounds || longName || !!full} data-testid="effect-why">
          {why}
        </Reason>
      )}
      {running.length > 0 && (
        <ColumnList size={ENCOUNTER_COLUMNS.effects} data-testid="effect-list">
          {running.map(({ token, effect }) => (
            <li
              key={`${token.id}:${effect.name}`}
              className="flex h-6 items-center gap-1.5 rounded-pill border border-line pr-[0.1875rem] pl-2.5 text-[0.6875rem] text-text-2"
              data-testid="effect-row"
            >
              <span className="max-w-[8rem] truncate font-medium text-text" title={effect.name}>
                {effect.name}
              </span>
              <NumberedName name={token.name} className="max-w-[8rem]" />
              <span className="font-mono whitespace-nowrap text-text-3">{effect.roundsLeft} rd</span>
              <IconKeyButton
                size={26}
                icon={X}
                className="size-[1.125rem] rounded-pill [&_svg]:size-3"
                label={`End ${effect.name} on ${token.name}`}
                onClick={() => sendTokens('set-effect', { target: token.id, name: effect.name, rounds: 0 })}
              />
            </li>
          ))}
        </ColumnList>
      )}
    </Zone>
  );
}

function Prepped() {
  const { list, loading, error, retry } = usePreppedEncounters();
  return (
    <Zone label="Prepped" size={ZONE.prepped}>
      {list.length === 0 ? (
        <PreppedNotice loading={loading} error={error} retry={retry} none="No room on this scene has an encounter prepared." />
      ) : (
        <CardRow size={ENCOUNTER_CARDS.prepped}>
          {list.map((p) => (
            <PreppedCard key={p.roomId} encounter={p} testId="encounter-prepped" spawnTestId="encounter-prepped-spawn" />
          ))}
        </CardRow>
      )}
    </Zone>
  );
}

export function EncounterBody() {
  const state = useModuleState<InitiativeState>('initiative');
  const bar = useCombatBar();
  const { tokens, sceneId } = useScene();
  const selection = useSelection(tokens);
  const elsewhere = useFightElsewhere();
  const on = !!state && state.status !== 'idle';
  // A fight begun some other way (a spawn) leaves no marks and ticks to come back to once it ends.
  useEffect(() => {
    if (on) useEncounterPick.getState().clear();
  }, [on]);
  return (
    <Zones data-testid="encounter-body">
      {on ? <Fight state={state} bar={bar} elsewhere={elsewhere} /> : <BeforeFight tokens={tokens} state={state} sceneId={sceneId} />}
      {on && elsewhere === null && <TurnOrder state={state} bar={bar} tokens={tokens} />}
      <Selected selection={selection} />
      <Effects tokens={tokens} selection={selection} />
      {(!on || elsewhere !== null) && <Prepped />}
    </Zones>
  );
}
