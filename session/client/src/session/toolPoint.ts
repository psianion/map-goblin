import { useEffect, useState } from 'react';
import { getEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useActiveTool, type ToolId } from './tools';

/**
 * Where the pointer is on the map, in world units, while `tool` is armed: what its preview follows.
 * Null with the tool down, off the map, or for a touch. Nothing listens until the tool is armed.
 */
export function useToolPoint(tool: ToolId): { x: number; y: number } | null {
  const armed = useActiveTool((s) => s.activeTool === tool);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!armed) return;
    const off = (): void => setAt(null);
    const onMove = (e: PointerEvent): void => {
      const engine = getEngineSingleton()?.engine;
      if (!engine || e.pointerType === 'touch' || e.target !== engine.canvas()) return off();
      const r = engine.canvas().getBoundingClientRect();
      setAt(engine.screenToWorld(e.clientX - r.left, e.clientY - r.top));
    };
    window.addEventListener('pointermove', onMove, true);
    // Out of the window altogether, where no more moves come.
    document.documentElement.addEventListener('pointerleave', off);
    return () => {
      window.removeEventListener('pointermove', onMove, true);
      document.documentElement.removeEventListener('pointerleave', off);
      off();
    };
  }, [armed]);
  return armed ? at : null;
}
