// Table v2 — the DM dock's Dice tab (board 20). Left: quick dice, a formula, advantage, the
// mode (Public, To DM, GM only, Blind) and Ask players for a check. Right: the open request
// cards with each answer as it lands, pass or fail against the DC, Share results and the
// quick condition for a fail; rollable tables; saved rolls.

import { useEffect, useMemo, useState } from 'react';
import { Caption, Chip, Input, PrimaryButton, SecondaryButton, Seg, SelectRow, IconKeyButton, cn } from '@dnd/ui';
import { notify } from '@dnd/ui/toast';
import { Trash2, X } from '@dnd/ui/icons';
import { DC_MAX, LABEL_MAX, type RequestKind, type RollMode, type RollRequest, type RollTable, type RollsState } from '@dnd/mechanics/rolls';
import { ownPcOf, type TokensState } from '@dnd/mechanics/tokens';
import { FORMULA_REFUSED } from '@dnd/core/src/shared/dice-format';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { Tip } from '../../replay/Tip';
import { useModuleState, useSessionStore } from '../../session/store';
import { pickablePlayers, withoutSupersededSeats } from '../../shell/top/roster';
import { CATALOGUE, conditionLabel, parseWhole, sendTokens } from '../tokens/play';
import {
  CHECKS,
  MODE_LABEL,
  QUICK_DICE,
  SAVES,
  advantageFits,
  checkLabel,
  readsAs,
  parseTableRows,
  requestTitle,
  rollWithSettings,
  savedProblem,
  sendRolls,
  tableProblem,
  tokenOfSeat,
  useAskTargets,
  useDiceSettings,
  verdict,
  type Advantage,
} from './dice';

/** A stable empty list: a fresh `[]` per read re-renders a store selector forever. */
const NO_PLAYERS: PlayerInfo[] = [];

const stop = (e: React.KeyboardEvent) => e.stopPropagation();

export function DiceBody() {
  const { mode, adv, set } = useDiceSettings();
  const [formula, setFormula] = useState('');
  // B2: Adv and Dis only for a roll with one d20, and back to Normal after a roll.
  const fits = advantageFits(formula);
  const note = readsAs(formula);

  const rollTyped = () => {
    if (!rollWithSettings(formula)) return notify.error(FORMULA_REFUSED);
    setFormula('');
  };

  return (
    <div className="flex flex-col gap-2" data-testid="dice-body">
      <div className="grid grid-cols-7 gap-1">
        {QUICK_DICE.map((d) => (
          <SecondaryButton key={d} className="px-0 font-mono" data-testid={`dice-d${d}`} onClick={() => rollWithSettings(`1d${d}`)}>
            d{d}
          </SecondaryButton>
        ))}
      </div>
      <div className="flex items-center gap-1.5">
        <Input
          className={cn('min-w-0 flex-1 font-mono', note.bad && 'border-danger')}
          placeholder="2d6+3"
          aria-label="Formula"
          data-testid="dice-formula"
          data-roll-input
          value={formula}
          onChange={(e) => setFormula(e.target.value)}
          onKeyDown={(e) => {
            stop(e);
            if (e.key === 'Enter') rollTyped();
          }}
        />
        <PrimaryButton data-testid="dice-roll" onClick={rollTyped}>
          Roll
        </PrimaryButton>
      </div>
      {note.text && (
        <span className={cn('-mt-1.5 text-[11.5px]', note.bad ? 'text-danger' : 'text-text-3')} data-testid="dice-reads" aria-live="polite">
          {note.text}
        </span>
      )}
      <Seg
        aria-label="Advantage"
        value={adv}
        onValueChange={(v) => set({ adv: v as Advantage })}
        options={[
          { value: 'none', label: 'Normal', testId: 'dice-adv-none' },
          { value: 'adv', label: 'Adv', testId: 'dice-adv-adv', disabled: !fits },
          { value: 'dis', label: 'Dis', testId: 'dice-adv-dis', disabled: !fits },
        ]}
      />
      <Seg
        aria-label="Who sees it"
        value={mode}
        onValueChange={(v) => set({ mode: v as RollMode })}
        options={(Object.keys(MODE_LABEL) as RollMode[]).map((m) => ({ value: m, label: MODE_LABEL[m], testId: `dice-mode-${m}` }))}
      />
    </div>
  );
}

/** F31: asking for a check is the strip's first column, so the short dock never scrolls it. */
export function AskCheck() {
  const players = pickablePlayers(useSessionStore((s) => s.session?.players ?? NO_PLAYERS));
  const { targets, set: setTargets } = useAskTargets();
  // Someone who left has no chip to untick, so the roster changing lets go of them.
  const here = players.map((p) => p.identityId).join(' ');
  useEffect(() => {
    const ids = new Set(here.split(' '));
    const now = useAskTargets.getState().targets;
    if (!now?.some((id) => !ids.has(id))) return;
    const left = now.filter((id) => ids.has(id));
    setTargets(left.length > 0 ? left : null);
  }, [here, setTargets]);
  const [kind, setKind] = useState<RequestKind>('check');
  const [check, setCheck] = useState('perception');
  const [save, setSave] = useState('dexterity');
  const [dc, setDc] = useState('');
  const dcValue = parseWhole(dc, 1, DC_MAX);
  const badDc = dc.trim() !== '' && dcValue === undefined;

  const ask = () => {
    const what = kind === 'save' ? save : check;
    sendRolls('request', {
      targets: targets ?? 'all',
      label: `${checkLabel(what)} ${kind === 'save' ? 'save' : 'check'}`,
      ability: what,
      kind,
      ...(dcValue !== undefined ? { dc: dcValue } : {}),
    });
  };
  const toggleTarget = (id: string) => {
    const now = targets ?? [];
    const next = now.includes(id) ? now.filter((x) => x !== id) : [...now, id];
    setTargets(next.length === 0 ? null : next);
  };

  return (
    <div className="flex w-[248px] shrink-0 flex-col gap-1.5 overflow-y-auto" data-testid="ask-check">
      <div className="flex flex-wrap gap-1">
        <Chip pressed={targets === null} data-testid="ask-target-all" onPressedChange={() => setTargets(null)}>
          All players
        </Chip>
        {players.map((p) => (
          <Chip key={p.identityId} pressed={!!targets?.includes(p.identityId)} data-testid={`ask-target-${p.identityId}`} onPressedChange={() => toggleTarget(p.identityId)}>
            {p.name}
          </Chip>
        ))}
      </div>
      {kind === 'save' ? (
        <SelectRow label="Save" value={save} options={SAVES.map((c) => ({ value: c.id, label: c.label }))} onValueChange={setSave} />
      ) : (
        <SelectRow label="Check" value={check} options={CHECKS.map((c) => ({ value: c.id, label: c.label }))} onValueChange={setCheck} />
      )}
      {/* One row with the DC and Send: a fourth row is crushed when the seat chips wrap. */}
      <div className="flex shrink-0 items-center gap-1.5">
        <Seg
          aria-label="Check or save"
          value={kind}
          onValueChange={(v) => setKind(v as RequestKind)}
          options={[
            { value: 'check', label: 'Check', testId: 'ask-kind-check' },
            { value: 'save', label: 'Save', testId: 'ask-kind-save' },
          ]}
        />
        <Input className="w-16 font-mono" inputMode="numeric" placeholder="DC" aria-label="DC" data-testid="ask-dc" value={dc} aria-invalid={badDc} onChange={(e) => setDc(e.target.value)} onKeyDown={stop} />
        <PrimaryButton data-testid="ask-send" disabled={players.length === 0 || badDc} onClick={ask}>
          Send
        </PrimaryButton>
      </div>
      {(badDc || players.length === 0) && (
        <span className={cn('shrink-0 text-xs', badDc ? 'text-danger' : 'text-text-3')} data-testid="ask-why">
          {badDc ? `A DC is a whole number from 1 to ${DC_MAX}` : 'No players at the table yet'}
        </span>
      )}
    </div>
  );
}

function RequestCard({ req }: { req: RollRequest }) {
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const players = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const [onFail, setOnFail] = useState<string>('restrained');
  /** The seats whose failed answer has had its condition put on. */
  const [applied, setApplied] = useState<readonly string[]>([]);
  // Each row names the seat's character; a seat with none shows the player's name.
  const nameOf = (identityId: string, playerName: string): string => (tokens?.library ? ownPcOf(tokens, identityId)?.name : undefined) ?? playerName;
  // A seat its player has since rejoined away from can answer nothing any more: it counts only if it had.
  const kept = new Set(withoutSupersededSeats(players).map((p) => p.identityId));
  const replaced = (id: string) => players.some((p) => p.identityId === id) && !kept.has(id);
  const asked = (req.targets ?? players.filter((p) => p.role === 'player').map((p) => p.identityId)).filter(
    (id) => !replaced(id) || req.results.some((r) => r.identityId === id),
  );
  const waiting = asked.filter((id) => !req.results.some((r) => r.identityId === id));
  // Passes first, then fails, then answers with nothing to judge; each group in the order it came.
  const rank = (total: number) => (verdict(req, total) === 'pass' ? 0 : verdict(req, total) === 'fail' ? 1 : 2);
  const answers = [...req.results].sort((a, b) => rank(a.total) - rank(b.total));
  return (
    <div className="flex w-60 shrink-0 flex-col gap-1.5 rounded-control border border-line p-2" data-testid="request-card">
      <div className="flex items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-text">{requestTitle(req)}</span>
        <IconKeyButton size={26} icon={X} label="Close request" onClick={() => sendRolls('close-request', { requestId: req.id })} />
      </div>
      <span className="text-xs text-text-3" data-testid="request-count">
        {req.results.length} of {asked.length} answered
      </span>
      <ul className="flex flex-col gap-0.5">
        {answers.map((r) => {
          const v = verdict(req, r.total);
          const token = tokenOfSeat(tokens, sceneId, r.identityId);
          return (
            <li key={r.identityId} className="flex items-center gap-1.5 text-xs" data-testid="request-result">
              <span className="min-w-0 flex-1 truncate text-text-2">{nameOf(r.identityId, r.playerName)}</span>
              <span className="font-mono text-text">{r.total}</span>
              {v && <span className={cn('w-8 text-right', v === 'fail' ? 'text-danger' : 'text-text-3')}>{v}</span>}
              {v === 'fail' && token && (
                <SecondaryButton
                  data-testid="request-apply"
                  disabled={applied.includes(r.identityId)}
                  onClick={() => {
                    sendTokens('set-condition', { target: token.id, name: onFail, on: true });
                    setApplied([...applied, r.identityId]);
                  }}
                >
                  {applied.includes(r.identityId) ? 'Applied' : `Apply ${conditionLabel(onFail)} to ${token.name}`}
                </SecondaryButton>
              )}
            </li>
          );
        })}
        {waiting.map((id) => (
          <li key={id} className="text-xs text-text-3">
            {nameOf(id, players.find((p) => p.identityId === id)?.name ?? 'A player')}: waiting
          </li>
        ))}
      </ul>
      {req.dc !== undefined && req.results.some((r) => verdict(req, r.total) === 'fail') && (
        <SelectRow label="On a fail" value={onFail} options={CATALOGUE.map((c) => ({ value: c, label: conditionLabel(c) }))} onValueChange={setOnFail} />
      )}
      <SecondaryButton className="self-start" data-testid="request-share" disabled={req.results.length === 0 || req.shared} onClick={() => sendRolls('share-request', { requestId: req.id })}>
        {req.shared ? 'Shared' : 'Share results'}
      </SecondaryButton>
    </div>
  );
}

function TableRow({ table }: { table: RollTable }) {
  const mode = useDiceSettings((s) => s.mode);
  const [asking, setAsking] = useState(false);
  if (asking) {
    return (
      <div className="flex items-center gap-1.5 text-xs" data-testid="roll-table-delete-confirm">
        <span className="min-w-0 flex-1 truncate text-text-2">Delete {table.name}?</span>
        <SecondaryButton className="text-danger" data-testid="roll-table-delete-yes" onClick={() => sendRolls('table-delete', { id: table.id })}>
          Delete
        </SecondaryButton>
        <SecondaryButton data-testid="roll-table-delete-cancel" onClick={() => setAsking(false)}>
          Cancel
        </SecondaryButton>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5 text-xs" data-testid="roll-table">
      <span className="min-w-0 flex-1 truncate text-text">{table.name}</span>
      <span className="font-mono text-text-3">{table.die}</span>
      <SecondaryButton data-testid="roll-table-roll" onClick={() => sendRolls('roll-table', { id: table.id, mode })}>
        Roll
      </SecondaryButton>
      <Tip words="Delete table">
        <IconKeyButton size={26} icon={Trash2} label={`Delete ${table.name}`} data-testid="roll-table-delete" onClick={() => setAsking(true)} />
      </Tip>
    </div>
  );
}

/** What stops a save, under the form's fields. */
function Problem({ words, testId }: { words: string | null; testId: string }) {
  if (!words) return null;
  return (
    <p role="alert" className="text-xs break-words text-danger" data-testid={testId}>
      {words}
    </p>
  );
}

function Tables({ state }: { state: RollsState | undefined }) {
  const [adding, setAdding] = useState(false);
  /** Save was pressed on a table it would not take: the reason stays up, live, until it is fixed. */
  const [tried, setTried] = useState(false);
  const [name, setName] = useState('');
  const [die, setDie] = useState('1d20');
  const [rows, setRows] = useState('');
  const problem = tableProblem(name, die, rows, state?.tables?.length ?? 0);
  const save = () => {
    setTried(problem !== null);
    if (problem) return;
    sendRolls('table-upsert', { name: name.trim(), die: die.replace(/\s+/g, ''), rows: parseTableRows(rows).rows });
    setAdding(false);
    setName('');
    setRows('');
  };
  return (
    <div className="flex w-56 shrink-0 flex-col gap-1">
      <Caption>Rollable tables</Caption>
      {(state?.tables ?? []).map((t) => (
        <TableRow key={t.id} table={t} />
      ))}
      {adding ? (
        <div className="flex flex-col gap-1">
          <div className="flex gap-1">
            <Input className="min-w-0 flex-1" placeholder="Name" aria-label="Table name" data-testid="table-name" value={name} maxLength={LABEL_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={stop} />
            <Input className="w-16 font-mono" aria-label="Die" data-testid="table-die" value={die} onChange={(e) => setDie(e.target.value)} onKeyDown={stop} />
          </div>
          <textarea
            className="h-16 rounded-control border border-line bg-panel px-2 py-1 font-mono text-xs text-text"
            placeholder={'1-10 Nothing\n11-20 A wandering ogre'}
            aria-label="Rows"
            data-testid="table-rows"
            value={rows}
            onChange={(e) => setRows(e.target.value)}
            onKeyDown={stop}
          />
          <Problem words={tried ? problem : null} testId="table-problem" />
          <div className="flex gap-1">
            <PrimaryButton data-testid="table-save" onClick={save}>
              Save
            </PrimaryButton>
            <SecondaryButton onClick={() => setAdding(false)}>Cancel</SecondaryButton>
          </div>
        </div>
      ) : (
        <SecondaryButton className="self-start" data-testid="table-new" onClick={() => setAdding(true)}>
          New table
        </SecondaryButton>
      )}
    </div>
  );
}

function Saved({ state }: { state: RollsState | undefined }) {
  const [name, setName] = useState('');
  const [formula, setFormula] = useState('');
  const [tried, setTried] = useState(false);
  // A player's own saved rolls ride the DM's frame; they are neither listed nor counted here.
  const mine = (state?.saved ?? []).filter((s) => !s.ownerId);
  const problem = savedProblem(name, formula, mine.length);
  const edit = (nextName: string, nextFormula: string) => {
    setName(nextName);
    setFormula(nextFormula);
    // Both emptied again, there is no roll left to find fault with.
    if (!nextName.trim() && !nextFormula.trim()) setTried(false);
  };
  const save = () => {
    setTried(problem !== null);
    if (problem) return;
    sendRolls('saved-upsert', { name: name.trim(), formula: formula.replace(/\s+/g, '') });
    setName('');
    setFormula('');
  };
  return (
    <div className="flex w-56 shrink-0 flex-col gap-1">
      <Caption>Saved rolls</Caption>
      {mine.map((s) => (
        <div key={s.id} className="flex items-center gap-1.5 text-xs" data-testid="saved-roll">
          <span className="min-w-0 flex-1 truncate text-text">{s.name}</span>
          <span className="font-mono text-text-3">{s.formula}</span>
          <SecondaryButton data-testid="saved-roll-roll" onClick={() => rollWithSettings(s.formula, s.name)}>
            Roll
          </SecondaryButton>
          <IconKeyButton size={26} icon={X} label={`Delete ${s.name}`} onClick={() => sendRolls('saved-delete', { id: s.id })} />
        </div>
      ))}
      <div className="flex gap-1">
        <Input className="min-w-0 flex-1" placeholder="Goblin attack" aria-label="Saved roll name" data-testid="saved-name" value={name} maxLength={LABEL_MAX} onChange={(e) => edit(e.target.value, formula)} onKeyDown={stop} />
        <Input className="w-20 font-mono" placeholder="1d20+4" aria-label="Saved roll formula" data-testid="saved-formula" value={formula} onChange={(e) => edit(name, e.target.value)} onKeyDown={stop} />
        <SecondaryButton data-testid="saved-add" onClick={save}>
          Add
        </SecondaryButton>
      </div>
      <Problem words={tried ? problem : null} testId="saved-problem" />
    </div>
  );
}

export function DiceStrip() {
  const state = useModuleState<RollsState>('rolls');
  const requests = useMemo(() => [...(state?.requests ?? [])].reverse(), [state?.requests]);
  return (
    <div className="flex min-w-0 flex-1 gap-4 overflow-x-auto" data-testid="dice-strip">
      <AskCheck />
      <div className="flex shrink-0 gap-2">
        {requests.length === 0 ? (
          <div className="flex w-40 flex-col gap-1">
            <Caption>Requests</Caption>
            <span className="text-xs text-text-3">Ask players for a check to see their results here.</span>
          </div>
        ) : (
          requests.map((r) => <RequestCard key={r.id} req={r} />)
        )}
      </div>
      <Tables state={state} />
      <Saved state={state} />
    </div>
  );
}
