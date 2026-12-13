// The swatch picker: art choices as pictures, one tile each, the picked one ringed.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';

vi.mock('./PackThumbnailCanvas', () => ({
  PackThumbnailCanvas: ({ textureId }: { textureId: string }) => <canvas data-art={textureId} />,
}));

import { SwatchPicker } from './SwatchPicker';
import { swatchLabel } from './swatchLabel';
import { parseStyleName } from './models/styleGroups';
import { resetViewPrefsForTests } from './viewPrefs';

const swatches = [
  { value: 'auto', label: 'Auto' },
  { value: 'stone', label: 'Stone', art: 'p:stone-leaf', tint: '#8a8f98' },
  { value: 'wood', label: 'Wood', art: 'p:wood-leaf' },
];

describe('SwatchPicker', () => {
  it('draws one named tile per choice, pictured where the choice has art, and rings the picked one', () => {
    const { container } = render(<SwatchPicker name="Kit" swatches={swatches} value="stone" onPick={() => {}} />);
    const tiles = [...container.querySelectorAll<HTMLElement>('[data-swatch]')];
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual(['Auto', 'Stone', 'Wood']);
    expect(tiles.map((t) => t.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
    // Auto has no art of its own: a plain tile with its name.
    expect(tiles[0].querySelector('canvas')).toBeNull();
    expect(tiles[1].querySelector('canvas')?.getAttribute('data-art')).toBe('p:stone-leaf');
    // A tint lies over the picture only where the choice names one.
    expect(tiles[1].querySelector('span[aria-hidden]')).not.toBeNull();
    expect(tiles[2].querySelector('span[aria-hidden]')).toBeNull();
  });

  it('hands back the value of the tile clicked', () => {
    const onPick = vi.fn();
    const { container } = render(<SwatchPicker name="Kit" swatches={swatches} value="auto" onPick={onPick} />);
    container.querySelector<HTMLElement>('[data-swatch="wood"]')!.click();
    expect(onPick).toHaveBeenCalledWith('wood');
  });

  it('puts the ungrouped tiles first with no heading, then each group under its heading', () => {
    const grouped = [
      { value: 'none', label: 'None' },
      { value: 'granite', label: 'Granite', art: 'p:granite', group: 'Stone' },
      { value: 'oak', label: 'Oak', art: 'p:oak', group: 'Wood' },
      { value: 'pine', label: 'Pine', art: 'p:pine', group: 'Wood' },
      { value: 'cave', label: 'Cave', art: 'p:cave' },
    ];
    const { container } = render(<SwatchPicker name="Wall set" swatches={grouped} value="oak" onPick={() => {}} />);
    const runs = [...container.querySelectorAll<HTMLElement>('[data-swatch-group]')];
    expect(runs.map((r) => r.dataset.swatchGroup)).toEqual(['', 'Stone', 'Wood']);
    expect(runs.map((r) => r.querySelector('[data-composite="caption"]')?.textContent ?? null)).toEqual([null, 'Stone', 'Wood']);
    const values = (run: HTMLElement) => [...run.querySelectorAll('[data-swatch]')].map((t) => t.getAttribute('data-swatch'));
    // A bare run after a headed one would read as part of it: the cave kit joins None at the top.
    expect(values(runs[0])).toEqual(['none', 'cave']);
    expect(values(runs[2])).toEqual(['oak', 'pine']);
    // Still pictures, one tile each, the picked one ringed.
    expect(container.querySelectorAll('[data-swatch]')).toHaveLength(5);
    expect(container.querySelector('[data-swatch="oak"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('gathers a group’s tiles together however they arrive, in the order the groups first appear', () => {
    const mixed = [
      { value: 'oak', label: 'Oak', group: 'Wooden floors' },
      { value: 'sea', label: 'Sea', group: 'Water' },
      { value: 'pine', label: 'Pine', group: 'Wooden floors' },
    ];
    const { container } = render(<SwatchPicker name="Floor" swatches={mixed} value="oak" onPick={() => {}} />);
    const runs = [...container.querySelectorAll<HTMLElement>('[data-swatch-group]')];
    expect(runs.map((r) => r.dataset.swatchGroup)).toEqual(['Wooden floors', 'Water']);
    expect([...runs[0].querySelectorAll('[data-swatch]')].map((t) => t.getAttribute('data-swatch'))).toEqual(['oak', 'pine']);
  });

  it('opens scrolled to the picked tile when it lies below the fold, and leaves a visible one alone', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ value: `s${i}`, label: `Set ${i}`, group: i < 15 ? 'Stone' : 'Wood' }));
    // jsdom lays nothing out: the scroller is 0 to 232 down the page, each tile 60 below the last.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const at = this.dataset.swatch ? Number(this.dataset.swatch.slice(1)) * 60 : 0;
      const [top, height] = this.dataset.composite === 'swatches' ? [0, 232] : [at, 60];
      return { top, bottom: top + height, height, left: 0, right: 56, width: 56, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    });
    try {
      const far = render(<SwatchPicker name="Wall set" swatches={many} value="s24" onPick={() => {}} />);
      // Tile 24 sits at 1440 to 1500: brought to the middle of the 232-high scroller.
      expect(far.container.querySelector<HTMLElement>('[data-composite="swatches"]')!.scrollTop).toBe(1440 - (232 - 60) / 2);
      const near = render(<SwatchPicker name="Wall set" swatches={many} value="s1" onPick={() => {}} />);
      expect(near.container.querySelector<HTMLElement>('[data-composite="swatches"]')!.scrollTop).toBe(0);
    } finally {
      rect.mockRestore();
    }
  });

  it('scrolls within a fixed height, grouped or not', () => {
    for (const list of [swatches, swatches.map((s) => ({ ...s, group: 'Wood' }))]) {
      const { container } = render(<SwatchPicker name="Kit" swatches={list} value="auto" onPick={() => {}} />);
      const group = container.querySelector<HTMLElement>('[data-composite="swatches"]')!;
      expect(group.className).toContain('max-h-[232px]');
      expect(group.className).toContain('overflow-y-auto');
    }
  });

  describe('styles in colours', () => {
    afterEach(() => {
      localStorage.clear();
      resetViewPrefsForTests();
    });
    const wall = (colour: string, letter: string, group = 'Wood') => {
      const id = `FA_Wall_Wood_${colour}_${letter}`;
      return { value: id, label: `Wood ${letter}, ${colour}`, art: `p:${id}`, group, style: parseStyleName(id) };
    };
    const sets = [
      { value: 'none', label: 'None' },
      wall('Ashen', 'B'),
      wall('Dark', 'B'),
      wall('Light', 'B'),
      wall('Dark', 'C'),
      wall('Light', 'C'),
      { value: 'FA_Wall_Plaster_White_A', label: 'Plaster A, White', art: 'p:white', group: 'Plaster and wood', style: parseStyleName('FA_Wall_Plaster_White_A') },
    ];
    const order = (c: HTMLElement) =>
      // Every element in document order (a selector list may come back grouped by selector).
      [...c.querySelectorAll<HTMLElement>('*')]
        .filter((el) => el.matches('[data-swatch-style], [data-style-colours], [data-swatch]') && !el.parentElement?.closest('[data-style-colours]'))
        .map(
        (el) => el.dataset.swatchStyle ?? (el.dataset.styleColours !== undefined ? `row ${el.dataset.styleColours}` : el.dataset.swatch),
      );

    it('shows a style once, pictured by its picked colour, with that colour’s row open right after it', () => {
      const { container } = render(<SwatchPicker name="Wall set" swatches={sets} value="FA_Wall_Wood_Light_B" onPick={() => {}} />);
      expect(order(container)).toEqual(['none', 'wall:Wood B', 'row Wood B', 'wall:Wood C', 'FA_Wall_Plaster_White_A']);
      const tile = container.querySelector<HTMLElement>('[data-swatch-style="wall:Wood B"]')!;
      expect(tile.getAttribute('aria-pressed')).toBe('true');
      expect(tile.getAttribute('aria-expanded')).toBe('true');
      expect(tile.querySelector('canvas')?.getAttribute('data-art')).toBe('p:FA_Wall_Wood_Light_B');
      // The row spans the grid, so it lands under the tile's own row.
      expect(container.querySelector('[data-style-colours]')!.className).toContain('col-span-full');
      const colours = [...container.querySelectorAll<HTMLElement>('[data-style-colours] [data-swatch]')];
      expect(colours.map((c) => c.getAttribute('aria-label'))).toEqual(['Wood B, Ashen', 'Wood B, Dark', 'Wood B, Light']);
      expect(colours.map((c) => c.dataset.tip)).toEqual(['Wood B, Ashen', 'Wood B, Dark', 'Wood B, Light']);
      expect(colours.map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'true']);
    });

    it('picks a style in the colour it shows and opens its colours; a colour swatch picks that colour', () => {
      const onPick = vi.fn();
      const { container } = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={onPick} />);
      expect(container.querySelector('[data-style-colours]')).toBeNull();
      act(() => container.querySelector<HTMLElement>('[data-swatch-style="wall:Wood C"]')!.click());
      expect(onPick).toHaveBeenLastCalledWith('FA_Wall_Wood_Dark_C');
      expect(order(container)).toContain('row Wood C');
      act(() => container.querySelector<HTMLElement>('[data-swatch="FA_Wall_Wood_Light_C"]')!.click());
      expect(onPick).toHaveBeenLastCalledWith('FA_Wall_Wood_Light_C');
    });

    it('pictures a style by the colour last used for it', () => {
      const first = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      act(() => first.container.querySelector<HTMLElement>('[data-swatch-style="wall:Wood B"]')!.click());
      act(() => first.container.querySelector<HTMLElement>('[data-swatch="FA_Wall_Wood_Dark_B"]')!.click());
      first.unmount();
      const again = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      expect(again.container.querySelector('[data-swatch-style="wall:Wood B"] canvas')?.getAttribute('data-art')).toBe('p:FA_Wall_Wood_Dark_B');
    });

    it('names a tile without the words its heading says, wrapping, the full name its tip', () => {
      const { container } = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      const name = (sel: string) => container.querySelector(`${sel} [data-slot="tile-name"]`)?.textContent;
      expect(name('[data-swatch-style="wall:Wood B"]')).toBe('B');
      expect(name('[data-swatch="FA_Wall_Plaster_White_A"]')).toBe('A, White');
      expect(container.querySelector('[data-swatch="FA_Wall_Plaster_White_A"]')!.getAttribute('title')).toBe('Plaster A, White');
      expect(container.querySelector('[data-swatch-style="wall:Wood B"]')!.className).toContain('line-clamp-3');
    });

    it('lets a card scroll as a whole, and keeps the scroller in a dock column', () => {
      const card = render(<SwatchPicker label="Set" name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      expect(card.container.querySelector('[data-composite="swatches"]')!.className).not.toContain('max-h-');
      const dock = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      expect(dock.container.querySelector('[data-composite="swatches"]')!.className).toContain('max-h-[232px]');
    });

    it('folds a heading away, drawing none of its pictures, and keeps it folded', () => {
      const { container, unmount } = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      const before = container.querySelectorAll('canvas').length;
      act(() => container.querySelector<HTMLElement>('[data-fold="Wood"]')!.click());
      expect(container.querySelector('[data-fold="Wood"]')!.getAttribute('aria-expanded')).toBe('false');
      expect(container.querySelector('[data-swatch-style]')).toBeNull();
      expect(container.querySelectorAll('canvas').length).toBe(before - 2);
      unmount();
      const again = render(<SwatchPicker name="Wall set" swatches={sets} value="none" onPick={() => {}} />);
      expect(again.container.querySelector('[data-swatch-style]')).toBeNull();
      act(() => again.container.querySelector<HTMLElement>('[data-fold="Wood"]')!.click());
      expect(again.container.querySelectorAll('[data-swatch-style]')).toHaveLength(2);
    });
  });

  it('is named over its tiles in a card, and bare in the dock, where the column has the caption', () => {
    expect(swatchLabel({ label: 'Material', home: 'card' })).toBe('Material');
    expect(swatchLabel({ label: 'Cliff art', home: 'dock' })).toBeUndefined();
    const card = render(<SwatchPicker label="Material" name="Material" swatches={swatches} value="auto" onPick={() => {}} />);
    expect(card.container.querySelector('[data-composite="swatch-field"]')?.textContent).toContain('Material');
    const dock = render(<SwatchPicker name="Kit" swatches={swatches} value="auto" onPick={() => {}} />);
    expect(dock.container.querySelector('[data-composite="swatch-field"]')).toBeNull();
  });
});
