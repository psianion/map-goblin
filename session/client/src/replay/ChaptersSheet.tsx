// The Chapters sheet: every chapter and smaller moment of the evening with its time. A click goes
// there. The replay page registers it, so the live table never has it.

import { useEffect, useRef } from 'react';
import { FloatBox, IconKeyButton, PanelHeader, cn } from '@dnd/ui';
import { X } from '@dnd/ui/icons';
import { closeSheet } from '../shell/sheets/registry';
import { momentAt, type Moment } from './chapters';
import { clock } from './clock';
import { usePlayer } from './player';
import { Tip } from './Tip';
import { useMoments } from './useMoments';

/** The area codes a moment is about, for rooms the map only numbers. */
const codesOf = ({ beat }: Moment): string[] => {
  const facts = beat.facts as { rooms?: { code?: string }[]; room?: { code?: string } };
  const rooms = facts.rooms ?? (facts.room ? [facts.room] : []);
  return rooms.flatMap((r) => (r.code ? [r.code] : []));
};

function ChapterLine({ moment, current }: { moment: Moment; current: boolean }) {
  const { beat, index, t, text } = moment;
  const line = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (current) line.current?.scrollIntoView?.({ block: 'nearest' });
  }, [current]);
  return (
    <li>
      <button
        ref={line}
        type="button"
        aria-current={current || undefined}
        data-testid="chapter"
        className={cn(
          'flex w-full gap-2 rounded-control px-2 py-1 text-left text-xs text-text-2 outline-none hover:bg-panel-2 focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-focus',
          beat.weight === 3 && 'font-medium text-text',
          current && 'bg-panel-3',
        )}
        onClick={() => usePlayer.getState().seekRow(index)}
      >
        <time className="w-8 shrink-0 font-mono font-normal text-text-3">{clock(t)}</time>
        <span className="min-w-0 flex-1 break-words">
          {text}
          {beat.kind === 'read-aloud' && <span className="mt-0.5 block font-normal whitespace-pre-wrap text-text-2">{beat.facts.body}</span>}
        </span>
        {codesOf(moment).map((code) => (
          <span key={code} className="h-fit shrink-0 rounded-key border border-line-strong px-1 py-0.5 font-mono text-[10px] leading-none font-normal text-text-2">
            {code}
          </span>
        ))}
      </button>
    </li>
  );
}

export function ChaptersSheet() {
  const moments = useMoments();
  const current = usePlayer((s) => momentAt(moments, s.index));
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
        <Tip words="Close Chapters">
          <IconKeyButton size={26} icon={X} label="Close Chapters" onClick={closeSheet} />
        </Tip>
      </PanelHeader>
      <ol className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1 py-1.5">
        {moments.length === 0 && <li className="px-2 py-1 text-xs text-text-3">Nothing happened in this sitting.</li>}
        {moments.map((m) => (
          <ChapterLine key={m.beat.id} moment={m} current={m === current} />
        ))}
      </ol>
    </FloatBox>
  );
}
