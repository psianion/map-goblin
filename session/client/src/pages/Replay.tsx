import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Button, FloatBox, IconKeyButton, LoadingScreen, PrimaryButton, SecondaryButton, Seg, Separator } from '@dnd/ui';
import { Pause, Play, ScrollText } from '@dnd/ui/icons';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { StoryOverlay } from '../modules/story/StoryOverlay';
import { GameRenderer } from '../renderer/GameRenderer';
import { UnderCurtain } from '../renderer/curtain/UnderCurtain';
import { usePlayer, type ReplaySpeed, type ReplayStatus } from '../replay/player';
import { landmarks } from '../replay/timeline';
import { navigate } from '../router';
import { useSessionStore } from '../session/store';
import { CombatBar } from '../shell/combat/CombatBar';
import { useMapLayers } from '../shell/mapLayers';
import { MarksLayer } from '../shell/marks/MarksLayer';
import { SheetHost } from '../shell/sheets/SheetHost';
import { toggleSheet, useSheet } from '../shell/sheets/registry';
import { ZoomControls } from '../shell/ZoomControls';
// The Log sheet, and the sheets beside it.
import '../shell/sheets';

/** `m:ss`, minutes uncapped. */
const clock = (ms: number): string => {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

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
};

function StateCard({ state, onRetry }: { state: keyof typeof STATES; onRetry: () => void }) {
  const { title, text, retry } = STATES[state];
  return (
    <div className="flex h-full items-center justify-center bg-bg p-4 text-text" data-page="replay" data-testid="replay-state" data-state={state}>
      <FloatBox className="flex w-full max-w-sm flex-col gap-3 p-5">
        <h1 className="text-base font-medium text-text">{title}</h1>
        <p className="text-sm text-text-2">{text}</p>
        <div className="flex gap-2">
          {retry && <PrimaryButton onClick={onRetry}>Try again</PrimaryButton>}
          <Button variant="outline" size="sm" onClick={() => navigate('/host')}>
            Host page
          </Button>
        </div>
      </FloatBox>
    </div>
  );
}

/** Top left: the scene on screen and the night it was played. */
function ReplayTitle() {
  const name = useSessionStore((s) => {
    const session = s.session;
    return session?.scenes.find((sc) => sc.id === session.activeSceneId)?.name ?? null;
  });
  // The day the record began: the session row can be days older than the night played on it.
  const startedAt = usePlayer((s) => s.timeline?.rows[0]?.at ?? null);
  return (
    <FloatBox className="absolute top-3 left-3 z-20 flex h-11 max-w-[calc(100%-1.5rem)] items-center gap-2 py-0 pr-2 pl-3 sm:max-w-md" data-chrome>
      <span className="min-w-0 truncate text-sm font-medium text-text" data-testid="replay-scene">
        {name || 'Unnamed scene'}
      </span>
      {startedAt !== null && (
        <span className="shrink-0 rounded-pill border border-line px-2.5 py-0.5 text-xs text-text-2" data-testid="replay-date">
          {new Date(startedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}
        </span>
      )}
    </FloatBox>
  );
}

/** Top right: whose eyes the map is drawn for, the Log, and the zoom. */
function ReplayTopRight() {
  const asPlayers = useAsPlayers((s) => s.on);
  const logOpen = useSheet()?.id === 'log';
  return (
    <FloatBox className="absolute top-3 right-3 z-20 flex h-11 items-center gap-1 px-1.5 py-0 max-sm:top-16" data-chrome>
      <Seg
        aria-label="Whose view"
        options={VIEWS}
        value={asPlayers ? 'players' : 'dm'}
        onValueChange={(v) => useAsPlayers.getState().set(v === 'players')}
      />
      <Separator orientation="vertical" className="mx-1 h-5" />
      <SecondaryButton icon={ScrollText} active={logOpen} data-testid="replay-log" onClick={() => toggleSheet('log')}>
        Log
      </SecondaryButton>
      <Separator orientation="vertical" className="mx-1 h-5 max-sm:hidden" />
      <ZoomControls className="max-sm:hidden" />
    </FloatBox>
  );
}

/** The scrubber: a tick per row, taller ones where the night turned, and the playhead. */
function Scrubber() {
  const timeline = usePlayer((s) => s.timeline)!;
  const t = usePlayer((s) => s.t);
  const track = useRef<HTMLDivElement>(null);
  const duration = Math.max(timeline.duration, 1);
  const ticks = useMemo(() => {
    const tall = new Set(landmarks(timeline));
    const at = (i: number) => ((timeline.frames[i]!.t / duration) * 1000).toFixed(1);
    let short = '';
    let long = '';
    timeline.frames.forEach((_, i) => {
      if (tall.has(i)) long += `M${at(i)} 4V28`;
      else short += `M${at(i)} 12V20`;
    });
    return { short, long };
  }, [timeline, duration]);

  const seekAt = (e: PointerEvent<HTMLDivElement>) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    usePlayer.getState().seek(((e.clientX - box.left) / box.width) * timeline.duration);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const by = e.key === 'ArrowRight' ? 5000 : e.key === 'ArrowLeft' ? -5000 : 0;
    if (!by) return;
    e.preventDefault();
    usePlayer.getState().seek(usePlayer.getState().t + by);
  };

  const at = `${(t / duration) * 100}%`;
  return (
    <div
      ref={track}
      role="slider"
      tabIndex={0}
      aria-label="Playback position"
      aria-valuemin={0}
      aria-valuemax={Math.round(timeline.duration / 1000)}
      aria-valuenow={Math.round(t / 1000)}
      aria-valuetext={`${clock(t)} of ${clock(timeline.duration)}`}
      data-testid="replay-scrubber"
      className="relative h-8 min-w-0 flex-1 cursor-pointer touch-none rounded-control outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        seekAt(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) seekAt(e);
      }}
      onKeyDown={onKey}
    >
      <svg aria-hidden viewBox="0 0 1000 32" preserveAspectRatio="none" className="absolute inset-0 size-full">
        <line x1="0" y1="16" x2="1000" y2="16" className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <path d={ticks.short} className="stroke-text-3" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <path d={ticks.long} className="stroke-text-2" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      </svg>
      <span aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-pill bg-ink" style={{ left: at }} />
    </div>
  );
}

/** Along the bottom: Play, the speed, the scrubber, the time. */
function FilmStrip() {
  const playing = usePlayer((s) => s.playing);
  const speed = usePlayer((s) => s.speed);
  const t = usePlayer((s) => s.t);
  const duration = usePlayer((s) => s.timeline?.duration ?? 0);
  const { play, pause, setSpeed } = usePlayer.getState();
  return (
    <div
      className="absolute inset-x-0 bottom-0 z-20 flex h-16 items-center gap-3 border-t border-line bg-panel px-3"
      data-testid="replay-strip"
      data-chrome
    >
      <IconKeyButton
        size={36}
        icon={playing ? Pause : Play}
        label={playing ? 'Pause' : 'Play'}
        data-testid="replay-play"
        onClick={playing ? pause : play}
      />
      <Seg aria-label="Speed" options={SPEEDS} value={String(speed)} onValueChange={(v) => setSpeed(Number(v) as ReplaySpeed)} />
      <Scrubber />
      <span className="shrink-0 font-mono text-xs whitespace-nowrap text-text-2 tabular-nums" data-testid="replay-time">
        {clock(t)} <span className="text-text-3">/ {clock(duration)}</span>
      </span>
    </div>
  );
}

/** Space plays and pauses, unless a field or a button has the key. */
function useSpaceToggles(): void {
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat) return;
      const target = e.target as HTMLElement | null;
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

/** The table as it was, drawn by the live table's own renderer and layers, with the strip under it. */
function ReplayTable() {
  useMapLayers('dm');
  useSpaceToggles();
  return (
    <div data-page="replay" className="relative h-full bg-bg text-text">
      <main className="absolute inset-x-0 top-0 bottom-16">
        <div className="absolute inset-0">
          <GameRenderer />
          <UnderCurtain>
            <MarksLayer />
          </UnderCurtain>
        </div>
        <ReplayTitle />
        <ReplayTopRight />
        <CombatBar />
        <StoryOverlay />
      </main>
      <SheetHost />
      <FilmStrip />
    </div>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="relative h-full bg-bg">{children}</div>;
}

/**
 * Session replay (plan §5.4): `/replay/<sessionId>`, DM only. A recorded session played on the
 * table screen, paused on its first moment until Play.
 */
export default function Replay({ sessionId }: { sessionId: string }) {
  const status = usePlayer((s) => s.status);
  const found = usePlayer((s) => s.timeline !== null);

  useEffect(() => {
    void usePlayer.getState().load(sessionId);
    return () => usePlayer.getState().unload();
  }, [sessionId]);

  if (status === 'ready') return <ReplayTable />;
  if (status === 'idle' || status === 'loading') {
    return (
      <Shell>
        <LoadingScreen title="Opening the recording" steps={['Reading the record', 'Loading the map']} current={found ? 1 : 0} />
      </Shell>
    );
  }
  return <StateCard state={status} onRetry={() => void usePlayer.getState().load(sessionId)} />;
}
