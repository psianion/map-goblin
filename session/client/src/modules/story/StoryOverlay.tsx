import { useState, type ReactNode } from 'react';
import type { Handout, StoryState } from '@dnd/mechanics/story';
import { Button, FloatBox, cn } from '@dnd/ui';
import { useSheet } from '../../shell/sheets/registry';
import { useModuleState, useRole, useSessionStore } from '../../session/store';
import { useReplayCards, useReplaying, useReplaySince } from '../../replay/replaying';
import { HandoutPicture, HandoutReader, HandoutView, HandoutWords } from './HandoutReader';
import { WORDS_UNDER, hasWords, useSides } from './sides';

/**
 * One showing of a handout, full screen or beside the map. On a narrow window it sits under the
 * sheets and the phone bar, so both stay in use.
 */
function Shown({ handout, mode, onHide }: { handout: Handout; mode: 'card' | 'full'; onHide?: () => void }) {
  const hide = onHide && (
    <Button variant="ghost" size="sm" data-testid="story-hide-for-me" onClick={onHide}>
      Hide for me
    </Button>
  );
  if (mode === 'card') return <Beside handout={handout} hide={hide} />;
  return (
    <div className={cn('absolute inset-0 z-40 bg-bg/90 max-sm:z-20', onHide && 'max-sm:pb-14')} data-testid="story-handout" data-mode="full">
      <HandoutView handout={handout} actions={hide} />
    </div>
  );
}

/** The handout itself at the right of the map, clear of the rail, the sheet tabs and an open sheet. */
function Beside({ handout, hide }: { handout: Handout; hide: ReactNode }) {
  const sheet = useSheet() !== null;
  const side = useSides(handout);
  const [reading, setReading] = useState(false);
  const words = hasWords(handout);
  const read = (): void => setReading(true);
  return (
    <div
      className={cn(
        'pointer-events-none absolute z-40 flex items-center max-sm:inset-x-2 max-sm:top-16 max-sm:bottom-16 max-sm:z-20 max-sm:justify-center sm:inset-y-0',
        sheet ? 'sm:right-[25rem] sm:max-w-[min(45vw,calc(100vw-26rem))]' : 'sm:right-20 sm:max-w-[45vw]',
      )}
      data-testid="story-handout"
      data-mode="card"
    >
      <div className="flex max-w-full flex-col items-center gap-2 max-sm:flex-col-reverse">
        {side.assetId === undefined ? (
          <HandoutWords handout={handout} className="pointer-events-auto max-h-[calc(70dvh-3rem)] w-96 max-w-full" />
        ) : (
          <div className={cn('flex w-fit max-w-full flex-col items-center gap-2', words && 'min-w-[18rem]')}>
            <button
              type="button"
              className="pointer-events-auto max-w-full cursor-zoom-in outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              onClick={read}
            >
              <HandoutPicture assetId={side.assetId} alt={handout.caption} className={words ? 'max-h-[calc(50dvh-3rem)]' : 'max-h-[calc(70dvh-3rem)]'} />
            </button>
            {words && <HandoutWords handout={handout} className={cn(WORDS_UNDER, 'pointer-events-auto max-h-[calc(20dvh-0.5rem)]')} />}
          </div>
        )}
        <FloatBox className="pointer-events-auto flex h-10 max-w-full items-center gap-1 py-0 pr-1.5 pl-3">
          <span className="mr-1 min-w-12 truncate text-xs font-medium">{handout.caption}</span>
          {side.turn && (
            <Button variant="ghost" size="sm" data-testid="handout-turn-over" onClick={side.turn}>
              Turn over
            </Button>
          )}
          {hide}
          <Button variant="outline" size="sm" className="max-sm:hidden" data-testid="handout-read-closer" onClick={read}>
            Read closer
          </Button>
        </FloatBox>
      </div>
      {reading && <HandoutReader handout={handout} startTurned={side.onBack} onClose={() => setReading(false)} />}
    </div>
  );
}

/**
 * What the DM shows players (4.3 Story): the handout as a card or full screen, the title card
 * over the map or full screen. Each has Hide for me, which puts it away on this seat at once
 * and tells the server (`story.dismiss`), so a reload or a rejoin does not bring it back. Each
 * showing has its own `shownAt`: the DM showing it again reaches this seat again.
 */
export function StoryOverlay() {
  const role = useRole();
  const story = useModuleState<StoryState>('story');
  const [hidden, setHidden] = useState<{ handout: number | null; title: number | null }>({ handout: null, title: null });
  const shown = story?.shown ?? null;
  const handout = shown ? story?.handouts.find((h) => h.id === shown.handoutId) : undefined;
  // A replay watches the night as the players saw it, from a DM seat, with nothing to put away.
  const replaying = useReplaying();
  // A card shown before the recording began is not part of the night being watched.
  const since = useReplaySince();
  // What the DM's edits of the replay did to a card: new words for a title, null for one hidden. Empty at a live table.
  const cards = useReplayCards();
  if ((role !== 'player' && !replaying) || !story) return null;
  const title = story.titleCard && ((since !== null && story.titleCard.shownAt < since) || cards.get(story.titleCard.shownAt) === null) ? null : story.titleCard;
  const dismiss = (what: 'handout' | 'title', shownAt: number) => {
    setHidden((h) => ({ ...h, [what]: shownAt }));
    useSessionStore.getState().sendCommand('story', 'dismiss', { what, shownAt });
  };

  return (
    <>
      {handout && shown && cards.get(shown.shownAt) !== null && hidden.handout !== shown.shownAt && (since === null || shown.shownAt >= since) && (
        // Keyed by the showing: the next one starts on its front, with no reader left open.
        <Shown key={shown.shownAt} handout={handout} mode={shown.mode} onHide={replaying ? undefined : () => dismiss('handout', shown.shownAt)} />
      )}
      {title && hidden.title !== title.shownAt && (
        <div
          className={cn('absolute z-40 flex items-center justify-center', title.mode === 'full' ? 'inset-0 bg-bg' : 'inset-x-0 top-1/3')}
          data-testid="story-title-card"
          data-mode={title.mode}
        >
          <div className="flex flex-col items-center gap-3">
            <h2 className="text-center text-3xl font-medium text-text">{cards.get(title.shownAt) ?? title.text}</h2>
            {!replaying && (
              <Button variant="ghost" size="sm" data-testid="story-title-hide-for-me" onClick={() => dismiss('title', title.shownAt)}>
                Hide for me
              </Button>
            )}
          </div>
        </div>
      )}
    </>
  );
}
