import { useEffect, useRef, useState } from 'react';
import { Chip, IconKeyButton, cn } from '@dnd/ui';
import { Lock, Send } from '@dnd/ui/icons';
import { markLogSeen, useLogEntries, type Entry } from '../logFeed';
import { useReplayJump } from '../../replay/replaying';
import { Tip } from '../../replay/Tip';
import { useSessionStore } from '../../session/store';
import { DamagePanel } from './DamagePanel';
import { jumpClass, jumpProps, type Jump } from './jumpLine';
import { closeSheet } from './registry';
import { LineTime, RolledDice, RollLine, Total } from './RollLine';
import { SheetFrame } from './SheetFrame';

type Filter = 'all' | Exclude<Entry['kind'], 'presence'>;

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'roll', label: 'Rolls' },
  { id: 'table', label: 'Doors & fog' },
  { id: 'trigger', label: 'Triggers' },
  { id: 'combat', label: 'Combat' },
];

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

/** The DM's end of a held line: the button that sends it to the players, then the mark that it is sent. */
function SendLine({ lineId, held, canSend }: { lineId: string; held: NonNullable<Entry['held']>; canSend: boolean }) {
  if (held.sent) {
    return (
      <span className="ml-auto shrink-0 text-[11px] text-text-3 not-italic" data-testid="log-sent">
        sent
      </span>
    );
  }
  if (!canSend) return null;
  return (
    <Tip words="Send to players">
      <IconKeyButton
        size={26}
        icon={Send}
        className="-my-1 ml-auto size-6"
        label="Send to players"
        data-testid="log-send"
        onClick={() => useSessionStore.getState().sendCommand(held.module, 'share-line', { sceneId: held.sceneId, lineId })}
      />
    </Tip>
  );
}

function Line({ e, dm, onApply, onJump }: { e: Entry; dm: boolean; onApply: (e: Entry) => void; onJump: Jump }) {
  // A roll with a kind reads by its kind; every other line reads as it always did.
  if (e.sheet) return <RollLine e={e} time={clock(e.at)} canApply={dm} onApply={onApply} canPin={dm} onJump={onJump} />;
  return (
    <li
      className={cn('flex gap-2 text-xs', e.presence ? 'text-text-3 italic' : 'text-text-2', jumpClass(onJump))}
      data-whisper={e.whisper || undefined}
      {...jumpProps(e.at, onJump)}
    >
      <LineTime time={clock(e.at)} onJump={onJump} />
      <span className="min-w-0 break-words">
        {e.who && <b className="font-medium text-text not-italic">{e.who} </b>}
        {e.title}
        {e.text}
        {e.whisper && <Lock aria-label="Whisper" strokeWidth={1.75} className="mx-1 inline size-3 align-middle" />}
        {e.total !== undefined &&
          (e.nat ? (
            <span className="ml-1">
              <Total value={e.total} nat={e.nat} />
            </span>
          ) : (
            <span className="ml-1 font-mono font-semibold text-text">{e.total}</span>
          ))}
        {e.dropped !== undefined ? (
          <RolledDice formula={e.formula} breakdown={e.breakdown} dropped={e.dropped} />
        ) : (
          (e.formula || e.breakdown) && <span className="ml-1 font-mono text-text-3">{[e.formula, e.breakdown].filter(Boolean).join(' = ')}</span>
        )}
        {e.description && <span className="mt-0.5 block whitespace-pre-wrap text-text-3">{e.description}</span>}
      </span>
      {dm && e.held && <SendLine lineId={e.key} held={e.held} canSend={!onJump} />}
    </li>
  );
}

/** The Log sheet: everything the table has seen, newest at the bottom, with kind filters. */
export function LogSheet() {
  const entries = useLogEntries();
  const [filter, setFilter] = useState<Filter>('all');
  const dm = useSessionStore((s) => s.you?.role === 'dm');
  const jump = useReplayJump();
  const [applying, setApplying] = useState<Entry | null>(null);
  const feed = useRef<HTMLOListElement>(null);

  const newest = entries.at(-1)?.key;
  useEffect(() => markLogSeen(), [entries]);
  // A new line brings the list to its end; a line sent from further up leaves it where it is.
  useEffect(() => {
    const el = feed.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [newest]);

  const shown = filter === 'all' ? entries : entries.filter((e) => e.kind === filter);
  return (
    <SheetFrame title="Log" onClose={closeSheet} testId="log-sheet" scroll={false}>
      <div className="flex flex-wrap gap-1.5 border-b border-line px-3 py-2">
        {FILTERS.map((f) => (
          <Chip key={f.id} pressed={filter === f.id} onPressedChange={() => setFilter(f.id)} data-testid={`log-filter-${f.id}`}>
            {f.label}
          </Chip>
        ))}
      </div>
      <ol ref={feed} className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-3 py-2" data-testid="game-log">
        {shown.length === 0 && <li className="text-xs text-text-3">Nothing has happened yet.</li>}
        {shown.map((e) => (
          <Line key={e.key} e={e} dm={dm} onApply={setApplying} onJump={jump} />
        ))}
      </ol>
      {dm && applying && <DamagePanel key={applying.key} entry={applying} onClose={() => setApplying(null)} />}
    </SheetFrame>
  );
}
