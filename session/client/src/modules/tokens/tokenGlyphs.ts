// The Lucide marks a map token wears (condition badges, the down heart, the sheet link),
// rasterised once each and shared by every token. Path data is from lucide v0.577.0 (ISC
// licence), the same family `@dnd/ui/icons` draws everywhere else; Pixi cannot draw an SVG
// component, so the paths are painted onto a canvas the way `@dnd/core`'s door glyphs are.
//
// A texture is made the first time a glyph is asked for at a size and kept for the tab's
// life: a table of forty tokens costs the same as one, and nothing here runs per frame.

import { Texture } from 'pixi.js';

const GLYPHS = {
  down: [
    'M12.409 5.824c-.702.792-1.15 1.496-1.415 2.166l2.153 2.156a.5.5 0 0 1 0 .707l-2.293 2.293a.5.5 0 0 0 0 .707L12 15',
    'M13.508 20.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5a5.5 5.5 0 0 1 9.591-3.677.6.6 0 0 0 .818.001A5.5 5.5 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5z',
  ],
  unconscious: [
    'M2 4v16',
    'M2 8h18a2 2 0 0 1 2 2v10',
    'M2 17h20',
    'M6 8v9',
  ],
  petrified: [
    'm8 3 4 8 5-5 5 15H2L8 3z',
  ],
  paralyzed: [
    'm10 20-1.25-2.5L6 18',
    'M10 4 8.75 6.5 6 6',
    'm14 20 1.25-2.5L18 18',
    'm14 4 1.25 2.5L18 6',
    'm17 21-3-6h-4',
    'm17 3-3 6 1.5 3',
    'M2 12h6.5L10 9',
    'm20 10-1.5 2 1.5 2',
    'M22 12h-6.5L14 15',
    'm4 10 1.5 2L4 14',
    'm7 21 3-6-1.5-3',
    'm7 3 3 6h4',
  ],
  stunned: [
    'M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z',
  ],
  incapacitated: [
    'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0',
    'M4.929 4.929 19.07 19.071',
  ],
  concentrating: [
    'M12 18V5',
    'M15 13a4.17 4.17 0 0 1-3-4 4.17 4.17 0 0 1-3 4',
    'M17.598 6.5A3 3 0 1 0 12 5a3 3 0 1 0-5.598 1.5',
    'M17.997 5.125a4 4 0 0 1 2.526 5.77',
    'M18 18a4 4 0 0 0 2-7.464',
    'M19.967 17.483A4 4 0 1 1 12 18a4 4 0 1 1-7.967-.517',
    'M6 18a4 4 0 0 1-2-7.464',
    'M6.003 5.125a4 4 0 0 0-2.526 5.77',
  ],
  restrained: [
    'M3.704 14.467a10 8 0 1 1 3.115 2.375',
    'M7 22a5 5 0 0 1-2-3.994',
    'M3 16a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
  ],
  grappled: [
    'M18 11.5V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1.4',
    'M14 10V8a2 2 0 0 0-2-2a2 2 0 0 0-2 2v2',
    'M10 9.9V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v5',
    'M6 14a2 2 0 0 0-2-2a2 2 0 0 0-2 2',
    'M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-4a8 8 0 0 1-8-8 2 2 0 1 1 4 0',
  ],
  prone: [
    'M12 17V3',
    'm6 11 6 6 6-6',
    'M19 21H5',
  ],
  blinded: [
    'M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49',
    'M14.084 14.158a3 3 0 0 1-4.242-4.242',
    'M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143',
    'm2 2 20 20',
  ],
  frightened: [
    'M9 10h.01',
    'M15 10h.01',
    'M12 2a8 8 0 0 0-8 8v12l3-3 2.5 2.5L12 19l2.5 2.5L17 19l3 3V10a8 8 0 0 0-8-8z',
  ],
  charmed: [
    'M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5',
  ],
  poisoned: [
    'M10 2v6.292a7 7 0 1 0 4 0V2',
    'M5 15h14',
    'M8.5 2h7',
  ],
  deafened: [
    'M6 18.5a3.5 3.5 0 1 0 7 0c0-1.57.92-2.52 2.04-3.46',
    'M6 8.5c0-.75.13-1.47.36-2.14',
    'M8.8 3.15A6.5 6.5 0 0 1 19 8.5c0 1.63-.44 2.81-1.09 3.76',
    'M12.5 6A2.5 2.5 0 0 1 15 8.5M10 13a2 2 0 0 0 1.82-1.18',
    'M2 2L22 22',
  ],
  invisible: [
    'M10.1 2.182a10 10 0 0 1 3.8 0',
    'M13.9 21.818a10 10 0 0 1-3.8 0',
    'M17.609 3.721a10 10 0 0 1 2.69 2.7',
    'M2.182 13.9a10 10 0 0 1 0-3.8',
    'M20.279 17.609a10 10 0 0 1-2.7 2.69',
    'M21.818 10.1a10 10 0 0 1 0 3.8',
    'M3.721 6.391a10 10 0 0 1 2.7-2.69',
    'M6.391 20.279a10 10 0 0 1-2.69-2.7',
  ],
  exhaustion: [
    'M22 14v-4',
    'M6 14v-4',
    'M22 6h12a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-8a2 2 0 0 1 2 -2z',
  ],
  link: [
    'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71',
    'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71',
  ],
} as const;

export type GlyphName = keyof typeof GLYPHS;

const cache = new Map<string, Texture>();
let rasterised = 0;

/** How many glyph canvases have been painted since the tab opened: one per glyph and size, never one per token. */
export const glyphRasterCount = (): number => rasterised;

/** White Lucide glyph `sizePx` square (device-pixel scaled), for a Sprite on a dark badge. */
export function glyphTexture(name: GlyphName, sizePx: number): Texture {
  const dpr = Math.min(globalThis.devicePixelRatio || 1, 3);
  const key = `${name}:${sizePx}:${dpr}`;
  const hit = cache.get(key);
  if (hit) return hit;
  rasterised += 1;
  const made = paint(name, sizePx, dpr);
  cache.set(key, made);
  return made;
}

function paint(name: GlyphName, sizePx: number, dpr: number): Texture {
  // jsdom and other hosts with no 2D canvas: the white pixel stands in.
  if (typeof Path2D === 'undefined') return Texture.WHITE;
  const px = Math.max(1, Math.round(sizePx * dpr));
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  if (!ctx) return Texture.WHITE;
  ctx.scale(px / 24, px / 24);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 2;
  ctx.strokeStyle = '#ffffff';
  for (const d of GLYPHS[name]) ctx.stroke(new Path2D(d));
  return Texture.from(canvas);
}
