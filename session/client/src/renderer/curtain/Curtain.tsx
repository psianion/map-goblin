import { useLayoutEffect, useRef } from 'react';
import { attachCurtain } from './controller';
import { waitSceneDrawn } from './sceneReady';

/**
 * The scene-change clouds over the table's canvas, on a seat that has them (`curtainSeat`).
 * Attached before the first paint, so a first join opens on shut clouds, not on a frame of the
 * bare desk. Hidden by the controller whenever the clouds are idle.
 */
export function Curtain({ enabled }: { enabled: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const plain = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!enabled || !root.current || !canvas.current || !plain.current) return;
    return attachCurtain(root.current, canvas.current, plain.current, waitSceneDrawn);
  }, [enabled]);

  if (!enabled) return null;
  return (
    <div ref={root} aria-hidden className="pointer-events-none absolute inset-0 z-0" data-testid="scene-curtain">
      <canvas ref={canvas} className="absolute inset-0 size-full" />
      <div ref={plain} className="absolute inset-0" />
    </div>
  );
}
