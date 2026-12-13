import { describe, it, expect, beforeEach } from 'vitest';
import { useStore } from './store';
import { AddChildCommand, ChildOrderCommand, LayerWallLookCommand, PresetApplyCommand, PropertyCommand, RemoveChildCommand, ReorderChildCommand, SetAmbientLightCommand, SetEnvironmentSettingsCommand, SetFogLookCommand, SetGroupMergedCommand, SetTimeTintCommand, ShapeStyleCommand, UpdateChildCommand, createChildRemovalCommand, createSelectionRemovalCommand } from './commands';
import { createDungeonLayer } from './factories';
import { undoManager } from './undoManager';
import { DUNGEON_STYLE_PRESETS } from './presetRegistry';
import { resolveStyle } from '../engine/styleResolver';
import type { AssetChild, DoorChild, LightChild, ShapeChild, WallSegment, ZoneChild } from '../shared/types';
import type { DungeonLayer, DungeonStyle } from './types';
import { ringStyles, standaloneWallLook, styleValueOrDefault, styleWallLook } from '../shared/wallLook';

describe('PropertyCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  it('execute applies after values via updateLayer', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer) throw new Error('No dungeon layer');
    expect(layer.locked).toBe(false);

    const cmd = new PropertyCommand(
      'Lock layer',
      { type: 'layer', layerId: layer.id },
      { locked: false },
      { locked: true },
    );
    cmd.execute();

    const updated = useStore.getState().layers.find((l) => l.id === layer.id);
    expect(updated?.locked).toBe(true);
  });

  it('undo applies before values via updateLayer', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer) throw new Error('No dungeon layer');

    const cmd = new PropertyCommand(
      'Lock layer',
      { type: 'layer', layerId: layer.id },
      { locked: false },
      { locked: true },
    );
    cmd.execute();
    cmd.undo();

    const restored = useStore.getState().layers.find((l) => l.id === layer.id);
    expect(restored?.locked).toBe(false);
  });

  // F10 (NIT-11): renaming stays allowed on a locked layer — it's metadata,
  // not geometry, matching Hide/Show (also unguarded) on a locked layer.
  // LayerRow/ChildRow's rename path goes straight through PropertyCommand/
  // UpdateChildCommand with no blockedLayerReason check, unlike delete and
  // duplicate — this documents that as a deliberate decision, not a gap.
  it('renaming a locked layer succeeds — rename is metadata, not a geometry edit', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer) throw new Error('No dungeon layer');
    state.updateLayer(layer.id, { locked: true });

    const cmd = new PropertyCommand(
      'Rename layer',
      { type: 'layer', layerId: layer.id },
      { name: layer.name },
      { name: 'New name' },
    );
    cmd.execute();

    const renamed = useStore.getState().layers.find((l) => l.id === layer.id);
    expect(renamed?.locked).toBe(true);
    expect(renamed?.name).toBe('New name');
  });

  it('execute/undo with type child uses updateChild', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');

    const shape: ShapeChild = {
      id: 'prop-test-child',
      name: 'Prop Test',
      childType: 'shape',
      visible: true,
      shapeType: 'rectangle',
      contours: [[[0, 0], [4, 0], [4, 4], [0, 4]]],
      roughnessEnabled: false,
      textureScale: 1,
      textureOffsetX: 0,
      textureOffsetY: 0,
      textureFillRotation: 0,
      textureTint: '#ffffff',
    };
    useStore.getState().addChild(layer.id, shape);

    const cmd = new PropertyCommand(
      'Hide child',
      { type: 'child', layerId: layer.id, childId: shape.id },
      { visible: true },
      { visible: false },
    );
    cmd.execute();

    const afterExec = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    const childAfter = afterExec.children.find((c) => c.id === shape.id);
    expect(childAfter?.visible).toBe(false);

    cmd.undo();

    const afterUndo = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    const childRestored = afterUndo.children.find((c) => c.id === shape.id);
    expect(childRestored?.visible).toBe(true);
  });

  it('execute applies visibility change via updateLayer', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer) throw new Error('No dungeon layer');
    expect(layer.visible).toBe(true);

    const cmd = new PropertyCommand(
      'Hide layer',
      { type: 'layer', layerId: layer.id },
      { visible: true },
      { visible: false },
    );
    cmd.execute();

    const updated = useStore.getState().layers.find((l) => l.id === layer.id);
    expect(updated?.visible).toBe(false);
  });
});

describe('ReorderChildCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  function makeShape(id: string): ShapeChild {
    return {
      id,
      name: id,
      childType: 'shape',
      visible: true,
      shapeType: 'rectangle',
      contours: [[[0, 0], [4, 0], [4, 4], [0, 4]]],
      roughnessEnabled: false,
      textureScale: 1,
      textureOffsetX: 0,
      textureOffsetY: 0,
      textureFillRotation: 0,
      textureTint: '#ffffff',
    };
  }

  it('execute moves the child from fromIndex to toIndex', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    state.addChild(layer.id, makeShape('c1'));
    state.addChild(layer.id, makeShape('c2'));
    state.addChild(layer.id, makeShape('c3'));

    new ReorderChildCommand('Reorder', layer.id, 0, 2).execute();

    const after = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    expect(after.children.map((c) => c.id)).toEqual(['c2', 'c3', 'c1']);
  });

  it('undo restores the original order', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    state.addChild(layer.id, makeShape('c1'));
    state.addChild(layer.id, makeShape('c2'));
    state.addChild(layer.id, makeShape('c3'));

    const cmd = new ReorderChildCommand('Reorder', layer.id, 0, 2);
    cmd.execute();
    cmd.undo();

    const after = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    expect(after.children.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
  });

  it('redo (execute after undo) reapplies the reorder', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    state.addChild(layer.id, makeShape('c1'));
    state.addChild(layer.id, makeShape('c2'));
    state.addChild(layer.id, makeShape('c3'));

    const cmd = new ReorderChildCommand('Reorder', layer.id, 0, 2);
    cmd.execute();
    cmd.undo();
    cmd.execute();

    const after = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    expect(after.children.map((c) => c.id)).toEqual(['c2', 'c3', 'c1']);
  });
});

describe('SetAmbientLightCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  it('execute sets the map ambient color', () => {
    const before = useStore.getState().mapSettings.ambientLight;
    new SetAmbientLightCommand(before, '#ff8800').execute();
    expect(useStore.getState().mapSettings.ambientLight).toBe('#ff8800');
  });

  it('undo restores the previous ambient color', () => {
    const before = useStore.getState().mapSettings.ambientLight;
    const cmd = new SetAmbientLightCommand(before, '#ff8800');
    cmd.execute();
    cmd.undo();
    expect(useStore.getState().mapSettings.ambientLight).toBe(before);
  });
});

describe('SetTimeTintCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  it('sets one time’s tint and leaves the map tint and the other times alone', () => {
    const ambient = useStore.getState().mapSettings.ambientLight;
    new SetTimeTintCommand('night', null, '#ff0000').execute();
    expect(useStore.getState().mapSettings.timeTints).toEqual({ night: '#ff0000' });
    expect(useStore.getState().mapSettings.ambientLight).toBe(ambient);
  });

  it('undo takes it back off the map; a clear and its undo put it back', () => {
    const set = new SetTimeTintCommand('dusk', null, '#884422');
    set.execute();
    set.undo();
    expect(useStore.getState().mapSettings).not.toHaveProperty('timeTints');
    set.execute();
    new SetTimeTintCommand('dawn', null, '#ffeedd').execute();
    const clear = new SetTimeTintCommand('dusk', '#884422', null);
    clear.execute();
    expect(useStore.getState().mapSettings.timeTints).toEqual({ dawn: '#ffeedd' });
    clear.undo();
    expect(useStore.getState().mapSettings.timeTints).toEqual({ dawn: '#ffeedd', dusk: '#884422' });
  });
});

describe('SetFogLookCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  const look = { base: '#ffffff', layers: [], wind: 4, fade: 4, veil: 0.22, glow: 1 } as unknown as import('./types').FogLook;

  it('a map that never authored a look has none, and execute writes it', () => {
    expect(useStore.getState().mapSettings.fogLook).toBeUndefined();
    new SetFogLookCommand(undefined, look).execute();
    expect(useStore.getState().mapSettings.fogLook).toEqual(look);
  });

  it('undo takes an authored look back to never-authored', () => {
    const cmd = new SetFogLookCommand(undefined, look);
    cmd.execute();
    cmd.undo();
    expect('fogLook' in useStore.getState().mapSettings).toBe(false);
  });

  it('undo restores the previous look rather than clearing it', () => {
    const first = { ...look, wind: 2 };
    useStore.getState().setFogLook(first);
    const cmd = new SetFogLookCommand(first, look);
    cmd.execute();
    cmd.undo();
    expect(useStore.getState().mapSettings.fogLook).toEqual(first);
  });
});

describe('SetEnvironmentSettingsCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  it('patches only the fields it names, and undo puts every one of them back', () => {
    useStore.getState().setEnvironmentSettings({ orientation: 45 });
    const cmd = new SetEnvironmentSettingsCommand(
      { environment: undefined, orientation: 45 },
      { environment: 'outdoor', orientation: 90 },
    );
    cmd.execute();
    expect(useStore.getState().mapSettings).toMatchObject({ environment: 'outdoor', orientation: 90 });
    cmd.undo();
    expect(useStore.getState().mapSettings.orientation).toBe(45);
    // Back to never-authored, which is what an undo of "the DM first picked outdoor" means.
    expect('environment' in useStore.getState().mapSettings).toBe(false);
  });

  it('leaves a map that never authored any of it alone', () => {
    const before = { ...useStore.getState().mapSettings };
    new SetEnvironmentSettingsCommand({}, {}).execute();
    expect(useStore.getState().mapSettings).toEqual(before);
  });
});

describe('PresetApplyCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  it('execute applies preset style to layer', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
    const preset = DUNGEON_STYLE_PRESETS[0];
    const prevStyle = structuredClone(layer.style);
    const cmd = new PresetApplyCommand('test', layer.id, preset, prevStyle);
    cmd.execute();
    const updated = useStore.getState().layers.find((l) => l.id === layer.id);
    if (!updated || updated.type !== 'dungeon') throw new Error('Layer gone');
    expect(updated.style.floorColor).toBe(preset.dungeonStyle.floorColor);
  });

  it('undo restores previous style', () => {
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
    const preset = DUNGEON_STYLE_PRESETS[0];
    const prevStyle = structuredClone(layer.style);
    const cmd = new PresetApplyCommand('test', layer.id, preset, prevStyle);
    cmd.execute();
    cmd.undo();
    const restored = useStore.getState().layers.find((l) => l.id === layer.id);
    if (!restored || restored.type !== 'dungeon') throw new Error('Layer gone');
    expect(restored.style.floorColor).toBe(prevStyle.floorColor);
  });

  // A preset picks the style for the NEXT shape. Everything already drawn has
  // to come through the apply looking identical — that is the whole defect.
  describe('leaves existing shapes alone', () => {
    const dungeonLayer = (): DungeonLayer => {
      const layer = useStore.getState().layers.find((l) => l.type === 'dungeon');
      if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
      return layer;
    };

    const makeShape = (id: string, styleOverrides?: Record<string, unknown>): ShapeChild => ({
      id,
      name: id,
      childType: 'shape',
      visible: true,
      shapeType: 'rectangle',
      contours: [[[0, 0], [4, 0], [4, 4], [0, 4]]],
      roughnessEnabled: false,
      textureScale: 1,
      textureOffsetX: 0,
      textureOffsetY: 0,
      textureFillRotation: 0,
      textureTint: '#ffffff',
      ...(styleOverrides ? { styleOverrides } : {}),
    });

    /** How each shape actually renders right now. */
    const appearances = (): DungeonStyle[] => {
      const layer = dungeonLayer();
      return layer.children
        .filter((c): c is ShapeChild => c.childType === 'shape')
        .map((c) => resolveStyle(layer.style, c.styleOverrides as Partial<DungeonStyle>));
    };

    beforeEach(() => {
      useStore.getState().resetToDefault();
      const layerId = dungeonLayer().id;
      useStore.getState().addChild(layerId, makeShape('plain-shape'));
      useStore.getState().addChild(layerId, makeShape('authored-shape', { floorColor: '#abcdef' }));
    });

    it('every existing shape renders identically after a preset is applied', () => {
      const layer = dungeonLayer();
      const before = appearances();
      // Any preset that actually changes the floor is a valid probe.
      const preset = DUNGEON_STYLE_PRESETS.find(
        (p) => p.dungeonStyle.floorColor && p.dungeonStyle.floorColor !== layer.style.floorColor,
      );
      if (!preset) throw new Error('No preset changes floorColor');

      new PresetApplyCommand('test', layer.id, preset, structuredClone(layer.style)).execute();

      expect(appearances()).toEqual(before);
      // ...while the layer style — what the next shape inherits — did move.
      expect(dungeonLayer().style.floorColor).toBe(preset.dungeonStyle.floorColor);
    });

    it('keeps a shape its own authored override rather than the pinned value', () => {
      const layer = dungeonLayer();
      const preset = DUNGEON_STYLE_PRESETS.find((p) => p.dungeonStyle.floorColor);
      if (!preset) throw new Error('No preset sets floorColor');

      new PresetApplyCommand('test', layer.id, preset, structuredClone(layer.style)).execute();

      const authored = dungeonLayer().children.find((c) => c.id === 'authored-shape');
      expect(authored?.styleOverrides?.floorColor).toBe('#abcdef');
    });

    it('does not clear a layer field the preset leaves undefined', () => {
      const layerId = dungeonLayer().id;
      useStore.getState().updateLayer(layerId, {
        style: { ...dungeonLayer().style, wallTextureSetId: 'stone-slate' },
      } as Partial<DungeonLayer>);

      // A preset carrying `wallTextureSetId: undefined` — the key that used to
      // switch wall texture off and hide every authored wall. Cave / Natural
      // shipped that way before it named the forge's cave kit, so it is built
      // here rather than looked up.
      const base = DUNGEON_STYLE_PRESETS[0];
      const preset = { ...base, dungeonStyle: { ...base.dungeonStyle, wallTextureSetId: undefined } };

      const layer = dungeonLayer();
      new PresetApplyCommand('test', layer.id, preset, structuredClone(layer.style)).execute();

      expect(dungeonLayer().style.wallTextureSetId).toBe('stone-slate');
    });

    it('undo puts the shapes back to the overrides they had', () => {
      const layer = dungeonLayer();
      const before = appearances();
      const preset = DUNGEON_STYLE_PRESETS.find(
        (p) => p.dungeonStyle.floorColor && p.dungeonStyle.floorColor !== layer.style.floorColor,
      );
      if (!preset) throw new Error('No preset changes floorColor');

      const cmd = new PresetApplyCommand('test', layer.id, preset, structuredClone(layer.style));
      cmd.execute();
      cmd.undo();

      expect(dungeonLayer().children.find((c) => c.id === 'plain-shape')?.styleOverrides)
        .toBeUndefined();
      expect(dungeonLayer().children.find((c) => c.id === 'authored-shape')?.styleOverrides)
        .toEqual({ floorColor: '#abcdef' });
      expect(appearances()).toEqual(before);
    });
  });

  // Same rule as the shapes above, for the walls the DM drew by hand. These are
  // not `LayerChild`ren, so they pin onto themselves rather than a styleOverrides
  // bag — the stone renderer reads the pin first and the layer style second.
  describe('leaves existing standalone walls alone', () => {
    const dungeonLayer = (): DungeonLayer => {
      const layer = useStore.getState().layers.find((l) => l.type === 'dungeon');
      if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
      return layer;
    };

    const makeWall = (id: string, pins?: Partial<WallSegment>): WallSegment => ({
      id,
      points: [[0, 0], [6, 0]],
      wallType: 'normal',
      direction: 'both',
      color: '#222222',
      width: 0.5,
      roughness: 0,
      ...pins,
    });

    const wallById = (id: string): WallSegment => {
      const w = dungeonLayer().standaloneWalls.find((x) => x.id === id);
      if (!w) throw new Error(`No wall ${id}`);
      return w;
    };

    /** A preset that moves the wall texture set to something real and different. */
    const wallPreset = () => {
      const p = DUNGEON_STYLE_PRESETS.find(
        (x) =>
          typeof x.dungeonStyle.wallTextureSetId === 'string' &&
          x.dungeonStyle.wallTextureSetId &&
          x.dungeonStyle.wallTextureSetId !== 'stone-slate',
      );
      if (!p) throw new Error('No preset moves the wall texture set off stone-slate');
      return p;
    };

    beforeEach(() => {
      useStore.getState().resetToDefault();
      const layerId = dungeonLayer().id;
      useStore.getState().updateLayer(layerId, {
        style: {
          ...dungeonLayer().style,
          wallTextureSetId: 'stone-slate',
          wallTextureTint: '#ffffff',
        },
      } as Partial<DungeonLayer>);
      useStore.getState().addWall(layerId, makeWall('plain-wall'));
      useStore.getState().addWall(layerId, makeWall('authored-wall', { textureSetId: 'wood-plank' }));
    });

    it('pins an unpinned wall to the set it was drawn with', () => {
      const layer = dungeonLayer();
      const preset = wallPreset();

      new PresetApplyCommand('test', layer.id, preset, structuredClone(layer.style)).execute();

      // The wall keeps what it rendered as...
      expect(wallById('plain-wall').textureSetId).toBe('stone-slate');
      // ...while the layer — what the NEXT wall inherits — moved to the preset.
      expect(dungeonLayer().style.wallTextureSetId).toBe(preset.dungeonStyle.wallTextureSetId);
    });

    it('keeps a wall its own authored pin rather than the layer value', () => {
      const layer = dungeonLayer();
      new PresetApplyCommand('test', layer.id, wallPreset(), structuredClone(layer.style)).execute();

      expect(wallById('authored-wall').textureSetId).toBe('wood-plank');
    });

    it('does not pin walls when the preset leaves the wall style alone', () => {
      const layer = dungeonLayer();
      const preset = DUNGEON_STYLE_PRESETS.find(
        (p) => !('wallTextureSetId' in p.dungeonStyle) && !('wallTextureTint' in p.dungeonStyle),
      );
      if (!preset) return; // No such preset in the registry — nothing to prove.

      new PresetApplyCommand('test', layer.id, preset, structuredClone(layer.style)).execute();

      expect(wallById('plain-wall').textureSetId).toBeUndefined();
    });

    it('undo puts the walls back to the pins they had', () => {
      const layer = dungeonLayer();
      const cmd = new PresetApplyCommand('test', layer.id, wallPreset(), structuredClone(layer.style));
      cmd.execute();
      cmd.undo();

      expect(wallById('plain-wall').textureSetId).toBeUndefined();
      expect(wallById('authored-wall').textureSetId).toBe('wood-plank');
      expect(dungeonLayer().style.wallTextureSetId).toBe('stone-slate');
    });
  });
});

// The whole contract in one place: whatever preset lands on whatever layer, every floor
// and every wall already drawn resolves to the same look it had, in memory and after a
// save (JSON), while the layer moves on for the next one drawn.
describe('PresetApplyCommand: drawn work keeps its look', () => {
  const STYLE_KEYS: (keyof DungeonStyle)[] = [
    'floorColor',
    'wallColor',
    'wallWidth',
    'lineWidth',
    'defaultTextureId',
    'edgeTransitionWidth',
    'showEdgeTransitions',
    'wallTextureSetId',
    'wallTextureTint',
    'floorBleed',
  ];
  const dungeonLayer = (): DungeonLayer => {
    const layer = useStore.getState().layers.find((l) => l.type === 'dungeon');
    if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
    return layer;
  };
  const floor = (id: string, x: number): ShapeChild => ({
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'rectangle',
    contours: [[[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]]],
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
  });
  const wall = (id: string, y: number): WallSegment => ({
    id,
    points: [[0, y], [6, y]],
    wallType: 'normal',
    direction: 'both',
    color: '#000000',
    roughness: 0,
  });

  /** What the renderers paint each floor and wall with, every key resolved to a value. */
  const looks = (layer: DungeonLayer) => ({
    floors: layer.children
      .filter((c): c is ShapeChild => c.childType === 'shape')
      .map((c) => {
        const s = resolveStyle(layer.style, c.styleOverrides as Partial<DungeonStyle>);
        return Object.fromEntries(STYLE_KEYS.map((k) => [k, styleValueOrDefault(s, k)]));
      }),
    outline: ringStyles(layer).map((s) => ({ ...styleWallLook(s), gridLines: s.wallColor })),
    walls: layer.standaloneWalls.map((w) => standaloneWallLook(w, layer.style)),
  });

  const STARTS: { name: string; style: Partial<DungeonStyle> }[] = [
    { name: 'stones, no bleed key', style: { wallTextureSetId: 'GG_Fieldstone', wallTextureTint: '#b09878', wallWidth: 0.7 } },
    { name: 'no wall set at all', style: { wallTextureSetId: undefined, wallTextureTint: '#ffffff', wallWidth: 0.3 } },
  ];

  for (const start of STARTS) {
    for (const preset of DUNGEON_STYLE_PRESETS) {
      it(`${preset.label} over a layer with ${start.name}`, () => {
        useStore.getState().resetToDefault();
        const id = dungeonLayer().id;
        const style = { ...dungeonLayer().style, ...start.style } as DungeonStyle;
        delete style.floorBleed;
        if (start.style.wallTextureSetId === undefined) delete style.wallTextureSetId;
        useStore.getState().updateLayer(id, { style } as Partial<DungeonLayer>);
        useStore.getState().addChild(id, floor('f1', 0));
        useStore.getState().addChild(id, floor('f2', 10));
        useStore.getState().addWall(id, wall('w1', 6));
        useStore.getState().addWall(id, wall('w2', 8));
        useStore.setState((s) => {
          const l = s.layers.find((x) => x.id === id) as DungeonLayer;
          l.mergedFloor = [
            [[0, 0], [4, 0], [4, 4], [0, 4]],
            [[10, 0], [14, 0], [14, 4], [10, 4]],
          ];
        });
        const before = looks(dungeonLayer());

        new PresetApplyCommand('test', id, preset, structuredClone(dungeonLayer().style)).execute();

        expect(looks(dungeonLayer())).toEqual(before);
        // A save drops undefined; a pin has to survive it.
        expect(looks(JSON.parse(JSON.stringify(dungeonLayer())))).toEqual(before);
        for (const c of dungeonLayer().children) {
          for (const v of Object.values(c.styleOverrides ?? {})) expect(v).not.toBeUndefined();
        }
      });
    }
  }

  it('a floor drawn after the preset takes the new look, outline and all', () => {
    useStore.getState().resetToDefault();
    const id = dungeonLayer().id;
    useStore.getState().addChild(id, floor('old', 0));
    const preset = DUNGEON_STYLE_PRESETS.find((p) => p.id === 'timber-palisade')!;
    new PresetApplyCommand('test', id, preset, structuredClone(dungeonLayer().style)).execute();
    useStore.getState().addChild(id, floor('new', 10));
    useStore.getState().addWall(id, wall('w-new', 6));
    useStore.setState((s) => {
      const l = s.layers.find((x) => x.id === id) as DungeonLayer;
      l.mergedFloor = [
        [[0, 0], [4, 0], [4, 4], [0, 4]],
        [[10, 0], [14, 0], [14, 4], [10, 4]],
      ];
    });
    const [oldRing, newRing] = ringStyles(dungeonLayer()).map(styleWallLook);
    expect(oldRing.setId).toBe('GG_Fieldstone');
    expect(newRing.setId).toBe('GG_Palisade');
    expect(newRing.tint).toBe('#b49366');
    expect(standaloneWallLook(dungeonLayer().standaloneWalls[0], dungeonLayer().style).setId).toBe('GG_Palisade');
  });

  it('pins width on walls with the tint beside it, and undo takes both back', () => {
    useStore.getState().resetToDefault();
    const id = dungeonLayer().id;
    useStore.getState().updateLayer(id, { style: { ...dungeonLayer().style, wallWidth: 0.8 } } as Partial<DungeonLayer>);
    useStore.getState().addWall(id, wall('w1', 6));
    const preset = DUNGEON_STYLE_PRESETS.find((p) => p.id === 'classic-dungeon')!;
    const tintBefore = dungeonLayer().style.wallTextureTint;
    const cmd = new PresetApplyCommand('test', id, preset, structuredClone(dungeonLayer().style));
    cmd.execute();
    const w = dungeonLayer().standaloneWalls[0];
    expect(w.width).toBe(0.8);
    expect(w.textureTint).toBe(tintBefore);
    cmd.undo();
    const back = dungeonLayer().standaloneWalls[0];
    expect(back.width).toBeUndefined();
    expect(back.textureTint).toBeUndefined();
    expect(standaloneWallLook(back, dungeonLayer().style).width).toBe(0.8);
  });
});

describe('LayerWallLookCommand', () => {
  const dungeonLayer = (): DungeonLayer => {
    const layer = useStore.getState().layers.find((l) => l.type === 'dungeon');
    if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
    return layer;
  };
  const shape = (id: string, styleOverrides?: Record<string, unknown>): ShapeChild => ({
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'rectangle',
    contours: [[[0, 0], [4, 0], [4, 4], [0, 4]]],
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
    ...(styleOverrides ? { styleOverrides } : {}),
  });
  const wall = (id: string, pins?: Partial<WallSegment>): WallSegment => ({
    id,
    points: [[0, 0], [6, 0]],
    wallType: 'normal',
    direction: 'both',
    color: '#000000',
    roughness: 0,
    ...pins,
  });
  const child = (id: string) => dungeonLayer().children.find((c) => c.id === id) as ShapeChild;
  const wallById = (id: string) => dungeonLayer().standaloneWalls.find((w) => w.id === id) as WallSegment;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    const layerId = dungeonLayer().id;
    useStore.getState().updateLayer(layerId, {
      style: { ...dungeonLayer().style, wallTextureSetId: 'GG_Cave_Ink', wallTextureTint: '#ffffff' },
    } as Partial<DungeonLayer>);
    // The pins a preset leaves behind: the old wall look frozen on what was drawn.
    useStore.getState().addChild(
      layerId,
      shape('pinned-floor', { floorColor: '#d6fff9', wallTextureSetId: 'GG_Cave_Ink', wallTextureTint: '#ffffff', wallWidth: 0.5 }),
    );
    useStore.getState().addChild(layerId, shape('plain-floor'));
    useStore.getState().addWall(layerId, wall('pinned-wall', { textureSetId: 'GG_Cave_Ink', textureTint: '#ffffff', width: 0.5 }));
  });

  it('moves the walls already drawn with the layer, keeping every pin that is not a wall look', () => {
    new LayerWallLookCommand('test', dungeonLayer().id, { wallTextureSetId: 'GG_Fieldstone' }).execute();

    expect(dungeonLayer().style.wallTextureSetId).toBe('GG_Fieldstone');
    expect(child('pinned-floor').styleOverrides).toEqual({ floorColor: '#d6fff9' });
    expect(child('plain-floor').styleOverrides).toBeUndefined();
    const w = wallById('pinned-wall');
    // A set change keeps the wall's own width.
    expect([w.textureSetId, w.textureTint, w.width]).toEqual([undefined, undefined, 0.5]);
    // What the renderer draws the floor's outline and the wall with is the layer's set now.
    const layer = dungeonLayer();
    expect(resolveStyle(layer.style, child('pinned-floor').styleOverrides as Partial<DungeonStyle>).wallTextureSetId).toBe(
      'GG_Fieldstone',
    );
    expect(standaloneWallLook(w, layer.style).setId).toBe('GG_Fieldstone');
  });

  it('drops a floor pin bag that held only wall keys', () => {
    const layerId = dungeonLayer().id;
    useStore.getState().addChild(layerId, shape('walls-only', { wallTextureTint: '#ff0000' }));
    new LayerWallLookCommand('test', layerId, { wallTextureTint: '#00ff00' }).execute();
    expect(child('walls-only').styleOverrides).toBeUndefined();
  });

  it('undo puts back the pins and the style the change began from, not a live preview', () => {
    const layerId = dungeonLayer().id;
    // A tint drag previews on the layer before it commits.
    useStore.getState().updateLayer(layerId, {
      style: { ...dungeonLayer().style, wallTextureTint: '#ff8800' },
    } as Partial<DungeonLayer>);
    const cmd = new LayerWallLookCommand('test', layerId, { wallTextureTint: '#ff8800' }, { wallTextureTint: '#ffffff' });
    cmd.execute();
    cmd.undo();

    expect(dungeonLayer().style.wallTextureTint).toBe('#ffffff');
    expect(child('pinned-floor').styleOverrides).toEqual({
      floorColor: '#d6fff9',
      wallTextureSetId: 'GG_Cave_Ink',
      wallTextureTint: '#ffffff',
      wallWidth: 0.5,
    });
    const w = wallById('pinned-wall');
    expect([w.textureSetId, w.textureTint, w.width]).toEqual(['GG_Cave_Ink', '#ffffff', 0.5]);
  });

  it('clears a drawn wall’s own width only with a width change, and undo puts it back', () => {
    const layerId = dungeonLayer().id;
    useStore.getState().addWall(layerId, wall('wide-wall', { width: 0.8 }));
    const tint = new LayerWallLookCommand('test', layerId, { wallTextureTint: '#00ff00' });
    tint.execute();
    expect(wallById('pinned-wall').textureTint).toBeUndefined();
    expect(wallById('pinned-wall').width).toBe(0.5);
    expect(wallById('wide-wall').width).toBe(0.8);
    tint.undo();
    expect(wallById('pinned-wall').textureTint).toBe('#ffffff');
    expect(wallById('wide-wall').width).toBe(0.8);

    const width = new LayerWallLookCommand('test', layerId, { wallWidth: 0.3 });
    width.execute();
    expect(wallById('pinned-wall').width).toBeUndefined();
    expect(wallById('wide-wall').width).toBeUndefined();
    width.undo();
    expect(wallById('pinned-wall').width).toBe(0.5);
    expect(wallById('wide-wall').width).toBe(0.8);
  });
});

describe('ShapeStyleCommand', () => {
  let layerId: string;
  let childId: string;

  beforeEach(() => {
    useStore.getState().resetToDefault();
    const state = useStore.getState();
    const layer = state.layers.find((l) => l.type === 'dungeon');
    if (!layer || layer.type !== 'dungeon') throw new Error('No dungeon layer');
    layerId = layer.id;

    const shape: ShapeChild = {
      id: 'test-shape-1',
      name: 'Test Shape',
      childType: 'shape',
      visible: true,
      shapeType: 'rectangle',
      contours: [[[0, 0], [4, 0], [4, 4], [0, 4]]],
      roughnessEnabled: false,
      textureScale: 1,
      textureOffsetX: 0,
      textureOffsetY: 0,
      textureFillRotation: 0,
      textureTint: '#ffffff',
    };
    useStore.getState().addChild(layerId, shape);
    childId = shape.id;
  });

  it('execute applies styleOverrides to the child', () => {
    const overrides = { floorColor: '#ff0000' };
    const cmd = new ShapeStyleCommand('test', layerId, childId, undefined, overrides);
    cmd.execute();

    const state = useStore.getState();
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'dungeon') throw new Error('Layer gone');
    const child = layer.children.find((c) => c.id === childId);
    expect(child?.styleOverrides).toEqual(overrides);
  });

  it('undo restores previous styleOverrides', () => {
    const overrides = { floorColor: '#ff0000' };
    const cmd = new ShapeStyleCommand('test', layerId, childId, undefined, overrides);
    cmd.execute();
    cmd.undo();

    const state = useStore.getState();
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'dungeon') throw new Error('Layer gone');
    const child = layer.children.find((c) => c.id === childId);
    expect(child?.styleOverrides).toBeUndefined();
  });

  it('undo restores non-empty previous overrides', () => {
    const prevOverrides = { floorColor: '#aabbcc' };
    const newOverrides = { floorColor: '#ff0000', wallColor: '#00ff00' };
    const cmd = new ShapeStyleCommand('test', layerId, childId, prevOverrides, newOverrides);
    cmd.execute();
    cmd.undo();

    const state = useStore.getState();
    const layer = state.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'dungeon') throw new Error('Layer gone');
    const child = layer.children.find((c) => c.id === childId);
    expect(child?.styleOverrides).toEqual(prevOverrides);
  });
});

// Region move/cut route mergedFloor changes through PropertyCommand (see SelectTool).
describe('PropertyCommand mergedFloor (region move/cut undo-redo)', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  const floorA: [number, number][][] = [[[0, 0], [10, 0], [10, 10], [0, 10]]];
  const floorB: [number, number][][] = [[[5, 5], [15, 5], [15, 15], [5, 15]]];

  function dungeonLayerId(): string {
    const layer = useStore.getState().layers.find((l) => l.type === 'dungeon');
    if (!layer) throw new Error('No dungeon layer');
    return layer.id;
  }

  function mergedFloor(id: string) {
    return (useStore.getState().layers.find((l) => l.id === id) as DungeonLayer).mergedFloor;
  }

  it('region move: execute applies new floor, undo restores prior, redo reapplies', () => {
    const id = dungeonLayerId();
    useStore.getState().updateLayer(id, { mergedFloor: floorA } as Partial<DungeonLayer>);

    const cmd = new PropertyCommand(
      'Move region',
      { type: 'layer', layerId: id },
      { mergedFloor: floorA },
      { mergedFloor: floorB },
    );
    cmd.execute();
    expect(mergedFloor(id)).toEqual(floorB);
    cmd.undo();
    expect(mergedFloor(id)).toEqual(floorA);
    cmd.execute(); // redo
    expect(mergedFloor(id)).toEqual(floorB);
  });

  it('region cut: undo restores exact prior floor, redo reapplies the cut', () => {
    const id = dungeonLayerId();
    useStore.getState().updateLayer(id, { mergedFloor: floorA } as Partial<DungeonLayer>);
    const empty: [number, number][][] = [];

    const cmd = new PropertyCommand(
      'Cut region',
      { type: 'layer', layerId: id },
      { mergedFloor: floorA },
      { mergedFloor: empty },
    );
    cmd.execute();
    expect(mergedFloor(id)).toEqual(empty);
    cmd.undo();
    expect(mergedFloor(id)).toEqual(floorA);
    cmd.execute(); // redo
    expect(mergedFloor(id)).toEqual(empty);
  });
});

describe('Rename via PropertyCommand/UpdateChildCommand', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
  });

  it('PropertyCommand round-trips a layer rename', () => {
    const layer = useStore.getState().layers.find((l) => l.type === 'dungeon')!;
    const cmd = new PropertyCommand(
      'Rename layer',
      { type: 'layer', layerId: layer.id },
      { name: layer.name },
      { name: 'Dungeon Level 2' },
    );
    undoManager.execute(cmd);
    expect(useStore.getState().layers.find((l) => l.id === layer.id)?.name).toBe('Dungeon Level 2');
    undoManager.undo();
    expect(useStore.getState().layers.find((l) => l.id === layer.id)?.name).toBe(layer.name);
  });

  it('UpdateChildCommand round-trips a child rename', () => {
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const shape: ShapeChild = {
      id: 'rename-test-child',
      name: 'Original',
      childType: 'shape',
      visible: true,
      shapeType: 'rectangle',
      contours: [[[0, 0], [1, 0], [1, 1], [0, 1]]],
      roughnessEnabled: false,
      textureScale: 1,
      textureOffsetX: 0,
      textureOffsetY: 0,
      textureFillRotation: 0,
      textureTint: '#ffffff',
    };
    useStore.getState().addChild(layer.id, shape);

    const cmd = new UpdateChildCommand('Rename', layer.id, shape.id, { name: 'Original' }, { name: 'Renamed' });
    undoManager.execute(cmd);
    expect(
      (useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer).children.find((c) => c.id === shape.id)?.name,
    ).toBe('Renamed');
    undoManager.undo();
    expect(
      (useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer).children.find((c) => c.id === shape.id)?.name,
    ).toBe('Original');
  });
});

describe('Opacity via PropertyCommand (B1 drag-commit pattern)', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
  });

  it('round-trips layer opacity', () => {
    const layer = useStore.getState().layers.find((l) => l.type === 'dungeon')!;
    const cmd = new PropertyCommand(
      'Layer opacity',
      { type: 'layer', layerId: layer.id },
      { opacity: 1 },
      { opacity: 0.5 },
    );
    undoManager.execute(cmd);
    expect(useStore.getState().layers.find((l) => l.id === layer.id)?.opacity).toBe(0.5);
    undoManager.undo();
    expect(useStore.getState().layers.find((l) => l.id === layer.id)?.opacity).toBe(1);
  });

  it('a live-preview drag (many raw updateLayer writes) plus one commit is exactly one undo entry', () => {
    const layer = useStore.getState().layers.find((l) => l.type === 'dungeon')!;
    // Live-preview writes, same as SliderInput's onChange during a drag —
    // these never touch undoManager.
    useStore.getState().updateLayer(layer.id, { opacity: 0.8 });
    useStore.getState().updateLayer(layer.id, { opacity: 0.6 });
    useStore.getState().updateLayer(layer.id, { opacity: 0.42 });
    expect(undoManager.canUndo()).toBe(false);

    // Release: the one undoable commit, start value to final value.
    undoManager.execute(new PropertyCommand(
      'Layer opacity',
      { type: 'layer', layerId: layer.id },
      { opacity: 1 },
      { opacity: 0.42 },
    ));
    expect(useStore.getState().layers.find((l) => l.id === layer.id)?.opacity).toBeCloseTo(0.42);

    undoManager.undo();
    expect(useStore.getState().layers.find((l) => l.id === layer.id)?.opacity).toBe(1);
    expect(undoManager.canUndo()).toBe(false); // exactly one entry existed
  });
});

// A zone is prep, not scenery — it must never trigger a room re-detection,
// same as a light or a label. Only shapes (what mergedFloor unions from) and
// doors (which need a roomA/B the moment they appear) do.
describe('AddChildCommand/RemoveChildCommand.affectsRooms — zones are inert', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  const ZONE: ZoneChild = {
    id: 'zone-1',
    name: 'Zone',
    childType: 'zone',
    visible: true,
    shape: { kind: 'point', position: { x: 1, y: 1 } },
  };

  const DOOR: DoorChild = {
    id: 'door-1',
    name: 'Door',
    childType: 'door',
    visible: true,
    wallId: '',
    position: [1, 1],
    angle: 0,
    width: 1,
    style: 'single',
    state: 'closed',
    isSecret: false,
  };

  it('adding a zone child does not affect rooms; adding a door does', () => {
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    expect(new AddChildCommand('Add zone', layer.id, ZONE).affectsRooms).toBe(false);
    expect(new AddChildCommand('Add door', layer.id, DOOR).affectsRooms).toBe(true);
  });

  it('removing a zone child does not affect rooms; removing a door does', () => {
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    useStore.getState().addChild(layer.id, ZONE);
    useStore.getState().addChild(layer.id, DOOR);

    const removeZone = new RemoveChildCommand('Remove zone', layer.id, ZONE.id);
    removeZone.execute();
    expect(removeZone.affectsRooms).toBe(false);

    const removeDoor = new RemoveChildCommand('Remove door', layer.id, DOOR.id);
    removeDoor.execute();
    expect(removeDoor.affectsRooms).toBe(true);
  });

});

describe('createChildRemovalCommand — M1 asset/light attachment cascade', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
  });

  const ASSET: AssetChild = {
    id: 'asset-1',
    name: 'Lamp',
    childType: 'asset',
    visible: true,
    objectType: 'asset',
    assetId: 'lamp',
    position: { x: 5, y: 5 },
    rotation: 0,
    scale: 1,
    width: 1,
    height: 1,
    tint: '#ffffff',
    flipX: false,
    flipY: false,
  };

  const LIGHT: LightChild = {
    id: 'light-1',
    name: 'Light 1',
    childType: 'light',
    visible: true,
    color: '#ffcc66',
    radius: 4,
    featherRadius: 2,
    intensity: 0.8,
    falloff: 'linear',
    position: { x: 5.2, y: 5 },
    attachedTo: ASSET.id,
  };

  it('deleting an asset cascades to its attached light', () => {
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    useStore.getState().addChild(layer.id, ASSET);
    useStore.getState().addChild(layer.id, LIGHT);

    undoManager.execute(createChildRemovalCommand(layer.id, ASSET.id, 'Delete'));

    const after = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    expect(after.children.find((c) => c.id === ASSET.id)).toBeUndefined();
    expect(after.children.find((c) => c.id === LIGHT.id)).toBeUndefined();

    undoManager.undo();
    const restored = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    expect(restored.children.find((c) => c.id === ASSET.id)).toBeDefined();
    expect(restored.children.find((c) => c.id === LIGHT.id)).toBeDefined();
  });

  it('deleting an unattached child stays a plain removal — no cascade', () => {
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const freeLight: LightChild = { ...LIGHT, id: 'light-2', attachedTo: undefined };
    useStore.getState().addChild(layer.id, ASSET);
    useStore.getState().addChild(layer.id, freeLight);

    undoManager.execute(createChildRemovalCommand(layer.id, ASSET.id, 'Delete'));

    const after = useStore.getState().layers.find((l) => l.id === layer.id) as DungeonLayer;
    expect(after.children.find((c) => c.id === ASSET.id)).toBeUndefined();
    expect(after.children.find((c) => c.id === freeLight.id)).toBeDefined();
  });
});

describe('createChildRemovalCommand — attached lights on other layers', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
  });

  it('cascades to a light glued to the asset from another layer, and undo restores both', () => {
    const props = useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const lights = createDungeonLayer('Lights', props.levelId);
    useStore.getState().addLayer(lights);
    const lamp: AssetChild = {
      id: 'lamp', name: 'Lamp', childType: 'asset', visible: true, objectType: 'asset', assetId: 'lamp',
      position: { x: 2, y: 2 }, rotation: 0, scale: 1, width: 1, height: 1, tint: '#ffffff', flipX: false, flipY: false,
    };
    const glow: LightChild = {
      id: 'glow', name: 'Glow', childType: 'light', visible: true, color: '#ffcc66', radius: 4, featherRadius: 0,
      intensity: 0.8, falloff: 'linear', position: { x: 2, y: 2 }, attachedTo: 'lamp',
    };
    useStore.getState().addChild(props.id, lamp);
    useStore.getState().addChild(lights.id, glow);

    undoManager.execute(createChildRemovalCommand(props.id, 'lamp'));
    const layer = (id: string) => useStore.getState().layers.find((l) => l.id === id) as DungeonLayer;
    expect(layer(props.id).children.some((c) => c.id === 'lamp')).toBe(false);
    expect(layer(lights.id).children.some((c) => c.id === 'glow')).toBe(false);

    undoManager.undo();
    expect(layer(props.id).children.some((c) => c.id === 'lamp')).toBe(true);
    expect(layer(lights.id).children.some((c) => c.id === 'glow')).toBe(true);
  });
});

describe('AddChildCommand with an index, ChildOrderCommand, SetGroupMergedCommand', () => {
  const crate = (id: string): AssetChild => ({
    id, name: id, childType: 'asset', visible: true, objectType: 'asset', assetId: 'crate',
    position: { x: 0, y: 0 }, rotation: 0, scale: 1, width: 1, height: 1, tint: '#ffffff', flipX: false, flipY: false,
  });
  const ids = (layerId: string) =>
    (useStore.getState().layers.find((l) => l.id === layerId) as DungeonLayer).children.map((c) => c.id);
  let layerId = '';

  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
    layerId = useStore.getState().layers.find((l) => l.type === 'dungeon')!.id;
    for (const id of ['a', 'b', 'c']) useStore.getState().addChild(layerId, crate(id));
  });

  it('inserts at the index, appends without one, and undo removes it', () => {
    undoManager.execute(new AddChildCommand('Place', layerId, crate('x'), 1));
    expect(ids(layerId)).toEqual(['a', 'x', 'b', 'c']);
    undoManager.undo();
    expect(ids(layerId)).toEqual(['a', 'b', 'c']);
    undoManager.redo();
    expect(ids(layerId)).toEqual(['a', 'x', 'b', 'c']);
    undoManager.execute(new AddChildCommand('Place', layerId, crate('y')));
    expect(ids(layerId)).toEqual(['a', 'x', 'b', 'c', 'y']);
  });

  it('ChildOrderCommand reorders and undo restores the prior order', () => {
    undoManager.execute(new ChildOrderCommand('Bring to front', layerId, ['b', 'c', 'a']));
    expect(ids(layerId)).toEqual(['b', 'c', 'a']);
    undoManager.undo();
    expect(ids(layerId)).toEqual(['a', 'b', 'c']);
    undoManager.redo();
    expect(ids(layerId)).toEqual(['b', 'c', 'a']);
  });

  it('SetGroupMergedCommand flips merged and undo puts back an absent flag', () => {
    useStore.getState().updateLayer(layerId, { groups: [{ id: 'g', name: 'Camp' }] });
    const group = () => (useStore.getState().layers.find((l) => l.id === layerId) as DungeonLayer).groups![0];

    undoManager.execute(new SetGroupMergedCommand(layerId, 'g', true));
    expect(group()).toEqual({ id: 'g', name: 'Camp', merged: true });
    undoManager.undo();
    expect(group()).toEqual({ id: 'g', name: 'Camp' });
    expect('affectsRooms' in new SetGroupMergedCommand(layerId, 'g', true)).toBe(false);
  });
});

describe('createChildRemovalCommand — a door on its own piece', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
  });

  const piece: WallSegment = { id: 'p', points: [[9, 10], [11, 10]], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 };
  const door = (id: string, x: number): DoorChild => ({
    id, name: id, childType: 'door', visible: true, wallId: 'p', position: [x, 10], angle: 0, width: 1,
    style: 'single', state: 'closed', isSecret: false, freestanding: true,
  });
  const layer = () => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;

  it('takes the piece only when no other door hangs on it', () => {
    useStore.getState().addWall(layer().id, structuredClone(piece));
    useStore.getState().addChild(layer().id, door('a', 9.5));
    useStore.getState().addChild(layer().id, door('b', 10.5));
    undoManager.execute(createChildRemovalCommand(layer().id, 'a'));
    expect(layer().standaloneWalls.map((w) => w.id)).toEqual(['p']);
    undoManager.execute(createChildRemovalCommand(layer().id, 'b'));
    expect(layer().standaloneWalls).toEqual([]);
  });
});

describe('createSelectionRemovalCommand — doors sharing a piece', () => {
  beforeEach(() => {
    useStore.getState().resetToDefault();
    undoManager.clear();
  });

  it('deleting every door on a shared piece in one go takes the piece too, once, one undo step', () => {
    const layer = () => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    const door = (id: string, x: number): DoorChild => ({
      id, name: id, childType: 'door', visible: true, wallId: 'p', position: [x, 10], angle: 0, width: 1,
      style: 'single', state: 'closed', isSecret: false, freestanding: true,
    });
    useStore.getState().addWall(layer().id, { id: 'p', points: [[9, 10], [11, 10]], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 });
    useStore.getState().addChild(layer().id, door('a', 9.5));
    useStore.getState().addChild(layer().id, door('b', 10.5));
    undoManager.execute(createSelectionRemovalCommand(['a', 'b']).command!);
    expect(layer().children.filter((c) => c.childType === 'door')).toEqual([]);
    expect(layer().standaloneWalls).toEqual([]);
    undoManager.undo();
    expect(layer().standaloneWalls.map((w) => w.id)).toEqual(['p']);
    expect(layer().children.filter((c) => c.childType === 'door')).toHaveLength(2);
  });
});

describe('createChildRemovalCommand — a flagged door on a long wall', () => {
  it('leaves the wall: it is not the door’s own piece', () => {
    useStore.getState().resetToDefault();
    const layer = () => useStore.getState().layers.find((l): l is DungeonLayer => l.type === 'dungeon')!;
    useStore.getState().addWall(layer().id, { id: 'long', points: [[0, 10], [10, 10]], wallType: 'normal', direction: 'both', color: '#000', roughness: 0 });
    useStore.getState().addChild(layer().id, {
      id: 'd', name: 'd', childType: 'door', visible: true, wallId: 'long', position: [3, 10], angle: 0, width: 1,
      style: 'single', state: 'closed', isSecret: false, freestanding: true,
    } as DoorChild);
    undoManager.execute(createChildRemovalCommand(layer().id, 'd'));
    expect(layer().children.some((c) => c.id === 'd')).toBe(false);
    expect(layer().standaloneWalls.map((w) => w.id)).toEqual(['long']);
  });
});
