import { memo, useCallback, useEffect, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
  FloatBox,
  IconKeyButton,
  LoadingScreen,
  PrimaryButton,
  SecondaryButton,
  Seg,
  Separator,
  cn,
} from '@dnd/ui';
import { Bookmark, ChevronDown, LocateFixed, Pause, Play, ScrollText, Share2, Volume2, VolumeX } from '@dnd/ui/icons';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { setSoundSettings, useSoundSettings } from '../modules/sound/settings';
import { StoryOverlay } from '../modules/story/StoryOverlay';
import { GameRenderer } from '../renderer/GameRenderer';
import { UnderCurtain } from '../renderer/curtain/UnderCurtain';
import { ChaptersSheet } from '../replay/ChaptersSheet';
import { chapterFrom, momentsOf } from '../replay/chapters';
import { clock } from '../replay/clock';
import { startDirector, useDirector } from '../replay/director';
import { EndCard } from '../replay/EndCard';
import { usePlayer, type ReplaySpeed, type ReplayStatus } from '../replay/player';
import { RouteLayer } from '../replay/RouteLayer';
import { ShareSheet } from '../replay/ShareSheet';
import { ran, replayPath, sittingDate } from '../replay/sittings';
import { Story } from '../replay/Story';
import { Tip } from '../replay/Tip';
import { useMoments } from '../replay/useMoments';
import { navigate } from '../router';
import { useSessionStore } from '../session/store';
import { CombatBar } from '../shell/combat/CombatBar';
import { useMapLayers } from '../shell/mapLayers';
import { MarksLayer } from '../shell/marks/MarksLayer';
import { SheetHost } from '../shell/sheets/SheetHost';
import { closeSheet, openSheetNow, registerSheet, toggleSheet, useSheet } from '../shell/sheets/registry';
import { ZoomControls } from '../shell/ZoomControls';
// The Log sheet, and the sheets beside it.
import '../shell/sheets';

registerSheet({ id: 'chapters', Component: ChaptersSheet, roles: ['dm'] });
registerSheet({ id: 'share', Component: ShareSheet, roles: ['dm'] });

const SPEEDS: { value: string; label: string; testId: string }[] = [
  { value: '1', label: '1×', testId: 'replay-speed-1' },
  { value: '2', label: '2×', testId: 'replay-speed-2' },
  { value: '4', label: '4×', testId: 'replay-speed-4' },
];

const VIEWS = [
  { value: 'players', label: "Players' view", testId: 'replay-view-players' },
  { value: 'dm', label: "DM's view", testId: 'replay-view-dm' },
];

/** The page's word for each state it cannot play from: what happened, and what to do. */
const STATES: Record<Exclude<ReplayStatus, 'idle' | 'loading' | 'ready'>, { title: string; text: string; retry: boolean }> = {
  'no-record': {
    title: 'Nothing was recorded at this table',
    text: 'A table records from the moment it opens. Pick another recording from the host page.',
    retry: false,
  },
  'not-yours': {
    title: 'This browser holds no DM pass for this recording',
    text: 'Open the host page as the DM first, then follow this link again.',
    retry: false,
  },
  unreachable: {
    title: "The table's server did not answer",
    text: 'Check that it is running, then try again.',
    retry: true,
  },
  'map-failed': {
    title: 'The map for this recording would not load',
    text: 'Try again. If it keeps failing, the map may be gone from the server.',
    retry: true,
  },
  gone: {
    title: 'This link does not open a night',
    text: 'It may have been stopped. Ask your DM for a new one.',
    retry: false,
  },
};

function StateCard({ state, shared, onRetry }: { state: keyof typeof STATES; shared: boolean; onRetry: () => void }) {
  const { title, text, retry } = STATES[state];
  return (
    <div className="flex h-full items-center justify-center bg-bg p-4 text-text" data-page="replay" data-testid="replay-state" data-state={state}>
      <FloatBox className="flex w-full max-w-sm flex-col gap-3 p-5">
        <h1 className="text-base font-medium text-text">{title}</h1>
        <p className="text-sm text-text-2">{text}</p>
        <div className="flex gap-2">
          {retry && <PrimaryButton onClick={onRetry}>Try again</PrimaryButton>}
          {!shared && (
            <Button variant="outline" size="sm" onClick={() => navigate('/host')}>
              Host page
            </Button>
          )}
        </div>
      </FloatBox>
    </div>
  );
}

/** The page's own controls sit over whatever the night shows (a title card, a handout: 40), and under menus (50). */
const CONTROLS = 'z-[45]';

const CHIP = 'shrink-0 rounded-pill border border-line text-xs text-text-2';

/** The night on screen; with several in the record, a list to change it. */
function DateChip() {
  // The day the sitting began: the session row can be days older than the night played on it.
  const startedAt = usePlayer((s) => s.timeline?.rows[s.timeline.first]?.at ?? null);
  const sittings = usePlayer((s) => s.sittings);
  const sitting = usePlayer((s) => s.sitting);
  const sessionId = usePlayer((s) => s.session?.id);
  if (startedAt === null) return null;
  const date = new Date(startedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  if (sittings.length < 2 || !sitting || !sessionId) {
    return (
      <span className={cn(CHIP, 'px-2.5 py-0.5')} data-testid="replay-date">
        {date}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          CHIP,
          'inline-flex items-center gap-1 py-0.5 pr-1.5 pl-2.5 outline-none hover:bg-panel-2 hover:text-text focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus data-[popup-open]:bg-panel-2 data-[popup-open]:text-text',
        )}
        data-testid="replay-date"
      >
        {date}
        <ChevronDown aria-hidden strokeWidth={1.75} className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuGroup>
          <DropdownMenuLabel>Sittings</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuRadioGroup value={sitting.n} onValueChange={(n) => n !== sitting.n && navigate(replayPath(sessionId, n as number))}>
          {[...sittings].reverse().map((s) => (
            <DropdownMenuRadioItem
              key={s.n}
              value={s.n}
              data-testid="replay-sitting"
              className="gap-2 pr-2 pl-7 [&>[data-slot=dropdown-menu-radio-item-indicator]]:right-auto [&>[data-slot=dropdown-menu-radio-item-indicator]]:left-2"
            >
              {sittingDate(s.firstAt)}
              <span className="ml-auto font-mono text-[11px] text-text-3">{ran(s.playedMs)}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Top left: the night's own name, else the scene on screen, and the night it was played. */
function ReplayTitle() {
  const title = usePlayer((s) => s.edits.title);
  const name = useSessionStore((s) => {
    const session = s.session;
    return session?.scenes.find((sc) => sc.id === session.activeSceneId)?.name ?? null;
  });
  return (
    <FloatBox className={cn('absolute top-3 left-3 flex h-11 max-w-[calc(100%-1.5rem)] items-center gap-2 py-0 pr-2 pl-3 sm:max-w-md', CONTROLS)} data-chrome data-testid="replay-title">
      <span className="min-w-0 truncate text-sm font-medium text-text" data-testid="replay-scene">
        {title || name || 'Unnamed scene'}
      </span>
      <DateChip />
    </FloatBox>
  );
}

/**
 * Top right: whose eyes the map is drawn for, the Chapters, the Log, Share, and the zoom. A shared
 * night has the Chapters and the zoom alone, and the players' cut has one pair of eyes.
 */
function ReplayTopRight() {
  const asPlayers = useAsPlayers((s) => s.on);
  const sheet = useSheet()?.id;
  const shared = usePlayer((s) => s.shared !== null);
  const cut = usePlayer((s) => s.cut === 'on');
  const shareable = usePlayer((s) => s.sitting !== null);
  return (
    // The DM's five words fit a phone without their icons.
    <FloatBox className={cn('absolute top-3 right-3 flex h-11 items-center gap-1 px-1.5 py-0 max-sm:top-16', !shared && 'max-sm:[&_svg]:hidden', CONTROLS)} data-chrome data-testid="replay-bar">
      {!shared && (
        <>
          <Seg
            aria-label="Whose view"
            options={VIEWS}
            // Neither, while the players' cut plays: it is nobody's view of the night but theirs.
            value={cut ? '' : asPlayers ? 'players' : 'dm'}
            disabled={cut}

            onValueChange={(v) => useAsPlayers.getState().set(v === 'players')}
          />
          <Separator orientation="vertical" className="mx-1 h-5" />
        </>
      )}
      <SecondaryButton icon={Bookmark} active={sheet === 'chapters'} data-testid="replay-chapters" onClick={() => toggleSheet('chapters')}>
        Chapters
      </SecondaryButton>
      {!shared && (
        <SecondaryButton icon={ScrollText} active={sheet === 'log'} data-testid="replay-log" onClick={() => toggleSheet('log')}>
          Log
        </SecondaryButton>
      )}
      {!shared && shareable && (
        <SecondaryButton icon={Share2} active={sheet === 'share'} data-testid="replay-share" onClick={() => toggleSheet('share')}>
          Share
        </SecondaryButton>
      )}
      <Separator orientation="vertical" className="mx-1 h-5 max-sm:hidden" />
      <ZoomControls className="max-sm:hidden" />
    </FloatBox>
  );
}

/** A tall mark per chapter, a short tick per smaller moment, each with its sentence and time. */
const Marks = memo(function Marks({ duration }: { duration: number }) {
  return useMoments().map(({ beat, t, text }) => (
    <Tip
      key={beat.id}
      words={
        <>
          <span className="max-w-[60ch] truncate leading-normal">{text}</span>
          <span className="font-mono">{clock(t)}</span>
        </>
      }
    >
      <button
        type="button"
        aria-label={`${text} ${clock(t)}`}
        data-testid="replay-mark"
        data-at={t}
        data-chapter={beat.weight === 3 || undefined}
        className="absolute inset-y-0 w-[7px] -translate-x-1/2 cursor-pointer rounded-key outline-none focus-visible:outline-2 focus-visible:outline-focus"
        style={{ left: `${(t / duration) * 100}%` }}
        onClick={() => usePlayer.getState().seek(t)}
      >
        <span className={cn('absolute left-1/2 -translate-x-1/2', beat.weight === 3 ? 'inset-y-1 w-0.5 bg-text-2' : 'inset-y-3 w-px bg-text-3')} />
      </button>
    </Tip>
  ));
});

/** The scrubber: the night's moments along a line, and the playhead. */
function Scrubber() {
  const timeline = usePlayer((s) => s.timeline)!;
  const t = usePlayer((s) => s.t);
  const track = useRef<HTMLDivElement>(null);
  const duration = Math.max(timeline.duration, 1);

  const seekAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    usePlayer.getState().seek(((e.clientX - box.left) / box.width) * timeline.duration);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // With Shift they are the chapters' keys.
    if (e.shiftKey) return;
    const by = e.key === 'ArrowRight' ? 5000 : e.key === 'ArrowLeft' ? -5000 : 0;
    if (!by) return;
    e.preventDefault();
    usePlayer.getState().seek(usePlayer.getState().t + by);
  };

  const at = `${(t / duration) * 100}%`;
  return (
    <div
      ref={track}
      className="relative h-8 min-w-0 flex-1 cursor-pointer touch-none max-sm:order-first max-sm:basis-full"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        // A press on a mark goes to its moment, and a drag from it scrubs like any other.
        const mark = (e.target as HTMLElement).closest<HTMLElement>('[data-at]');
        if (mark) usePlayer.getState().seek(Number(mark.dataset.at));
        else seekAt(e);
      }}
      onPointerMove={(e) => {
        // A press trembles; only a move that leaves the spot scrubs.
        if (e.currentTarget.hasPointerCapture(e.pointerId) && (e.movementX !== 0 || e.movementY !== 0)) seekAt(e);
      }}
    >
      <div
        role="slider"
        tabIndex={0}
        aria-label="Playback position"
        aria-valuemin={0}
        aria-valuemax={Math.round(timeline.duration / 1000)}
        aria-valuenow={Math.round(t / 1000)}
        aria-valuetext={`${clock(t)} of ${clock(timeline.duration)}`}
        data-testid="replay-scrubber"
        className="absolute inset-0 rounded-control outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
        onKeyDown={onKey}
      />
      <span aria-hidden className="pointer-events-none absolute inset-x-0 top-1/2 h-px bg-line" />
      <Marks duration={duration} />
      <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-pill bg-ink" style={{ left: at }} />
    </div>
  );
}

/** Mute: this browser's own sound setting, the same one the table has. */
function Mute() {
  const { muted } = useSoundSettings();
  const label = muted ? 'Unmute' : 'Mute';
  return (
    <Tip words={label}>
      <IconKeyButton
        size={28}
        icon={muted ? VolumeX : Volume2}
        label={label}
        className="max-sm:order-3"
        data-testid="replay-mute"
        onClick={() => setSoundSettings({ muted: !muted })}
      />
    </Tip>
  );
}

/** Along the bottom: Play, the speed, the scrubber, the time, Follow and Mute. Two rows on a phone. */
function FilmStrip() {
  const playing = usePlayer((s) => s.playing);
  const speed = usePlayer((s) => s.speed);
  const t = usePlayer((s) => s.t);
  const duration = usePlayer((s) => s.timeline?.duration ?? 0);
  const following = useDirector((s) => s.following);
  const { play, pause, setSpeed } = usePlayer.getState();
  return (
    <div
      className={cn(
        'absolute inset-x-0 bottom-0 flex h-16 items-center gap-3 border-t border-line bg-panel px-3 max-sm:h-[92px] max-sm:flex-wrap max-sm:content-center max-sm:gap-y-1.5',
        CONTROLS,
      )}
      data-testid="replay-strip"
      data-chrome
    >
      <Tip words={playing ? 'Pause' : 'Play'}>
        <IconKeyButton
          size={36}
          icon={playing ? Pause : Play}
          label={playing ? 'Pause' : 'Play'}
          data-testid="replay-play"
          disabled={duration === 0}
          onClick={playing ? pause : play}
        />
      </Tip>
      <Seg aria-label="Speed" options={SPEEDS} value={String(speed)} onValueChange={(v) => setSpeed(Number(v) as ReplaySpeed)} />
      <Scrubber />
      <span className="shrink-0 font-mono text-xs whitespace-nowrap text-text-2 tabular-nums max-sm:order-2 max-sm:ml-auto" data-testid="replay-time">
        {clock(t)} <span className="text-text-3">/ {clock(duration)}</span>
      </span>
      {!following && (
        <PrimaryButton className="max-sm:order-1" data-testid="replay-follow" onClick={() => useDirector.setState({ following: true })}>
          <LocateFixed aria-hidden strokeWidth={1.75} className="size-3.5" />
          Follow
        </PrimaryButton>
      )}
      <Mute />
    </div>
  );
}

/** Space plays and pauses, unless a field or a button has the key; Shift and an arrow go a chapter on or back. */
function useReplayKeys(): void {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
        const { timeline, t, seek } = usePlayer.getState();
        if (!timeline) return;
        e.preventDefault();
        const chapter = chapterFrom(momentsOf(timeline), t, e.key === 'ArrowRight' ? 1 : -1);
        if (chapter) seek(chapter.t);
        return;
      }
      if (e.code !== 'Space' || e.repeat) return;
      if (target?.closest('input, textarea, select, button, [contenteditable="true"]')) return;
      e.preventDefault();
      const { playing, play, pause } = usePlayer.getState();
      if (playing) pause();
      else play();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The table as it was, drawn by the live table's own renderer and layers, told as a story over the strip. */
function ReplayTable() {
  useMapLayers('dm');
  useReplayKeys();
  useEffect(() => startDirector(), []);
  const ended = usePlayer((s) => s.ended);
  return (
    <div data-page="replay" className="relative h-full bg-bg text-text">
      <main className="absolute inset-x-0 top-0 bottom-16 max-sm:bottom-[92px]">
        <div className="absolute inset-0">
          <GameRenderer />
          <UnderCurtain>
            {ended && <RouteLayer />}
            <MarksLayer />
          </UnderCurtain>
        </div>
        <ReplayTitle />
        <ReplayTopRight />
        <CombatBar />
        <StoryOverlay />
        <Story />
        {ended && <EndCard />}
      </main>
      {/* The sheets end above the table's dock; on a phone the strip is 28 px taller than that. */}
      <div className={cn('pointer-events-none absolute inset-0 max-sm:bottom-7 [&>*]:pointer-events-auto', CONTROLS)} data-testid="replay-sheets">
        <SheetHost />
      </div>
      <FilmStrip />
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="relative h-full bg-bg">{children}</div>;
}

/**
 * Session replay (plan §5.4): `/replay/<sessionId>?sitting=<n>`, DM only. One evening of a
 * recorded session (the latest when none is named) played on the table screen, paused on its
 * first moment until Play. `/watch/<key>` is the same page for a night the DM shared: the players'
 * cut, for anybody, with none of the DM's controls.
 */
export default function Replay({ sessionId, sitting, shareKey }: { sessionId: string; sitting?: number; shareKey?: undefined } | { shareKey: string; sessionId?: undefined; sitting?: undefined }) {
  const status = usePlayer((s) => s.status);
  const found = usePlayer((s) => s.timeline !== null);

  const load = useCallback(() => {
    const { load: open, loadShared } = usePlayer.getState();
    void (shareKey === undefined ? open(sessionId, sitting) : loadShared(shareKey));
  }, [sessionId, sitting, shareKey]);

  useEffect(() => {
    load();
    return () => {
      usePlayer.getState().unload();
      if (['chapters', 'share'].includes(openSheetNow()?.id ?? '')) closeSheet();
    };
  }, [load]);

  if (status === 'ready') return <ReplayTable />;
  if (status === 'idle' || status === 'loading') {
    return (
      <Shell>
        <LoadingScreen title={shareKey === undefined ? 'Opening the recording' : 'Opening the night'} steps={['Reading the record', 'Loading the map']} current={found ? 1 : 0} />
      </Shell>
    );
  }
  return <StateCard state={status} shared={shareKey !== undefined} onRetry={load} />;
}
