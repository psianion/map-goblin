// How a picture editor's frame is handled: drag to move the picture, two fingers to pinch and
// pan, the wheel to zoom. Shared by the token picture editor and the campaign cover; it holds no
// picture itself, it only turns gestures into crop changes for the caller's `move`.

import { useEffect, useRef } from 'react';
import type { Crop } from './artCrop';

/** The picture types a picture editor takes, the ones the upload routes take. */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export interface Picture {
  url: string;
  img: HTMLImageElement;
}

/** A chosen file opened as a picture; its object URL is released again when it cannot be opened. */
export function openPicture(file: File): Promise<Picture> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ url, img });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That picture could not be opened.'));
    };
    img.src = url;
  });
}

/**
 * The frame's handlers. `move` takes a change to the crop; a drag of one frame `width` in pixels
 * moves the picture one frame width (`height` likewise, and the same as `width` by default).
 * Nothing happens while `enabled` is false.
 */
export function useCropDrag(move: (next: (c: Crop) => Crop) => void, enabled: boolean, width: number, height = width) {
  const viewRef = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  // Wheel zoom needs a listener that may cancel the page's scroll; React's is passive.
  const moveRef = useRef(move);
  useEffect(() => {
    moveRef.current = move;
  });
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      moveRef.current((c) => ({ ...c, zoom: c.zoom * Math.exp(-e.deltaY * 0.0015) }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (e: React.PointerEvent) => {
    if (!enabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const all = pointers.current;
    const was = all.get(e.pointerId);
    if (!was) return;
    const before = [...all.values()];
    all.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const after = [...all.values()];
    if (after.length === 1) {
      move((c) => ({ ...c, x: c.x + (e.clientX - was.x) / width, y: c.y + (e.clientY - was.y) / height }));
      return;
    }
    // Two fingers: the spread zooms, the midpoint pans.
    const spread = (p: { x: number; y: number }[]) => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1;
    const mid = (p: { x: number; y: number }[]) => ({ x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 });
    const k = spread(after) / spread(before);
    const m0 = mid(before);
    const m1 = mid(after);
    move((c) => ({ zoom: c.zoom * k, x: c.x + (m1.x - m0.x) / width, y: c.y + (m1.y - m0.y) / height }));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
  };

  return { viewRef, onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp };
}
