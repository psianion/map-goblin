import { useEffect, useState } from 'react';
import { StatusChip } from '@dnd/ui';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useSessionStore } from '../session/store';
import { useTableShell } from './tableShell';

/**
 * View → Diagnostics (Shift+D): frame rate, frame time, frames drawn, sharpness and round trip,
 * off by default. FPS and ms are the ticker's (how smoothly the page runs); "drawn" is how many
 * of those ticks put a new picture on screen in the last second — the table draws only when
 * something changed. The sharpness is the resolution the canvas draws at now (View → Picture,
 * which Auto may have lowered).
 */
export function DiagnosticsChip() {
  const on = useTableShell((s) => s.diagnostics);
  const latencyMs = useSessionStore((s) => s.latencyMs);
  const [frame, setFrame] = useState<{ fps: string; ms: string; drawn: string; dpr: string }>({
    fps: '—',
    ms: '—',
    drawn: '—',
    dpr: '',
  });
  useEffect(() => {
    if (!on) return;
    // The engine's count only grows: the readout is the difference over each second.
    let from = getEngineSingleton()?.engine.drawnFrames() ?? -1;
    let ticks = 0;
    const timer = setInterval(() => {
      const engine = getEngineSingleton()?.engine;
      const ticker = engine?.ticker();
      const n = engine?.drawnFrames() ?? -1;
      // A first reading, or a new engine counting from zero again.
      if (n >= 0 && (from < 0 || n < from)) from = n;
      // Drawn frames are counted over a second, not sampled: one quarter is too few to read.
      ticks = (ticks + 1) % 4;
      const shown = n < 0 ? '' : ticks === 0 ? String(n - from) : null;
      if (ticks === 0) from = n;
      const dpr = engine ? `${Number(engine.viewport().dpr.toFixed(2))}x` : '';
      setFrame((prev) =>
        ticker
          ? { fps: String(Math.round(ticker.FPS)), ms: ticker.deltaMS.toFixed(1), drawn: shown ?? prev.drawn, dpr }
          : { fps: '—', ms: '—', drawn: '—', dpr: '' },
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
      {frame.dpr ? ` · ${frame.dpr}` : ''}
      {latencyMs !== null ? ` · ${Math.round(latencyMs)} ms rtt` : ''}
    </StatusChip>
  );
}
