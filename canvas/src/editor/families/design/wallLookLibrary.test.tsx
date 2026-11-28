// The Wall tool's Look strip ends, as the Floor tool's does, in From library: every wall set,
// not just the strip's few, is one pick away while drawing walls.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';

vi.mock('@/editor/PackThumbnailCanvas', () => ({ PackThumbnailCanvas: () => <canvas /> }));

import { openAssetsRef } from './openAssets';
import { FloorLook, WallLook } from './LookColumn';

afterEach(() => {
  openAssetsRef.current = null;
});

describe('From library on the Look strips', () => {
  it('opens the library on walls from the Wall tool’s strip, as on floors from the Floor tool’s', () => {
    const open = vi.fn();
    openAssetsRef.current = open;
    const walls = render(<WallLook />);
    walls.getByRole('button', { name: /From library/ }).click();
    expect(open).toHaveBeenLastCalledWith('wall');
    walls.unmount();
    const floors = render(<FloorLook />);
    floors.getByRole('button', { name: /From library/ }).click();
    expect(open).toHaveBeenLastCalledWith('floor');
  });
});
