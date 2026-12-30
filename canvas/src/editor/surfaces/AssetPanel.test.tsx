// The asset library's list: a long kind folded to rows on shelves, a short one under headings that
// fold; a design's members on one tile; the star; the views; and tiles drawn as the list is scrolled.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';

vi.mock('@/editor/PackThumbnailCanvas', () => ({
  PackThumbnailCanvas: ({ textureId }: { textureId: string }) => <canvas data-art={textureId} />,
}));

import { resetAssetPackManager, seedPack } from '@dnd/core/src/testing/seedCatalog';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import { useStore } from '@/store/store';
import { useShell } from '@/editor/shell/shellStore';
import { resetViewPrefsForTests } from '@/editor/viewPrefs';
import { AssetPanel } from './AssetPanel';

/** `n` props in one set, each a family of its own. */
function props(set: string, n: number, tags: string[] = []): Record<string, ManifestEntry> {
  const out: Record<string, ManifestEntry> = {};
  for (let i = 0; i < n; i++) {
    const material = `${set}_thing_${i}`;
    out[`${material}_1x1_object_A`] = { type: 'object', material, gridSize: '1x1', pieceType: 'object', variant: 'A', frame: { x: 0, y: 0, w: 200, h: 200 }, set, tags } as ManifestEntry;
  }
  return out;
}

/** One design of `n` members on the Doors and stairs shelf, each in a colour of its own. */
const design = (name: string, colours: string[], over: Partial<ManifestEntry> = {}): Record<string, ManifestEntry> =>
  Object.fromEntries(
    colours.map((colour) => {
      const material = `${name}_${colour.toLowerCase()}_a`;
      return [material, { type: 'object', material, gridSize: '1x1', pieceType: 'object', variant: 'A', set: 'FA_Doors', tags: ['group-ways'], design: name, colour, ...over } as ManifestEntry];
    }),
  );

/** A library long enough to open folded: 120 places in four sets. */
const long = () => ({
  ...props('FA_Tables', 40, ['group-furniture']),
  ...props('FA_Bath', 30, ['group-furniture']),
  ...props('FA_Trees', 47, ['group-outdoors']),
  ...design('wood_door', ['Ashen', 'Dark', 'Light']),
  ...design('stone_door', ['Slate']),
  ...design('gate', ['Rusty']),
});

/** The list's end coming into view, for whatever watches it. */
let nearEnd: (() => void) | null = null;
beforeEach(() => {
  nearEnd = null;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (hits: { isIntersecting: boolean }[]) => void) {
        nearEnd = () => cb([{ isIntersecting: true }]);
      }
      observe() {}
      disconnect() {
        nearEnd = null;
      }
    },
  );
});

afterEach(() => {
  resetAssetPackManager();
  localStorage.clear();
  resetViewPrefsForTests();
  vi.unstubAllGlobals();
  act(() => {
    useShell.setState({ assets: null });
    useStore.setState((s) => {
      s.assets.favourites = [];
      s.assets.recentlyUsed = [];
    });
  });
});

const open = (chip: 'props' | 'lights' | 'textures' = 'props') => {
  act(() => useShell.setState({ assets: chip }));
  return render(<AssetPanel />);
};
const all = (c: HTMLElement, sel: string) => [...c.querySelectorAll<HTMLElement>(sel)];
const headings = (c: HTMLElement) => all(c, 'section[data-heading]').map((s) => `${s.dataset.heading} ${s.querySelectorAll('[data-asset]').length}`);
const row = (c: HTMLElement, name: string) => c.querySelector<HTMLElement>(`section[data-heading="${name}"] [data-testid="shell-assets-row"]`)!;
const view = (c: HTMLElement, id: string) => fireEvent.click(c.querySelector(`[data-view="${id}"]`)!);
const stars = () => useStore.getState().assets.favourites;

describe('a short kind', () => {
  it('stands open under headings, on no shelf when its pack names none, and folds one by one', () => {
    seedPack('demo', { ...props('demo-door-props', 30), ...props('demo-camp', 30) });
    const { container, queryByTestId } = open();
    expect(headings(container)).toEqual(['Camp 30', 'Door props 30']);
    expect(queryByTestId('shell-assets-shelf')).toBeNull();
    act(() => container.querySelector<HTMLElement>('[data-fold="Camp"]')!.click());
    expect(headings(container)).toEqual(['Camp 0', 'Door props 30']);
  });
});

describe('a long kind', () => {
  it('opens as shelves of folded sets with their counts, one picture each', () => {
    seedPack('p', long());
    const { container, getAllByTestId, getByTestId } = open();
    expect(getAllByTestId('shell-assets-shelf').map((s) => s.textContent)).toEqual(['Furniture', 'Doors and stairs', 'Outdoors']);
    expect(getAllByTestId('shell-assets-row').map((r) => r.textContent)).toEqual(['Bath30', 'Tables40', 'Doors3', 'Trees47']);
    expect(getAllByTestId('shell-assets-row').every((r) => r.getAttribute('aria-expanded') === 'false')).toBe(true);
    expect(getByTestId('shell-assets-count').textContent).toBe('120');
    expect(all(container, 'canvas')).toHaveLength(4);
  });

  it('opens one set at a time and remembers it for the next time', () => {
    seedPack('p', long());
    const { container, unmount } = open();
    fireEvent.click(row(container, 'Tables'));
    expect(headings(container)).toEqual(['Bath 0', 'Tables 40', 'Doors 0', 'Trees 0']);
    fireEvent.click(row(container, 'Bath'));
    expect(headings(container)).toEqual(['Bath 30', 'Tables 0', 'Doors 0', 'Trees 0']);
    unmount();
    resetViewPrefsForTests();
    const again = open().container;
    expect(headings(again)).toEqual(['Bath 30', 'Tables 0', 'Doors 0', 'Trees 0']);
    fireEvent.click(row(again, 'Bath'));
    expect(headings(again)).toEqual(['Bath 0', 'Tables 0', 'Doors 0', 'Trees 0']);
  });

  it('draws no more pictures at once than before, the rows among them, and the rest as the list is scrolled', () => {
    seedPack('p', { ...props('FA_Stairs', 100, ['group-ways']), ...props('FA_Trees', 10, ['group-outdoors']) });
    const { container, queryByText } = open();
    fireEvent.click(row(container, 'Stairs'));
    expect(all(container, 'canvas')).toHaveLength(96);
    expect(queryByText('Show more')).toBeNull();
    act(() => nearEnd!());
    expect(headings(container)).toEqual(['Stairs 100', 'Trees 0']);
    expect(nearEnd).toBeNull();
  });

  it('draws one end of the list when a page stops inside a set with more sets after it', () => {
    seedPack('p', { ...props('FA_Bath', 60, ['group-furniture']), ...props('FA_Tables', 10, ['group-furniture']), ...props('FA_Trees', 60, ['group-outdoors']) });
    const { container, getByLabelText } = open();
    fireEvent.change(getByLabelText('Search assets'), { target: { value: 'thing' } });
    expect(headings(container)).toEqual(['Bath 60', 'Trees 36']);
    expect(all(container, '[data-testid="shell-assets-more"]')).toHaveLength(1);
  });

  it('puts the best match first in a search, under no shelf, and keeps the shelves in a view', () => {
    seedPack('p', long());
    const { container, getByLabelText, queryAllByTestId } = open();
    fireEvent.change(getByLabelText('Search assets'), { target: { value: 'trees' } });
    expect(headings(container)[0]).toBe('Trees 47');
    expect(queryAllByTestId('shell-assets-shelf')).toHaveLength(0);
    fireEvent.change(getByLabelText('Search assets'), { target: { value: '' } });
    act(() => useStore.setState((s) => { s.assets.recentlyUsed = ['p:FA_Trees_thing_1_1x1_object_A', 'p:gate_rusty_a']; }));
    view(container, 'recent');
    expect(queryAllByTestId('shell-assets-shelf').map((s) => s.textContent)).toEqual(['Doors and stairs', 'Outdoors']);
  });

  it('shows every heading a search finds in, open, a page at a time', () => {
    seedPack('p', long());
    const { container, getByLabelText, getByTestId } = open();
    fireEvent.change(getByLabelText('Search assets'), { target: { value: 'thing' } });
    expect(all(container, '[data-testid="shell-assets-row"]')).toHaveLength(0);
    expect(headings(container)).toEqual(['Bath 30', 'Trees 47', 'Tables 19']);
    expect(all(container, '[data-testid="shell-assets-more"]')).toHaveLength(1);
    act(() => nearEnd!());
    expect(headings(container)).toEqual(['Bath 30', 'Trees 47', 'Tables 40']);
    fireEvent.change(getByLabelText('Search assets'), { target: { value: 'zzz' } });
    expect(getByTestId('shell-assets-empty').textContent).toBe('Nothing matches “zzz”.');
  });
});

describe('a design’s tile', () => {
  const doors = () => ({ ...design('wood_door', ['Ashen', 'Dark', 'Light']), ...design('gate', ['Rusty']) });
  const tile = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-swatch-style="prop:p:FA_Doors:wood_door"]')!;

  it('picks the member shown and opens them all; a member picked is the one it shows from then on', () => {
    seedPack('p', doors());
    const { container, unmount } = open();
    expect(tile(container).textContent).toBe('3Wood door');
    fireEvent.click(tile(container));
    const members = all(container, '[data-style-colours] [data-swatch]');
    expect(members.map((m) => m.dataset.tip)).toEqual(['Wood door, Ashen', 'Wood door, Dark', 'Wood door, Light']);
    const brush = () => useStore.getState().tools.settings.scatterBrush.assetIds;
    expect(brush()).toEqual(['p:wood_door_ashen_a']);
    fireEvent.click(members[1]);
    expect(brush()).toEqual(['p:wood_door_dark_a']);
    expect(tile(container).dataset.asset).toBe('p:wood_door_dark_a');
    unmount();
    expect(tile(open().container).dataset.asset).toBe('p:wood_door_dark_a');
  });

  it('folds its members away without taking the prop back out of the scatter pool', () => {
    seedPack('p', doors());
    act(() => {
      useStore.getState().setActiveTool('scatterBrush');
      useStore.getState().updateScatterBrushSettings({ stampMode: false, assetIds: [] });
    });
    const { container } = open();
    fireEvent.click(tile(container));
    fireEvent.click(tile(container));
    expect(container.querySelector('[data-style-colours]')).toBeNull();
    expect(useStore.getState().tools.settings.scatterBrush.assetIds).toEqual(['p:wood_door_ashen_a']);
  });

  it('stars the member shown from a button beside the tile, and clears the place’s star whichever member shows', () => {
    seedPack('p', doors());
    const { container } = open();
    const star = () => tile(container).parentElement!.querySelector<HTMLElement>('[data-testid="shell-assets-star"]')!;
    expect(star().closest('[data-composite="tile"]')).toBeNull();
    expect([star().getAttribute('aria-label'), star().dataset.tip]).toEqual(['Add to favourites', 'Add to favourites']);
    fireEvent.click(star());
    expect(stars()).toEqual(['p:wood_door_ashen_a']);
    fireEvent.click(tile(container));
    fireEvent.click(all(container, '[data-style-colours] [data-swatch]')[2]);
    expect(star().getAttribute('aria-label')).toBe('Remove from favourites');
    fireEvent.click(star());
    expect(stars()).toEqual([]);
  });
});

describe('the views', () => {
  it('keep the starred, the picked and the used, each showing a member it holds, and say so when empty', () => {
    seedPack('p', { ...design('wood_door', ['Ashen', 'Dark', 'Light']), ...design('gate', ['Rusty']) });
    const { container, getByTestId } = open();
    view(container, 'favourites');
    expect(getByTestId('shell-assets-empty').textContent).toBe('Star a prop to keep it here.');
    view(container, 'recent');
    expect(getByTestId('shell-assets-empty').textContent).toBe('What you pick shows here.');
    view(container, 'used');
    expect(getByTestId('shell-assets-empty').textContent).toBe('Nothing of this kind is on the map yet.');
    act(() => useStore.getState().trackRecentUse('p:wood_door_light_a'));
    view(container, 'recent');
    expect(all(container, '[data-asset]').map((t) => t.dataset.asset)).toEqual(['p:wood_door_light_a']);
    expect(getByTestId('shell-assets-count').textContent).toBe('1');
    act(() => useStore.getState().toggleFavourite('p:wood_door_dark_a'));
    view(container, 'favourites');
    expect(all(container, '[data-asset]').map((t) => t.dataset.asset)).toEqual(['p:wood_door_dark_a']);
  });

  it('lights are listed and starred as props are; floors have no star and no Favourites', () => {
    seedPack('p', {
      ...design('sconce', ['Black', 'Brass'], { light: { preset: 'candle' } }),
      floor: { type: 'floor', material: 'Oak', gridSize: '5x5', pieceType: 'floor', variant: 'A', set: 'Floors', tags: [] } as unknown as ManifestEntry,
    });
    const lights = open('lights');
    expect(all(lights.container, '[data-asset]')).toHaveLength(1);
    expect(all(lights.container, '[data-testid="shell-assets-star"]')).toHaveLength(1);
    lights.unmount();
    const { container } = open('textures');
    expect(all(container, '[data-asset]')).toHaveLength(1);
    expect(all(container, '[data-testid="shell-assets-star"]')).toHaveLength(0);
    expect(all(container, '[data-view]').map((v) => v.textContent)).toEqual(['All', 'Recent', 'Used']);
  });
});
