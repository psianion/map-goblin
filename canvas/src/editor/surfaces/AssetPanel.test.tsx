// The asset library's pages and headings: a page never ends on an open heading with nothing
// under it, and a folded heading takes nothing from the page.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';

vi.mock('@/editor/PackThumbnailCanvas', () => ({
  PackThumbnailCanvas: ({ textureId }: { textureId: string }) => <canvas data-art={textureId} />,
}));

import { resetAssetPackManager, seedPack } from '@dnd/core/src/testing/seedCatalog';
import type { ManifestEntry } from '@dnd/core/src/engine/packManifest';
import { useShell } from '@/editor/shell/shellStore';
import { resetViewPrefsForTests } from '@/editor/viewPrefs';
import { AssetPanel } from './AssetPanel';

/** `n` props in one set, each a family of its own. */
function props(set: string, n: number): Record<string, ManifestEntry> {
  const out: Record<string, ManifestEntry> = {};
  for (let i = 0; i < n; i++) {
    const material = `${set}_thing_${i}`;
    out[`${material}_1x1_object_A`] = { type: 'object', material, gridSize: '1x1', pieceType: 'object', variant: 'A', frame: { x: 0, y: 0, w: 200, h: 200 }, set, tags: [] } as ManifestEntry;
  }
  return out;
}

afterEach(() => {
  resetAssetPackManager();
  localStorage.clear();
  resetViewPrefsForTests();
  act(() => useShell.setState({ assets: null }));
});

const headings = (c: HTMLElement) =>
  [...c.querySelectorAll<HTMLElement>('section[data-heading]')].map((s) => `${s.dataset.heading} ${s.querySelectorAll('[data-asset]').length}`);

describe('asset library pages', () => {
  it('ends a page inside a heading’s tiles and shows the next heading only with tiles under it', () => {
    seedPack('demo', { ...props('demo-door-props', 50), ...props('demo-camp', 50), ...props('demo-gear', 50) });
    act(() => useShell.setState({ assets: 'props' }));
    const { container, getByText } = render(<AssetPanel />);
    // 96 a page: all 50 of the first set, 46 of the second, the third not yet; the set names read as words.
    expect(headings(container)).toEqual(['Door props 50', 'Camp 46']);
    fireEvent.click(getByText('Show more'));
    expect(headings(container)).toEqual(['Door props 50', 'Camp 50', 'Gear 50']);
  });

  it('gives a folded heading’s place on the page to the headings after it', () => {
    seedPack('demo', { ...props('demo-door-props', 50), ...props('demo-camp', 50), ...props('demo-gear', 50) });
    act(() => useShell.setState({ assets: 'props' }));
    const { container } = render(<AssetPanel />);
    act(() => container.querySelector<HTMLElement>('[data-fold="Door props"]')!.click());
    expect(headings(container)).toEqual(['Door props 0', 'Camp 50', 'Gear 46']);
  });
});
