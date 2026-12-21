// Clear water and steps in the editor: the Clear water swatch makes the next floor a clear water
// ground piece from the Floor tool and from the Water brush, and turns picked floors into clear
// water; the Floor card's Water and Steps rows write each field as one undo step a gesture; the
// dock's Steps set the next floor's, or the picked floors'.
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
import { FloorLook } from './LookColumn';
import { WaterColumn } from '@/editor/families/terrain/MaterialsColumn';
import { commitNewFloor } from '@dnd/core/src/engine/tools/newFloor';
import { paintGroundPiece, pieceLook } from '@dnd/core/src/engine/tools/MaterialTool';
import { brushMaterial, CLEAR_WATER_MATERIAL } from '@dnd/core/src/assets/materialKit';
import { CLEAR_WATER_TINT } from '@dnd/core/src/shared/clearWater';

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

beforeEach(() => {
  localStorage.clear();
  undoManager.clear();
  st().resetToDefault();
});
afterEach(cleanup);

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
    expect(drawn.clearWater).toEqual({ tint: CLEAR_WATER_TINT });
    expect(drawn.textureId).toBeUndefined();
  });

  it('is offered by the Floor tool’s own strip only', () => {
    seed([]);
    expect(render(<FloorLook />).queryByRole('button', { name: 'Clear water' })).toBeNull();
  });

  it('turns the picked floors into clear water in one undo step', () => {
    seed([shape('f1', { textureId: 'p:stone' }), shape('f2', { contours: [square(10)], textureId: 'p:stone' })], ['f1']);
    render(<FloorLook tool={floorTool} />).getByRole('button', { name: 'Clear water' }).click();
    expect(piece('f1')).toMatchObject({ ground: true, clearWater: { tint: CLEAR_WATER_TINT }, textureId: undefined });
    expect(piece('f2').clearWater).toBeUndefined();
    undoManager.undo();
    expect(piece('f1')).toMatchObject({ textureId: 'p:stone' });
    expect(piece('f1').clearWater).toBeUndefined();
    expect(piece('f1').ground).toBeUndefined();
  });

  it('comes first in the Water brush’s column, and a stroke with it paints a clear water ground piece with no shore', () => {
    seed([]);
    const view = render(<WaterColumn />);
    const tiles = view.getAllByRole('button');
    expect(tiles[0].getAttribute('aria-label')).toBe('Clear water');
    tiles[0].click();
    const s = st().tools.settings.material as MaterialToolSettings;
    const material = brushMaterial(s, 'water');
    expect(material).toBe(CLEAR_WATER_MATERIAL);
    paintGroundPiece(layer(), 'l1', [square(2)], material, pieceLook(material, s), false);
    const [painted] = added();
    expect(painted).toMatchObject({ name: 'Water 1', ground: true, clearWater: { tint: CLEAR_WATER_TINT } });
    expect(painted.textureId).toBeUndefined();
    expect(painted.shore).toBeUndefined();
    expect(painted.edgeMaterial).toBeUndefined();
    // The brush hides its Shore fields with clear water in hand.
    useStore.setState((d) => {
      d.tools.activeTool = 'water';
    });
    expect(reg.settingById('material.shore')?.visibleWhen?.(() => undefined)).toBe(false);
    expect(reg.settingById('material.border')?.visibleWhen?.(() => undefined)).toBe(false);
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
