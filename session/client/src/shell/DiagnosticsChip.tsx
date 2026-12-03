import { useEffect, useState } from 'react';
import { StatusChip } from '@dnd/ui';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useSessionStore } from '../session/store';
import { useTableShell } from './tableShell';

/**
 * View → Diagnostics (Shift+D): frame rate, frame time, frames drawn and round trip, off by default.
 * FPS and ms are the ticker's (how smoothly the page runs); "drawn" is how many of those ticks
 * put a new picture on screen in the last second — the table draws only when something changed.
 */
export function DiagnosticsChip() {
  const on = useTableShell((s) => s.diagnostics);
  const latencyMs = useSessionStore((s) => s.latencyMs);
  const [frame, setFrame] = useState<{ fps: string; ms: string; drawn: string }>({ fps: '—', ms: '—', drawn: '—' });
  useEffect(() => {
    if (!on) return;
    let drawn = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      const engine = getEngineSingleton()?.engine;
      const ticker = engine?.ticker();
      const n = engine?.takeDrawnFrames() ?? -1;
      if (n >= 0) drawn += n;
      // Drawn frames are summed over a second, not sampled: one quarter is too few to read.
      ticks = (ticks + 1) % 4;
      const shown = n < 0 ? '' : ticks === 0 ? String(drawn) : null;
      if (ticks === 0) drawn = 0;
      setFrame((prev) =>
        ticker
          ? { fps: String(Math.round(ticker.FPS)), ms: ticker.deltaMS.toFixed(1), drawn: shown ?? prev.drawn }
          : { fps: '—', ms: '—', drawn: '—' },
      );
    }, 250);
    return () => clearInterval(timer);
  }, [on]);
  if (!on) return null;
  return (
    <StatusChip
      data-testid="diagnostics"
      className="absolute top-16 left-16 z-20 h-8 rounded-control border border-line bg-panel px-2.5 shadow-e"
    >
      {frame.fps} FPS · {frame.ms} ms{frame.drawn ? ` · ${frame.drawn} drawn/s` : ''}
      {latencyMs !== null ? ` · ${Math.round(latencyMs)} ms rtt` : ''}
    </StatusChip>
  );
}
