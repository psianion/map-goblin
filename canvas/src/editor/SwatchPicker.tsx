// A choice between pieces of art, shown as pictures rather than a list of names: a wrapping
// row of thumbnail tiles, each with its name under it and a ring round the picked one, in runs
// under small headings that fold where the choices are grouped, the words a heading says left off
// the names under it; scrolling past a few rows in a dock column or a popover (a card scrolls as a
// whole); or,
// where a dock has no room for the row, the picked tile alone opening the row. A style that comes
// in several colours is one tile, whose colours open on a row under it. The dock's columns and
// the cards' fields that pick art or a texture all draw through here.

import { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger, Tile } from '@dnd/ui';
import { PackThumbnailCanvas } from './PackThumbnailCanvas';
import { groupStyles, nameUnder, shownMember, type StyleCell, type StyleName } from './models/styleGroups';
import { FoldHeading, STYLE_GRID, StyleColours, StyleTile, WRAP_NAMES } from './StyleSwatches';
import { lastStyleColour, rememberStyleColour, setHeadingFolded, useFoldedHeadings } from './viewPrefs';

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
  /**
   * The style and colour its name reads as (`parseStyleName`): the colours of one style share one
   * tile, which opens a row of colour swatches under it. None, or a style's only colour: a tile of its own.
   */
  style?: StyleName | null;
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
  const on = box?.querySelector<HTMLElement>('[data-swatch][aria-pressed="true"], [data-swatch-style][aria-pressed="true"]');
  if (!box || !on) return;
  const b = box.getBoundingClientRect();
  const t = on.getBoundingClientRect();
  if (t.top < b.top || t.bottom > b.bottom) box.scrollTop += t.top - b.top - (b.height - t.height) / 2;
}

const styleOf = (s: Swatch) => s.style;

export function SwatchPicker({ label, name, swatches, value, onPick, compact = false, twoLines = false }: SwatchPickerProps) {
  const [open, setOpen] = useState(false);
  // The style whose colours are open under it: the picked one's, to begin with, and again whenever
  // the pick moves to another style (a card drawn afresh by the pick still shows its colours).
  const pickedStyle = swatches.find((s) => s.value === value)?.style?.key ?? null;
  const [openStyle, setOpenStyle] = useState<string | null>(pickedStyle);
  const [seenStyle, setSeenStyle] = useState<string | null>(pickedStyle);
  if (seenStyle !== pickedStyle) {
    setSeenStyle(pickedStyle);
    if (pickedStyle) setOpenStyle(pickedStyle);
  }
  const folds = useFoldedHeadings();
  // Under headings and styles, names wrap, so A and B, A1 and A2 always read.
  const wrap = twoLines || swatches.some((s) => s.group || s.style) ? WRAP_NAMES : undefined;
  // A card scrolls as a whole: its pickers draw every row. A popover or a dock column keeps a scroller.
  const scroll = compact || !label ? SCROLL : '';
  const tile = (s: Swatch, heading?: string) => (
    <Tile
      key={s.value}
      name={heading ? nameUnder(s.label, heading) : s.label}
      title={s.title ?? s.label}
      className={wrap}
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
  const cell = (c: StyleCell<Swatch>, heading?: string) => {
    if (c.kind === 'one') return [tile(c.item, heading)];
    const picked = c.members.some((m) => m.item.value === value);
    const shown = shownMember(c.members, (s) => s.value, value, lastStyleColour(c.key));
    const expanded = openStyle === c.key;
    return [
      <StyleTile
        key={c.key}
        styleKey={c.key}
        style={c.style}
        name={nameUnder(c.style, heading)}
        art={shown.item.art}
        count={c.members.length}
        active={picked}
        expanded={expanded}
        onClick={() => {
          // A second click on the picked style folds its colours away; any other picks it in the colour shown.
          setOpenStyle(expanded && picked ? null : c.key);
          rememberStyleColour(c.key, shown.colour);
          if (shown.item.value !== value) onPick(shown.item.value);
        }}
      />,
      expanded ? (
        <StyleColours
          key={`${c.key}:colours`}
          style={c.style}
          colours={c.members.map((m) => ({ value: m.item.value, colour: m.colour, art: m.item.art }))}
          value={value}
          onPick={(v) => {
            setOpen(false);
            rememberStyleColour(c.key, c.members.find((m) => m.item.value === v)?.colour ?? '');
            onPick(v);
          }}
        />
      ) : null,
    ];
  };
  /** A run's tiles: styles packed on a grid their colour rows can span, else a wrapping row. */
  const body = (list: readonly Swatch[], heading?: string) => {
    const cells = groupStyles(list, styleOf);
    return cells.some((c) => c.kind === 'style') ? (
      <div className={STYLE_GRID}>{cells.flatMap((c) => cell(c, heading))}</div>
    ) : (
      <div className="flex flex-wrap gap-1.5">{list.map((s) => tile(s, heading))}</div>
    );
  };
  const tiles = swatches.some((s) => s.group) ? (
    <div ref={revealPicked} role="group" aria-label={name} data-composite="swatches" className={`flex flex-col gap-2 ${scroll}`}>
      {runsOf(swatches).map((run, i) => {
        const foldId = `${name}:${run.group ?? ''}`;
        const shut = !!run.group && folds.has(foldId);
        return (
          <div key={`${run.group ?? ''}:${i}`} data-swatch-group={run.group ?? ''} className="flex flex-col gap-1">
            {run.group ? <FoldHeading title={run.group} open={!shut} onToggle={() => setHeadingFolded(foldId, !shut)} /> : null}
            {shut ? null : body(run.swatches, run.group)}
          </div>
        );
      })}
    </div>
  ) : (
    <div ref={revealPicked} role="group" aria-label={name} data-composite="swatches" className={scroll}>
      {body(swatches)}
    </div>
  );
  if (compact) {
    const picked = swatches.find((s) => s.value === value) ?? { value, label: value };
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Tile name={picked.label} title={`${name}: ${picked.title ?? picked.label}`} className={wrap} aria-label={`${name}: ${picked.label}`} data-swatch-picked={picked.value}>
              <Thumb swatch={picked} />
            </Tile>
          }
        />
        {/* A grid of styles takes its columns from its width, so it gets the whole width at once. */}
        <PopoverContent side="top" align="start" className={swatches.some((s) => s.style) ? 'w-[488px] max-w-[calc(100vw-24px)]' : 'w-auto max-w-[488px]'}>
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
