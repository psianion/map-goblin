// How much sweep work painted outlines add, counted on a known map: the Goblin Warren with every
// prop it places switched to block light and sight, its outlines filled from the placeholder
// props it places. A re-trace or a tracer change that moves these numbers is a speed change and
// has to be measured again (the sweep's cost grows faster than its segment count).
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { propEdges, propSegments, shapedPropSegments } from './propOcclusion';
import type { AnyChild, AssetChild } from './types';
import type { Layer } from '../store/types';
import { withFootprintPolys } from '../assets/propFootprint';
import { propEntries } from '../assets/packCatalog';
import type { PackManifest } from '../engine/packManifest';
import { resetAssetPackManager, seedPack } from '../testing/seedCatalog';

const PACKS = ['../../canvas/public/packs/gg-forge', '../../canvas/tests/fixtures/packs/test-props'];

beforeAll(() => {
  for (const pack of PACKS) {
    const dir = resolve(process.cwd(), pack);
    const file = readdirSync(dir).find((f) => /^pack-[0-9a-f]+\.json$/.test(f))!;
    const manifest = JSON.parse(readFileSync(resolve(dir, file), 'utf8')) as PackManifest;
    seedPack(manifest.name, manifest.entries);
  }
});
afterAll(() => resetAssetPackManager());

/** The Warren's layers with every placed prop blocking, before and after its outline is filled. */
function warren(): { plain: Layer[]; traced: Layer[] } {
  const props = new Set(propEntries().map((e) => e.id));
  const data = JSON.parse(readFileSync(resolve(process.cwd(), '../../session/testdata/goblin-warren.mapbuilder'), 'utf8')) as { layers: Layer[] };
  const plain = data.layers.map((l) =>
    l.type !== 'dungeon' ? l : { ...l, children: l.children.map((c): AnyChild => (c.childType === 'asset' && props.has(c.assetId) ? { ...c, blocksLight: true } : c)) },
  );
  return { plain, traced: withFootprintPolys(plain) };
}

const childrenOf = (layers: Layer[]) => layers.flatMap((l) => (l.type === 'dungeon' ? l.children : []));

describe('painted outlines on the Goblin Warren', () => {
  it('trace every blocking prop it places, each in at most twelve edges', () => {
    const blocking = childrenOf(warren().traced).filter((c): c is AssetChild => c.childType === 'asset' && !!c.blocksLight);
    expect(blocking).toHaveLength(133);
    expect(blocking.every((c) => !!c.footprintPoly)).toBe(true);
    expect(Math.max(...blocking.map((c) => propEdges(c).length))).toBeLessThanOrEqual(12);
  });

  it('hand the sweep a fixed number of prop edges', () => {
    const { plain, traced } = warren();
    // Rectangles: four edges a prop.
    expect(propSegments(childrenOf(plain))).toHaveLength(532);
    // Outlines: 93 of the 133 are piles, round enough to keep all twelve points.
    expect(propSegments(childrenOf(traced))).toHaveLength(1379);
    // Movement stops along the same outlines; rectangles stop none.
    expect(shapedPropSegments(childrenOf(plain))).toHaveLength(0);
    expect(shapedPropSegments(childrenOf(traced))).toHaveLength(1379);
  });
});
