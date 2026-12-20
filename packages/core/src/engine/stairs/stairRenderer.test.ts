// The railing a flight's art takes: its picked style's bar and post, else its kit's own, else the
// packs' first; none without railings on.
import { afterEach, describe, expect, it } from 'vitest';
import { stairArtOf } from './stairRenderer';
import { stairKitById } from '../../assets/stairKits';
import { resetAssetPackManager, seedPack } from '../../testing/seedCatalog';
import type { ManifestEntry, StairsMeasure } from '../packManifest';

const entry = (material: string, gridSize: string, stairs: StairsMeasure): ManifestEntry => ({ type: 'object', material, gridSize, pieceType: 'object', variant: 'A', set: 'Test_Stairs', tags: ['stairs'], stairs });

function seedKits(): void {
  const kit = (id: string, rail: boolean) => ({
    [`${id}_b_1x2_A`]: entry(`${id}_b`, '1x2', { kit: id, label: id, wide: 1, run: 1, painted: [0, 0, 1, 1], steps: 5 }),
    ...(rail && {
      [`${id}_rail_1x2_A`]: entry(`${id}_rail`, '1x2', { kit: id, label: id, wide: 1, run: 2, painted: [0.45, 0, 0.55, 2], part: 'rail' }),
      [`${id}_post_1x1_A`]: entry(`${id}_post`, '1x1', { kit: id, label: id, wide: 1, run: 1, painted: [0.4, 0.4, 0.6, 0.6], part: 'post' }),
    }),
  });
  seedPack('rp', { ...kit('overlay', false), ...kit('oak', true), ...kit('slate', true) });
}

afterEach(() => resetAssetPackManager());

describe('the railing a flight is drawn with', () => {
  it('takes its picked style’s bar and post', () => {
    seedKits();
    const rail = stairArtOf(stairKitById('oak'), { left: true, right: false, style: 'slate' })!.rail!;
    expect([rail.barId, rail.postId]).toEqual(['rp:slate_rail_1x2_A', 'rp:slate_post_1x1_A']);
    expect(rail.bar).toEqual({ tile: [1, 2], painted: [0.45, 0, 0.55, 2] });
  });

  it('falls back to its kit’s own for a style the packs lack, and to the packs’ first on a kit with none', () => {
    seedKits();
    expect(stairArtOf(stairKitById('slate'), { left: true, right: false, style: 'gone' })!.rail!.barId).toBe('rp:slate_rail_1x2_A');
    expect(stairArtOf(stairKitById('overlay'), { left: false, right: true })!.rail!.barId).toBe('rp:oak_rail_1x2_A');
    expect(stairArtOf(stairKitById('overlay'), { left: false, right: true, style: 'gone' })!.rail!.postId).toBe('rp:oak_post_1x1_A');
  });

  it('takes none without railings on', () => {
    seedKits();
    expect(stairArtOf(stairKitById('oak'))!.rail).toBeNull();
  });
});
