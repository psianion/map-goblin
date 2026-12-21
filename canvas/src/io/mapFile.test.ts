import { describe, expect, it } from 'vitest';
import { useStore } from '@/store/store';
import { decodeAnyMapFile, encodeMapFile } from '@/io/mapFormat';
import type { SerializedMapData } from '@/store/types';
import { createBackgroundLayer, createDungeonLayer } from '@/store/factories';
import { MAP_SCHEMAS, isMapFile, readMapDocument, saveableMap } from './mapFile';
import fieldstoneKeep from '../../../session/testdata/fieldstone-keep.mapbuilder?raw';
import demoDungeon from '../../../session/testdata/demo-dungeon.mapbuilder?raw';
import goblinWarren from '../../../session/testdata/goblin-warren.mapbuilder?raw';

/** The smallest 3.1 document saved the old way: plain JSON, no container. */
const PLAIN_31 = {
  version: '3.1',
  mapSettings: { name: 'Plain Keep', cellScale: { value: 5, unit: 'ft' }, ambientLight: '#000000' },
  grid: { visible: true, snapDivision: 2 },
  layers: [
    {
      id: 'bg',
      name: 'Background',
      type: 'background',
      visible: true,
      locked: false,
      opacity: 1,
      backgroundColor: '#ffffff',
      backgroundTexture: null,
      textureScale: 1,
      textureTint: '#ffffff',
      presetLock: false,
    },
  ],
  customImages: {},
};

/** A Universal VTT export: JSON too, but not one of ours. */
const UVTT = {
  format: 0.3,
  resolution: { map_origin: { x: 0, y: 0 }, map_size: { x: 10, y: 8 }, pixels_per_grid: 70 },
  line_of_sight: [],
  portals: [],
  lights: [],
  environment: { baked_lighting: false, ambient_light: 'ffffffff' },
  image: '',
};

const json = (doc: unknown, pretty = true) =>
  new Blob([pretty ? JSON.stringify(doc, null, 1) : JSON.stringify(doc)], { type: 'application/json' });

describe('isMapFile', () => {
  it('accepts the container format', async () => {
    const bytes = encodeMapFile(PLAIN_31 as unknown as SerializedMapData);
    expect(await isMapFile(new Blob([bytes as BlobPart]))).toBe(true);
  });

  it('accepts a plain JSON .mapbuilder (format 3.1)', async () => {
    expect(await isMapFile(json(PLAIN_31))).toBe(true);
    expect(await isMapFile(json({ ...PLAIN_31, version: '3.0' }, false))).toBe(true);
  });

  it('rejects a Universal VTT file', async () => {
    expect(await isMapFile(json(UVTT))).toBe(false);
  });

  it('rejects text and broken JSON', async () => {
    expect(await isMapFile(new Blob(['hello']))).toBe(false);
    expect(await isMapFile(new Blob(['{"version": "3.1", "layers": ['] ))).toBe(false);
    expect(await isMapFile(new Blob([]))).toBe(false);
  });
});

describe('opening a plain JSON map', () => {
  it('decodes and loads through the migration', () => {
    const bytes = new TextEncoder().encode(JSON.stringify(PLAIN_31));
    const data = decodeAnyMapFile(bytes);
    useStore.getState().loadFromFile(data);
    const s = useStore.getState();
    expect(s.mapSettings.name).toBe('Plain Keep');
    expect(s.layers.map((l) => l.id)).toEqual(['bg']);
  });

  it('refuses a Universal VTT body and an unsupported version', () => {
    expect(() => decodeAnyMapFile(new TextEncoder().encode(JSON.stringify(UVTT)))).toThrow(/not a Good Goblin map file/);
    expect(() =>
      decodeAnyMapFile(new TextEncoder().encode(JSON.stringify({ ...PLAIN_31, version: '1.0' }))),
    ).toThrow(/Incompatible file version/);
  });
});

describe('the session test maps', () => {
  it.each([
    ['fieldstone-keep.mapbuilder (3.1)', fieldstoneKeep],
    ['demo-dungeon.mapbuilder (3.0)', demoDungeon],
    ['goblin-warren.mapbuilder', goblinWarren],
  ])('%s is a map file', async (_name, text) => {
    const bytes = new TextEncoder().encode(text);
    expect(await isMapFile(new Blob([bytes]))).toBe(true);
    expect(decodeAnyMapFile(bytes).layers.length).toBeGreaterThan(0);
  });

  it('the goblin warren opens through the loader with its seven rooms named, numbered and on one level', () => {
    useStore.getState().loadFromFile(decodeAnyMapFile(new TextEncoder().encode(goblinWarren)));
    const s = useStore.getState();
    const rooms = s.layers.flatMap((l) => (l.type === 'dungeon' ? (l.rooms ?? []) : []));
    expect(rooms).toHaveLength(7);
    expect(rooms.map((r) => r.number).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(rooms.every((r) => r.name && r.anchor)).toBe(true);
    expect(rooms.map((r) => r.name)).toContain('Warren Hall');
    expect(s.levels).toHaveLength(1);
    expect(s.layers.every((l) => l.levelId === s.levels[0].id)).toBe(true);
    expect(s.mapSettings.roomsVersion).toBe(2);
  });
});

describe('levels in the map file', () => {
  it('gives a file without levels one, named after the map, holding every layer', () => {
    useStore.getState().loadFromFile(decodeAnyMapFile(new TextEncoder().encode(JSON.stringify(PLAIN_31))));
    const s = useStore.getState();
    expect(s.levels).toHaveLength(1);
    expect(s.levels[0].name).toBe('Plain Keep');
    expect(s.layers.every((l) => l.levelId === s.levels[0].id)).toBe(true);
    expect(s.ui.activeLevelId).toBe(s.levels[0].id);
  });

  it('round-trips levels, their looks and the level of each layer through save and open', () => {
    useStore.getState().loadFromFile(decodeAnyMapFile(new TextEncoder().encode(fieldstoneKeep)));
    useStore.getState().addLevel({ id: 'upper', name: 'Upper floor', look: { floorTint: '#aabbcc' } });
    const dungeon = useStore.getState().layers.find((l) => l.type === 'dungeon')!;
    useStore.getState().setLayerLevel(dungeon.id, 'upper');
    const saved = useStore.getState().getSerializableState();

    useStore.getState().resetToDefault();
    useStore.getState().loadFromFile(decodeAnyMapFile(encodeMapFile(saved)));
    const s = useStore.getState();
    expect(s.levels).toEqual(saved.levels);
    expect(s.levels[1]).toEqual({ id: 'upper', name: 'Upper floor', look: { floorTint: '#aabbcc' } });
    expect(s.layers.find((l) => l.id === dungeon.id)?.levelId).toBe('upper');
    // Rooms come back by their frozen ids and names, with no derived fields in the file.
    const rooms = (s.layers.find((l) => l.id === dungeon.id) as { rooms?: { id: string; face?: unknown }[] }).rooms ?? [];
    expect(rooms).toHaveLength(12);
    expect(rooms.every((r) => r.face === undefined)).toBe(true);
  });
});

describe('the settings the editor dropped', () => {
  /** A map saved before the rework, carrying every removed field. */
  function oldMap(): SerializedMapData {
    const level = { id: 'lv1', name: 'Ground', look: { mood: 'dim', moodTint: '#223344', moodVision: 'visible', floorTint: '#ffeedd' } };
    const dungeon = {
      ...createDungeonLayer('Keep', 'lv1'),
      id: 'd1',
      children: [
        {
          id: 'light1', name: 'Torch', childType: 'light', visible: true, color: '#ffaa55', radius: 8, featherRadius: 4,
          intensity: 0.9, falloff: 'quadratic', position: { x: 2, y: 2 }, nightOnly: { min: 0.5, max: 1 }, darkness: true, darkvisionSees: true,
        },
        {
          id: 'prop1', name: 'Brazier', childType: 'asset', visible: true, objectType: 'asset', assetId: 'p:brazier', position: { x: 3, y: 3 },
          rotation: 0, scale: 1, width: 1, height: 1, tint: '#ffffff', flipX: false, flipY: false, glows: true, glow: { strength: 0.5 }, blocksMovement: true,
        },
      ],
      rooms: [{ id: 'r1', name: 'Hall', anchor: [2, 2], look: { mood: 'dark', moodVision: 'darkness' } }],
      areas: [{ id: 'a1', name: 'Wing', look: { mood: 'lit', moodTint: '#000000', wallTextureTint: '#aabbcc' } }],
    };
    return {
      version: '3.4',
      mapSettings: {
        name: 'Old Keep', cellScale: { value: 5, unit: 'ft' }, ambientLight: '#808080', environment: 'outdoor',
        timePalette: { preset: 'desert' }, timeMode: 'fixed', fixedTime: 600, weather: 'rain', nightSky: 'crescent',
        roomsVersion: 2,
      },
      grid: { visible: true, snapDivision: 2 },
      layers: [createBackgroundLayer('lv1'), dungeon],
      levels: [level],
      customImages: {},
    } as unknown as SerializedMapData;
  }

  const REMOVED = ['timePalette', 'timeMode', 'fixedTime', 'weather', 'nightSky', 'nightOnly', 'darkvisionSees', 'glows', '"glow"', 'blocksMovement', 'mood', 'moodTint', 'moodVision'];

  it('loads a map that carries every one of them, and saves without any', () => {
    const file = encodeMapFile(oldMap());
    const doc = readMapDocument(decodeAnyMapFile(file));
    useStore.getState().loadFromFile(doc);
    const s = useStore.getState();
    expect(s.mapSettings.name).toBe('Old Keep');
    expect(s.mapSettings.environment).toBe('outdoor');
    const saved = JSON.stringify(saveableMap(s.getSerializableState()));
    for (const key of REMOVED) expect(saved, key).not.toContain(key);
    // What stays: the light, its darkness, the prop, the looks' other keys.
    expect(saved).toContain('"darkness":true');
    expect(saved).toContain('"floorTint":"#ffeedd"');
    expect(saved).toContain('"wallTextureTint":"#aabbcc"');
    expect(saved).toContain('p:brazier');
  });

  it('takes them off a document handed straight to the saver', () => {
    const saved = JSON.stringify(saveableMap(oldMap()));
    for (const key of REMOVED) expect(saved, key).not.toContain(key);
  });

  it('checks a document against its version', () => {
    expect(() => readMapDocument({ version: '3.4', mapSettings: {}, layers: [] })).toThrow(/mapSettings.name/);
    expect(() => readMapDocument({ version: '9.9' })).toThrow(/Incompatible file version/);
    expect(Object.keys(MAP_SCHEMAS)).toEqual(['2.0', '3.0', '3.1', '3.2', '3.3', '3.4', '3.5', '3.6', '3.7', '3.8', '3.9', '3.10', '3.11', '3.12', '3.13', '3.14']);
  });

  it('reads 3.5 with the terrain blend switch, and refuses one that is not a switch', () => {
    const doc = (smoothBlend: unknown) => ({ version: '3.5', mapSettings: { name: 'Cellars', terrain: { palette: [], bounds: null, smoothBlend } }, layers: [] });
    expect(readMapDocument(doc(true)).mapSettings.terrain?.smoothBlend).toBe(true);
    expect(() => readMapDocument(doc('soft'))).toThrow(/smoothBlend/);
  });

  it("reads 3.5 floors with their own opacity and edge band, and refuses an opacity past full", () => {
    const doc = (opacity: number) => ({
      version: '3.5',
      mapSettings: { name: 'Cellars' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'a', childType: 'shape', opacity, edgeBand: null }] }],
    });
    expect(readMapDocument(doc(0.5)).layers).toHaveLength(1);
    expect(() => readMapDocument(doc(2))).toThrow(/opacity/);
  });

  it('reads 3.6 corner styles and freestanding doors, and refuses a corner style it does not know', () => {
    const doc = (cornerStyle: string) => ({
      version: '3.6',
      mapSettings: { name: 'Cellars' },
      layers: [
        {
          id: 'l1',
          type: 'dungeon',
          style: { wallCornerStyle: 'rounded' },
          standaloneWalls: [{ id: 'w', cornerStyle }],
          children: [{ id: 'd', childType: 'door', freestanding: true }],
        },
      ],
    });
    expect(readMapDocument(doc('sharp')).layers).toHaveLength(1);
    expect(() => readMapDocument(doc('bevelled'))).toThrow(/cornerStyle/);
  });

  it('reads 3.8 props below water, and refuses a below-water flag that is not a switch', () => {
    const doc = (belowWater: unknown) => ({
      version: '3.8',
      mapSettings: { name: 'Cellars' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'p', childType: 'asset', belowWater }] }],
    });
    expect(readMapDocument(doc(true)).layers).toHaveLength(1);
    expect(() => readMapDocument(doc('deep'))).toThrow(/belowWater/);
  });

  it('reads a 3.8 trace layer, and refuses one with a fit it does not know', () => {
    const doc = (fit: string) => ({
      version: '3.8',
      mapSettings: { name: 'Cellars' },
      layers: [{ id: 't', type: 'image', imageKey: 'k', fileName: 'sketch.png', fit }],
    });
    expect(readMapDocument(doc('map')).layers).toHaveLength(1);
    expect(() => readMapDocument(doc('stretch'))).toThrow(/fit/);
  });

  it('reads a 3.9 picture with its source size, still checks traces, and refuses a size that is not one', () => {
    const doc = (imageSource: unknown, fit = 'map') => ({
      version: '3.9',
      mapSettings: { name: 'Crypt' },
      layers: [
        { id: 'l1', type: 'dungeon', children: [{ id: 'p', childType: 'asset', objectType: 'image', imageSource }] },
        { id: 't', type: 'image', imageKey: 'k', fileName: 'sketch.png', fit },
      ],
    });
    expect(readMapDocument(doc({ fileName: 'Crypt 36x24.jpg', width: 2520, height: 1680 })).layers).toHaveLength(2);
    expect(readMapDocument(doc(undefined)).layers).toHaveLength(2);
    expect(() => readMapDocument(doc({ fileName: 'Crypt.jpg', width: 0, height: 1680 }))).toThrow(/imageSource/);
    expect(() => readMapDocument(doc(undefined, 'stretch'))).toThrow(/fit/);
  });

  it('reads a 3.9 trace with its own placement, and refuses one of no size', () => {
    const doc = (placement: unknown) => ({
      version: '3.9',
      mapSettings: { name: 'Crypt' },
      layers: [{ id: 't', type: 'image', imageKey: 'k', fileName: 'crypt.png', fit: 'original', placement }],
    });
    expect(readMapDocument(doc({ x: -0.3, y: -0.4, width: 36.5, height: 24.7 })).layers).toHaveLength(1);
    expect(() => readMapDocument(doc({ x: 0, y: 0, width: 0, height: 24 }))).toThrow(/placement/);
  });

  it('reads 3.10 material patches with their wall flag, still checks traces, and refuses a flag that is not a switch', () => {
    const doc = (wall: unknown, fit = 'map') => ({
      version: '3.10',
      mapSettings: { name: 'Caves' },
      layers: [
        { id: 'l1', type: 'dungeon', materials: [{ id: 'm', material: 'GG_Cave_Ink', rings: [[[0, 0], [4, 0], [4, 3]]], smooth: true, border: true, wall }] },
        { id: 't', type: 'image', imageKey: 'k', fileName: 'sketch.png', fit },
      ],
    });
    expect(readMapDocument(doc(true)).layers).toHaveLength(2);
    expect(readMapDocument(doc(undefined)).layers).toHaveLength(2);
    expect(() => readMapDocument(doc('yes'))).toThrow(/wall/);
    expect(() => readMapDocument(doc(true, 'stretch'))).toThrow(/fit/);
  });

  it('reads a 3.10 painted cave’s edge material, and refuses one that is not a set id', () => {
    const doc = (edgeMaterial: unknown) => ({
      version: '3.10',
      mapSettings: { name: 'Caves' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'c', childType: 'shape', edgeMaterial }] }],
    });
    expect(readMapDocument(doc('GG_Cave_Ink')).layers).toHaveLength(1);
    expect(readMapDocument(doc(undefined)).layers).toHaveLength(1);
    expect(() => readMapDocument(doc(7))).toThrow(/edgeMaterial/);
  });

  it('reads 3.13 clear water and step rings, numbers out of range too (they are kept to range on load), and refuses what is not one', () => {
    const doc = (extra: Record<string, unknown>) => ({
      version: '3.13',
      mapSettings: { name: 'Ritual pool' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'p', childType: 'shape', ground: true, ...extra }] }],
    });
    expect(readMapDocument(doc({ clearWater: { tint: '#4DBDFF', depth: 0.8, lines: 0.2, lineSeed: 3 }, steps: { count: 3, width: 0.5 } })).layers).toHaveLength(1);
    expect(readMapDocument(doc({ clearWater: { tint: '#4DBDFF', depth: 7 }, steps: { count: 40 } })).layers).toHaveLength(1);
    expect(() => readMapDocument(doc({ clearWater: { depth: 'deep' } }))).toThrow(/depth/);
    expect(() => readMapDocument(doc({ steps: { width: 1 } }))).toThrow(/count/);
  });

  it('reads 3.14 clear water’s Clarity, level and default shore, numbers out of range too, and refuses what is not one', () => {
    const doc = (clearWater: Record<string, unknown>) => ({
      version: '3.14',
      mapSettings: { name: 'Pond' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'p', childType: 'shape', ground: true, shore: 'default', clearWater }] }],
    });
    expect(readMapDocument(doc({ tint: '#A8F0FF', clarity: 0.6, level: -0.5 })).layers).toHaveLength(1);
    expect(readMapDocument(doc({ tint: '#A8F0FF', clarity: 3, level: 40 })).layers).toHaveLength(1);
    expect(() => readMapDocument(doc({ clarity: 'clear' }))).toThrow(/clarity/);
    expect(() => readMapDocument(doc({ level: 'brim' }))).toThrow(/level/);
  });

  it('reads 3.12 stairs drawn as a line, a span’s dials and a level’s height, and refuses what is not one', () => {
    const doc = (way: Record<string, unknown>, span: Record<string, unknown> = {}, height: unknown = 3) => ({
      version: '3.12',
      mapSettings: { name: 'Mansion' },
      levels: [{ id: 'L1', name: 'First floor', height }],
      layers: [
        {
          id: 'l1',
          type: 'dungeon',
          children: [
            { id: 'w', childType: 'stairway', contours: [[[0, 0], [0, 4]]], width: 2, curve: false, ...way },
            { id: 'p', childType: 'plateau', contours: [[[0, 0], [4, 0], [4, 4]]], stairs: [{ id: 's', ring: 0, from: 0, to: 2, ...span }] },
          ],
        },
      ],
    });
    expect(readMapDocument(doc({ toLevelId: 'L2', twinId: 'w2', step: 0.5, shade: 0.4, shadeLength: 0.5 }, { length: 3, step: 0.3 })).layers).toHaveLength(1);
    expect(readMapDocument(doc({}, {}, undefined)).layers).toHaveLength(1);
    expect(() => readMapDocument(doc({ width: 0 }))).toThrow(/width/);
    expect(() => readMapDocument(doc({ shade: 2 }))).toThrow(/shade/);
    expect(() => readMapDocument(doc({}, { length: -1 }))).toThrow(/length/);
    expect(() => readMapDocument(doc({}, {}, 'high'))).toThrow(/height/);
  });

  it('reads 3.12 spirals, steps set by hand and the step shadow, keeps them through a save, and refuses what is not one', () => {
    const doc = (way: Record<string, unknown>, span: Record<string, unknown> = {}) => ({
      version: '3.12',
      mapSettings: { name: 'Mansion' },
      layers: [
        {
          id: 'l1',
          type: 'dungeon',
          children: [
            { id: 'w', childType: 'stairway', contours: [[[0, 0], [0, 4]]], width: 2, curve: true, ...way },
            { id: 'p', childType: 'plateau', contours: [[[0, 0], [4, 0], [4, 4]]], stairs: [{ id: 's', ring: 0, from: 0, to: 2, ...span }] },
          ],
        },
      ],
    });
    const good = doc({ spiral: { cx: 1, cy: 2, inner: 0, start: 45, sweep: -360 }, stepEdges: [0.2, 0.5], stepWidths: [0, 3.5], stepShadow: 0.4 }, { stepShadow: 0 });
    const read = readMapDocument(structuredClone(good));
    expect(read).toEqual(good);
    expect(saveableMap(read as SerializedMapData)).toEqual(good);
    expect(() => readMapDocument(doc({ spiral: { cx: 0, cy: 0, inner: 1, start: 0, sweep: 5 } }))).toThrow(/15 degrees/);
    expect(() => readMapDocument(doc({ spiral: { cx: 0, cy: 0, inner: -1, start: 0, sweep: 90 } }))).toThrow(/inner/);
    expect(() => readMapDocument(doc({ stepEdges: [1.5] }))).toThrow(/stepEdges/);
    expect(() => readMapDocument(doc({ stepWidths: [20] }))).toThrow(/stepWidths/);
    expect(() => readMapDocument(doc({ stepShadow: 2 }))).toThrow(/stepShadow/);
    expect(() => readMapDocument(doc({}, { stepShadow: -1 }))).toThrow(/stepShadow/);
  });

  it('reads a stairway’s railings, floor blend and way up, keeps them through a save, and refuses what is not one', () => {
    const doc = (way: Record<string, unknown>) => ({
      version: '3.12',
      mapSettings: { name: 'Mansion' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'w', childType: 'stairway', contours: [[[0, 0], [0, 4]]], width: 2, curve: false, ...way }] }],
    });
    const good = doc({ rails: { left: true, right: false }, blend: 2.5, rises: true });
    const read = readMapDocument(structuredClone(good));
    expect(read).toEqual(good);
    expect(saveableMap(read as SerializedMapData)).toEqual(good);
    // Stairs saved before them open with none of the three.
    expect(readMapDocument(doc({})).layers[0]).toEqual(doc({}).layers[0]);
    expect(() => readMapDocument(doc({ blend: 4 }))).toThrow(/blend/);
    expect(() => readMapDocument(doc({ rails: { left: 'yes' } }))).toThrow(/rails/);
    expect(() => readMapDocument(doc({ rises: 1 }))).toThrow(/rises/);
  });

  it('reads a stairway’s rail width and style and keeps them through a save; a style no pack has is kept, a width that is no thickness refused', () => {
    const doc = (rails: Record<string, unknown>) => ({
      version: '3.12',
      mapSettings: { name: 'Mansion' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'w', childType: 'stairway', contours: [[[0, 0], [0, 4]]], width: 2, curve: false, rails }] }],
    });
    for (const good of [doc({ left: true, width: 0.25, style: 'fa_stairs_wood_dark' }), doc({ right: true, style: 'no_such_kit' })]) {
      const read = readMapDocument(structuredClone(good));
      expect(read).toEqual(good);
      expect(saveableMap(read as SerializedMapData)).toEqual(good);
    }
    expect(() => readMapDocument(doc({ left: true, width: 0 }))).toThrow(/rails/);
    expect(() => readMapDocument(doc({ left: true, style: 3 }))).toThrow(/rails/);
  });

  it('reads a stairway’s Shown dial and keeps it through a save, still 3.12; without one it opens on Auto cut', () => {
    const doc = (way: Record<string, unknown>) => ({
      version: '3.12',
      mapSettings: { name: 'Mansion' },
      layers: [{ id: 'l1', type: 'dungeon', children: [{ id: 'w', childType: 'stairway', contours: [[[0, 0], [0, 4]]], width: 2, curve: false, toLevelId: 'up', twinId: 't', ...way }] }],
    });
    const good = doc({ shown: 0.45 });
    const read = readMapDocument(structuredClone(good));
    expect(read).toEqual(good);
    expect(saveableMap(read as SerializedMapData)).toEqual(good);
    expect((readMapDocument(doc({})).layers[0] as { children: { shown?: number }[] }).children[0].shown).toBeUndefined();
    expect(() => readMapDocument(doc({ shown: 1.5 }))).toThrow(/shown/);
    expect(() => readMapDocument(doc({ shown: 'half' }))).toThrow(/shown/);
  });
});

describe('the document as written', () => {
  it('keeps each layer\'s keys in their order through a read and a save, so the publish hash holds', () => {
    useStore.getState().resetToDefault();
    const data = useStore.getState().getSerializableState();
    const keys = (d: SerializedMapData) => d.layers.map((l) => Object.keys(l).join());
    expect(keys(readMapDocument(structuredClone(data)))).toEqual(keys(data));
    expect(keys(saveableMap(structuredClone(data)))).toEqual(keys(data));
  });
});

// Table fix pass decision f: the party start is an optional mapSettings field with no version
// bump, so the canvas's own load and save have to carry it (plan section 7, "Not verified").
describe('the party start marker', () => {
  it('survives a save and a load, and an absent one stays absent', () => {
    const start = { x: 15.5, y: 7.5, levelId: 'lvl-1' };
    const withStart = { ...PLAIN_31, mapSettings: { ...PLAIN_31.mapSettings, partyStart: start } };
    useStore.getState().loadFromFile(readMapDocument(decodeAnyMapFile(new TextEncoder().encode(JSON.stringify(withStart)))));
    expect(useStore.getState().mapSettings.partyStart).toEqual(start);

    const saved = encodeMapFile(saveableMap(useStore.getState().getSerializableState()));
    useStore.getState().loadFromFile(readMapDocument(decodeAnyMapFile(new TextEncoder().encode(JSON.stringify(PLAIN_31)))));
    expect(useStore.getState().mapSettings.partyStart).toBeUndefined();

    useStore.getState().loadFromFile(readMapDocument(decodeAnyMapFile(saved)));
    expect(useStore.getState().mapSettings.partyStart).toEqual(start);
  });
});
