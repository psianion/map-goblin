import { PROTOCOL_VERSION, type MapDelta } from '@dnd/core/src/shared/protocol';
import { describe, expect, it, beforeEach, vi, afterEach } from 'vitest';
import type { SerializedMapData } from '@dnd/core/src/store/types';
import { regionOf, setCells } from '@dnd/mechanics/fog';
import { endpoints } from '../endpoints';
import { useSessionStore } from './store';
import {
  swapSceneMap,
  invalidateSceneDocs,
  mergeMapDelta,
} from './loadSceneMap';

// Real `restoreCustomImages` decodes data URLs through Pixi, which needs a GPU jsdom has
// not got. What matters at this seam is *that* it runs, and that it runs before the
// document lands — so the spy also records what the store held when it was called.
vi.mock('@dnd/core/src/assets/textureLoader', () => ({
  restoreCustomImages: vi.fn(async () => {
    mapDataDuringRestore = useSessionStore.getState().mapData;
  }),
  registerImageBlob: vi.fn(async () => {}),
}));
// Texture warm-up walks the asset packs, which live behind IndexedDB — out of jsdom's
// reach and beside the point at this seam (swapSceneMap treats a preload failure as soft).
vi.mock('@dnd/core/src/engine/floorWallRenderer', () => ({
  preloadLayerTextures: vi.fn(async () => false),
}));
const { restoreCustomImages, registerImageBlob } = await import(
  '@dnd/core/src/assets/textureLoader'
);
let mapDataDuringRestore: unknown = 'never ran';

// ponytail: the GameRenderer mount itself needs WebGL, so jsdom can only cover
// the seam below it — fetch → store. Playwright (I2) drives the real Pixi mount.
/** One dungeon layer holding a secret door, an ordinary door and something that is neither. */
function docWithSecretDoor() {
  return {
    version: '3.0',
    layers: [
      {
        id: 'l1',
        type: 'dungeon',
        children: [
          { id: 'd1', childType: 'door', isSecret: true, name: 'Hidden 1' },
          { id: 'd2', childType: 'door', isSecret: false, name: 'Single 1' },
          { id: 'o1', childType: 'object', name: 'Barrel' },
        ],
      },
      { id: 'l2', type: 'image' },
    ],
  };
}

function stubFetch(doc: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => doc });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function childIds(): string[] {
  const data = useSessionStore.getState().mapData as { layers: { children?: { id: string }[] }[] };
  return data.layers.flatMap((l) => l.children?.map((c) => c.id) ?? []);
}

/** A session whose `doors` slice says the DM has let the party in on `d1` (D2). */
const secretRevealed = (revealed: boolean) =>
  ({
    activeSceneId: 's1',
    modules: {
      doors: { byScene: { s1: { d1: { open: false, locked: false, revealed } } } },
    },
  }) as never;

describe('swapSceneMap', () => {
  beforeEach(() => {
    useSessionStore.setState({ mapData: null, loadedScene: null, you: null, session: null });
    // The doc cache outlives a test the way it outlives a scene switch — flush it, or a
    // later test's fetch stub never runs and it quietly asserts against this test's doc.
    for (const id of ['s1', 'scene 1', 'sA', 'sB']) invalidateSceneDocs(id);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('fetches the scene with the session token and stores the document', async () => {
    const doc = { version: '3.0', layers: [] };
    const fetchMock = stubFetch(doc);

    await swapSceneMap('scene 1', 'm1', 'tok-abc');

    expect(fetchMock).toHaveBeenCalledWith(
      `${endpoints.httpBase}/api/maps/scene%201?images=external&rooms=derived`,
      { headers: { Authorization: 'Bearer tok-abc' } },
    );
    expect(useSessionStore.getState().mapData).toEqual(doc);
    expect(useSessionStore.getState().loadedScene).toEqual({ sceneId: 'scene 1', mapId: 'm1' });
  });

  it('serves a scene the table already visited from cache, without a refetch', async () => {
    const docA = { version: '3.0', layers: [], name: 'A' };
    const docB = { version: '3.0', layers: [], name: 'B' };
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => (url.includes('sA') ? docA : docB),
    }));
    vi.stubGlobal('fetch', fetchMock);

    await swapSceneMap('sA', 'mA', 'tok');
    await swapSceneMap('sB', 'mB', 'tok');
    const fetches = fetchMock.mock.calls.length;

    await swapSceneMap('sA', 'mA', 'tok'); // back again — the visit that must be instant

    expect(fetchMock.mock.calls.length).toBe(fetches);
    expect((useSessionStore.getState().mapData as { name: string }).name).toBe('A');
    // …while a republish (same scene, new map id) is a miss on purpose.
    await swapSceneMap('sA', 'mA2', 'tok');
    expect(fetchMock.mock.calls.length).toBe(fetches + 1);
  });

  it('lets a newer switch supersede a slower one mid-flight', async () => {
    const docA = { version: '3.0', layers: [], name: 'A' };
    const docB = { version: '3.0', layers: [], name: 'B' };
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('sA')) await gateA; // sA's fetch is the slow one
        return { ok: true, json: async () => (url.includes('sA') ? docA : docB) };
      }),
    );

    const slow = swapSceneMap('sA', 'mA', 'tok');
    await swapSceneMap('sB', 'mB', 'tok'); // the DM already moved on
    releaseA();
    await slow;

    // The stale result must not clobber the scene the table actually shows.
    expect((useSessionStore.getState().mapData as { name: string }).name).toBe('B');
    expect(useSessionStore.getState().loadedScene).toEqual({ sceneId: 'sB', mapId: 'mB' });
  });

  it('fetches externalized images as binary — splats to the store, pictures to Pixi', async () => {
    const doc = {
      version: '3.0',
      layers: [],
      customImages: {},
      imageKeys: ['__terrain-splat-0__', 'asset-1'],
    };
    const splatBlob = new Blob(['s'], { type: 'image/png' });
    const picBlob = new Blob(['p'], { type: 'image/png' });
    const restoresBefore = vi.mocked(restoreCustomImages).mock.calls.length;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/images/')) {
        return { ok: true, blob: async () => (url.includes('splat') ? splatBlob : picBlob) };
      }
      return { ok: true, json: async () => doc };
    });
    vi.stubGlobal('fetch', fetchMock);

    await swapSceneMap('s1', 'm1', 'tok');

    expect(fetchMock).toHaveBeenCalledWith(
      `${endpoints.httpBase}/api/maps/s1/images/__terrain-splat-0__`,
      { headers: { Authorization: 'Bearer tok' } },
    );
    expect(registerImageBlob).toHaveBeenCalledWith('asset-1', picBlob);
    expect(useSessionStore.getState().splatPngs).toEqual([splatBlob, null, null]);
    // The document itself no longer carries image payloads.
    expect(vi.mocked(restoreCustomImages).mock.calls.length).toBe(restoresBefore);
  });

  /**
   * The images the DM imported in the editor travel inside the map file, and the table
   * registered none of them: `loadFromFile` resolves textures as it builds the scene
   * graph, so every imported picture rendered as the magenta fallback on both seats.
   * Ordering is the assertion — registering after the document lands is still too late.
   */
  it('registers the document’s imported images before the document lands', async () => {
    const customImages = { 'asset-1': 'data:image/png;base64,AAA' };
    stubFetch({ version: '3.0', layers: [], customImages });

    await swapSceneMap('s1', 'm1', 'tok');

    expect(restoreCustomImages).toHaveBeenCalledWith(customImages);
    expect(mapDataDuringRestore).toBeNull();
  });

  it('strips secret doors before a player can render them', async () => {
    stubFetch(docWithSecretDoor());
    useSessionStore.setState({
      you: { identityId: 'p1', name: 'Bob', role: 'player', connected: true },
    });

    await swapSceneMap('s1', 'm1', 'tok');

    // The secret door is gone; the ordinary door and the non-door child are untouched.
    expect(childIds()).toEqual(['d2', 'o1']);
  });

  it('leaves secret doors in place for the DM', async () => {
    stubFetch(docWithSecretDoor());
    useSessionStore.setState({
      you: { identityId: 'dm1', name: 'Ann', role: 'dm', connected: true },
    });

    await swapSceneMap('s1', 'm1', 'tok');

    expect(childIds()).toEqual(['d1', 'd2', 'o1']);
  });

  /**
   * The other half of D2. The server only sends a secret door's child once the DM has
   * revealed it *and* the party has explored a room it is bound to; a filter that reads the
   * authored `isSecret` flag alone throws that away again, and the door reaches the player's
   * door state and never their map — on a broadcast, a reload or a restart alike.
   */
  it('keeps a secret door this seat has been let in on (D2)', async () => {
    stubFetch(docWithSecretDoor());
    useSessionStore.setState({
      you: { identityId: 'p1', name: 'Bob', role: 'player', connected: true },
      session: secretRevealed(true),
    });

    await swapSceneMap('s1', 'm1', 'tok');

    expect(childIds()).toEqual(['d1', 'd2', 'o1']);
  });

  it('drops it again when the seat’s own doors slice does not name it revealed', async () => {
    stubFetch(docWithSecretDoor());
    useSessionStore.setState({
      you: { identityId: 'p1', name: 'Bob', role: 'player', connected: true },
      session: secretRevealed(false),
    });

    await swapSceneMap('s1', 'm1', 'tok');

    expect(childIds()).toEqual(['d2', 'o1']);
  });

  it('strips secret doors when the role is not known yet', async () => {
    stubFetch(docWithSecretDoor());

    await swapSceneMap('s1', 'm1', 'tok');

    expect(childIds()).toEqual(['d2', 'o1']);
  });

  it('rejects on a non-OK response and leaves mapData untouched', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: false, status: 403, statusText: 'Forbidden' }),
    );

    await expect(swapSceneMap('s1', 'm1', 'tok')).rejects.toThrow('403');
    expect(useSessionStore.getState().mapData).toBeNull();
  });
});

// ── Reveal deltas (D5) ──────────────────────────────────────────────────────

/** A player's copy: one explored room, its wall, and the door onto the dark. */
const loaded = (): SerializedMapData =>
  ({
    version: '3.0',
    layers: [
      {
        id: 'l1',
        type: 'dungeon',
        rooms: [{ id: 'r-vestibule' }],
        children: [
          { id: 'd-vg', childType: 'door', isSecret: false, state: 'closed', roomA: 'r-vestibule', roomB: null },
        ],
        standaloneWalls: [{ id: 'w1' }],
        mergedFloor: null,
      },
      { id: 'l2', type: 'image' },
    ],
  }) as unknown as SerializedMapData;

const delta = (over: Partial<MapDelta> = {}): MapDelta => ({
  sceneId: 'scene-1',
  layers: [
    {
      id: 'l1',
      rooms: [{ id: 'r-gallery' }],
      // The shared door arrives a second time, now bound to both sides.
      children: [
        { id: 'd-vg', childType: 'door', isSecret: false, state: 'closed', roomA: 'r-vestibule', roomB: 'r-gallery' },
        { id: 'd-gv', childType: 'door', isSecret: false, state: 'closed', roomA: 'r-gallery', roomB: null },
      ],
      standaloneWalls: [{ id: 'w1' }, { id: 'w2' }],
    },
  ],
  ...over,
}) as MapDelta;

const layerOf = (data: SerializedMapData | null) =>
  (data!.layers[0] as unknown as {
    rooms: { id: string }[];
    children: { id: string; roomB?: string | null }[];
    standaloneWalls: { id: string }[];
  });

describe('mergeMapDelta', () => {
  it('drops a stand-in when the room with its face arrives (R1: stand-ins travel under opaque ids)', () => {
    const face = [[0, 0], [4, 0], [4, 4]];
    const doc = loaded();
    (doc.layers[0] as unknown as { rooms: unknown[] }).rooms.push({ id: 'standin-1', name: '', anchor: [0, 0], boundary: face, standIn: true });
    const real = { id: 'r-gallery', name: 'Gallery', anchor: [1, 1], boundary: face };
    const merged = mergeMapDelta(doc, delta({ layers: [{ id: 'l1', rooms: [real], children: [], standaloneWalls: [] }] as unknown as MapDelta['layers'] }), 'player', 'scene-1');
    expect(layerOf(merged).rooms.map((r) => r.id)).toEqual(['r-vestibule', 'r-gallery']);
  });

  it('takes the open ground from a delta that carries no layers (table fix pass §2.7)', () => {
    const openGround = [{ levelId: 'lvl-1', rings: [[[0, 0], [9, 0], [9, 9], [0, 9]]] as [number, number][][] }];
    const merged = mergeMapDelta(loaded(), delta({ layers: [], openGround }), 'player', 'scene-1');
    expect(merged?.openGround).toEqual(openGround);
    expect(layerOf(merged).rooms.map((r) => r.id)).toEqual(['r-vestibule']);
  });

  it('upserts by id — a door arriving twice is updated, never duplicated', () => {
    const merged = mergeMapDelta(loaded(), delta(), 'player', 'scene-1');
    const layer = layerOf(merged);

    expect(layer.children.map((c) => c.id)).toEqual(['d-vg', 'd-gv']);
    // The second copy wins: it is the one that knows about the room just revealed.
    expect(layer.children[0].roomB).toBe('r-gallery');
    expect(layer.standaloneWalls.map((w) => w.id)).toEqual(['w1', 'w2']);
    expect(layer.rooms.map((r) => r.id)).toEqual(['r-vestibule', 'r-gallery']);
  });

  /**
   * The portcullis that shut on its own. The lighting lane writes the table's live door
   * state onto the map's own door children (`doorLighting`), and the server's delta carries
   * the *authored* child — so replacing it wholesale swung an already-open door shut, with
   * its occlusion, and nobody had touched it.
   */
  it('keeps a door the table has open open when a reveal re-sends it', () => {
    const open = loaded();
    // What `syncDoorsToLighting` wrote after the party opened it.
    (open.layers[0] as unknown as { children: { state: string }[] }).children[0].state = 'open';

    const merged = mergeMapDelta(open, delta(), 'player', 'scene-1');
    const door = layerOf(merged).children[0] as unknown as { state: string; roomB?: string | null };
    expect(door.state).toBe('open');
    // …and the delta still wins on everything it is actually authoritative for.
    expect(door.roomB).toBe('r-gallery');
  });

  it('leaves the merged floor for core to rebuild, as the server sent it', () => {
    const merged = mergeMapDelta(loaded(), delta(), 'player', 'scene-1');
    expect((merged!.layers[0] as unknown as { mergedFloor: unknown }).mergedFloor).toBeNull();
  });

  it('never lets a secret door in through the delta either', () => {
    const sneaky = delta();
    sneaky.layers[0].children.push({
      id: 'd-secret',
      childType: 'door',
      isSecret: true,
    } as unknown as MapDelta['layers'][number]['children'][number]);

    const asPlayer = mergeMapDelta(loaded(), sneaky, 'player', 'scene-1');
    expect(layerOf(asPlayer).children.map((c) => c.id)).not.toContain('d-secret');

    const asDm = mergeMapDelta(loaded(), sneaky, 'dm', 'scene-1');
    expect(layerOf(asDm).children.map((c) => c.id)).toContain('d-secret');
  });

  it('does let a revealed one through — that delta is the DM saying so (D2)', () => {
    const withSecret = delta();
    withSecret.layers[0].children.push({
      id: 'd-secret',
      childType: 'door',
      isSecret: true,
    } as unknown as MapDelta['layers'][number]['children'][number]);
    // The doors slice is the server's own answer, already cut to `revealed && explored`, so
    // the reveal-secret frame that carries the child arrives after the one that names it.
    useSessionStore.setState({
      session: {
        activeSceneId: 'scene-1',
        modules: {
          doors: { byScene: { 'scene-1': { 'd-secret': { open: false, locked: false, revealed: true } } } },
        },
      } as never,
    });

    const merged = mergeMapDelta(loaded(), withSecret, 'player', 'scene-1');
    expect(layerOf(merged).children.map((c) => c.id)).toContain('d-secret');
    useSessionStore.setState({ session: null });
  });

  it('keeps the rock lines through a reveal, and takes the newest list when one comes', () => {
    const hall = { edge: [[0, 0], [4, 0], [4, 4]] as [number, number][], closed: true, runs: [[[0, 0.1], [4, 0.1]]] as [number, number][][] };
    const gallery = { ...hall, edge: [[8, 0], [12, 0], [12, 4]] as [number, number][] };
    const doc = loaded();
    (doc.layers[0] as unknown as { rockLines: unknown }).rockLines = [hall];
    const rockLinesOf = (data: SerializedMapData | null) => (data!.layers[0] as unknown as { rockLines?: unknown }).rockLines;

    expect(rockLinesOf(mergeMapDelta(doc, delta(), 'player', 'scene-1'))).toEqual([hall]);
    const newest = delta();
    newest.layers[0].rockLines = [hall, gallery];
    expect(rockLinesOf(mergeMapDelta(doc, newest, 'player', 'scene-1'))).toEqual([hall, gallery]);
  });

  it('drops a delta for a scene this client is no longer looking at', () => {
    const current = loaded();
    expect(mergeMapDelta(current, delta({ sceneId: 'scene-2' }), 'player', 'scene-1')).toBe(current);
  });

  it('drops a layer the client does not hold rather than inventing one', () => {
    const merged = mergeMapDelta(
      loaded(),
      delta({ layers: [{ id: 'l-unknown', rooms: [], children: [], standaloneWalls: [] }] }),
      'player',
      'scene-1',
    );
    expect(merged!.layers).toHaveLength(2);
  });

  it('is a no-op before the map has landed, and on an empty delta', () => {
    expect(mergeMapDelta(null, delta(), 'player', 'scene-1')).toBeNull();
    const current = loaded();
    expect(mergeMapDelta(current, delta({ layers: [] }), 'player', 'scene-1')).toBe(current);
  });
});

describe('state-update carrying a mapDelta', () => {
  const session = {
    protocolVersion: PROTOCOL_VERSION,
    sessionId: 's1',
    campaignId: 'c1',
    activeSceneId: 'scene-1',
    scenes: [{ id: 'scene-1', name: 'Crypt' }],
    players: [],
    modules: {},
  };

  it('lands the geometry and the fog state in one store write (D5)', () => {
    useSessionStore.setState({
      session: session as never,
      you: { identityId: 'p1', name: 'Ayla', role: 'player', connected: true },
      mapData: loaded(),
    });

    useSessionStore.getState().applyServerMessage({
      type: 'state-update',
      module: 'fog',
      state: { byScene: { 'scene-1': {} } },
      mapDelta: delta(),
    } as never);

    const state = useSessionStore.getState();
    const layer = layerOf(state.mapData as SerializedMapData);
    expect(layer.rooms.map((r) => r.id)).toContain('r-gallery');
    expect(state.session!.modules.fog).toBeTruthy();
  });

  /**
   * The F2 race. `scene-changed` flips `activeSceneId` immediately; the outgoing document
   * stays in hand until the swap lands. A reveal delta for the *incoming* scene arriving in
   * that window must not merge into the outgoing map — the swap's own fetch answers with
   * the post-reveal document, so dropping it costs nothing.
   */
  it('drops a delta for the scene being switched to while the old document is still held', () => {
    const current = loaded();
    useSessionStore.setState({
      session: { ...session, activeSceneId: 'scene-2' } as never, // already flipped
      you: { identityId: 'p1', name: 'Ayla', role: 'player', connected: true },
      mapData: current,
      loadedScene: { sceneId: 'scene-1', mapId: 'm1' }, // still holding the old scene
    });

    useSessionStore.getState().applyServerMessage({
      type: 'state-update',
      module: 'fog',
      state: { byScene: {} },
      mapDelta: delta({ sceneId: 'scene-2' }),
    } as never);

    expect(useSessionStore.getState().mapData).toBe(current);
  });

  it('leaves the map alone on a state-update that carries no delta', () => {
    const current = loaded();
    useSessionStore.setState({ session: session as never, you: null, mapData: current });

    useSessionStore.getState().applyServerMessage({
      type: 'state-update',
      module: 'doors',
      state: { byScene: {} },
    } as never);

    expect(useSessionStore.getState().mapData).toBe(current);
  });
});

// ── A fog write that changes the player's cut is a document event ────────────
// Fog switched carries no `mapDelta`, but the server sends a player the whole map with fog off
// and only cleared ground with it on; and ground fogged again can stop a room shipping, which a
// held copy that only grows by delta never hears of. So a seat holding the scene fetches its
// own cut again. A stroke that only clears does not: its ground arrives as a delta.

describe('state-update that changes the player cut', () => {
  const sessionWith = (fog: unknown) =>
    ({
      protocolVersion: PROTOCOL_VERSION,
      sessionId: 's1',
      campaignId: 'c1',
      activeSceneId: 'scene-1',
      scenes: [{ id: 'scene-1', name: 'Clearing' }],
      players: [],
      modules: { fog },
    }) as never;

  const GRID = { minX: 0, minY: 0, maxX: 8, maxY: 8 };
  const cells = (list: [number, number][]) => setCells(regionOf(GRID)!, list);
  /** A fog slice for `scene-1`. */
  const fogState = (on: boolean, cleared?: Record<string, unknown>) => ({
    byScene: { 'scene-1': { on, ...(cleared ? { cleared } : {}) } },
  });

  const update = (state: unknown) =>
    useSessionStore.getState().applyServerMessage({ type: 'state-update', module: 'fog', state } as never);

  beforeEach(() => {
    useSessionStore.setState({
      session: sessionWith(fogState(false)),
      you: { identityId: 'p1', name: 'Ayla', role: 'player', connected: true },
      mapData: loaded(),
      loadedScene: { sceneId: 'scene-1', mapId: 'm1' },
      token: 'tok',
    });
    for (const id of ['scene-1', 'scene-2']) invalidateSceneDocs(id);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('re-fetches this seat’s cut when the DM turns fog on', async () => {
    const recut = { version: '3.0', layers: [], frame: { x: 0, y: 0, width: 100, height: 100 } };
    const fetchMock = stubFetch(recut);
    // The cut the seat is already holding, cached under the same `sceneId:mapId` — a re-cut
    // that served that cache (or re-stashed the held document into it) would fetch nothing.
    await swapSceneMap('scene-1', 'm1', 'tok');
    const before = fetchMock.mock.calls.length;

    update(fogState(true));

    expect(fetchMock.mock.calls.length).toBe(before + 1);
    expect(fetchMock).toHaveBeenLastCalledWith(`${endpoints.httpBase}/api/maps/scene-1?images=external&rooms=derived`, {
      headers: { Authorization: 'Bearer tok' },
    });
    await vi.waitFor(() => expect(useSessionStore.getState().mapData).toEqual(recut));
  });

  it('re-fetches on the way back too — fog off sends the whole map', () => {
    useSessionStore.setState({ session: sessionWith(fogState(true)) });
    const fetchMock = stubFetch({ version: '3.0', layers: [] });

    update(fogState(false));

    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('re-fetches when a level loses cleared ground, so a room that stops shipping goes', () => {
    useSessionStore.setState({ session: sessionWith(fogState(true, { upper: cells([[1, 1], [2, 1]]) })) });
    const fetchMock = stubFetch({ version: '3.0', layers: [] });

    // A Fog stroke over one cell.
    update(fogState(true, { upper: cells([[2, 1]]) }));
    expect(fetchMock).toHaveBeenCalledOnce();
    // Fog all: the record goes.
    update(fogState(true));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('ignores a write that only clears more ground, or touches nothing the cut is made of', () => {
    useSessionStore.setState({ session: sessionWith(fogState(true, { upper: cells([[1, 1]]) })) });
    const fetchMock = stubFetch({ version: '3.0', layers: [] });
    const held = useSessionStore.getState().mapData;

    update(fogState(true, { upper: cells([[1, 1], [5, 5]]), lower: cells([[0, 0]]) }));
    update({ byScene: { 'scene-1': { on: true, cleared: { upper: cells([[1, 1], [5, 5]]), lower: cells([[0, 0]]) }, autoExplore: false } } });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(useSessionStore.getState().mapData).toBe(held);
  });

  it('leaves a change on a scene this seat is not holding to that scene’s own swap', () => {
    const fetchMock = stubFetch({ version: '3.0', layers: [] });

    update({ byScene: { 'scene-1': { on: false }, 'scene-2': { on: true } } });

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not re-fetch for the DM, whose copy is the file whatever the fog', () => {
    useSessionStore.setState({ you: { identityId: 'dm', name: 'Sam', role: 'dm', connected: true } });
    const fetchMock = stubFetch({ version: '3.0', layers: [] });

    update(fogState(true));

    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Geometry travels only with live updates, so a seat whose connection was down while ground was
  // cleared or a door opened never hears of what came with it: the snapshot it returns to has to do it.
  describe('back from a dropped connection', () => {
    const doors = (open: boolean) => ({ byScene: { 'scene-1': { d1: { open, locked: false } } } });
    const snapshot = (fog: unknown, doorState: unknown, role = 'player') => {
      const state = sessionWith(fog) as { modules: Record<string, unknown> };
      return {
        type: 'session-state',
        state: { ...state, modules: { ...state.modules, doors: doorState } },
        you: { identityId: 'p1', name: 'Ayla', role, connected: true },
      } as never;
    };
    const say = (msg: never) => useSessionStore.getState().applyServerMessage(msg);
    const before = fogState(true, { upper: cells([[1, 1]]) });
    const more = fogState(true, { upper: cells([[1, 1], [2, 1]]) });

    it('fetches the map again when ground was cleared meanwhile', async () => {
      const fresh = { version: '3.0', layers: [], frame: { x: 0, y: 0, width: 100, height: 100 } };
      const fetchMock = stubFetch(fresh);
      say(snapshot(before, doors(false)));
      fetchMock.mockClear();

      say(snapshot(more, doors(false)));

      expect(fetchMock).toHaveBeenCalledOnce();
      await vi.waitFor(() => expect(useSessionStore.getState().mapData).toEqual(fresh));
    });

    it('fetches it again when a door moved meanwhile', () => {
      const fetchMock = stubFetch({ version: '3.0', layers: [] });
      say(snapshot(before, doors(false)));
      fetchMock.mockClear();

      say(snapshot(before, doors(true)));

      expect(fetchMock).toHaveBeenCalledOnce();
    });

    it('keeps the map in hand when nothing moved, and for the DM', () => {
      const fetchMock = stubFetch({ version: '3.0', layers: [] });
      say(snapshot(before, doors(false)));
      fetchMock.mockClear();

      say(snapshot(before, doors(false)));
      say(snapshot(more, doors(true), 'dm'));

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('leaves the first snapshot to the scene load', () => {
      useSessionStore.setState({ session: null });
      const fetchMock = stubFetch({ version: '3.0', layers: [] });

      say(snapshot(more, doors(false)));

      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});

// §10 seam: the table asks for `?rooms=derived`, and the server sends each room with its face
// in `boundary` and no `face`, `doors` or `orphaned` (sceneMap.ts strips them). The document
// lands in core through the same `loadFromFile` GameRenderer calls, and core's room sync is
// what fills `face` back in — from `boundary`, without a floor union to cut.
describe('a derived scene document in core', () => {
  beforeEach(() => {
    useSessionStore.setState({ mapData: null, loadedScene: null, you: null, session: null });
    invalidateSceneDocs('s-derived');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('loads with no `face` on any room, and core’s sync fills it from the boundary', async () => {
    const { useStore } = await import('@dnd/core/src/store/store');
    const { refreshRooms } = await import('@dnd/core/src/store/roomRefresh');
    const hall: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    const vault: [number, number][] = [[10, 0], [20, 0], [20, 10], [10, 10]];
    const doc = {
      version: '3.0',
      mapSettings: { name: 'Two Rooms', cellScale: { value: 5, unit: 'ft' }, ambientLight: '#000000', roomsVersion: 2 },
      grid: { visible: true, snapDivision: 1, style: 'clean' },
      customImages: {},
      levels: [{ id: 'level-1', name: 'Two Rooms' }],
      layers: [
        {
          id: 'layer-1',
          name: 'Dungeon',
          type: 'dungeon',
          levelId: 'level-1',
          visible: true,
          locked: false,
          opacity: 1,
          children: [],
          standaloneWalls: [],
          mergedFloor: null,
          style: { floorColor: '#888888', wallColor: '#000000', wallWidth: 0.5, lineWidth: 0.04, wallTextureTint: '#ffffff' },
          sublayerVisibility: { floor: true, grid: true, walls: true },
          rooms: [
            { id: 'room-hall', name: 'Hall', number: 1, anchor: [5, 5], boundary: hall },
            { id: 'room-vault', name: 'Vault', number: 2, anchor: [15, 5], boundary: vault },
          ],
        },
      ],
    };
    stubFetch(doc);
    await swapSceneMap('s-derived', 'm1', 'tok');

    const held = useSessionStore.getState().mapData as SerializedMapData;
    const wire = (held.layers[0] as unknown as { rooms: Record<string, unknown>[] }).rooms;
    for (const room of wire) {
      expect(room).not.toHaveProperty('face');
      expect(room).not.toHaveProperty('doors');
      expect(room).not.toHaveProperty('orphaned');
    }

    // GameRenderer's bridge, then the room refresh its store subscription schedules.
    useStore.getState().loadFromFile(held);
    refreshRooms();
    const rooms = (useStore.getState().layers[0] as unknown as { rooms: { id: string; face?: unknown; orphaned?: boolean }[] }).rooms;
    expect(rooms.map((r) => r.id)).toEqual(['room-hall', 'room-vault']);
    expect(rooms[0]!.face).toEqual(hall);
    expect(rooms[1]!.face).toEqual(vault);
    expect(rooms.some((r) => r.orphaned)).toBe(false);
    expect(useStore.getState().levels.map((l) => l.id)).toEqual(['level-1']);
  });
});
