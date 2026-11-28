// A choice between pieces of art, shown as pictures rather than a list of names: a wrapping
// row of thumbnail tiles, each with its name under it and a ring round the picked one, in runs
// under small headings where the choices are grouped, scrolling past a few rows; or, where
// a dock has no room for the row, the picked tile alone opening the row. The dock's columns and
// the cards' fields that pick art or a texture all draw through here.

import { useState } from 'react';
import { Caption, Popover, PopoverContent, PopoverTrigger, Tile } from '@dnd/ui';
import { PackThumbnailCanvas } from './PackThumbnailCanvas';

export interface Swatch {
  value: string;
  label: string;
  /** The pack texture shown as its picture. A choice with no art of its own (None, Auto) has none: a plain named tile. */
  art?: string;
  /** Multiplied into the picture: a door kit's slices are grey masters, told apart by their tint. */
  tint?: string;
  /** A flat fill for a tile with no art: the background's None shows the background colour. */
  color?: string;
  /** The tile's tip, where its name is cut short: the full name. */
  title?: string;
  /**
   * The heading over the run of tiles it stands in (Wood, a floor's set): the tiles of one group
   * sit together under it. Tiles with none come first, in a run with no heading.
   */
  group?: string;
}

interface SwatchPickerProps {
  /** Written over the tiles in a card or a panel. A dock column carries its own caption: none there. */
  label?: string;
  /** What the tiles are, for a reader that sees no caption. */
  name: string;
  swatches: readonly Swatch[];
  value: string;
  onPick: (value: string) => void;
  /**
   * Shown as the picked tile alone, which opens the row of tiles above it: for a dock column
   * that would not fit beside the others as a full row.
   */
  compact?: boolean;
  /**
   * Names wrap onto further lines under their tiles rather than being cut off: choices whose names
   * run long. Up to three, so "Plaster and wood A1, Dark" shows whole on a tile.
   */
  twoLines?: boolean;
}

/** A tile's name on up to three lines, broken between words. */
const TWO_LINES =
  '[&_[data-slot=tile-name]]:line-clamp-3 [&_[data-slot=tile-name]]:whitespace-normal [&_[data-slot=tile-name]]:break-words [&_[data-slot=tile-name]]:text-center [&_[data-slot=tile-name]]:leading-[1.2]';

/** A swatch's picture, or nothing for a plain named tile. */
function Thumb({ swatch }: { swatch: Swatch }) {
  return (
    <>
      {swatch.art ? <PackThumbnailCanvas textureId={swatch.art} fit="cover" /> : null}
      {swatch.art && swatch.tint ? <span aria-hidden className="absolute inset-0 mix-blend-multiply" style={{ backgroundColor: swatch.tint }} /> : null}
    </>
  );
}

/**
 * The swatches in runs, one per group: the tiles with no group first, with no heading (a bare run
 * after a headed one would read as part of it), then each group in the order it first appears.
 * Every tile keeps its order within its run.
 */
function runsOf(swatches: readonly Swatch[]): { group?: string; swatches: Swatch[] }[] {
  const runs = new Map<string | undefined, Swatch[]>([[undefined, []]]);
  for (const s of swatches) {
    const run = runs.get(s.group);
    if (run) run.push(s);
    else runs.set(s.group, [s]);
  }
  return [...runs].filter(([, list]) => list.length > 0).map(([group, list]) => ({ group, swatches: list }));
}

/**
 * How tall the tiles grow before they scroll: about three rows of named tiles. The padding gives
 * a focused tile's ring room inside the scroller.
 */
const SCROLL = 'max-h-[232px] overflow-x-hidden overflow-y-auto p-0.5 -m-0.5';

/**
 * As the tiles open, the picked one is scrolled into the middle of the scroller when it lies
 * outside it: a set far down a long list would otherwise show nothing picked. The scroller alone
 * moves, never the card or the page. A stable ref, so it runs on opening only, not on every pick.
 */
function revealPicked(box: HTMLDivElement | null): void {
  const on = box?.querySelector<HTMLElement>('[data-swatch][aria-pressed="true"]');
  if (!box || !on) return;
  const b = box.getBoundingClientRect();
  const t = on.getBoundingClientRect();
  if (t.top < b.top || t.bottom > b.bottom) box.scrollTop += t.top - b.top - (b.height - t.height) / 2;
}

export function SwatchPicker({ label, name, swatches, value, onPick, compact = false, twoLines = false }: SwatchPickerProps) {
  const [open, setOpen] = useState(false);
  const tile = (s: Swatch) => (
    <Tile
      key={s.value}
      name={s.label}
      title={s.title ?? s.label}
      className={twoLines ? TWO_LINES : undefined}
      aria-label={s.label}
      active={s.value === value}
      color={s.color}
      data-swatch={s.value}
      onClick={() => {
        setOpen(false);
        onPick(s.value);
      }}
    >
      <Thumb swatch={s} />
    </Tile>
  );
  const tiles = swatches.some((s) => s.group) ? (
    <div ref={revealPicked} role="group" aria-label={name} data-composite="swatches" className={`flex flex-col gap-2 ${SCROLL}`}>
      {runsOf(swatches).map((run, i) => (
        <div key={`${run.group ?? ''}:${i}`} data-swatch-group={run.group ?? ''} className="flex flex-col gap-1">
          {run.group ? <Caption>{run.group}</Caption> : null}
          <div className="flex flex-wrap gap-1.5">{run.swatches.map(tile)}</div>
        </div>
      ))}
    </div>
  ) : (
    <div ref={revealPicked} role="group" aria-label={name} data-composite="swatches" className={`flex flex-wrap gap-1.5 ${SCROLL}`}>
      {swatches.map(tile)}
    </div>
  );
  if (compact) {
    const picked = swatches.find((s) => s.value === value) ?? { value, label: value };
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Tile name={picked.label} title={`${name}: ${picked.title ?? picked.label}`} className={twoLines ? TWO_LINES : undefined} aria-label={`${name}: ${picked.label}`} data-swatch-picked={picked.value}>
              <Thumb swatch={picked} />
            </Tile>
          }
        />
        <PopoverContent side="top" align="start" className="w-auto max-w-[488px]">
          {tiles}
        </PopoverContent>
      </Popover>
    );
  }
  if (!label) return tiles;
  return (
    <div data-composite="swatch-field" className="flex w-[248px] flex-col gap-1 py-1">
      <span className="text-[12px] text-text-2">{label}</span>
      {tiles}
    </div>
  );
}
