// Clear water and steps in the editor: the Clear water swatch makes the next floor a clear water
// ground piece from the Floor tool, starting as the ground under it gives, and turns picked
// floors into clear water; the Water brush's preset tiles set the next water and the picked
// waters; no list offers the old water textures; the Floor card's Water and Steps rows write each
// field as one undo step a gesture; the dock's Steps set the next floor's, or the picked floors'.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

vi.mock('@/editor/PackThumbnailCanvas', () => ({ PackThumbnailCanvas: () => <canvas /> }));

import { setClipperModule } from '@/geometry/Clipper2Engine';
import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import { createDefaultState, createDungeonLayer } from '@/store/factories';
import { validateRegistry } from '@/editor/registry/validate';
import type { DungeonLayer, MaterialToolSettings, ShapeChild } from '@/store/types';
import { createRegistry } from '@/editor/registry';
import { RAIL_TOOLS } from '@/editor/registry/rail';
import { SHARED_SETTINGS } from '@/editor/registry/shared';
import { createSettings } from '@/editor/registry/settings';
import type { CardFieldDef } from '@/editor/registry/types';
import { cards, families } from '@/editor/families';
import { DESIGN_CARDS } from './index';
import { floorTool } from './floor';
import { FloorLook, FloorWater } from './LookColumn';
import { WaterColumn } from '@/editor/families/terrain/MaterialsColumn';
import { commitNewFloor, presetWater, startingWater } from '@dnd/core/src/engine/tools/newFloor';
import { paintGroundPiece, pieceLook } from '@dnd/core/src/engine/tools/MaterialTool';
import { brushMaterial, brushMaterialIds, CLEAR_WATER_MATERIAL, floorTextureEntries } from '@dnd/core/src/assets/materialKit';
import { CLEAR_WATER_TINT, presetLook } from '@dnd/core/src/shared/clearWater';
import { floorCandidates, pickFloorTexture } from '@/editor/models/assetStrip';
import { getAssetPackManager } from '@dnd/core/src/engine/assetPackInstance';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  setClipperModule(await mod.default({ wasmBinary }));
}, 30_000);

const reg = createRegistry({ rail: RAIL_TOOLS, families: [...families], shared: SHARED_SETTINGS, cards: [...cards] });
const settings = createSettings(reg, useStore);
const st = () => useStore.getState();
const layer = () => st().layers.find((l) => l.id === 'l1') as DungeonLayer;
const piece = (id: string) => layer().children.find((c) => c.id === id) as ShapeChild;
const added = () => layer().children.filter((c): c is ShapeChild => c.childType === 'shape' && c.id !== 'f1');

const square = (x: number): [number, number][] => [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]];

function shape(id: string, over: Partial<ShapeChild> = {}): ShapeChild {
  return {
    id, name: id, childType: 'shape', visible: true, shapeType: 'rectangle', contours: [square(0)],
    textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff',
    ...over,
  };
}

function seed(children: ShapeChild[], ids: string[] = []) {
  const levelId = st().ui.activeLevelId;
  const l = { ...createDungeonLayer('Stone floor', levelId), id: 'l1', children };
  useStore.setState((s) => {
    s.layers = [l];
    s.ui.activeLayerId = 'l1';
    s.selection.selectedIds = ids;
    s.tools.settings.floorWalls = 'stone-set';
  });
}

function field(id: string): CardFieldDef<'shape'> {
  const f = DESIGN_CARDS.find((c) => c.kind === 'shape')?.fields.find((x) => x.id === id);
  if (!f) throw new Error(`no field ${id}`);
  return f as unknown as CardFieldDef<'shape'>;
}

const GRASS = 'gg-forge:wild_grass_8x8_floor_A';
const WATER = 'gg-forge:wild_water_8x8_floor_A';
const packs = getAssetPackManager() as unknown as { manifestCache: Map<string, unknown>; catalogVersion: number };

beforeEach(() => {
  localStorage.clear();
  undoManager.clear();
  st().resetToDefault();
  // A pack that ships grass, dirt and the old water texture.
  packs.manifestCache.set('gg-forge', {
    name: 'gg-forge',
    description: '',
    version: '1.0.0',
    bundleSize: 0,
    atlases: {},
    files: {},
    entries: {
      wild_grass_8x8_floor_A: { type: 'floor', material: 'wild_grass', gridSize: '8x8', set: 'GG_Wild_Ground', tags: ['outdoor', 'grass'] },
      wild_dirt_8x8_floor_A: { type: 'floor', material: 'wild_dirt', gridSize: '8x8', set: 'GG_Wild_Ground', tags: ['outdoor', 'dirt'] },
      wild_water_8x8_floor_A: { type: 'floor', material: 'wild_water', gridSize: '8x8', set: 'GG_Wild_Ground', tags: ['outdoor', 'water'] },
    },
  });
  packs.catalogVersion++;
});
afterEach(() => {
  cleanup();
  packs.manifestCache.delete('gg-forge');
  packs.catalogVersion++;
});

describe('the Clear water and Steps settings', () => {
  it('pass every registry rule, bindings included, on a fresh store', () => {
    expect(validateRegistry({ rail: RAIL_TOOLS, families: [...families], shared: SHARED_SETTINGS, cards: [...cards] }, createDefaultState())).toEqual([]);
  });
});

describe('the Clear water swatch', () => {
  it('makes the next floor the Floor tool draws a clear water ground piece, its Walls None', () => {
    seed([shape('f1', { textureId: 'p:stone' })]);
    const view = render(<FloorLook tool={floorTool} />);
    view.getByRole('button', { name: 'Clear water' }).click();
    expect(st().tools.settings.floorClearWater).toBe(true);
    expect(st().tools.settings.floorWalls).toBeUndefined();
    // Nothing already placed changes.
    expect(piece('f1').clearWater).toBeUndefined();

    commitNewFloor('Draw rectangle', 'l1', shape('new', { contours: [square(10)], textureId: 'p:stone' }));
    const [drawn] = added();
    expect(drawn.ground).toBe(true);
    // Over no outdoor ground it starts as the pool of old.
    expect(drawn.clearWater).toEqual(presetLook('pool'));
    expect(drawn.textureId).toBeUndefined();
  });

  it('starts new water by the ground under it: a pond with the dirt shore over outdoor ground, a pool over a floor', () => {
    seed([shape('g1', { ground: true, textureId: GRASS, contours: [[[0, 0], [30, 0], [30, 30], [0, 30]]] }), shape('f1', { textureId: 'p:stone', contours: [square(20)] })]);
    expect(startingWater(layer(), 5, 5)).toEqual({ clearWater: presetLook('pond'), shore: 'default' });
    expect(startingWater(layer(), 22, 2)).toEqual({ clearWater: presetLook('pool') });
  });

  it('is offered by the Floor tool’s own strip only', () => {
    seed([]);
    expect(render(<FloorLook />).queryByRole('button', { name: 'Clear water' })).toBeNull();
  });

  it('turns the picked floors into clear water in one undo step', () => {
    seed([shape('f1', { textureId: 'p:stone' }), shape('f2', { contours: [square(10)], textureId: 'p:stone' })], ['f1']);
    render(<FloorLook tool={floorTool} />).getByRole('button', { name: 'Clear water' }).click();
    expect(piece('f1')).toMatchObject({ ground: true, clearWater: presetLook('pool'), textureId: undefined });
    expect(piece('f2').clearWater).toBeUndefined();
    undoManager.undo();
    expect(piece('f1')).toMatchObject({ textureId: 'p:stone' });
    expect(piece('f1').clearWater).toBeUndefined();
    expect(piece('f1').ground).toBeUndefined();
  });

  it('gives the picked floors the preset, shore, shore width and shallow line in hand', () => {
    seed([shape('f1', { textureId: 'p:stone' })], ['f1']);
    useStore.setState((s) => {
      Object.assign(s.tools.settings.material, { waterPreset: 'sea', shore: GRASS, shoreWidth: 1, shallowLine: true });
    });
    render(<FloorLook tool={floorTool} />).getByRole('button', { name: 'Clear water' }).click();
    expect(piece('f1')).toMatchObject({ ground: true, clearWater: presetLook('sea'), shore: GRASS, shoreWidth: 1, shallowLine: true });
    undoManager.undo();
    expect(piece('f1')).toMatchObject({ textureId: 'p:stone' });
    for (const key of ['clearWater', 'shore', 'shoreWidth', 'shallowLine'] as const) expect(piece('f1')[key], key).toBeUndefined();
  });
});

describe('the Floor tool with Clear water in hand', () => {
  const SHORE_ROWS = ['material.shore', 'material.shoreWidth', 'material.shallowLine'];
  const inHand = (on: boolean) =>
    useStore.setState((s) => {
      s.tools.activeTool = 'rectangle';
      s.tools.settings.floorClearWater = on ? true : undefined;
    });
  const shown = () => reg.settingsByHome('floor', 'panel').filter((d) => !d.visibleWhen || d.visibleWhen((id) => settings.getSetting(id))).map((d) => d.id);

  it('shows the Water brush’s five preset tiles and its three shore rows, and neither without it', () => {
    seed([]);
    expect(floorTool.dock.map((c) => c.render)).toContain(FloorWater);
    inHand(false);
    expect(render(<FloorWater />).queryAllByRole('button')).toHaveLength(0);
    for (const id of SHORE_ROWS) expect(shown(), id).not.toContain(id);
    cleanup();
    inHand(true);
    const tiles = render(<FloorWater />).getAllByRole('button');
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual(['Pool', 'Pond', 'River', 'Swamp', 'Sea']);
    for (const t of tiles) expect(t.getAttribute('data-tip')).toBeTruthy();
    for (const id of SHORE_ROWS) expect(shown(), id).toContain(id);
    // The brush with a plain material in hand still shows none, whatever the Floor tool holds.
    useStore.setState((s) => {
      s.tools.activeTool = 'material';
    });
    for (const id of SHORE_ROWS) expect(shown(), id).not.toContain(id);
  });

  it('leaves Walls, Steps and Step width out of the dock until a texture is picked', () => {
    seed([]);
    settings.setSetting('floor.steps', 2);
    const dock = () => reg.settingsByHome('floor', 'dock').filter((d) => !d.visibleWhen || d.visibleWhen((id) => settings.getSetting(id))).map((d) => d.id);
    const without = ['floor.shape', 'edit.curve', 'edit.nodeMode', 'floor.height'];
    inHand(true);
    expect(dock()).toEqual(without);
    pickFloorTexture(GRASS);
    expect(st().tools.settings.floorClearWater).toBeUndefined();
    expect(dock()).toEqual(['floor.shape', 'floor.walls', 'edit.curve', 'edit.nodeMode', 'floor.height', 'floor.steps', 'floor.stepWidth']);
  });

  it('draws water with the preset, shore, shore width and shallow line in hand, and by the ground with no preset', () => {
    seed([shape('g1', { ground: true, textureId: GRASS, contours: [[[0, 0], [60, 0], [60, 30], [0, 30]]] })]);
    inHand(true);
    const drawn = (x: number) => {
      const have = new Set(layer().children.map((c) => c.id));
      commitNewFloor('Draw rectangle', 'l1', shape(`new-${x}`, { contours: [square(x)], textureId: 'p:stone' }));
      return layer().children.find((c) => !have.has(c.id)) as ShapeChild;
    };
    const byGround = drawn(10);
    expect(byGround).toMatchObject({ clearWater: presetLook('pond'), shore: 'default' });
    expect(byGround.shoreWidth).toBeUndefined();

    render(<FloorWater />).getByRole('button', { name: 'Swamp' }).click();
    expect(drawn(20)).toMatchObject({ ground: true, clearWater: presetLook('swamp') });
    expect(drawn(30).shore).toBeUndefined();
    settings.setSetting('material.shore', GRASS);
    settings.setSetting('material.shoreWidth', 1);
    settings.setSetting('material.shallowLine', true);
    expect(drawn(40)).toMatchObject({ clearWater: presetLook('swamp'), shore: GRASS, shoreWidth: 1, shallowLine: true });
    // Water already placed keeps its look.
    expect(piece(byGround.id).clearWater).toEqual(presetLook('pond'));
  });

  it('shares its preset with the Water brush, both ways', () => {
    seed([]);
    inHand(true);
    render(<FloorWater />).getByRole('button', { name: 'River' }).click();
    cleanup();
    const brush = render(<WaterColumn />);
    expect(brush.getByRole('button', { name: 'River' }).getAttribute('aria-pressed')).toBe('true');
    brush.getByRole('button', { name: 'Sea' }).click();
    cleanup();
    expect(render(<FloorWater />).getByRole('button', { name: 'Sea' }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the Water brush’s presets', () => {
  it('are the five picture tiles, each with a tip, and a stroke paints the one picked', () => {
    seed([]);
    const view = render(<WaterColumn />);
    const tiles = view.getAllByRole('button');
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual(['Pool', 'Pond', 'River', 'Swamp', 'Sea']);
    for (const t of tiles) expect(t.getAttribute('data-tip')).toBeTruthy();
    tiles[1].click();
    const s = st().tools.settings.material as MaterialToolSettings;
    expect(s.waterPreset).toBe('pond');
    const material = brushMaterial(s, 'water');
    expect(material).toBe(CLEAR_WATER_MATERIAL);
    paintGroundPiece(layer(), 'l1', [square(2)], material, pieceLook(material, s, presetWater('pond')), false);
    const [painted] = added();
    expect(painted).toMatchObject({ name: 'Water 1', ground: true, clearWater: presetLook('pond'), shore: 'default' });
    expect(painted.textureId).toBeUndefined();
    expect(painted.edgeMaterial).toBeUndefined();
    // The brush shows its Shore fields with water in hand, and no Border.
    useStore.setState((d) => {
      d.tools.activeTool = 'water';
    });
    expect(reg.settingById('material.shore')?.visibleWhen?.(() => undefined)).toBe(true);
    expect(reg.settingById('material.border')?.visibleWhen?.(() => undefined)).toBe(false);
  });

  it('change the picked waters in one undo step, and nothing else placed', () => {
    seed([shape('w1', { ground: true, clearWater: { tint: CLEAR_WATER_TINT, level: 1 } }), shape('w2', { ground: true, contours: [square(10)], clearWater: { tint: CLEAR_WATER_TINT } })], ['w1']);
    render(<WaterColumn />).getByRole('button', { name: 'Sea' }).click();
    expect(piece('w1').clearWater).toEqual({ ...presetLook('sea'), level: 1 });
    expect(piece('w2').clearWater).toEqual({ tint: CLEAR_WATER_TINT });
    undoManager.undo();
    expect(piece('w1').clearWater).toEqual({ tint: CLEAR_WATER_TINT, level: 1 });
  });

  it('leave the old water textures out of every list', () => {
    expect(brushMaterialIds('material')).not.toContain(WATER);
    expect(brushMaterialIds('terrain')).not.toContain(WATER);
    expect(floorTextureEntries().map((e) => e.id)).not.toContain(WATER);
    expect(floorCandidates([WATER], WATER, WATER)).not.toContain(WATER);
  });
});

describe('the Floor card’s Water rows', () => {
  const pool = () => shape('w1', { ground: true, clearWater: { tint: CLEAR_WATER_TINT } });

  it('show for clear water only, with no Walls or floor Colour', () => {
    const plain = shape('f1', { textureId: 'p:stone' });
    expect(field('card.floor.water.depth').visibleWhen?.(pool())).toBe(true);
    expect(field('card.floor.water.depth').visibleWhen?.(plain)).toBe(false);
    expect(field('card.floor.walls').visibleWhen?.(pool())).toBe(false);
    expect(field('card.floor.colour').visibleWhen?.(pool())).toBe(false);
  });

  it('write each field, a slider’s drag as one undo step', () => {
    seed([pool()], ['w1']);
    const cases: [string, string, unknown][] = [
      ['card.floor.waterColour', 'tint', '#2080c0'],
      ['card.floor.water.depth', 'depth', 0.6],
      ['card.floor.water.rimShade', 'rimShade', 0.8],
      ['card.floor.water.rimWidth', 'rimWidth', 1.5],
      ['card.floor.water.lines', 'lines', 0.4],
      ['card.floor.water.lineSize', 'lineSize', 3],
      ['card.floor.water.lineSoftness', 'lineSoftness', 0.3],
    ];
    for (const [id, key, value] of cases) {
      const before = piece('w1').clearWater;
      // A drag: two values, then the one it ends on.
      const f = field(id);
      if (typeof value === 'number') f.write(useStore, ['w1'], value / 2);
      f.write(useStore, ['w1'], value);
      expect((piece('w1').clearWater as unknown as Record<string, unknown>)[key]).toBe(value);
      expect(f.read(piece('w1'))).toBe(value);
      undoManager.undo();
      expect(piece('w1').clearWater).toEqual(before);
      undoManager.redo();
    }
  });

  it('pick a new pattern with New pattern, one undo step a press', () => {
    seed([pool()], ['w1']);
    field('card.floor.water.lineSeed').write(useStore, ['w1'], 0);
    const seedNow = piece('w1').clearWater?.lineSeed;
    expect(seedNow).toBeGreaterThan(0);
    undoManager.undo();
    expect(piece('w1').clearWater?.lineSeed).toBeUndefined();
  });

  it('write Clarity, the level and its Auto switch, one undo step each', () => {
    seed([pool()], ['w1']);
    field('card.floor.water.clarity').write(useStore, ['w1'], 0.4);
    expect(piece('w1').clearWater?.clarity).toBe(0.4);
    // Flat ground: the automatic level is half a square over it.
    expect(field('card.floor.water.levelAuto').read(piece('w1'))).toBe(true);
    expect(field('card.floor.water.level').read(piece('w1'))).toBe(0.5);
    field('card.floor.water.levelAuto').write(useStore, ['w1'], false);
    expect(piece('w1').clearWater?.level).toBe(0.5);
    field('card.floor.water.level').write(useStore, ['w1'], 2);
    expect(piece('w1').clearWater?.level).toBe(2);
    expect(field('card.floor.water.levelAuto').read(piece('w1'))).toBe(false);
    undoManager.undo();
    expect(piece('w1').clearWater?.level).toBe(0.5);
    field('card.floor.water.levelAuto').write(useStore, ['w1'], true);
    expect(piece('w1').clearWater).not.toHaveProperty('level');
  });

  it('show the level the water would have on Auto among the water it touches, its own set level aside', () => {
    const flat = shape('w1', { ground: true, clearWater: { tint: CLEAR_WATER_TINT } });
    const sunk = shape('w2', { ground: true, contours: [square(2)], height: -1, clearWater: { tint: CLEAR_WATER_TINT } });
    seed([flat, sunk], ['w2']);
    const level = () => field('card.floor.water.level').read(piece('w2'));
    expect(level()).toBe(0.5);
    field('card.floor.water.level').write(useStore, ['w2'], 3);
    expect(level()).toBe(3);
    // Turned off again while it is set: the level Auto would give, not a lone sunk bed's -0.5.
    field('card.floor.water.levelAuto').write(useStore, ['w2'], false);
    expect(level()).toBe(0.5);
  });

  it('pick a preset by its tile and show it, and write the shore as clear water stores it', () => {
    seed([pool()], ['w1']);
    expect(field('card.floor.water.preset').read(piece('w1'))).toBe('pool');
    field('card.floor.water.preset').write(useStore, ['w1'], 'river');
    expect(piece('w1').clearWater).toEqual(presetLook('river'));
    expect(field('card.floor.water.preset').read(piece('w1'))).toBe('river');
    // No shore stored is none; the dirt floor is stored as the default.
    expect(field('card.floor.shore').read(piece('w1'))).toBe('none');
    expect(field('card.floor.shoreWidth').visibleWhen?.(piece('w1'))).toBe(false);
    field('card.floor.shore').write(useStore, ['w1'], GRASS);
    expect(piece('w1').shore).toBe(GRASS);
    field('card.floor.shore').write(useStore, ['w1'], 'none');
    expect(piece('w1').shore).toBeUndefined();
    expect(field('card.floor.shallowLine').visibleWhen?.(piece('w1'))).toBe(true);
  });

  it('let a texture turn clear water back into a floor', () => {
    seed([pool()], ['w1']);
    field('card.floor.texture').write(useStore, ['w1'], 'p:stone');
    expect(piece('w1').clearWater).toBeUndefined();
    expect(piece('w1').textureId).toBe('p:stone');
  });
});

describe('Steps', () => {
  it('on the dock set the next floor’s, and with floors picked change theirs', () => {
    seed([shape('f1', { textureId: 'p:stone' })]);
    expect(settings.setSetting('floor.steps', 3)).toBe(true);
    expect(settings.setSetting('floor.stepWidth', 0.75)).toBe(true);
    expect(piece('f1').steps).toBeUndefined();
    commitNewFloor('Draw rectangle', 'l1', shape('new', { contours: [square(10)] }));
    expect(added()[0].steps).toEqual({ count: 3, width: 0.75 });

    useStore.setState((s) => {
      s.selection.selectedIds = ['f1'];
    });
    expect(settings.getSetting('floor.steps')).toBe(0);
    settings.setSetting('floor.steps', 2);
    expect(piece('f1').steps).toEqual({ count: 2 });
    expect(settings.getSetting('floor.steps')).toBe(2);
    undoManager.undo();
    expect(piece('f1').steps).toBeUndefined();
  });

  it('on the card write count, width, line, shade and lift undoably; 0 takes them off', () => {
    seed([shape('f1', { textureId: 'p:stone' })], ['f1']);
    field('card.floor.steps').write(useStore, ['f1'], 4);
    expect(piece('f1').steps).toEqual({ count: 4 });
    for (const [id, key, value] of [
      ['card.floor.stepWidth', 'width', 1],
      ['card.floor.steps.line', 'line', 0.3],
      ['card.floor.steps.shade', 'shade', 0.9],
      ['card.floor.steps.lift', 'lift', 0.6],
    ] as const) {
      field(id).write(useStore, ['f1'], value);
      expect(piece('f1').steps?.[key]).toBe(value);
      undoManager.undo();
      expect(piece('f1').steps?.[key]).toBeUndefined();
    }
    field('card.floor.steps').write(useStore, ['f1'], 0);
    expect(piece('f1').steps).toBeUndefined();
  });
});
