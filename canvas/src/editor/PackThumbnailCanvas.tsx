import { useRef, useEffect } from 'react';
import type { Texture } from 'pixi.js';
import { load, resolveTexture } from '@/assets/textureLoader';
import { opaqueBounds, thumbnailCrop, type ThumbnailFit } from './thumbnailCrop';

type Rect = { x: number; y: number; width: number; height: number };

/** The box round a frame's art, measured once per texture on a copy at most 64 across. */
const artBoxes = new WeakMap<Texture, Rect>();
function artBox(source: CanvasImageSource, tex: Texture): Rect {
  const known = artBoxes.get(tex);
  if (known) return known;
  const f = tex.frame;
  const k = Math.min(1, 64 / Math.max(f.width, f.height));
  const w = Math.max(1, Math.round(f.width * k));
  const h = Math.max(1, Math.round(f.height * k));
  const probe = document.createElement('canvas');
  probe.width = w;
  probe.height = h;
  const ctx = probe.getContext('2d', { willReadFrequently: true });
  let box: Rect = { x: f.x, y: f.y, width: f.width, height: f.height };
  if (ctx) {
    ctx.drawImage(source, f.x, f.y, f.width, f.height, 0, 0, w, h);
    const b = opaqueBounds(ctx.getImageData(0, 0, w, h).data, w, h);
    box = { x: f.x + b.x / k, y: f.y + b.y / k, width: b.width / k, height: b.height / k };
  }
  artBoxes.set(tex, box);
  return box;
}

function draw(canvas: HTMLCanvasElement, tex: Texture, fit: ThumbnailFit): void {
  const source = tex.source?.resource as HTMLImageElement | ImageBitmap | undefined;
  if (!source) return;

  const crop = fit === 'content' ? artBox(source as CanvasImageSource, tex) : thumbnailCrop(tex.frame, fit);
  const size = Math.min(128, Math.max(crop.width, crop.height));
  const scale = size / Math.max(crop.width, crop.height);
  canvas.width = Math.round(crop.width * scale);
  canvas.height = Math.round(crop.height * scale);

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.drawImage(
    source as CanvasImageSource,
    crop.x, crop.y, crop.width, crop.height,
    0, 0, canvas.width, canvas.height,
  );
}

/**
 * Renders a pack texture (atlas frame) to a canvas for thumbnail display. `fit="cover"`
 * crops the largest centred square, so a long thin piece fills the tile with its material;
 * `fit="content"` crops to the box round its art, so a mostly clear piece shows its rock.
 * A texture not decoded yet is asked for once the tile nears the screen, and drawn when it arrives.
 */
export function PackThumbnailCanvas({ textureId, fit = 'contain' }: { textureId: string; fit?: ThumbnailFit }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const tex = resolveTexture(textureId);
    if (tex && tex.width > 1) {
      draw(canvas, tex, fit);
      return;
    }
    if (!textureId.includes(':') || textureId.startsWith('data:') || textureId.startsWith('blob:')) return;

    // Not decoded yet: ask for it once the tile comes near the screen, and draw once it lands. A
    // library or picker of a hundred tiles shows a few dozen; asking for every one at once queued
    // a file download and decode per tile, most of them for tiles nobody had scrolled to.
    let live = true;
    const fetchArt = () => {
      void load(textureId).then((loaded) => {
        if (live && loaded.width > 1 && canvasRef.current) draw(canvasRef.current, loaded, fit);
      });
    };
    if (typeof IntersectionObserver === 'undefined') {
      fetchArt();
      return () => {
        live = false;
      };
    }
    const seen = new IntersectionObserver(
      (hits) => {
        if (!hits.some((h) => h.isIntersecting)) return;
        seen.disconnect();
        fetchArt();
      },
      { rootMargin: '160px' },
    );
    seen.observe(canvas);
    return () => {
      live = false;
      seen.disconnect();
    };
  }, [textureId, fit]);

  return <canvas ref={canvasRef} className={`h-full w-full ${fit === 'contain' ? 'object-contain' : 'object-cover'}`} />;
}
