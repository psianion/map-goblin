import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { AssetPackManager } from './assetPackManager'
import type { AssetPackDB, StoredPack } from './assetPackDB'
import { getAssetSetLRU } from './assetPackDB'
import type { PackManifest, ManifestEntry } from './assetPackManager'
import type { MapTextureSource } from './mapTextureRefs'
import { getAssetPackManager, resetAssetPackManager } from './assetPackInstance'

// ensureAssetSets/ensureTexturesForMap exercise loadPackTextures with real file
// content — under jsdom, real PIXI.Assets.load() never resolves for a blob: URL
// (no image decode backend), so it hangs rather than fails. Mocked the same way
// other engine tests already mock pixi.js for exactly this reason.
vi.mock('pixi.js', () => {
  class MockSpritesheet {
    textures: Record<string, unknown> = {}
    constructor(_baseTexture: unknown, _data: unknown) {}
    async parse(): Promise<Record<string, unknown>> {
      return this.textures
    }
  }
  return {
    Assets: {
      load: vi.fn(() => Promise.resolve({})),
      unload: vi.fn(() => Promise.resolve()),
    },
    Spritesheet: MockSpritesheet,
    Texture: { from: vi.fn(() => ({})) },
  }
})

describe('AssetPackManager', () => {
  let manager: AssetPackManager

  beforeEach(() => {
    manager = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
  })

  it('starts with no installed packs', () => {
    expect(manager.getInstalledPacks()).toEqual([])
  })

  it('getTextureOrNull returns null for unknown entry', () => {
    expect(manager.getTextureOrNull('nonexistent')).toBeNull()
  })

  it('waitForTexture resolves on registration, resolves null on timeout', async () => {
    vi.useFakeTimers()
    try {
      type Internals = { textureCache: Map<string, unknown>; flushTextureWaiters: () => void }
      const internals = manager as unknown as Internals
      const tex = { width: 4 }

      // Already-cached: resolves immediately.
      internals.textureCache.set('p:cached', tex)
      await expect(manager.waitForTexture('p:cached')).resolves.toBe(tex)

      // Pending: resolves when a pack load registers the entry and flushes.
      const pending = manager.waitForTexture('p:late', 5_000)
      const doomed = manager.waitForTexture('p:never', 1_000)
      internals.textureCache.set('p:late', tex)
      internals.flushTextureWaiters()
      await expect(pending).resolves.toBe(tex)

      // Never registered: the timeout answers null instead of hanging the loader.
      vi.advanceTimersByTime(1_001)
      await expect(doomed).resolves.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('getFrame returns null for unknown entry', () => {
    expect(manager.getFrame('nonexistent')).toBeNull()
  })

  it('rejects when hourly rate limit exceeded', async () => {
    // Fill up the rate limit timestamps
    for (let i = 0; i < 10; i++) {
      manager['installTimestamps'].push(Date.now())
    }
    await expect(manager.installPack('test')).rejects.toThrow('Rate limit')
  })

  it('rejects on checksum mismatch', async () => {
    // Mock fetch to return a manifest and tampered data
    const manifest = {
      name: 'Test Pack',
      description: 'A test pack',
      version: '1.0.0',
      bundleSize: 100,
      entries: {},
      atlases: {},
      files: {
        'data.bin': { checksum: 'sha256:0000000000000000000000000000000000000000000000000000000000000000', size: 3 },
      },
      themes: ['dungeon'],
    }

    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('pack.json')) {
        return { ok: true, json: async () => manifest } as Response
      }
      if (url.includes('data.bin')) {
        return {
          ok: true,
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        } as Response
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    vi.stubGlobal('fetch', mockFetch)
    // Mock crypto.subtle.digest
    vi.stubGlobal('crypto', {
      subtle: {
        digest: async () => new Uint8Array(32).buffer, // all zeros won't match
      },
    })

    // The SHA-256 of [1,2,3] won't match the all-zeros checksum
    // But our mock returns all-zeros hash, and checksum is all-zeros, so it would match.
    // Let's make the checksum something else:
    const badManifest = {
      ...manifest,
      files: {
        'data.bin': { checksum: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', size: 3 },
      },
    }
    const mockFetch2 = vi.fn(async (url: string) => {
      if (url.includes('pack.json')) {
        return { ok: true, json: async () => badManifest } as Response
      }
      if (url.includes('data.bin')) {
        return {
          ok: true,
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        } as Response
      }
      throw new Error(`Unexpected fetch: ${url}`)
    })

    vi.stubGlobal('fetch', mockFetch2)

    await expect(manager.installPack('test-pack')).rejects.toThrow('Checksum mismatch')

    vi.unstubAllGlobals()
  })

  it('getCacheUsage returns defaults', async () => {
    const usage = await manager.getCacheUsage()
    expect(usage.used).toBe(0)
    expect(usage.limit).toBe(200 * 1024 * 1024)
  })

  it('clearCache empties all maps', () => {
    manager['installedPacks'].set('test', {
      packId: 'test',
      version: '1.0.0',
      entryCount: 1,
      themes: [],
      bundleSize: 100,
      bundled: false,
      installedAt: 0,
    })
    manager.clearCache()
    expect(manager.getInstalledPacks()).toEqual([])
  })
})

function createMockDB(packs: StoredPack[]): AssetPackDB {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    getAllPackMeta: vi.fn().mockResolvedValue(packs),
    getFile: vi.fn().mockResolvedValue(null),
    getFiles: vi.fn().mockResolvedValue(new Map()),
    getFileNames: vi.fn().mockResolvedValue(new Map()),
    putFiles: vi.fn().mockResolvedValue(undefined),
    getPackMeta: vi.fn().mockResolvedValue(null),
    installPack: vi.fn().mockResolvedValue(undefined),
    deletePack: vi.fn().mockResolvedValue(undefined),
    getCacheUsage: vi.fn().mockResolvedValue({ used: 0, limit: 200 * 1024 * 1024 }),
    evictLRU: vi.fn().mockResolvedValue([]),
    mergeAssetSetBlobs: vi.fn().mockResolvedValue(undefined),
  } as unknown as AssetPackDB
}

function makeStoredPack(packId: string, version: string): StoredPack {
  const manifest = {
    name: packId,
    description: 'test',
    version,
    bundleSize: 100,
    entries: { 'test-entry': { type: 'floor', localId: 'test-entry', atlas: 'a.json', frame: 'test-entry', gridSize: '1x1', tags: [] } },
    atlases: {},
    files: {},
    themes: ['dungeon'],
  }
  return {
    packId,
    version,
    bundleSize: 100,
    manifest: new TextEncoder().encode(JSON.stringify(manifest)).buffer as ArrayBuffer,
    blobs: new Map(),
    lastUsed: Date.now(),
    bundled: false,
  }
}

describe('AssetPackManager.rehydrate', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('completes with 0 packs in DB', async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    await mgr.rehydrate()
    expect(mgr.getInstalledPacks()).toEqual([])
  })

  it('restores installed packs from DB', async () => {
    const packs = [makeStoredPack('pack-a', '1.0.0'), makeStoredPack('pack-b', '2.0.0')]
    const db = createMockDB(packs)
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    await mgr.rehydrate()
    expect(mgr.getInstalledPacks()).toHaveLength(2)
    expect(mgr.getInstalledPacks().map((p) => p.packId).sort()).toEqual(['pack-a', 'pack-b'])
  })

  it('continues rehydrating if one pack is corrupt', async () => {
    const good = makeStoredPack('good-pack', '1.0.0')
    const corrupt: StoredPack = {
      packId: 'bad-pack',
      version: '1.0.0',
      bundleSize: 100,
      manifest: new TextEncoder().encode('NOT VALID JSON{{{').buffer as ArrayBuffer,
      blobs: new Map(),
      lastUsed: Date.now(),
      bundled: false,
    }
    const db = createMockDB([corrupt, good])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mgr.rehydrate()
    expect(mgr.getInstalledPacks()).toHaveLength(1)
    expect(mgr.getInstalledPacks()[0]!.packId).toBe('good-pack')
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to rehydrate pack "bad-pack"'),
      expect.anything(),
    )
    warnSpy.mockRestore()
  })

  it('skips rehydration when no packDB configured', async () => {
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    await mgr.rehydrate()
    expect(mgr.getInstalledPacks()).toEqual([])
  })
})

describe('AssetPackManager.resolveManifestPath', () => {
  afterEach(() => vi.unstubAllGlobals())

  // `pack-builder index` writes CDN-root-relative paths ("<pack>/pack-<hash>.json") so
  // one file describes where everything lives. Callers append it to `<base>/<packId>/`,
  // so leaving the directory on produced /packs/dungeon-classic/dungeon-classic/... — a
  // 404 that only shows up against a real generated index, never against a stub with
  // `manifest: ''`.
  it('strips the pack directory from a root-relative index path', async () => {
    const index = {
      packs: {
        'dungeon-classic': {
          version: '1.2.0', bundleSize: 8340158, entryCount: 167, themes: ['dungeon'],
          preview: 'dungeon-classic/preview-9e0e45e5.webp',
          manifest: 'dungeon-classic/pack-4a9bdbee.json',
        },
      },
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, json: async () => index }))

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    expect(await mgr['resolveManifestPath']('dungeon-classic')).toBe('pack-4a9bdbee.json')
  })

  it('passes through a bare filename unchanged', async () => {
    const index = { packs: { 'test-pack': { version: '1.0.0', bundleSize: 1, entryCount: 1, themes: [], preview: '', manifest: 'pack-abc123.json' } } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, json: async () => index }))

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    expect(await mgr['resolveManifestPath']('test-pack')).toBe('pack-abc123.json')
  })
})

describe('AssetPackManager.checkForUpdates', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('returns empty array when CDN is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network error')))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    const updates = await mgr.checkForUpdates()
    expect(updates).toEqual([])
  })

  it('reports unreachable (a throw or an error status), keeping the updates from the last index read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const index = { packs: { 'test-pack': { version: '2.0.0', bundleSize: 200, entryCount: 5, themes: [], preview: '', manifest: '' } } }
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, json: async () => index })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['installedPacks'].set('test-pack', { packId: 'test-pack', version: '1.0.0', entryCount: 3, themes: [], bundleSize: 100, bundled: false, installedAt: 0 })
    const pending = { packId: 'test-pack', currentVersion: '1.0.0', availableVersion: '2.0.0' }
    expect(await mgr.checkForUpdatesReport()).toEqual({ status: 'ok', updates: [pending] })

    fetchMock.mockRejectedValueOnce(new Error('Network error'))
    expect(await mgr.checkForUpdatesReport()).toEqual({ status: 'unreachable', updates: [pending] })
    fetchMock.mockResolvedValueOnce({ ok: false, status: 503, headers: { get: () => null } })
    expect(await mgr.checkForUpdatesReport()).toEqual({ status: 'unreachable', updates: [pending] })
    // With no index ever read there is nothing known to keep.
    fetchMock.mockRejectedValueOnce(new Error('Network error'))
    expect(await new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' }).checkForUpdatesReport()).toEqual({ status: 'unreachable', updates: [] })
    warn.mockRestore()
  })

  it('detects newer version available', async () => {
    const index = { packs: { 'test-pack': { version: '2.0.0', bundleSize: 200, entryCount: 5, themes: [], preview: '', manifest: '' } } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, json: async () => index }))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['installedPacks'].set('test-pack', { packId: 'test-pack', version: '1.0.0', entryCount: 3, themes: [], bundleSize: 100, bundled: false, installedAt: 0 })
    const updates = await mgr.checkForUpdates()
    expect(updates).toHaveLength(1)
    expect(updates[0]).toEqual({ packId: 'test-pack', currentVersion: '1.0.0', availableVersion: '2.0.0' })
  })

  it('returns empty when all packs are up-to-date', async () => {
    const index = { packs: { 'test-pack': { version: '1.0.0', bundleSize: 100, entryCount: 3, themes: [], preview: '', manifest: '' } } }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => null }, json: async () => index }))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['installedPacks'].set('test-pack', { packId: 'test-pack', version: '1.0.0', entryCount: 3, themes: [], bundleSize: 100, bundled: false, installedAt: 0 })
    const updates = await mgr.checkForUpdates()
    expect(updates).toEqual([])
  })

  it('says so when the index answers with an error status', async () => {
    // A 503 on /packs/index.json used to return [] exactly like "no updates",
    // so a deployed build could fail this check on every load and never once
    // mention it.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => null } }))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    expect(await mgr.checkForUpdates()).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('503'))
    warn.mockRestore()
  })

  it('says so when the index cannot be reached at all', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network error')))
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} })

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    expect(await mgr.checkForUpdates()).toEqual([])
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('unreachable'),
      expect.any(Error),
    )
    warn.mockRestore()
  })

  it('returns empty on 304 Not Modified', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 304, headers: { get: () => null } }))
    vi.stubGlobal('localStorage', { getItem: () => '"etag-123"', setItem: () => {} })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    const updates = await mgr.checkForUpdates()
    expect(updates).toEqual([])
  })

  it('keeps a pending update through a 304, and asks for one only with the index in hand', async () => {
    // A not-modified check used to answer [], so the slice wiped the pending update and
    // the Update button vanished on the second check of a session.
    const index = { packs: { 'test-pack': { version: '2.0.0', bundleSize: 200, entryCount: 5, themes: [], preview: '', manifest: '' } } }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => '"etag-1"' }, json: async () => index })
      .mockResolvedValueOnce({ ok: true, status: 304, headers: { get: () => null } })
    vi.stubGlobal('fetch', fetchMock)
    const stored: Record<string, string> = { 'index-etag': '"etag-0"' }
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => (stored[k] = v) })

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['installedPacks'].set('test-pack', { packId: 'test-pack', version: '1.0.0', entryCount: 3, themes: [], bundleSize: 100, bundled: false, installedAt: 0 })
    const first = await mgr.checkForUpdates()
    const second = await mgr.checkForUpdates()

    expect(first).toEqual([{ packId: 'test-pack', currentVersion: '1.0.0', availableVersion: '2.0.0' }])
    expect(second).toEqual(first)
    // The first check of a page sends no stale ETag; the second sends the one it got.
    expect(fetchMock.mock.calls[0][1].headers).toEqual({})
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ 'If-None-Match': '"etag-1"' })
  })

  it('a 304 after the pack was updated offers nothing', async () => {
    const index = { packs: { 'test-pack': { version: '2.0.0', bundleSize: 200, entryCount: 5, themes: [], preview: '', manifest: '' } } }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: true, status: 200, headers: { get: () => null }, json: async () => index })
        .mockResolvedValueOnce({ ok: true, status: 304, headers: { get: () => null } }),
    )
    vi.stubGlobal('localStorage', { getItem: () => '"etag-1"', setItem: () => {} })

    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['installedPacks'].set('test-pack', { packId: 'test-pack', version: '1.0.0', entryCount: 3, themes: [], bundleSize: 100, bundled: false, installedAt: 0 })
    expect(await mgr.checkForUpdates()).toHaveLength(1)
    mgr['installedPacks'].get('test-pack')!.version = '2.0.0'
    expect(await mgr.checkForUpdates()).toEqual([])
  })
})

// ─── Bundled flag and cache usage (inventory 13.17) ──────────────────

describe('AssetPackManager — bundled flag and cache usage', () => {
  afterEach(() => vi.unstubAllGlobals())

  function stubUpdateFetch(manifest: unknown): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.includes('pack.json')
          ? ({ ok: true, json: async () => manifest } as Response)
          : ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer } as Response),
      ),
    )
  }

  it.each([true, false])('updatePack keeps the stored bundled flag (%s)', async (bundled) => {
    // Re-registering every update as bundled: false made an updated bundled pack count in
    // full against the cache, and LRU eviction free to drop it whole.
    const db = createMockDB([])
    db.getPackMeta = vi.fn().mockResolvedValue({ ...makeStoredPack('gg-demo', '1.0.0'), bundled })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    stubZeroDigest()
    stubUpdateFetch({ name: 'gg-demo', description: '', version: '1.1.0', bundleSize: 0, entries: {}, atlases: {}, files: {} })

    await mgr.updatePack('gg-demo')

    const written = (db.installPack as ReturnType<typeof vi.fn>).mock.calls[0][0] as StoredPack
    expect(written.bundled).toBe(bundled)
    expect(mgr.getInstalledPacks()[0]).toMatchObject({ packId: 'gg-demo', version: '1.1.0', bundled })
  })

  it('rehydrate and registerPack report the stored flag and date', async () => {
    const bundledPack = { ...makeStoredPack('gg-demo', '1.0.0'), bundled: true, lastUsed: 111 }
    const filePack = { ...makeStoredPack('my-pack', '1.0.0'), bundled: false, lastUsed: 222 }
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: createMockDB([bundledPack, filePack]) })
    await mgr.rehydrate()
    await mgr.registerPack('other', { name: 'other', description: '', version: '1.0.0', bundleSize: 0, entries: {}, atlases: {}, files: {} }, new Map())

    const byId = new Map(mgr.getInstalledPacks().map((p) => [p.packId, p]))
    expect(byId.get('gg-demo')).toMatchObject({ bundled: true, installedAt: 111 })
    expect(byId.get('my-pack')).toMatchObject({ bundled: false, installedAt: 222 })
    expect(byId.get('other')?.bundled).toBe(false)
  })

  it('eviction and the sheet read one cache usage', async () => {
    // Three readings used to disagree: installPack and ensureAssetSets asked the DB while
    // getCacheUsage answered 0 used, so the footer never moved.
    const db = createMockDB([])
    db.getCacheUsage = vi.fn().mockResolvedValue({ used: 150 * 1024 * 1024, limit: 200 * 1024 * 1024 })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    const usage = vi.spyOn(mgr, 'getCacheUsage')

    // Every caller asks getCacheUsage, which reads the DB once per call.
    expect(await mgr.getCacheUsage()).toEqual({ used: 150 * 1024 * 1024, limit: 200 * 1024 * 1024 })

    // ensureAssetSets reaches the cap check through the same method.
    const manifest = makeSetManifest()
    mgr['manifestCache'].set('dungeon-classic', manifest)
    stubZeroDigest()
    stubFetchOk()
    await mgr.ensureAssetSets('dungeon-classic', ['GG_Palisade'])

    // installPack too.
    vi.stubGlobal('fetch', vi.fn(async (url: string) =>
      url.endsWith('index.json')
        ? ({ ok: false, status: 404 } as Response)
        : url.includes('pack.json')
          ? ({ ok: true, json: async () => ({ name: 'p', description: '', version: '1.0.0', bundleSize: 0, entries: {}, atlases: {}, files: {} }) } as Response)
          : ({ ok: true, arrayBuffer: async () => new Uint8Array([1]).buffer } as Response),
    ))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mgr.installPack('p')

    expect(usage).toHaveBeenCalledTimes(3)
    expect(db.getCacheUsage).toHaveBeenCalledTimes(3)
  })
})

// ─── Asset sets ──────────────────────────────────────────────────────

function wallEntry(_id: string, material: string, gridSize: string, set?: string): ManifestEntry {
  return {
    type: 'wall',
    material,
    gridSize,
    pieceType: 'straight',
    variant: 'A',
    tags: [],
    set,
  }
}

const ZERO_HASH = '0'.repeat(64)

/** A manifest with two set-tagged wall families (loose files, no atlas) plus one setless base entry. */
function makeSetManifest(): PackManifest {
  return {
    name: 'dungeon-classic',
    description: 'test',
    version: '1.0.0',
    bundleSize: 0,
    entries: {
      GG_Fieldstone_Straight_3x1_A_3x1_wall_A: wallEntry(
        'GG_Fieldstone_Straight_3x1_A_3x1_wall_A', 'GG_Fieldstone_Straight_3x1_A', '3x1', 'GG_Fieldstone',
      ),
      GG_Palisade_Straight_3x1_A_3x1_wall_A: wallEntry(
        'GG_Palisade_Straight_3x1_A_3x1_wall_A', 'GG_Palisade_Straight_3x1_A', '3x1', 'GG_Palisade',
      ),
      'stone-slate_1x1_floor_A': wallEntry('stone-slate_1x1_floor_A', 'stone-slate', '1x1', undefined),
    },
    atlases: {},
    files: {
      'GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp': { checksum: `sha256:${ZERO_HASH}`, size: 3 },
      'GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp': { checksum: `sha256:${ZERO_HASH}`, size: 3 },
      'stone-slate_1x1_A-hash3.webp': { checksum: `sha256:${ZERO_HASH}`, size: 3 },
    },
    theme: ['dungeon'],
  }
}

function stubZeroDigest(): void {
  vi.stubGlobal('crypto', { subtle: { digest: async () => new Uint8Array(32).buffer } })
}

function stubFetchOk(onUrl?: (url: string) => void): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      onUrl?.(url)
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as Response
    }),
  )
}

describe('AssetPackManager.ensureAssetSets', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('is a no-op when no packDB is configured', async () => {
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    await expect(mgr.ensureAssetSets('dungeon-classic', ['GG_Fieldstone'])).resolves.toBeUndefined()
  })

  it('is a no-op for an empty set list', async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    await mgr.ensureAssetSets('dungeon-classic', [])
    expect(db.getPackMeta).not.toHaveBeenCalled()
  })

  it('warns and returns when the pack has no cached manifest', async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await mgr.ensureAssetSets('unknown-pack', ['GG_Fieldstone'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('no cached manifest'))
    expect(db.getPackMeta).not.toHaveBeenCalled()
    warn.mockRestore()
  })

  it('is a fast no-op when every requested set is already installed — no fetch, no merge', async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    // Installed means every file of the set is stored.
    mgr['presentFiles'].set('dungeon-classic', new Set(['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp', 'GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp']))
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    await mgr.ensureAssetSets('dungeon-classic', ['GG_Fieldstone'])
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(db.mergeAssetSetBlobs).not.toHaveBeenCalled()
  })

  it('bumps the asset-set LRU for every requested set, hit or miss', async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    mgr['presentFiles'].set('dungeon-classic', new Set(['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp']))
    stubZeroDigest()
    stubFetchOk()
    await mgr.ensureAssetSets('dungeon-classic', ['GG_Fieldstone', 'GG_Palisade'])
    const lru = getAssetSetLRU()
    expect(lru['dungeon-classic:GG_Fieldstone']).toEqual(expect.any(Number))
    expect(lru['dungeon-classic:GG_Palisade']).toEqual(expect.any(Number))
  })

  it("fetches and merges only the missing set's files, checksum-verified", async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    mgr['presentFiles'].set('dungeon-classic', new Set(['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp']))
    stubZeroDigest()
    const fetched: string[] = []
    stubFetchOk((url) => fetched.push(url))

    await mgr.ensureAssetSets('dungeon-classic', ['GG_Fieldstone', 'GG_Palisade'])

    expect(fetched).toEqual([
      'https://cdn.example.com/dungeon-classic/GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp',
    ])
    expect(db.putFiles).toHaveBeenCalledTimes(1)
    expect([...(db.putFiles as ReturnType<typeof vi.fn>).mock.calls[0][1].keys()]).toEqual(['GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp'])
    expect(db.mergeAssetSetBlobs).toHaveBeenCalledWith(
      'dungeon-classic',
      expect.any(Map),
      { GG_Fieldstone: ['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp'], GG_Palisade: ['GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp'] },
      { GG_Fieldstone: 3, GG_Palisade: 3 },
    )
  })

  it('finds a loose file kept in a folder by its own name, and fetches and stores it at its folder path', async () => {
    const flat = makeSetManifest()
    const foldered: PackManifest = {
      ...flat,
      files: {
        'walls/stone/Fieldstone/GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp': flat.files['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp'],
        'walls/wood-and-plaster/GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp': flat.files['GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp'],
        'floors/stone-slate_1x1_A-hash3.webp': flat.files['stone-slate_1x1_A-hash3.webp'],
      },
    }
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    mgr['manifestCache'].set('dungeon-classic', foldered)
    stubZeroDigest()
    const fetched: string[] = []
    stubFetchOk((url) => fetched.push(url))

    await mgr.ensureAssetSets('dungeon-classic', ['GG_Palisade'])

    expect(fetched).toEqual(['https://cdn.example.com/dungeon-classic/walls/wood-and-plaster/GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp'])
    expect(db.mergeAssetSetBlobs).toHaveBeenCalledWith(
      'dungeon-classic',
      expect.any(Map),
      { GG_Palisade: ['walls/wood-and-plaster/GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp'] },
      { GG_Palisade: 3 },
    )
    // Each entry's texture comes from its own file, folder and all.
    const index = mgr['fileIndex'](foldered)
    expect(index.get('GG_Fieldstone_Straight_3x1_A_3x1_wall_A')).toBe('walls/stone/Fieldstone/GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp')
    expect(index.get('stone-slate_1x1_floor_A')).toBe('floors/stone-slate_1x1_A-hash3.webp')
  })

  it('throws on checksum mismatch and never merges', async () => {
    const db = createMockDB([])
    db.getPackMeta = vi.fn().mockResolvedValue({
      ...makeStoredPack('dungeon-classic', '1.0.0'),
      installedAssetSets: [],
    })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    const manifest = makeSetManifest()
    manifest.files['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp']!.checksum = `sha256:${'f'.repeat(64)}`
    mgr['manifestCache'].set('dungeon-classic', manifest)
    stubZeroDigest()
    stubFetchOk()

    await expect(mgr.ensureAssetSets('dungeon-classic', ['GG_Fieldstone'])).rejects.toThrow('Checksum mismatch')
    expect(db.mergeAssetSetBlobs).not.toHaveBeenCalled()
  })

  it('evicts before writing when the cap would be breached', async () => {
    const db = createMockDB([])
    db.getPackMeta = vi.fn().mockResolvedValue({
      ...makeStoredPack('dungeon-classic', '1.0.0'),
      installedAssetSets: [],
    })
    db.getCacheUsage = vi.fn().mockResolvedValue({ used: 200 * 1024 * 1024 - 1, limit: 200 * 1024 * 1024 })
    db.evictLRU = vi.fn().mockResolvedValue(['some-other-pack'])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    stubZeroDigest()
    stubFetchOk()

    await mgr.ensureAssetSets('dungeon-classic', ['GG_Fieldstone'])

    expect(db.evictLRU).toHaveBeenCalled()
    expect(db.mergeAssetSetBlobs).toHaveBeenCalled()
  })
})

describe('AssetPackManager.assetSetsForTextureIds', () => {
  it('resolves ids through the cached manifest', () => {
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    const result = mgr.assetSetsForTextureIds([
      'dungeon-classic:GG_Fieldstone_Straight_3x1_A_3x1_wall_A',
      'dungeon-classic:GG_Palisade_Straight_3x1_A_3x1_wall_A',
    ])
    expect(result.get('dungeon-classic')).toEqual(new Set(['GG_Fieldstone', 'GG_Palisade']))
  })

  it('ignores ids with no matching pack manifest', () => {
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    const result = mgr.assetSetsForTextureIds(['dungeon-classic:GG_Fieldstone_Straight_3x1_A_3x1_wall_A'])
    expect(result.size).toBe(0)
  })
})

describe('AssetPackManager.ensureTexturesForMap', () => {
  afterEach(() => vi.unstubAllGlobals())

  function mapWithFieldstone(): MapTextureSource {
    return {
      mapSettings: { name: 'x', cellScale: { value: 5, unit: 'ft' }, ambientLight: '#000' },
      layers: [
        {
          id: 'l1',
          name: 'L',
          type: 'dungeon',
          visible: true,
          locked: false,
          opacity: 1,
          children: [],
          standaloneWalls: [
            {
              id: 'w1',
              points: [[0, 0], [3, 0]],
              wallType: 'normal',
              direction: 'both',
              color: '#000',
              width: 0.5,
              roughness: 0,
              textureSetId: 'GG_Fieldstone',
            },
          ],
          mergedFloor: null,
          style: {
            floorColor: '#fff', wallColor: '#000', wallWidth: 0.5,
            lineWidth: 0.04, edgeTransitionWidth: 0.5, showEdgeTransitions: false, wallTextureTint: '#fff',
          },
          sublayerVisibility: { floor: true, grid: true, walls: true },
        },
      ],
    } as unknown as MapTextureSource
  }

  it('never throws for a map with no dungeon layers', async () => {
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com' })
    const map: MapTextureSource = {
      mapSettings: { name: 'x', cellScale: { value: 5, unit: 'ft' }, ambientLight: '#000', sightDropCells: 2, crossingKinds: [] },
      layers: [],
    }
    await expect(mgr.ensureTexturesForMap(map)).resolves.toBeUndefined()
  })

  it('is a fast no-op when the resolved pack has no set to fetch', async () => {
    const db = createMockDB([])
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    // No manifest cached at all — resolution finds nothing, so ensureAssetSets never runs.
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    await mgr.ensureTexturesForMap(mapWithFieldstone())
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('fetches the missing set once a manifest is cached', async () => {
    const db = createMockDB([])
    db.getPackMeta = vi.fn().mockResolvedValue({
      ...makeStoredPack('dungeon-classic', '1.0.0'),
      installedAssetSets: [],
    })
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    mgr['manifestCache'].set('dungeon-classic', makeSetManifest())
    // Wall-family expansion reads the catalog off the global singleton — seed
    // it with the same manifest so 'GG_Fieldstone' enumerates to pack ids.
    resetAssetPackManager()
    const singleton = getAssetPackManager()
    ;(singleton as unknown as { manifestCache: Map<string, PackManifest> }).manifestCache.set(
      'dungeon-classic',
      makeSetManifest(),
    )
    singleton.catalogVersion++
    stubZeroDigest()
    stubFetchOk()

    await mgr.ensureTexturesForMap(mapWithFieldstone())
    resetAssetPackManager()

    expect(db.mergeAssetSetBlobs).toHaveBeenCalledWith(
      'dungeon-classic',
      expect.any(Map),
      { GG_Fieldstone: ['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp'] },
      { GG_Fieldstone: 3 },
    )
  })
})

describe('AssetPackManager.updatePack — asset sets', () => {
  afterEach(() => vi.unstubAllGlobals())

  function stubManifestFetch(manifest: PackManifest, fetched: string[]): void {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url)
        if (url.includes('pack.json')) {
          return { ok: true, json: async () => manifest } as Response
        }
        return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer } as Response
      }),
    )
  }

  it('skips files exclusive to a set that was never installed locally', async () => {
    const manifest = makeSetManifest()
    const oldStored: StoredPack = {
      ...makeStoredPack('dungeon-classic', '1.0.0'),
      manifest: new TextEncoder().encode(JSON.stringify(manifest)).buffer as ArrayBuffer,
      // Content for the two files this update should keep and reuse (unchanged
      // checksums below), so a real presence/absence check is possible —
      // Palisade's file is deliberately NOT here, matching "never installed".
      blobs: new Map([
        ['GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp', new Uint8Array([9])],
        ['stone-slate_1x1_A-hash3.webp', new Uint8Array([9])],
      ]),
      installedAssetSets: ['GG_Fieldstone'], // Palisade was never fetched locally
    }
    const db = createMockDB([])
    db.getPackMeta = vi.fn().mockResolvedValue(oldStored)
    db.getFiles = vi.fn(async (_packId: string, files: string[]) =>
      new Map(files.filter((f) => oldStored.blobs.has(f)).map((f) => [f, oldStored.blobs.get(f)!])),
    )
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    stubZeroDigest()
    const fetched: string[] = []
    stubManifestFetch(manifest, fetched)

    const diff = await mgr.updatePack('dungeon-classic')

    expect(fetched.some((u) => u.includes('GG_Palisade'))).toBe(false)
    const installArgs = (db.installPack as ReturnType<typeof vi.fn>).mock.calls[0][0] as StoredPack
    expect(installArgs.installedAssetSets).toEqual(['GG_Fieldstone'])
    const keptFiles = [...installArgs.blobs.keys()]
    expect(keptFiles).toEqual(
      expect.arrayContaining([
        'GG_Fieldstone_Straight_3x1_A_3x1_A-hash1.webp',
        'stone-slate_1x1_A-hash3.webp',
      ]),
    )
    expect(keptFiles).not.toContain('GG_Palisade_Straight_3x1_A_3x1_A-hash2.webp')
    // setless base file + the installed set's file both still update; Palisade's is skipped
    expect(diff.totalFiles).toBe(2)
  })

  it('falls back to full download when there is no prior set bookkeeping', async () => {
    const manifest = makeSetManifest()
    const oldStored: StoredPack = {
      ...makeStoredPack('dungeon-classic', '1.0.0'),
      manifest: new TextEncoder().encode(JSON.stringify(manifest)).buffer as ArrayBuffer,
      // no installedAssetSets — legacy record predating this feature
    }
    const db = createMockDB([])
    db.getPackMeta = vi.fn().mockResolvedValue(oldStored)
    const mgr = new AssetPackManager({ cdnBaseUrl: 'https://cdn.example.com', packDB: db })
    stubZeroDigest()
    const fetched: string[] = []
    stubManifestFetch(manifest, fetched)

    const diff = await mgr.updatePack('dungeon-classic')

    expect(diff.totalFiles).toBe(3) // every file, both sets plus the setless one
  })
})
