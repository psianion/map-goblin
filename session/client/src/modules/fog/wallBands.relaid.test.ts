// Part 1 — a map published before rock lines recorded their half width. The table draws the map
// with the same engine the editor does, and that engine lays the kit's rock again and saves the
// lines it laid, half width and all, over the ones the map came with. So the cloud is cut along
// such a map's rock once it is drawn, with no width guessed here; until then (and wherever the
// kit is not installed, so no rock is drawn either) a line with no half width is not cut.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@dnd/core/src/assets/textureLoader', async (orig) => (await import('@dnd/core/src/testing/caveSpeed')).mockTextureLoader(await orig<object>()));

import { freshMods, MEASURED_SET, openMap, seedMeasured, useFrames, withCaveKit, type SpeedMap } from '@dnd/core/src/testing/caveSpeed';
import type { DungeonLayer, RockLine } from '@dnd/core/src/store/types';
import { layerWallBands } from './wallBands';

const repoMap = (file: string): unknown => JSON.parse(readFileSync(resolve(process.cwd(), '../testdata', file), 'utf8'));
const warren = (): unknown => withCaveKit(repoMap('goblin-warren.mapbuilder'), MEASURED_SET);

type Doc = { layers: { id: string; type: string; rockLines?: RockLine[] }[] };

describe('rock lines saved without their half width', () => {
  it('are cut once the table has drawn the map, at the half its own laying records', async () => {
    useFrames();
    // The Warren as it is laid today: the lines the engine saves, half widths included.
    let mods = await freshMods();
    let open = openMap(mods, { name: 'Warren', file: warren, seed: seedMeasured, material: MEASURED_SET });
    open.drawAll();
    const laid = new Map(
      mods.store.useStore
        .getState()
        .layers.filter((l): l is DungeonLayer => l.type === 'dungeon' && !!l.rockLines?.length)
        .map((l) => [l.id, l.rockLines!]),
    );
    open.close();
    expect(laid.size).toBeGreaterThan(0);
    const halves = [...laid.values()].flat().map((l) => l.half);
    expect(halves.every((h) => h !== undefined && h > 0)).toBe(true);

    // …and as a map published before the half width was recorded carries them.
    const old = warren() as Doc;
    for (const layer of old.layers) {
      const lines = laid.get(layer.id);
      if (lines) layer.rockLines = lines.map(({ half: _half, ...line }) => line);
    }
    const OLD: SpeedMap = { name: 'Warren, published before', file: () => old, seed: seedMeasured, material: MEASURED_SET };
    mods = await freshMods();
    open = openMap(mods, OLD);
    const dungeons = (): DungeonLayer[] => mods.store.useStore.getState().layers.filter((l): l is DungeonLayer => laid.has(l.id) && l.type === 'dungeon');
    const rockPoints = (layer: DungeonLayer): number =>
      layerWallBands(layer, undefined)
        .filter((b) => b.half === laid.get(layer.id)![0]!.half)
        .reduce((s, b) => s + b.points.length, 0);

    // Loaded, not yet drawn: the lines have no half width, and their rock is not cut.
    expect(dungeons().flatMap((l) => l.rockLines ?? []).every((l) => l.half === undefined)).toBe(true);
    expect(dungeons().map(rockPoints).every((n) => n === 0)).toBe(true);

    // Drawn: the engine has laid the rock again and saved its lines with the half it laid at.
    open.drawAll();
    for (const layer of dungeons()) {
      expect(layer.rockLines!.map((l) => l.half)).toEqual(laid.get(layer.id)!.map((l) => l.half));
      expect(rockPoints(layer)).toBeGreaterThan(0);
    }
    open.close();
  }, 120_000);
});
