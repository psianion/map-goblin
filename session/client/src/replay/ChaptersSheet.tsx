// The Chapters sheet: every chapter and smaller moment of the evening with its time. A click goes
// there; Edit turns the sheet into the editor in place. The replay page registers it, so the live
// table never has it.

import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FloatBox, IconKeyButton, PanelHeader, SecondaryButton, Switch, cn } from '@dnd/ui';
import { Check, ChevronRight, X } from '@dnd/ui/icons';
import { foldRepeats } from '../shell/foldRepeats';
import { closeSheet } from '../shell/sheets/registry';
import { codesOf, momentAt, repeatOf, type Moment } from './chapters';
import { clock } from './clock';
import { EditChapters } from './EditChapters';
import { theirs, usePlayer } from './player';
import { saveNow, useSaved } from './saveEdits';
import { Tip } from './Tip';
import { useMoments } from './useMoments';


const LINE =
  'flex w-full gap-2 rounded-control px-2 py-1 text-left text-xs text-text-2 outline-none hover:bg-panel-2 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-focus';

/** Keeps the line being told in view. */
function useInView(current: boolean) {
  const line = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (current) line.current?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  return line;
}

function ChapterLine({ moment, current }: { moment: Moment; current: boolean }) {
  const { beat, t, text } = moment;
  const line = useInView(current);
  return (
    <li>
      <button
        ref={line}
        type="button"
        aria-current={current || undefined}
        data-testid="chapter"
        className={cn(LINE, beat.weight === 3 && 'font-medium text-text', current && 'bg-panel-3')}
        onClick={() => usePlayer.getState().seek(t)}
      >
        <time className="w-8 shrink-0 font-mono font-normal text-text-3">{clock(t)}</time>
        <span className="min-w-0 flex-1 break-words">
          {text}
          {beat.kind === 'read-aloud' && <span className="mt-0.5 block font-normal whitespace-pre-wrap text-text-2">{beat.facts.body}</span>}
        </span>
        {codesOf(beat).map((code) => (
          <span key={code} className="h-fit shrink-0 rounded-key border border-line-strong px-1 py-0.5 font-mono text-[10px] leading-none font-normal text-text-2">
            {code}
          </span>
        ))}
      </button>
    </li>
  );
}

/** The same player's repeats of the roll above, on one line; opened, each goes to its own moment. */
function Repeats({ repeats, current, children }: { repeats: Moment[]; current: Moment | null; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  // Closed, this line stands for the one being told.
  const here = !open && current !== null && repeats.includes(current);
  const line = useInView(here);
  const last = repeats.at(-1)!.beat;
  if (last.kind !== 'roll') return null;
  const { who, title, formula, total } = last.facts;
  return (
    <li>
      <button ref={line} type="button" aria-expanded={open} aria-current={here || undefined} data-testid="chapter-repeats" className={cn(LINE, here && 'bg-panel-3')} onClick={() => setOpen(!open)}>
        <time className="w-8 shrink-0 font-mono text-text-3">{clock(repeats[0]!.t)}</time>
        <ChevronRight aria-hidden strokeWidth={1.75} className={cn('mt-px size-3.5 shrink-0', open && 'rotate-90')} />
        <span className="min-w-0 flex-1 break-words">
          {who} rolled {title ?? formula} <span className="font-mono font-semibold text-text">×{repeats.length}</span>, last {total}
        </span>
      </button>
      {open && <ol className="ml-3 flex flex-col border-l border-line pl-1">{children}</ol>}
    </li>
  );
}

/** Whether the edits are on the server. */
function Saved() {
  const state = useSaved((s) => s.state);
  if (state === 'failed') {
    return (
      <SecondaryButton className="text-danger hover:text-danger" data-testid="edit-save-again" onClick={() => void saveNow()}>
        Not saved, try again
      </SecondaryButton>
    );
  }
  return (
    <span role="status" className="flex items-center gap-1 text-[11px] text-text-3" data-testid="edit-saved">
      {state === 'saved' && (
        <>
          <Check aria-hidden strokeWidth={1.75} className="size-3.5" />
          Saved
        </>
      )}
    </span>
  );
}

function Reading() {
  const moments = useMoments();
  const current = usePlayer((s) => momentAt(moments, s.t));
  const rows = useMemo(() => foldRepeats(moments, repeatOf), [moments]);
  const line = (m: Moment) => <ChapterLine key={m.beat.id} moment={m} current={m === current} />;
  return (
    <ol className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1 py-1.5">
      {moments.length === 0 && <li className="px-2 py-1 text-xs text-text-3">Nothing happened in this sitting.</li>}
      {rows.map(({ item, repeats }) => (
        <Fragment key={item.beat.id}>
          {line(item)}
          {repeats.length > 0 && (
            <Repeats repeats={repeats} current={current}>
              {repeats.map(line)}
            </Repeats>
          )}
        </Fragment>
      ))}
    </ol>
  );
}

export function ChaptersSheet() {
  const [editing, setEditing] = useState(false);
  // An older server names no sittings, and one where nothing happened has nothing to edit. The
  // players' cut is watched, not edited.
  const editable = usePlayer((s) => s.sitting !== null && s.recorded.length > 0 && !theirs(s));
  return (
    // Its own frame: the live sheets' one makes room for the dock, which a replay has not got.
    <FloatBox
      className="absolute top-16 right-16 bottom-20 z-30 flex w-80 flex-col overflow-hidden p-0 max-sm:right-2 max-sm:left-2 max-sm:w-auto"
      data-testid="chapters-sheet"
      data-chrome
      data-sheet
      role="complementary"
      aria-label="Chapters"
    >
      <PanelHeader title="Chapters">
        <div className="flex items-center gap-2">
          {editing && editable && <Saved />}
          {editable && (
            <label className="flex items-center gap-1.5 text-[11px] text-text-2">
              Edit
              <Switch
                aria-label="Edit"
                data-testid="edit-switch"
                checked={editing}
                onCheckedChange={(on) => {
                  if (on) usePlayer.getState().pause();
                  setEditing(on);
                }}
              />
            </label>
          )}
          <Tip words="Close Chapters">
            <IconKeyButton size={26} icon={X} label="Close Chapters" onClick={closeSheet} />
          </Tip>
        </div>
      </PanelHeader>
      {editing && editable ? <EditChapters /> : <Reading />}
    </FloatBox>
  );
}
