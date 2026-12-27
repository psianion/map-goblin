// The Chapters sheet with Edit on (replay-editor plan §3): every moment of the sitting, the picked
// one open for typing. The page itself is the preview: picking a line stands the replay on it, and
// every change is told at once.

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Button, Caption, IconKeyButton, Input, SecondaryButton, cn } from '@dnd/ui';
import { Bookmark, Eye, EyeOff, Lock, Plus, Scissors, Trash2, Undo2, X } from '@dnd/ui/icons';
import type { Beat } from '@dnd/mechanics/record/beats';
import { CHAPTER_MAX, TITLE_MAX, WORDS_MAX, countEdits, editedLines, type BeatEdit, type CardEdit, type SittingEdits } from '@dnd/mechanics/record/edits';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useSessionStore } from '../session/store';
import { codesOf, wordsOf } from './chapters';
import { clock } from './clock';
import { usePlayer } from './player';
import { replaySound } from './replaying';
import { cardHold } from './storyTime';
import { Tip } from './Tip';
import type { Timeline } from './timeline';

const FIELD = 'w-full min-w-0 rounded-control border border-line bg-panel px-2 text-[12px] text-text outline-none placeholder:text-text-3 focus-visible:border-line-strong focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus';
const TAG = 'rounded-key border border-line-strong px-1 py-0.5 text-[10px] leading-none font-normal text-text-2';

const rowOf = (timeline: Timeline, seq: number): number => Math.max(timeline.rows.findIndex((r) => r.seq === seq), 0);

/** A moment told without words, as the list names it; never on the map. */
function labelOf(beat: Beat, timeline: Timeline): string {
  if (beat.kind === 'ping') return 'A ping on the map';
  if (beat.kind !== 'walk') return '';
  const tokens = (timeline.frames[rowOf(timeline, beat.seq[0])]?.modules.tokens as TokensState | undefined)?.byScene?.[beat.sceneId ?? ''] ?? {};
  const names = beat.tokens.map((id) => tokens[id]?.name ?? 'Someone');
  return names.length < 2 ? `${names[0] ?? 'Someone'} walks` : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} walk`;
}

const withBeat = (edits: SittingEdits, id: string, change: BeatEdit): SittingEdits => {
  const beats = { ...edits.beats };
  const next = Object.fromEntries(Object.entries({ ...beats[id], ...change }).filter(([, v]) => v !== undefined)) as BeatEdit;
  if (Object.keys(next).length > 0) beats[id] = next;
  else delete beats[id];
  return { ...edits, beats };
};
const withCard = (edits: SittingEdits, id: string, change: Partial<CardEdit>): SittingEdits => ({
  ...edits,
  cards: edits.cards.map((c) => (c.id === id ? { ...c, ...change } : c)),
});
/** The edits with one field set, or gone. */
const withField = <K extends 'title' | 'trim'>(edits: SittingEdits, field: K, value: SittingEdits[K]): SittingEdits => {
  const next = { ...edits, [field]: value };
  if (value === undefined) delete next[field];
  return next;
};
const withoutCard = (edits: SittingEdits, id: string): SittingEdits => ({ ...edits, cards: edits.cards.filter((c) => c.id !== id) });

/** The words as they are typed, spaces and all; put down empty, or restored, the field takes back what it stands for. */
function useDraft(value: string): { value: string; type: (words: string) => void; done: () => void } {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = draft !== null && ['', value.trim()].includes(draft.trim()) ? draft : value;
  return { value: typed, type: setDraft, done: () => setDraft(null) };
}

function NightName() {
  const edits = usePlayer((s) => s.edits);
  const scene = useSessionStore((s) => s.session?.scenes.find((sc) => sc.id === s.session?.activeSceneId)?.name ?? '');
  const field = useDraft(edits.title ?? scene);
  return (
    <div className="flex flex-col gap-1.5 border-b border-line px-3 pt-2 pb-2.5">
      <Caption>Name of the night</Caption>
      <Input
        aria-label="Name of the night"
        data-testid="edit-title"
        className={cn(FIELD, 'h-7 font-medium')}
        maxLength={TITLE_MAX}
        value={field.value}
        onChange={(e) => {
          field.type(e.target.value);
          const words = e.target.value.trim();
          usePlayer.getState().edit(withField(edits, 'title', words === '' || words === scene ? undefined : words));
        }}
        onBlur={field.done}
      />
    </div>
  );
}

/** What a line can be told to do. One object for the list's whole life, so a line is drawn again only when it changed. */
interface Acts {
  pick: (id: string) => void;
  hide: (id: string, range: boolean) => void;
  restore: (id: string) => void;
  remove: (id: string) => void;
  add: (after: string) => void;
  /** The open line's own fields. */
  change: (edits: SittingEdits) => void;
}

function Eyes({ id, hidden, acts }: { id: string; hidden: boolean; acts: Acts }) {
  const label = hidden ? 'Show this moment' : 'Hide this moment';
  return (
    <Tip words={label}>
      <IconKeyButton
        size={26}
        icon={hidden ? EyeOff : Eye}
        label={label}
        data-testid="edit-hide"
        className={cn('-my-1', hidden ? 'text-text' : 'text-text-3')}
        // Shift with a press would select the words between.
        onMouseDown={(e: MouseEvent) => e.shiftKey && e.preventDefault()}
        onClick={(e: MouseEvent) => acts.hide(id, e.shiftKey)}
      />
    </Tip>
  );
}
const Restore = ({ id, acts, className }: { id: string; acts: Acts; className?: string }) => (
  <Tip words="Restore">
    <IconKeyButton size={26} icon={Undo2} label="Restore" data-testid="edit-restore" className={className} onClick={() => acts.restore(id)} />
  </Tip>
);
const RemoveCard = ({ id, acts, className }: { id: string; acts: Acts; className?: string }) => (
  <Tip words="Remove this card">
    <IconKeyButton size={26} icon={Trash2} label="Remove this card" data-testid="edit-remove-card" className={className} onClick={() => acts.remove(id)} />
  </Tip>
);

interface LineProps {
  beat: Beat;
  t: number;
  /** For a moment with no words of its own. */
  label: string;
  hidden: boolean;
  cut: boolean;
  current: boolean;
  acts: Acts;
}

/** One moment at rest: its time, its words, what was done to it, and its eye. */
const Line = memo(
  function Line({ beat, t, label, hidden, cut, current, acts }: LineProps) {
    const line = useRef<HTMLLIElement>(null);
    useEffect(() => {
      if (current) line.current?.scrollIntoView?.({ block: 'nearest' });
    }, [current]);
    const card = beat.kind === 'card';
    const text = wordsOf(beat);
    const words = (
      <>
        <time className={cn('w-8 shrink-0 font-mono font-normal text-text-3', (hidden || cut) && 'invisible')}>{clock(t)}</time>
        <span className={cn('min-w-0 flex-1 break-words', !text && 'text-text-3', hidden && 'opacity-45', cut && 'font-normal text-text-3 line-through')}>
          {beat.chapter && (
            <span className="flex items-center gap-1 font-medium text-text">
              <Bookmark aria-hidden strokeWidth={2} className="size-3 shrink-0" />
              <span className="min-w-0">{beat.chapter}</span>
            </span>
          )}
          <span className="block">{text || (beat.chapter && card ? '' : label)}</span>
          {beat.kind === 'read-aloud' && !cut && <span className="mt-0.5 block truncate font-normal text-text-3">{beat.facts.body}</span>}
          {beat.secret && (
            <span className={cn(TAG, 'mt-0.5 flex w-fit items-center gap-1')}>
              <Lock aria-hidden strokeWidth={2} className="size-[10px]" />
              DM only
            </span>
          )}
        </span>
        {!cut &&
          (card ? ['Card'] : codesOf(beat)).map((code) => (
            <span key={code} className={cn(TAG, 'h-fit shrink-0 font-mono')}>
              {code}
            </span>
          ))}
      </>
    );
    return (
      <li
        ref={line}
        data-testid="edit-line"
        data-hidden={hidden || undefined}
        data-cut={cut || undefined}
        aria-current={current || undefined}
        className={cn('flex w-full items-start gap-2 rounded-control py-1 pr-1 pl-2 text-xs text-text-2', beat.weight === 3 && !beat.chapter && 'font-medium text-text', current && 'bg-panel-3')}
      >
        {cut ? (
          <div className="flex min-w-0 flex-1 gap-2">{words}</div>
        ) : (
          <>
            <button
              type="button"
              className="flex min-w-0 flex-1 cursor-text items-start gap-2 rounded-key text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              data-testid="edit-pick"
              onClick={() => acts.pick(beat.id)}
            >
              {words}
            </button>
            <span className="flex shrink-0">
              {beat.written && <Restore id={beat.id} acts={acts} className="-my-1" />}
              {card ? <RemoveCard id={beat.id} acts={acts} className="-my-1" /> : <Eyes id={beat.id} hidden={hidden} acts={acts} />}
            </span>
          </>
        )}
      </li>
    );
  },
  // A beat is made anew by every edit; it says the same unless one of these changed.
  (a, b) =>
    a.t === b.t && a.label === b.label && a.hidden === b.hidden && a.cut === b.cut && a.current === b.current && a.acts === b.acts &&
    (a.beat === b.beat || (a.beat.id === b.beat.id && a.beat.text === b.beat.text && a.beat.chapter === b.beat.chapter && a.beat.weight === b.beat.weight && a.beat.written === b.beat.written && a.beat.at[0] === b.beat.at[0])),
);

/** The picked moment, open for typing. */
function OpenLine({ beat, t, label, hidden, focus, acts }: Omit<LineProps, 'cut' | 'current'> & { focus: boolean }) {
  const line = useRef<HTMLLIElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const edits = usePlayer((s) => s.edits);
  const original = usePlayer((s) => s.recorded.find((b) => b.id === beat.id)?.text ?? '');
  const edit = acts.change;
  const card = beat.kind === 'card';
  const field = useDraft(beat.text);
  useEffect(() => {
    line.current?.scrollIntoView?.({ block: 'nearest' });
    if (!focus) return;
    area.current?.focus({ preventScroll: true });
    area.current?.setSelectionRange(area.current.value.length, area.current.value.length);
  }, [focus]);
  // As tall as its words.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [field.value]);

  const write = (words: string): void => {
    field.type(words);
    if (card) return edit(withCard(edits, beat.id, { text: words }));
    const kept = words.trim();
    edit(withBeat(edits, beat.id, { text: kept === '' || kept === original ? undefined : words }));
  };
  const name = (words: string): void =>
    edit(card ? withCard(edits, beat.id, { chapter: words || undefined }) : withBeat(edits, beat.id, { chapter: words || undefined }));
  const { firstSeq, lastSeq } = edits.trim ?? {};
  const cutAt = (trim: { firstSeq?: number; lastSeq?: number }): void => {
    const ends = Object.fromEntries(Object.entries(trim).filter(([, v]) => v !== undefined));
    edit(withField(edits, 'trim', Object.keys(ends).length > 0 ? ends : undefined));
  };
  const starts = firstSeq === beat.seq[0];
  const ends = lastSeq === beat.seq[1];
  return (
    <li ref={line} className="flex flex-col gap-1.5 rounded-control bg-panel-3 py-2 pr-1 pl-2 text-xs" data-testid="edit-open">
      <div className="flex items-start gap-2">
        <time className={cn('w-8 shrink-0 pt-[5px] font-mono text-text-3', hidden && 'invisible')}>{clock(t)}</time>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <textarea
            ref={area}
            rows={1}
            aria-label={card ? 'Card' : 'Caption'}
            data-testid="edit-words"
            className={cn(FIELD, 'block resize-none overflow-hidden py-[5px] leading-[1.45]', hidden && 'opacity-45')}
            maxLength={WORDS_MAX}
            placeholder={card ? 'Your own words' : label}
            value={field.value}
            onChange={(e) => write(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              e.currentTarget.blur();
            }}
            onBlur={field.done}
          />
          <span className="relative block">
            <Bookmark aria-hidden strokeWidth={1.75} className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-text-3" />
            <Input
              aria-label="Chapter name"
              data-testid="edit-chapter"
              className={cn(FIELD, 'h-6 pl-6 text-[11px]')}
              maxLength={CHAPTER_MAX}
              placeholder="Chapter name"
              value={beat.chapter ?? ''}
              onChange={(e) => name(e.target.value)}
            />
          </span>
          {card && (
            <span className="font-mono text-[11px] text-text-3" data-testid="edit-hold">
              {Math.round(cardHold(beat.text) / 1000)} s on screen
            </span>
          )}
          {!card && beat.kind !== 'sitting' && (
            <div className="flex items-center gap-1.5">
              <SecondaryButton
                active={starts}
                className="bg-panel px-2"
                data-testid="edit-start"
                // A start after the end takes the end away with it.
                onClick={() => cutAt({ firstSeq: starts ? undefined : beat.seq[0], lastSeq: lastSeq !== undefined && lastSeq < beat.seq[0] ? undefined : lastSeq })}
              >
                Start here
              </SecondaryButton>
              <SecondaryButton
                active={ends}
                className="bg-panel px-2"
                data-testid="edit-end"
                onClick={() => cutAt({ firstSeq: firstSeq !== undefined && firstSeq > beat.seq[1] ? undefined : firstSeq, lastSeq: ends ? undefined : beat.seq[1] })}
              >
                End here
              </SecondaryButton>
            </div>
          )}
        </div>
        <span className="flex shrink-0 flex-col gap-1">
          {card ? <RemoveCard id={beat.id} acts={acts} /> : <Eyes id={beat.id} hidden={hidden} acts={acts} />}
          {beat.written && <Restore id={beat.id} acts={acts} />}
        </span>
      </div>
    </li>
  );
}

const Rule = () => <span aria-hidden className="h-px flex-1 bg-line-strong" />;

/** Under the picked line, and between any two where the pointer rests. */
const AddCard = memo(function AddCard({ after, acts, resting }: { after: string; acts: Acts; resting?: boolean }) {
  const button = (
    <SecondaryButton
      icon={Plus}
      className={cn('h-[22px] bg-panel', resting && 'pointer-events-none group-hover/gap:pointer-events-auto')}
      tabIndex={resting ? -1 : undefined}
      data-testid={resting ? 'edit-add-between' : 'edit-add'}
      onClick={() => acts.add(after)}
    >
      Add a card
    </SecondaryButton>
  );
  if (!resting) {
    return (
      <li className="flex h-7 items-center gap-2 px-2">
        <Rule />
        {button}
        <Rule />
      </li>
    );
  }
  return (
    <li className="group/gap relative z-10 h-0">
      <span aria-hidden className="absolute inset-x-0 -top-1 h-2" />
      <div className="pointer-events-none absolute inset-x-2 -top-[11px] flex h-[22px] items-center gap-2 opacity-0 group-hover/gap:opacity-100">
        <Rule />
        {button}
        <Rule />
      </div>
    </li>
  );
});

const CutHere = ({ words }: { words: string }) => (
  <li className="flex h-7 items-center gap-2 px-2 text-[11px] text-text-2" data-testid="edit-cut">
    <Scissors aria-hidden strokeWidth={1.75} className="size-3.5 shrink-0" />
    {words}
    <Rule />
  </li>
);

/** Edits of moments the recording no longer has: kept, and thrown away only by hand. */
function NoLongerMatches({ list }: { list: ReturnType<typeof editedLines>['orphans'] }) {
  const rows = list.flatMap(({ id, edit }) => [
    ...(edit.text !== undefined ? [{ id, field: 'text' as const, what: 'Caption', words: edit.text }] : []),
    ...(edit.chapter !== undefined ? [{ id, field: 'chapter' as const, what: 'Chapter', words: edit.chapter }] : []),
    ...(edit.hidden ? [{ id, field: 'hidden' as const, what: 'Hidden', words: 'A moment you hid.' }] : []),
  ]);
  if (rows.length === 0) return null;
  return (
    <div className="shrink-0 border-t border-line px-3 pt-2.5 pb-1.5" data-testid="edit-orphans">
      <Caption>No longer matches, {rows.length}</Caption>
      <p className="mt-1 text-[11px] leading-snug text-text-3">The recording no longer has these moments. Your words are kept here.</p>
      <ul className="mt-1 flex max-h-36 flex-col overflow-y-auto">
        {rows.map(({ id, field, what, words }) => (
          <li key={`${id} ${field}`} className="flex items-start gap-2 py-1 text-xs">
            <span className="w-[52px] shrink-0 text-text-3">{what}</span>
            <span className="min-w-0 flex-1 break-words text-text-2">{words}</span>
            <Tip words="Remove for good">
              <IconKeyButton
                size={26}
                icon={X}
                label="Remove for good"
                className="-my-1 -mr-1.5"
                onClick={() => usePlayer.getState().edit(withBeat(usePlayer.getState().edits, id, { [field]: undefined }))}
              />
            </Tip>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Foot() {
  const count = usePlayer((s) => countEdits(s.edits));
  const [asking, setAsking] = useState(false);
  const sure = asking && count > 0;
  return (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-t border-line pr-2 pl-3 text-[11px] text-text-3" data-testid="edit-foot">
      <span className="min-w-0 flex-1 truncate">{sure ? 'Take every edit off?' : `${count} ${count === 1 ? 'edit' : 'edits'} to this night`}</span>
      {sure && (
        <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
          Keep them
        </Button>
      )}
      <SecondaryButton
        disabled={count === 0}
        className={cn(sure && 'text-danger hover:text-danger')}
        data-testid="edit-reset"
        onClick={() => {
          setAsking(!sure);
          if (sure) usePlayer.getState().edit({ beats: {}, cards: [] });
        }}
      >
        Reset all
      </SecondaryButton>
    </div>
  );
}

/** Where a moment is in the replay: its span, or the row of one that is not told. */
const timeOf = (timeline: Timeline, beat: Beat): number =>
  timeline.spans.find((s) => s.beat.id === beat.id)?.land ?? timeline.frames[Math.min(rowOf(timeline, beat.seq[0]), timeline.frames.length - 1)]?.t ?? 0;

/** The told moment the playhead stands on. */
const standingOn = (timeline: Timeline | null, t: number): string | null => {
  let on: { id: string; land: number } | null = null;
  for (const { beat, land } of timeline?.spans ?? []) if (land <= t && (!on || land >= on.land)) on = { id: beat.id, land };
  return on?.id ?? null;
};

/** A card nobody wrote on goes when its line is left. */
function dropBlank(but?: string): void {
  const { edits, edit } = usePlayer.getState();
  const cards = edits.cards.filter((c) => c.id === but || c.text.trim() !== '' || c.chapter);
  if (cards.length < edits.cards.length) edit({ ...edits, cards });
}

export function EditChapters() {
  const timeline = usePlayer((s) => s.timeline)!;
  const recorded = usePlayer((s) => s.recorded);
  const edits = usePlayer((s) => s.edits);
  const { lines, orphans } = useMemo(() => editedLines(recorded, edits), [recorded, edits]);
  const [picked, setPicked] = useState<{ id: string; focus: boolean } | null>(() => {
    const { timeline: now, t } = usePlayer.getState();
    const id = standingOn(now, t);
    return id === null ? null : { id, focus: false };
  });
  const current = usePlayer((s) => standingOn(s.timeline, s.t));
  /** The last hide toggle pressed, for Shift. */
  const toggled = useRef<string | null>(null);
  /** Set while a press in this list moves the replay itself. */
  const mine = useRef(false);

  const leave = useCallback((next: { id: string; focus: boolean } | null) => {
    dropBlank(next?.id);
    setPicked(next);
  }, []);

  // Playing on, or a jump from anywhere else, leaves the line that was open: the map no longer stands on it.
  useEffect(() => {
    let { seeks } = replaySound();
    const stop = usePlayer.subscribe((now, was) => {
      const jumped = replaySound().seeks !== seeks;
      seeks = replaySound().seeks;
      if (mine.current || !(jumped || (now.playing && !was.playing))) return;
      mine.current = true;
      leave(null);
      mine.current = false;
    });
    return () => {
      stop();
      dropBlank();
    };
  }, [leave]);

  const acts = useMemo<Acts>(() => {
    const own = (act: () => void) => {
      mine.current = true;
      act();
      mine.current = false;
    };
    const stand = (id: string, focus: boolean) => {
      leave({ id, focus });
      const { timeline: now, recorded: beats, edits: made, pause, seek } = usePlayer.getState();
      const line = editedLines(beats, made).lines.find((l) => l.beat.id === id);
      pause();
      if (line && now) seek(timeOf(now, line.beat));
    };
    const change = (make: (edits: SittingEdits) => SittingEdits) => usePlayer.getState().edit(make(usePlayer.getState().edits));
    return {
      pick: (id) => own(() => stand(id, true)),
      hide: (id, range) =>
        own(() => {
          const { recorded: beats, edits: made } = usePlayer.getState();
          const all = editedLines(beats, made).lines;
          const at = all.findIndex((l) => l.beat.id === id);
          const from = range ? all.findIndex((l) => l.beat.id === toggled.current) : -1;
          const hidden = all[at]!.hidden ? undefined : (true as const);
          toggled.current = id;
          change((e) =>
            all
              .slice(Math.min(at, from < 0 ? at : from), Math.max(at, from) + 1)
              .filter((l) => l.beat.kind !== 'card' && !l.cut)
              .reduce((next, l) => withBeat(next, l.beat.id, { hidden }), e),
          );
        }),
      restore: (id) => own(() => change((e) => withBeat(e, id, { text: undefined }))),
      remove: (id) =>
        own(() => {
          change((e) => withoutCard(e, id));
          setPicked((p) => (p?.id === id ? null : p));
        }),
      add: (after) =>
        own(() => {
          const { recorded: beats, edits: made } = usePlayer.getState();
          const under = editedLines(beats, made).lines.find((l) => l.beat.id === after)?.beat;
          if (!under) return;
          const id = `card-${Math.random().toString(36).slice(2, 12)}`;
          const afterSeq = Math.min(under.seq[1], made.trim?.lastSeq ?? Infinity);
          change((e) => ({ ...e, cards: [...e.cards, { id, afterSeq, after, text: '' }] }));
          stand(id, true);
        }),
      change: (next) => own(() => usePlayer.getState().edit(next)),
    };
  }, [leave]);

  /** What a line says of itself that costs a look at the table, once per timeline. */
  const facts = useMemo(() => {
    const land = new Map(timeline.spans.map((s) => [s.beat.id, s.land]));
    return new Map(lines.map(({ beat, cut }) => [beat.id, { t: land.get(beat.id) ?? (cut ? 0 : timeOf(timeline, beat)), label: beat.text ? '' : wordsOf(beat) || labelOf(beat, timeline) }]));
  }, [timeline, lines]);
  const firstKept = lines.findIndex((l) => !l.cut);
  const lastKept = lines.reduce((last, l, i) => (l.cut ? last : i), -1);

  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <NightName />
        <ol className="flex flex-col px-1 py-1.5 [&>li]:shrink-0" aria-label="Moments">
          {lines.map(({ beat, hidden, cut }, i) => {
            const { t, label } = facts.get(beat.id)!;
            const open = !cut && picked?.id === beat.id;
            return [
              i === firstKept && edits.trim?.firstSeq !== undefined && <CutHere key="start" words="The night starts here" />,
              open ? (
                <OpenLine key={`open ${beat.id}`} beat={beat} t={t} label={label} hidden={hidden} focus={picked.focus} acts={acts} />
              ) : (
                <Line key={beat.id} beat={beat} t={t} label={label} hidden={hidden} cut={cut} current={!picked && current === beat.id} acts={acts} />
              ),
              !cut && <AddCard key={`add ${beat.id}`} after={beat.id} acts={acts} resting={!open} />,
              i === lastKept && edits.trim?.lastSeq !== undefined && <CutHere key="end" words="The night ends here" />,
            ];
          })}
        </ol>
      </div>
      <NoLongerMatches list={orphans} />
      <Foot />
    </>
  );
}
