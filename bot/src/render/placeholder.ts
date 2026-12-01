// Thumbnails for the cards: one parchment tile per card family, a Lucide icon in dark ink on
// it, drawn as SVG and rastered once. Every caller treats the result as "an attached image
// with a name", so painted art can still replace a tile with a file read.
//
// The icon bodies below are from Lucide (https://lucide.dev), used under the ISC licence:
//
//   ISC License
//   Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather
//   (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
//   Permission to use, copy, modify, and/or distribute this software for any purpose with or
//   without fee is hereby granted, provided that the above copyright notice and this
//   permission notice appear in all copies.
//   THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO
//   THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT
//   SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR
//   ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF
//   CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE
//   OR PERFORMANCE OF THIS SOFTWARE.

import type { AttachedFile } from '../lib/ui'
import { rasterize } from './raster'

const INK = '#3b2f23'
const PAPER = '#e8dcc0'
const GILT = '#b08d57'

/** Each icon is a 24x24 outline drawn with `currentColor`, which becomes INK when placed. */
const LINE = 'fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2"'
const GLYPH = {
  // dice-5
  dice: `<g ${LINE}><rect width="18" height="18" x="3" y="3" rx="2" ry="2"/><path d="M16 8h.01M8 8h.01M8 16h.01M16 16h.01M12 12h.01"/></g>`,
  // castle
  campaign: `<g ${LINE}><path d="M10 5V3m4 2V3m1 18v-3a3 3 0 0 0-6 0v3m9-18v8m0-6H6m16 6H2"/><path d="M22 9v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9m4-6v8"/></g>`,
  // user-round
  character: `<g ${LINE}><circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/></g>`,
  // scroll
  quest: `<g ${LINE}><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/></g>`,
  // coins
  purse: `<g ${LINE}><path d="M13.744 17.736a6 6 0 1 1-7.48-7.48M15 6h1v4"/><path d="m6.134 14.768l.866-.5l2 3.464"/><circle cx="16" cy="8" r="6"/></g>`,
  // book-open
  journal: `<path ${LINE} d="M12 5v16m8.001-2A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 1.999 2H8a5 5 0 0 1 4 2a5 5 0 0 1 4-2z"/>`,
  // stamp
  handout: `<path ${LINE} d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-6 0c0 2 1 2 1 3.5V13m10 2.5a2.5 2.5 0 0 0-2.5-2.5h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1zM5 22h14"/>`,
  // hourglass
  schedule: `<path ${LINE} d="M5 22h14M5 2h14m-2 20v-4.172a2 2 0 0 0-.586-1.414L12 12l-4.414 4.414A2 2 0 0 0 7 17.828V22M7 2v4.172a2 2 0 0 0 .586 1.414L12 12l4.414-4.414A2 2 0 0 0 17 6.172V2"/>`,
  // calendar
  calendar: `<g ${LINE}><path d="M8 2v3m8-3v3"/><rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18"/></g>`,
}

export type PlaceholderKind = keyof typeof GLYPH

/** The icon is 72 px on the 128 px tile, so its 2-unit stroke lands at 6 px — about 4 px once
 * Discord shrinks the tile to 80, which still reads. */
const ICON_SCALE = 3
const ICON_OFFSET = (128 - 24 * ICON_SCALE) / 2

const cache = new Map<PlaceholderKind, Buffer>()

export function placeholderSvg(kind: PlaceholderKind): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <rect x="3" y="3" width="122" height="122" rx="18" fill="${PAPER}" stroke="${GILT}" stroke-width="6"/>
    <g transform="translate(${ICON_OFFSET} ${ICON_OFFSET}) scale(${ICON_SCALE})">${GLYPH[kind].replaceAll('currentColor', INK)}</g>
  </svg>`
}

/** The file to attach and the url a thumbnail points at it with. */
export function placeholderThumb(kind: PlaceholderKind): { file: AttachedFile; url: string } {
  let data = cache.get(kind)
  if (!data) cache.set(kind, (data = rasterize(placeholderSvg(kind), 128)))
  const name = `thumb-${kind}.png`
  return { file: { name, data }, url: `attachment://${name}` }
}
