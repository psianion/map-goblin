import { useState } from 'react';
import { journalOf, type JournalEntry, type JournalKicker, type TriggersState } from '@dnd/mechanics/triggers';
import type { Handout, StoryState } from '@dnd/mechanics/story';
import { Caption } from '@dnd/ui';
import { usePortraitUrl } from '../../shell/portrait';
import { closeSheet } from '../../shell/sheets/registry';
import { SheetFrame } from '../../shell/sheets/SheetFrame';
import { useModuleState, useSessionStore } from '../../session/store';
import { HandoutReader } from './HandoutReader';
import { useMarkJournalSeen } from '../triggers/journalActivity';
import { NoteImage } from '../triggers/NoteImage';

const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

const KICKER: Record<JournalKicker, string> = { place: 'Place', person: 'Person', missive: 'Missive', lore: 'Lore' };

function Card({ entry, sceneId }: { entry: JournalEntry; sceneId: string | null }) {
  return (
    <article data-testid="journal-card" className="overflow-hidden rounded-control border border-line bg-panel-2">
      {entry.imageKeys?.map((key) => (
        <NoteImage key={key} sceneId={entry.sceneId ?? sceneId ?? ''} imageKey={key} variant="card" />
      ))}
      <div className="flex flex-col gap-0.5 px-2.5 py-2">
        <Caption>{KICKER[entry.kicker]}</Caption>
        <p className="text-sm font-medium text-text">{entry.title}</p>
        <p className="text-xs whitespace-pre-wrap text-text-2">{entry.body}</p>
        <time className="mt-1 font-mono text-xs text-text-3">{clock(entry.at)}</time>
      </div>
    </article>
  );
}

/** A handout this seat was shown: its picture in small, its name and the time. Pressing it opens the reader. */
function HandoutEntry({ handout, at }: { handout: Handout; at: number }) {
  const [reading, setReading] = useState(false);
  const url = usePortraitUrl(handout.assetId ?? null);
  return (
    <article className="overflow-hidden rounded-control border border-line bg-panel-2" data-testid="journal-handout">
      <button
        type="button"
        className="flex w-full items-start gap-3 px-2.5 py-2 text-left outline-none hover:bg-panel focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        onClick={() => setReading(true)}
      >
        {handout.assetId && (
          <span className="flex h-[68px] w-12 shrink-0 items-center justify-center">
            {url && <img src={url} alt={handout.caption} data-testid="journal-handout-image" className="max-h-full max-w-full object-contain" />}
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <Caption>Handout</Caption>
          <span className="text-sm font-medium break-words text-text">{handout.caption}</span>
          {handout.text && <span className="line-clamp-2 text-xs text-text-2">{handout.text}</span>}
          <time className="font-mono text-xs text-text-3">{clock(at)}</time>
        </span>
      </button>
      {reading && <HandoutReader handout={handout} onClose={() => setReading(false)} />}
    </article>
  );
}

type SharedRow = { id: string; at: number } & ({ title: string } | { handout: Handout });

/** The player's Journal sheet: every card the DM has shared, and the handouts shown to this seat. */
export function JournalSheet() {
  const triggers = useModuleState<TriggersState>('triggers');
  const story = useModuleState<StoryState>('story');
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const entries = triggers ? journalOf(triggers) : [];
  useMarkJournalSeen(entries);
  // Read-alouds arrive as cards in the triggers journal above; handouts and title cards are the story's own.
  const shared = (story?.journal ?? []).flatMap((j): SharedRow[] => {
    if (j.kind === 'title') return [{ id: j.id, at: j.sharedAt, title: j.ref }];
    const h = j.kind === 'handout' ? story?.handouts.find((x) => x.id === j.ref) : undefined;
    return h ? [{ id: j.id, at: j.sharedAt, handout: h }] : [];
  });
  return (
    <SheetFrame title="Journal" onClose={closeSheet} testId="journal-sheet">
      <div className="flex flex-col gap-2.5 px-3 py-2.5" data-testid="journal-feed">
        {entries.length === 0 && shared.length === 0 && (
          <p className="py-6 text-center text-xs text-text-3" data-testid="journal-empty">
            Nothing shared yet. What the world tells you will be kept here.
          </p>
        )}
        {[...entries].reverse().map((c) => (
          <Card key={c.id} entry={c} sceneId={sceneId} />
        ))}
        {[...shared].reverse().map((x) =>
          'handout' in x ? (
            <HandoutEntry key={x.id} handout={x.handout} at={x.at} />
          ) : (
            <article key={x.id} className="rounded-control border border-line bg-panel-2 px-2.5 py-2" data-testid="journal-title">
              <Caption>Title card</Caption>
              <p className="text-sm font-medium text-text">{x.title}</p>
              <time className="font-mono text-xs text-text-3">{clock(x.at)}</time>
            </article>
          ),
        )}
      </div>
    </SheetFrame>
  );
}
