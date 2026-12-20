import { describe, it, expect, afterEach } from 'vitest'
import { collectMapTextureIds, resolveAssetSets, type MapTextureSource } from './mapTextureRefs'
import { createDungeonLayer, createBackgroundLayer } from '../store/factories'
import { getAssetPackManager, resetAssetPackManager } from './assetPackInstance'
import type { PackManifest, ManifestEntry } from './assetPackManager'
import type {
  DoorChild,
  LightChild,
  ShapeChild,
  WallSegment,
} from '../shared/types'

function shape(id: string, textureId: string | undefined): ShapeChild {
  return {
    id,
    name: id,
    childType: 'shape',
    visible: true,
    shapeType: 'rectangle',
    contours: [[[0, 0], [1, 0], [1, 1], [0, 1]]],
    roughnessEnabled: false,
    textureId,
    textureScale: 1,
    textureOffsetX: 0,
    textureOffsetY: 0,
    textureFillRotation: 0,
    textureTint: '#ffffff',
  }
}

/** A light carrying the retired `maskTextureId` an old save may still hold. */
function light(id: string, maskTextureId: string | undefined): LightChild {
  return {
    id,
    name: id,
    childType: 'light',
    visible: true,
    color: '#ffffff',
    radius: 6,
    featherRadius: 0,
    intensity: 1,
    falloff: 'linear',
    position: { x: 0, y: 0 },
    maskTextureId,
  } as LightChild
}

function door(id: string, portalTextureId: string | undefined): DoorChild {
  return {
    id,
    name: id,
    childType: 'door',
    visible: true,
    wallId: '',
    position: [0, 0],
    angle: 0,
    width: 1,
    style: 'portal',
    state: 'closed',
    isSecret: false,
    portalTextureId,
  }
}

function wall(id: string, textureSetId?: string): WallSegment {
  return {
    id,
    points: [[0, 0], [1, 0]],
    wallType: 'normal',
    direction: 'both',
    color: '#000000',
    width: 0.5,
    roughness: 0,
    textureSetId,
  }
}

function emptyMap(): MapTextureSource {
  return {
    mapSettings: { name: 'x', cellScale: { value: 5, unit: 'ft' }, ambientLight: '#000', sightDropCells: 2, crossingKinds: [] },
    layers: [],
  }
}

afterEach(() => {
  resetAssetPackManager()
})

describe('collectMapTextureIds', () => {
  it('returns nothing for an empty map', () => {
    expect(collectMapTextureIds(emptyMap())).toEqual([])
  })

  it('collects terrain palette slots, skipping nulls', () => {
    const map = emptyMap()
    map.mapSettings.terrain = { palette: ['grass-a-01', null, 'dirt-b-04'], bounds: null }
    expect(collectMapTextureIds(map).sort()).toEqual(['dirt-b-04', 'grass-a-01'])
  })

  it('collects the dungeon layer default texture', () => {
    const layer = createDungeonLayer('L');
    layer.style.defaultTextureId = 'cobblestone-a-01'
    const map: MapTextureSource = { ...emptyMap(), layers: [layer] }
    expect(collectMapTextureIds(map)).toContain('cobblestone-a-01')
  })

  it('collects the background texture', () => {
    const bg = createBackgroundLayer()
    bg.backgroundTexture = 'grass-a-09'
    const map: MapTextureSource = { ...emptyMap(), layers: [bg] }
    expect(collectMapTextureIds(map)).toEqual(['grass-a-09'])
  })

  it('skips a null background texture', () => {
    const bg = createBackgroundLayer()
    bg.backgroundTexture = null
    const map: MapTextureSource = { ...emptyMap(), layers: [bg] }
    expect(collectMapTextureIds(map)).toEqual([])
  })

  it('collects shape and door portal ids from children, never a retired light mask', () => {
    const layer = createDungeonLayer('L')
    layer.style.defaultTextureId = undefined
    layer.style.wallTextureSetId = undefined
    layer.children = [
      shape('s1', 'large-flagstone-a-01'),
      shape('s2', undefined),
      light('l1', 'some-mask-id'),
      light('l2', undefined),
      door('d1', 'some-portal-id'),
      door('d2', undefined),
    ]
    const map: MapTextureSource = { ...emptyMap(), layers: [layer] }
    expect(collectMapTextureIds(map).sort()).toEqual(
      [
        'large-flagstone-a-01',
        'some-portal-id',
      ].sort(),
    )
  })

  it('expands a wall family into every piece id, from the layer default and per-wall pins', () => {
    // Seed the pack manager singleton so the catalog can enumerate wall sets.
    const manager = getAssetPackManager()
    ;(manager as unknown as { manifestCache: Map<string, PackManifest> }).manifestCache.set(
      'gg-forge',
      makeManifest({
        GG_Fieldstone_Straight_3x1_A_3x1_wall_A: { set: 'GG_Fieldstone' },
        GG_Fieldstone_Corner_H_3x3_3x3_wall_A: { set: 'GG_Fieldstone', pieceType: 'corner', gridSize: '3x3' },
        GG_Palisade_Straight_1x1_A_1x1_wall_A: { set: 'GG_Palisade' },
        GG_Palisade_Ending_A_1x1_1x1_wall_A: { set: 'GG_Palisade', pieceType: 'ending' },
        GG_Timber_Straight_1x1_A_1x1_wall_A: { set: 'GG_Timber' },
      }),
    )
    manager.catalogVersion++

    const layer = createDungeonLayer('L')
    layer.style.defaultTextureId = undefined
    layer.style.wallTextureSetId = 'GG_Fieldstone'
    layer.standaloneWalls = [wall('w1'), wall('w2', 'GG_Palisade')]
    const map: MapTextureSource = { ...emptyMap(), layers: [layer] }
    const ids = collectMapTextureIds(map)
    // Every fieldstone piece present...
    expect(ids).toContain('gg-forge:GG_Fieldstone_Straight_3x1_A_3x1_wall_A')
    expect(ids).toContain('gg-forge:GG_Fieldstone_Corner_H_3x3_3x3_wall_A')
    // ...and every palisade piece too, from the standalone pin.
    expect(ids).toContain('gg-forge:GG_Palisade_Straight_1x1_A_1x1_wall_A')
    expect(ids).toContain('gg-forge:GG_Palisade_Ending_A_1x1_1x1_wall_A')
    // Not the other families.
    expect(ids).not.toContain('gg-forge:GG_Timber_Straight_1x1_A_1x1_wall_A')
  })

  it('does not choke on a wall with no textureSetId pin and no layer default', () => {
    const layer = createDungeonLayer('L')
    layer.style.defaultTextureId = undefined
    layer.style.wallTextureSetId = undefined
    layer.standaloneWalls = [wall('w1')]
    const map: MapTextureSource = { ...emptyMap(), layers: [layer] }
    expect(collectMapTextureIds(map)).toEqual([])
  })

  it('collects floor textures pinned on a level, an area and a room', () => {
    const layer = createDungeonLayer('L')
    layer.style.defaultTextureId = undefined
    layer.style.wallTextureSetId = undefined
    layer.rooms = [{ id: 'r', name: 'R', anchor: [0, 0], look: { floorTextureId: 'room-floor' } }]
    layer.areas = [{ id: 'a', name: 'A', look: { floorTextureId: 'area-floor' } }]
    const map: MapTextureSource = {
      ...emptyMap(),
      layers: [layer],
      levels: [{ id: 'lvl', name: 'Ground', look: { floorTextureId: 'level-floor' } }],
    }
    expect(collectMapTextureIds(map).sort()).toEqual(['area-floor', 'level-floor', 'room-floor'])
  })

  it('dedupes ids referenced more than once', () => {
    const layer = createDungeonLayer('L')
    layer.style.defaultTextureId = undefined
    layer.style.wallTextureSetId = undefined
    layer.children = [shape('s1', 'grass-a-01'), shape('s2', 'grass-a-01')]
    const map: MapTextureSource = { ...emptyMap(), layers: [layer] }
    expect(collectMapTextureIds(map)).toEqual(['grass-a-01'])
  })

  it("collects the cave kit for a door on a cave's edge, on a layer whose walls are stone", () => {
    const layer = createDungeonLayer('L')
    layer.style.wallTextureSetId = 'GG_Fieldstone'
    layer.children = [
      { ...shape('cave', undefined), edgeMaterial: 'GG_Cave_Ink' },
      { ...door('d1', undefined), style: 'single' },
    ]
    const ids = collectMapTextureIds({ ...emptyMap(), layers: [layer] })
    expect(ids).toContain('doorkit-cave-hinge')
    expect(ids).toContain('doorkit-cave-jamb')
  })
})

function makeManifest(entries: Record<string, Partial<ManifestEntry>>): PackManifest {
  const full: Record<string, ManifestEntry> = {}
  for (const [id, e] of Object.entries(entries)) {
    full[id] = {
      type: 'wall',
      material: id,
      gridSize: '1x1',
      pieceType: 'straight',
      variant: 'A',
      tags: [],
      ...e,
    }
  }
  return {
    name: 'test',
    description: '',
    version: '1.0.0',
    bundleSize: 0,
    entries: full,
    atlases: {},
    files: {},
  }
}

describe('resolveAssetSets', () => {
  it('groups set-tagged entries by pack', () => {
    const manifest = makeManifest({
      GG_Fieldstone_Straight_3x1_A_3x1_wall_A: { set: 'GG_Fieldstone' },
      GG_Palisade_Straight_3x1_A_3x1_wall_A: { set: 'GG_Palisade' },
    })
    const result = resolveAssetSets(
      [
        'gg-forge:GG_Fieldstone_Straight_3x1_A_3x1_wall_A',
        'gg-forge:GG_Palisade_Straight_3x1_A_3x1_wall_A',
      ],
      [{ packId: 'gg-forge', manifest }],
    )
    expect(result.get('gg-forge')).toEqual(new Set(['GG_Fieldstone', 'GG_Palisade']))
  })

  it('ignores setless entries', () => {
    const manifest = makeManifest({
      'stone-slate_1x1_floor_A': {},
    })
    const result = resolveAssetSets(
      ['gg-forge:stone-slate_1x1_floor_A'],
      [{ packId: 'gg-forge', manifest }],
    )
    expect(result.size).toBe(0)
  })

  it('ignores ids with no pack prefix at all', () => {
    const manifest = makeManifest({})
    const result = resolveAssetSets(['not-a-pack-id'], [{ packId: 'gg-forge', manifest }])
    expect(result.size).toBe(0)
  })

  it('finds the owning pack for a bare id saved before it had a prefix', () => {
    const manifest = makeManifest({ 'water-still-a-01': { type: 'water', set: 'water' } })
    const result = resolveAssetSets(['water-still-a-01'], [{ packId: 'gg-forge', manifest }])
    expect(result.get('gg-forge')).toEqual(new Set(['water']))
  })

  it('ignores ids resolving to a pack with no cached manifest', () => {
    const result = resolveAssetSets(['gg-forge:GG_Fieldstone_Straight_3x1_A_3x1_wall_A'], [])
    expect(result.size).toBe(0)
  })

  it('collapses repeated ids from the same set into one Set entry', () => {
    const manifest = makeManifest({
      GG_Fieldstone_Straight_3x1_A_3x1_wall_A: { set: 'GG_Fieldstone' },
      GG_Fieldstone_Straight_3x1_B_3x1_wall_A: { set: 'GG_Fieldstone' },
    })
    const result = resolveAssetSets(
      [
        'gg-forge:GG_Fieldstone_Straight_3x1_A_3x1_wall_A',
        'gg-forge:GG_Fieldstone_Straight_3x1_B_3x1_wall_A',
      ],
      [{ packId: 'gg-forge', manifest }],
    )
    expect(result.get('gg-forge')?.size).toBe(1)
  })
})

describe('collectMapTextureIds: stairs', () => {
  it("collects the pieces of each plateau's stairs' kit, the default kit where a span names none", async () => {
    const { seedPack } = await import('../testing/seedCatalog')
    const piece = (kit: string, material: string, extra = {}) =>
      ({ type: 'object', material, gridSize: '1x2', pieceType: 'object', variant: 'A', tags: ['stairs'], stairs: { kit, label: kit, wide: 1, run: 1, painted: [0, 0, 1, 1], ...extra } }) as ManifestEntry
    seedPack('sp', { o_1x2_A: piece('overlay', 'o', { default: true }), s_1x2_A: piece('stone', 's', { colour: 'Earthy' }) })
    const layer = createDungeonLayer('L')
    layer.children.push({ id: 'p', name: 'p', childType: 'plateau', visible: true, contours: [[[0, 0], [4, 0], [4, 4], [0, 4]]], height: 1, edge: 'none', stairs: [{ id: 'a', ring: 0, from: 1, to: 2 }, { id: 'b', ring: 0, from: 5, to: 6, kit: 'stone' }] })
    const ids = collectMapTextureIds({ ...emptyMap(), layers: [layer] })
    expect(ids).toContain('sp:o_1x2_A')
    expect(ids).toContain('sp:s_1x2_A')
  })

  it("collects the bar and post of a stairway's picked rail style, else the railing it takes, and none with no rail on", async () => {
    const { seedPack } = await import('../testing/seedCatalog')
    const piece = (kit: string, material: string, extra = {}) =>
      ({ type: 'object', material, gridSize: '1x2', pieceType: 'object', variant: 'A', tags: ['stairs'], stairs: { kit, label: kit, wide: 1, run: 1, painted: [0, 0, 1, 1], steps: 5, ...extra } }) as ManifestEntry
    seedPack('sp', {
      o_1x2_A: piece('overlay', 'o', { default: true }),
      w_1x2_A: piece('wood', 'w'),
      wr_1x2_A: piece('wood', 'wr', { part: 'rail' }),
      wp_1x2_A: piece('wood', 'wp', { part: 'post' }),
      s_1x2_A: piece('stone', 's'),
      sr_1x2_A: piece('stone', 'sr', { part: 'rail' }),
      sp_1x2_A: piece('stone', 'sp', { part: 'post' }),
    })
    const way = (id: string, rails?: object) => ({ id, name: id, childType: 'stairway', visible: true, contours: [[[0, 0], [0, 3]]], width: 1, curve: false, ...(rails && { rails }) }) as never
    const idsFor = (rails?: object) => {
      const layer = createDungeonLayer('L')
      layer.children.push(way('w', rails))
      return collectMapTextureIds({ ...emptyMap(), layers: [layer] })
    }
    expect(idsFor({ left: true, style: 'stone' })).toEqual(expect.arrayContaining(['sp:sr_1x2_A', 'sp:sp_1x2_A']))
    // The overlay has no railing: it takes the packs' first, a style the packs lack falling back to it.
    expect(idsFor({ right: true, style: 'gone' })).toEqual(expect.arrayContaining(['sp:wr_1x2_A', 'sp:wp_1x2_A']))
    expect(idsFor({ style: 'stone' })).not.toContain('sp:sr_1x2_A')
  })
})
