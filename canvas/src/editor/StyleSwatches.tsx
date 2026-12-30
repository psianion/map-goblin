// A style of art shown once, its colours on a row of small swatches that opens under it in place:
// the art pickers and the asset library draw a style through here (see models/styleGroups.ts).
// The tile and the row sit in a dense grid, so a row spanning the grid's width lands directly
// under the tile's own row and the tiles after it close up around it.

import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { Caption, Tile } from '@dnd/ui';
import { PackThumbnailCanvas } from './PackThumbnailCanvas';
import type { ThumbnailFit } from './thumbnailCrop';

/** The grid a run of tiles with styles in it lays out on: 56 wide columns, packed densely. */
export const STYLE_GRID = 'grid grid-flow-row-dense grid-cols-[repeat(auto-fill,3.5rem)] gap-1.5';

/** A tile's name on up to three lines, broken between words, rather than cut off. */
export const WRAP_NAMES =
  '[&_[data-slot=tile-name]]:line-clamp-3 [&_[data-slot=tile-name]]:whitespace-normal [&_[data-slot=tile-name]]:break-words [&_[data-slot=tile-name]]:text-center [&_[data-slot=tile-name]]:leading-[1.2]';

/** One colour of a style, as its swatch shows it. */
export interface StyleColour {
  value: string;
  colour: string;
  /** The pack texture that pictures it. */
  art?: string;
  /** Its full name, where that is not the style and the colour. */
  name?: string;
}

/** What a style's members are: its colours, or its variants where a prop differs in more than colour. */
export type StyleNoun = 'colours' | 'variants';

/**
 * A style's tile: the picture of the colour it shows, its name under it (wrapping, the words its
 * heading says left off), and in its corner how many colours it comes in. Ringed while any of
 * its colours is picked; the full name is its tip.
 */
export function StyleTile({
  styleKey,
  style,
  name = style,
  art,
  count,
  active,
  expanded,
  onClick,
  noun = 'colours',
  fit = 'cover',
  assetId,
  children,
}: {
  styleKey: string;
  style: string;
  /** The name under the tile, where it is shorter than the style's. */
  name?: string;
  art?: string;
  count: number;
  active: boolean;
  expanded: boolean;
  onClick: () => void;
  noun?: StyleNoun;
  /** A floor or a wall fills the tile; a prop shows whole. */
  fit?: ThumbnailFit;
  /** The asset a click picks, in the library. */
  assetId?: string;
  /** Drawn over the picture: a light prop's bulb. */
  children?: ReactNode;
}) {
  return (
    <Tile
      name={name}
      title={`${style}: ${count} ${noun}`}
      aria-label={`${style}, ${count} ${noun}`}
      aria-expanded={expanded}
      active={active}
      className={WRAP_NAMES}
      data-swatch-style={styleKey}
      data-asset={assetId}
      onClick={onClick}
    >
      {art ? <PackThumbnailCanvas textureId={art} fit={fit} /> : null}
      {children}
      <span aria-hidden className="absolute right-[3px] bottom-[3px] rounded-[3px] bg-panel/85 px-[3px] font-mono text-[9px] leading-[12px] text-text-2 tabular-nums">
        {count}
      </span>
    </Tile>
  );
}

/**
 * The row of a style's colours, under its tile: a small picture each, named for a reader and on
 * hover and focus, the picked one ringed, and the picked colour's name after them. With `columns`
 * (a prop's members) they stand eight across, two to a tile, and the picked one's name has a line
 * of its own, so a design with five and one with forty-eight read alike.
 */
export function StyleColours({
  style,
  colours,
  value,
  onPick,
  noun = 'colours',
  // Cropped to the art itself: a cliff or cave piece is mostly clear, and its rock would be a sliver.
  fit = 'content',
  columns = false,
}: {
  style: string;
  colours: readonly StyleColour[];
  value: string | undefined;
  onPick: (value: string) => void;
  noun?: StyleNoun;
  fit?: ThumbnailFit;
  columns?: boolean;
}) {
  const picked = colours.find((c) => c.value === value);
  return (
    <div
      role="group"
      aria-label={`${style} ${noun}`}
      data-style-colours={style}
      className={`col-span-full gap-1 rounded-control border border-line bg-panel-2 p-1 ${columns ? 'grid grid-cols-8' : 'flex flex-wrap items-center'}`}
    >
      {colours.map((c) => {
        const name = c.name ?? `${style}, ${c.colour}`;
        const on = c.value === value;
        return (
          <button
            key={c.value}
            type="button"
            aria-label={name}
            aria-pressed={on}
            data-tip={name}
            data-swatch={c.value}
            data-colour={c.colour}
            className={`relative block ${columns ? 'h-7 w-full' : 'h-[22px] w-7'} shrink-0 overflow-hidden rounded-[4px] border border-line bg-panel outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus ${
              on ? 'after:pointer-events-none after:absolute after:inset-0 after:rounded-[3px] after:ring-[1.5px] after:ring-ink after:ring-inset' : ''
            }`}
            onClick={() => onPick(c.value)}
          >
            {c.art ? <PackThumbnailCanvas textureId={c.art} fit={fit} /> : null}
          </button>
        );
      })}
      {picked ? <span className={`truncate text-[10px] text-text-2 ${columns ? 'col-span-full px-0.5' : 'ml-1'}`}>{picked.colour}</span> : null}
    </div>
  );
}

/** A heading that folds its run of tiles away; folded, the run draws nothing. */
export function FoldHeading({ title, open, onToggle }: { title: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      data-fold={title}
      className="-mx-0.5 flex items-center gap-1 self-start rounded-[4px] px-0.5 outline-none hover:[&_[data-composite=caption]]:text-text-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-focus"
      onClick={onToggle}
    >
      <ChevronRight aria-hidden strokeWidth={2} className={`size-3 text-text-3 transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
      <Caption>{title}</Caption>
    </button>
  );
}
