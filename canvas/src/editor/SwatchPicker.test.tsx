// The swatch picker: art choices as pictures, one tile each, the picked one ringed.

import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('./PackThumbnailCanvas', () => ({
  PackThumbnailCanvas: ({ textureId }: { textureId: string }) => <canvas data-art={textureId} />,
}));

import { SwatchPicker } from './SwatchPicker';
import { swatchLabel } from './swatchLabel';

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

  it('heads each run of grouped tiles with its group, and leaves an ungrouped run bare', () => {
    const grouped = [
      { value: 'none', label: 'None' },
      { value: 'granite', label: 'Granite', art: 'p:granite', group: 'Stone' },
      { value: 'oak', label: 'Oak', art: 'p:oak', group: 'Wood' },
      { value: 'pine', label: 'Pine', art: 'p:pine', group: 'Wood' },
      { value: 'cave', label: 'Cave', art: 'p:cave' },
    ];
    const { container } = render(<SwatchPicker name="Wall set" swatches={grouped} value="oak" onPick={() => {}} />);
    const runs = [...container.querySelectorAll<HTMLElement>('[data-swatch-group]')];
    expect(runs.map((r) => r.dataset.swatchGroup)).toEqual(['', 'Stone', 'Wood', '']);
    expect(runs.map((r) => r.querySelector('[data-composite="caption"]')?.textContent ?? null)).toEqual([null, 'Stone', 'Wood', null]);
    expect([...runs[2].querySelectorAll('[data-swatch]')].map((t) => t.getAttribute('data-swatch'))).toEqual(['oak', 'pine']);
    // Still pictures, one tile each, the picked one ringed.
    expect(container.querySelectorAll('[data-swatch]')).toHaveLength(5);
    expect(container.querySelector('[data-swatch="oak"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('scrolls within a fixed height, grouped or not', () => {
    for (const list of [swatches, swatches.map((s) => ({ ...s, group: 'Wood' }))]) {
      const { container } = render(<SwatchPicker name="Kit" swatches={list} value="auto" onPick={() => {}} />);
      const group = container.querySelector<HTMLElement>('[data-composite="swatches"]')!;
      expect(group.className).toContain('max-h-[232px]');
      expect(group.className).toContain('overflow-y-auto');
    }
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
