// Table v2: the DM dock's Dice tab, in zones: roll (quick dice, a formula, advantage, and who sees
// it: Public, To DM, GM only, Blind), ask players for a check, the open requests with each answer
// as it lands, rollable tables, and saved rolls.

import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Button,
  Chip,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  IconKeyButton,
  Input,
  PrimaryButton,
  SecondaryButton,
  Seg,
  SelectRow,
  cn,
} from '@dnd/ui';
import { notify } from '@dnd/ui/toast';
import { Plus, Trash2, X } from '@dnd/ui/icons';
import { DC_MAX, LABEL_MAX, type RequestKind, type RollMode, type RollRequest, type RollTable, type RollsState } from '@dnd/mechanics/rolls';
import { ownPcOf, type Token, type TokensState } from '@dnd/mechanics/tokens';
import { FORMULA_REFUSED } from '@dnd/core/src/shared/dice-format';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import { Tip } from '../../replay/Tip';
import { trySendCommand, useModuleState, useSessionStore } from '../../session/store';
import { BARE_SELECT, CARD, CardRow, ColumnList, NOTE, Reason, SEG_WIDE, SMALL_PRIMARY, Zone, Zones } from '../../shell/dock/parts';
import { DICE_CARDS, DICE_COLUMNS, DICE_ZONES, rem, requestCard } from '../../shell/dock/rules';
import { useSideScroll } from '../../shell/dock/useSideScroll';
import { useWhenHidden } from '../../shell/dock/useWhenHidden';
import { pickablePlayers, withoutSupersededSeats } from '../../shell/top/roster';
import { CATALOGUE, conditionLabel, parseWhole, sendTokens } from '../tokens/play';
import {
  CHECKS,
  MODE_LABEL,
  QUICK_DICE,
  SAVES,
  advantageFits,
  checkLabel,
  parseTableRows,
  readsAs,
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
import { sendOrKeep } from './unsent';

/** A stable empty list: a fresh `[]` per read re-renders a store selector forever. */
const NO_PLAYERS: PlayerInfo[] = [];

const stop = (e: React.KeyboardEvent) => e.stopPropagation();

/** A zone's rows spread over its height. */
const SPREAD = 'flex min-h-0 flex-1 flex-col justify-between';

export function DiceBody() {
  const state = useModuleState<RollsState>('rolls');
  return (
    <Zones data-testid="dice-body">
      <Roll />
      <AskCheck />
      <Requests requests={state?.requests} />
      <Tables tables={state?.tables} />
      <Saved state={state} />
    </Zones>
  );
}

function Roll() {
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
    <Zone
      label="Roll"
      hint={
        note.text && (
          <span className={cn(note.bad && 'text-danger')} title={note.text} data-testid="dice-reads" aria-live="polite">
            {note.text}
          </span>
        )
      }
      size={DICE_ZONES.roll}
    >
      <div className={SPREAD}>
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
          <PrimaryButton className={SMALL_PRIMARY} data-testid="dice-roll" onClick={rollTyped}>
            Roll
          </PrimaryButton>
        </div>
        <Seg
          aria-label="Advantage"
          className={SEG_WIDE}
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
          className={SEG_WIDE}
          value={mode}
          onValueChange={(v) => set({ mode: v as RollMode })}
          options={(Object.keys(MODE_LABEL) as RollMode[]).map((m) => ({ value: m, label: MODE_LABEL[m], testId: `dice-mode-${m}` }))}
        />
      </div>
    </Zone>
  );
}

function AskCheck() {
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
    <Zone label="Ask players" size={DICE_ZONES.ask} data-testid="ask-check">
      <div className={SPREAD}>
        <ColumnList size={DICE_COLUMNS.players}>
          <li className="rounded-pill">
            <Chip pressed={targets === null} data-testid="ask-target-all" onPressedChange={() => setTargets(null)}>
              All players
            </Chip>
          </li>
          {players.map((p) => (
            <li key={p.identityId} className="rounded-pill">
              <Chip pressed={!!targets?.includes(p.identityId)} data-testid={`ask-target-${p.identityId}`} onPressedChange={() => toggleTarget(p.identityId)}>
                <span className="max-w-[8rem] truncate leading-4">{p.name}</span>
              </Chip>
            </li>
          ))}
        </ColumnList>
        <Seg
          aria-label="Check or save"
          className={SEG_WIDE}
          value={kind}
          onValueChange={(v) => setKind(v as RequestKind)}
          options={[
            { value: 'check', label: 'Check', testId: 'ask-kind-check' },
            { value: 'save', label: 'Save', testId: 'ask-kind-save' },
          ]}
        />
        {kind === 'save' ? (
          <SelectRow label="Save" className={BARE_SELECT} value={save} options={SAVES.map((c) => ({ value: c.id, label: c.label }))} onValueChange={setSave} />
        ) : (
          <SelectRow label="Check" className={BARE_SELECT} value={check} options={CHECKS.map((c) => ({ value: c.id, label: c.label }))} onValueChange={setCheck} />
        )}
        <div className="flex items-center justify-between gap-1.5">
          <Input className="w-16 min-w-0 font-mono" inputMode="numeric" placeholder="DC" aria-label="DC" data-testid="ask-dc" value={dc} aria-invalid={badDc} onChange={(e) => setDc(e.target.value)} onKeyDown={stop} />
          <PrimaryButton className={SMALL_PRIMARY} data-testid="ask-send" disabled={players.length === 0 || badDc} onClick={ask}>
            Send
          </PrimaryButton>
        </div>
        {(badDc || players.length === 0) && (
          <Reason danger={badDc} data-testid="ask-why">
            {badDc ? `A DC is from 1 to ${DC_MAX}.` : 'No players at the table yet.'}
          </Reason>
        )}
      </div>
    </Zone>
  );
}

function Requests({ requests }: { requests: RollRequest[] | undefined }) {
  // Newest first.
  const list = useMemo(() => [...(requests ?? [])].reverse(), [requests]);
  return (
    <Zone label="Requests" size={DICE_ZONES.requests}>
      {list.length === 0 ? (
        // As wide as the zone gives it, so the words do not ask for more.
        <Reason className="w-0 min-w-full">No requests. Ask players for a check to see their answers here.</Reason>
      ) : (
        <CardRow size={DICE_CARDS.request} data-testid="dice-requests">
          {list.map((r) => (
            <RequestCard key={r.id} req={r} />
          ))}
        </CardRow>
      )}
    </Zone>
  );
}

/** A seat that failed, with its token on the scene. */
interface Failed {
  seatId: string;
  token: Token;
}

/**
 * Puts the condition on who failed: at once when it is one, from a menu when they are several. A
 * seat is done once; an answer that fails later is there to apply again.
 */
function ApplyToFailed({ failed, condition }: { failed: Failed[]; condition: string }) {
  const [applied, setApplied] = useState<readonly string[]>([]);
  const [open, setOpen] = useState(false);
  useWhenHidden(() => setOpen(false));
  const left = failed.filter((f) => !applied.includes(f.seatId));
  const apply = (to: Failed[]) => {
    sendTokens('set-condition', { targets: to.map((f) => f.token.id), name: condition, on: true });
    setApplied([...applied, ...to.map((f) => f.seatId)]);
  };
  if (left.length === 0 || failed.length === 1) {
    return (
      <SecondaryButton className="max-w-[8.5rem] px-2" disabled={left.length === 0} data-testid="request-apply" onClick={() => apply(left)}>
        <span className="truncate leading-4">{left.length === 0 ? 'Applied' : `Apply to ${left[0]!.token.name}`}</span>
      </SecondaryButton>
    );
  }
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        render={
          <Button variant="outline" size="sm" className="px-2" data-testid="request-apply">
            Apply to {left.length} who failed
          </Button>
        }
      />
      <DropdownMenuContent side="top" align="end">
        <DropdownMenuItem data-testid="request-apply-all" onClick={() => apply(left)}>
          Everyone who failed
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          {failed.map((f) => {
            const done = applied.includes(f.seatId);
            return (
              <DropdownMenuItem key={f.seatId} disabled={done} data-testid={`request-apply-${f.seatId}`} onClick={() => apply([f])}>
                <span className="min-w-0 flex-1 truncate leading-4">{f.token.name}</span>
                {done && <span className="text-text-3">Applied</span>}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RequestCard({ req }: { req: RollRequest }) {
  const tokens = useModuleState<TokensState>('tokens');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const players = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const [onFail, setOnFail] = useState<string>('restrained');
  const rows = useSideScroll<HTMLUListElement>();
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
  const failed = answers.flatMap((r): Failed[] => {
    const token = verdict(req, r.total) === 'fail' ? tokenOfSeat(tokens, sceneId, r.identityId) : undefined;
    return token ? [{ seatId: r.identityId, token }] : [];
  });
  const size = requestCard(answers.length + waiting.length);
  return (
    <li
      className={cn(CARD, 'justify-between py-1.5')}
      style={{ '--card-min': rem(size.min), '--card-max': rem(size.max) } as CSSProperties}
      data-testid="request-card"
    >
      <div className="flex h-5 shrink-0 items-center gap-1">
        <span className="min-w-0 flex-1 truncate text-xs leading-4 font-medium text-text" title={requestTitle(req)}>
          {requestTitle(req)}
        </span>
        <Tip words="Close request">
          <IconKeyButton size={26} icon={X} className="-mr-0.5 size-5" label="Close request" onClick={() => sendRolls('close-request', { requestId: req.id })} />
        </Tip>
      </div>
      {/* Two to a column; past the columns that fit, it scrolls sideways. */}
      <ul ref={rows} className="dock-scroll grid shrink-0 grid-flow-col auto-cols-[minmax(5.25rem,1fr)] grid-rows-[repeat(2,1rem)] gap-x-3.5 gap-y-0.5">
        {answers.map((r) => {
          const v = verdict(req, r.total);
          const name = nameOf(r.identityId, r.playerName);
          return (
            <li key={r.identityId} className="flex min-w-0 items-center gap-1.5 text-xs leading-4" data-testid="request-result">
              <span className="min-w-0 flex-1 truncate text-text-2" title={name}>
                {name}
              </span>
              <span className="font-mono text-text">{r.total}</span>
              {v && <span className={cn(NOTE, 'w-[1.625rem] shrink-0 text-right', v === 'fail' && 'text-danger')}>{v}</span>}
            </li>
          );
        })}
        {waiting.map((id) => {
          const words = `${nameOf(id, players.find((p) => p.identityId === id)?.name ?? 'A player')}: waiting`;
          return (
            <li key={id} className="min-w-0 truncate text-xs leading-4 text-text-3" title={words}>
              {words}
            </li>
          );
        })}
      </ul>
      {failed.length > 0 && (
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <SelectRow label="On a fail" className={BARE_SELECT} value={onFail} options={CATALOGUE.map((c) => ({ value: c, label: conditionLabel(c) }))} onValueChange={setOnFail} />
          </div>
          <ApplyToFailed failed={failed} condition={onFail} />
        </div>
      )}
      <div className="flex items-center justify-between gap-1.5">
        <span className={cn(NOTE, 'min-w-0 truncate')} data-testid="request-count">
          {req.results.length} of {asked.length} answered
        </span>
        <SecondaryButton className="h-[1.375rem] px-2" data-testid="request-share" disabled={req.results.length === 0 || req.shared} onClick={() => sendRolls('share-request', { requestId: req.id })}>
          {req.shared ? 'Shared' : 'Share results'}
        </SecondaryButton>
      </div>
    </li>
  );
}

const LIST_ROW = 'flex h-full items-center gap-1.5 text-xs leading-4';

function TableRow({ table }: { table: RollTable }) {
  const mode = useDiceSettings((s) => s.mode);
  const [asking, setAsking] = useState(false);
  useWhenHidden(() => setAsking(false));
  if (asking) {
    return (
      <li className={LIST_ROW} data-testid="roll-table-delete-confirm">
        <span className="min-w-0 flex-1 truncate text-text-2" title={table.name}>
          Delete {table.name}?
        </span>
        <SecondaryButton className="px-2 text-danger hover:text-danger" data-testid="roll-table-delete-yes" onClick={() => sendRolls('table-delete', { id: table.id })}>
          Delete it
        </SecondaryButton>
        <SecondaryButton className="px-2" data-testid="roll-table-delete-cancel" onClick={() => setAsking(false)}>
          Cancel
        </SecondaryButton>
      </li>
    );
  }
  return (
    <li className={LIST_ROW} data-testid="roll-table">
      <span className="min-w-0 flex-1 truncate text-text" title={table.name}>
        {table.name}
      </span>
      <span className="font-mono text-[0.6875rem] text-text-3">{table.die}</span>
      <SecondaryButton data-testid="roll-table-roll" onClick={() => sendOrKeep({ label: table.name, send: () => trySendCommand('rolls', 'roll-table', { id: table.id, mode }) })}>
        Roll
      </SecondaryButton>
      <Tip words="Delete table">
        <IconKeyButton size={26} icon={Trash2} className="size-6" label={`Delete ${table.name}`} data-testid="roll-table-delete" onClick={() => setAsking(true)} />
      </Tip>
    </li>
  );
}

/** What stops a save, in two lines at most, whole on hover. */
function Problem({ words, testId }: { words: string | null; testId: string }) {
  if (!words) return null;
  return (
    <div role="alert" title={words}>
      <Reason danger className="line-clamp-2 break-words" data-testid={testId}>
        {words}
      </Reason>
    </div>
  );
}

/** The rollable tables, or the form for a new one in their place. */
function Tables({ tables }: { tables: RollTable[] | undefined }) {
  const [adding, setAdding] = useState(false);
  /** Save was pressed on a table it would not take: the reason stays up, live, until it is fixed. */
  const [tried, setTried] = useState(false);
  const [name, setName] = useState('');
  const [die, setDie] = useState('1d20');
  const [rows, setRows] = useState('');
  const problem = tableProblem(name, die, rows, tables?.length ?? 0);
  const save = () => {
    setTried(problem !== null);
    if (problem) return;
    sendRolls('table-upsert', { name: name.trim(), die: die.replace(/\s+/g, ''), rows: parseTableRows(rows).rows });
    setAdding(false);
    setName('');
    setRows('');
  };
  if (adding) {
    return (
      <Zone label="Tables" hint="New table" size={DICE_ZONES.tables}>
        <div className="flex min-h-0 flex-1 flex-col gap-1">
          <div className="flex gap-1.5">
            <Input className="min-w-0 flex-1 text-ellipsis" placeholder="Name" aria-label="Table name" data-testid="table-name" value={name} maxLength={LABEL_MAX} onChange={(e) => setName(e.target.value)} onKeyDown={stop} />
            <Input className="w-16 min-w-0 font-mono" aria-label="Die" data-testid="table-die" value={die} onChange={(e) => setDie(e.target.value)} onKeyDown={stop} />
          </div>
          <textarea
            className="min-h-0 w-full flex-1 resize-none rounded-control border border-line bg-panel px-2 py-[0.1875rem] font-mono text-[0.6875rem] leading-[0.875rem] text-text outline-none placeholder:text-text-3 focus-visible:border-line-strong focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
            placeholder={'1-10 Nothing\n11-20 A wandering ogre'}
            aria-label="Rows"
            data-testid="table-rows"
            value={rows}
            onChange={(e) => setRows(e.target.value)}
            onKeyDown={stop}
          />
          <Problem words={tried ? problem : null} testId="table-problem" />
          <div className="flex gap-1.5">
            <PrimaryButton className={SMALL_PRIMARY} data-testid="table-save" onClick={save}>
              Save
            </PrimaryButton>
            <SecondaryButton onClick={() => setAdding(false)}>Cancel</SecondaryButton>
          </div>
        </div>
      </Zone>
    );
  }
  return (
    <Zone label="Tables" size={DICE_ZONES.tables}>
      <div className={SPREAD}>
        {tables && tables.length > 0 ? (
          <ColumnList size={DICE_COLUMNS.rolls} data-testid="dice-tables">
            {tables.map((t) => (
              <TableRow key={t.id} table={t} />
            ))}
          </ColumnList>
        ) : (
          <Reason>No tables yet.</Reason>
        )}
        <SecondaryButton icon={Plus} className="self-start" data-testid="table-new" onClick={() => setAdding(true)}>
          New table
        </SecondaryButton>
      </div>
    </Zone>
  );
}

function Saved({ state }: { state: RollsState | undefined }) {
  const [name, setName] = useState('');
  const [formula, setFormula] = useState('');
  const [tried, setTried] = useState(false);
  // A player's own saved rolls ride the DM's frame; they are neither listed nor counted here.
  const mine = (state?.saved ?? []).filter((s) => !s.ownerId);
  const problem = savedProblem(name, formula, mine.length);
  const said = tried ? problem : null;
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
    <Zone label="Saved rolls" size={DICE_ZONES.saved}>
      <div className={SPREAD}>
        {mine.length === 0 ? (
          <Reason>No saved rolls yet.</Reason>
        ) : (
          <ColumnList size={said ? DICE_COLUMNS.rollsShort : DICE_COLUMNS.rolls} data-testid="dice-saved">
            {mine.map((s) => (
              <li key={s.id} className={LIST_ROW} data-testid="saved-roll">
                <span className="min-w-0 flex-1 truncate text-text" title={s.name}>
                  {s.name}
                </span>
                <span className="max-w-[5rem] truncate font-mono text-[0.6875rem] text-text-3" title={s.formula}>
                  {s.formula}
                </span>
                <SecondaryButton data-testid="saved-roll-roll" onClick={() => rollWithSettings(s.formula, s.name)}>
                  Roll
                </SecondaryButton>
                <Tip words="Delete saved roll">
                  <IconKeyButton size={26} icon={Trash2} className="size-6" label={`Delete ${s.name}`} onClick={() => sendRolls('saved-delete', { id: s.id })} />
                </Tip>
              </li>
            ))}
          </ColumnList>
        )}
        <div className="flex flex-col gap-1">
          <Problem words={said} testId="saved-problem" />
          <div className="flex gap-1.5">
            <Input className="min-w-0 flex-1 text-ellipsis" placeholder="Goblin attack" aria-label="Saved roll name" data-testid="saved-name" value={name} maxLength={LABEL_MAX} onChange={(e) => edit(e.target.value, formula)} onKeyDown={stop} />
            <Input className="w-16 min-w-0 font-mono text-ellipsis" placeholder="1d20+4" aria-label="Saved roll formula" data-testid="saved-formula" value={formula} onChange={(e) => edit(name, e.target.value)} onKeyDown={stop} />
            <SecondaryButton data-testid="saved-add" onClick={save}>
              Add
            </SecondaryButton>
          </div>
        </div>
      </div>
    </Zone>
  );
}
