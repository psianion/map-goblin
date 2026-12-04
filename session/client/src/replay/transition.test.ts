// Walk finding R2: during a scene change the replay showed both maps fully revealed. A replay
// draws the DM's whole map documents under "Players' view", so the fog is the only thing between
// the viewer and unexplored ground; it has to match the map on screen in every frame of a switch.
//
// This steps a recorded night through two scene changes frame by frame, with the map swap the
// table makes (the old map held until the new one is fetched, then the engine loading it), and
// after every store write, and again after every fog rebuild, asks what a player would see.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Container, Ticker } from 'pixi.js';
import type { RenderEngine } from '@dnd/core/src/engine/RenderEngine';
import type { SceneGraph } from '@dnd/core/src/engine/sceneGraph';
import { clearEngineSingleton, setEngineSingleton } from '@dnd/core/src/engine/engineSingleton';
import { useStore } from '@dnd/core/src/store/store';
import { regionOf, setCells, type FogState, type RegionMask } from '@dnd/mechanics/fog';
import type { OpenBody, WriteBody } from '@dnd/mechanics/record';
import { useAsPlayers } from '../modules/fog/asPlayers';
import { mountPlayerFogWhenReady } from '../modules/fog/FogRenderer';
import { useSessionStore } from '../session/store';
import { buildTimeline, type RecordRow } from './timeline';

const LEVEL = 'level-1';
/** Three maps of three sizes, so a mask laid on the wrong map shows as the wrong count. */
const FRAMES = {
  m1: { minX: 0, minY: 0, maxX: 20, maxY: 10 },
  m2: { minX: 0, minY: 0, maxX: 24, maxY: 16 },
  m3: { minX: 0, minY: 0, maxX: 40, maxY: 30 },
};
type MapId = keyof typeof FRAMES;
const doc = (mapId: MapId) => ({ version: '3.0', frame: FRAMES[mapId], layers: [] });
const SCENE_MAP: Record<string, MapId> = { s1: 'm1', s2: 'm2', s3: 'm3' };

const cleared = (mapId: MapId, cells: [number, number][]): RegionMask => setCells(regionOf(FRAMES[mapId])!, cells);
/** s1 fogged with two cells explored; s2 never fogged (the night's "Warren lighting"); s3 fogged with five explored, all past m1's edge. */
const FOG: FogState = {
  byScene: {
    s1: { on: true, cleared: { [LEVEL]: cleared('m1', [[1, 1], [2, 1]]) } },
    s3: { on: true, cleared: { [LEVEL]: cleared('m3', [[30, 20], [31, 20], [32, 20], [30, 21], [31, 21]]) } },
  },
} as FogState;
const EXPLORED: Record<string, number> = { s1: 2, s3: 5 };

const scene = (at: number, sceneId: string): Omit<RecordRow, 'seq'> => ({
  at,
  kind: 'scene',
  seat: 'dm-1',
  sceneId,
  body: { sceneId, mapId: SCENE_MAP[sceneId]! },
});
const write = (at: number, sceneId: string, changes: WriteBody['changes']): Omit<RecordRow, 'seq'> => ({
  at,
  kind: 'write',
  seat: 'dm-1',
  sceneId,
  body: { module: Object.keys(changes)[0]!, action: 'x', role: 'dm', changes } satisfies WriteBody,
});

/** Fogged s1 → unfogged s2 → fogged s3 → back to s1: every pairing of fog on and off. */
function night(): RecordRow[] {
  const rows: Omit<RecordRow, 'seq'>[] = [
    {
      at: 0,
      kind: 'open',
      seat: null,
      sceneId: 's1',
      body: {
        campaignId: 'c1',
        modules: { fog: FOG, tokens: { byScene: {} } },
        scenes: [
          { id: 's1', name: 'Rooms', mapId: 'm1' },
          { id: 's2', name: 'Warren', mapId: 'm2' },
          { id: 's3', name: 'Cave', mapId: 'm3' },
        ],
        activeSceneId: 's1',
        players: [],
      } satisfies OpenBody,
    },
    scene(1_000, 's2'),
    // What the switch itself wrote, recorded after the scene row (the night's row 110).
    write(1_000, 's2', { tokens: [{ path: ['partyStart', 's2'], after: { x0: 1, y0: 1, x1: 3, y1: 3 } }] }),
    write(2_000, 's2', { tokens: [{ path: ['byScene', 's2'], after: {} }] }),
    scene(3_000, 's3'),
    scene(4_000, 's1'),
  ];
  return rows.map((row, seq) => ({ ...row, seq }));
}

/** The map the engine holds, which is what is on screen. */
let onScreen: string;
let ticker: Ticker;
let stop: (() => void) | null = null;

/** GameRenderer's `loadFromFile`: the engine takes the document the session store now holds. */
function engineLoads(sceneId: string): void {
  onScreen = sceneId;
  useStore.setState((s) => ({ levels: [{ id: LEVEL, name: 'Ground' }], layers: [], terrainSplats: { ...s.terrainSplats, rev: s.terrainSplats.rev + 1 } }) as never);
}

const probe = () =>
  (window as Window & { __fogProbe?: { visible(): boolean; solid(): boolean; cloud(): boolean; clearedCells(): number } }).__fogProbe!;
/** Longer than the rebuild's timer floor (`REBUILD_FLOOR_MS`). */
const nextFrame = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));

/** What a player sees of the map on screen: fog over all of it but the ground they explored. */
function playersSeeOnlyExplored(when: string): void {
  const fog = (useSessionStore.getState().session!.modules.fog as FogState).byScene[onScreen];
  const seen = { visible: probe().visible(), solid: probe().solid(), cloud: probe().cloud(), explored: probe().clearedCells() };
  // A scene with fog off was shown whole at the live table too.
  const want = fog?.on ? { visible: true, solid: true, cloud: true, explored: EXPLORED[onScreen] } : { visible: false, solid: true, cloud: false, explored: 0 };
  expect(seen, `${when}, ${onScreen} on screen`).toEqual(want);
}

/** Every moment a frame could be drawn: straight after the writes, and after the fog caught up. */
async function eachFrame(when: string): Promise<void> {
  playersSeeOnlyExplored(when);
  await nextFrame();
  playersSeeOnlyExplored(`${when}, a frame later`);
}

beforeEach(() => {
  useAsPlayers.getState().set(true);
  const worldContainer = new Container();
  const overlayContainer = new Container();
  const lighting = new Container();
  lighting.label = 'lightingComposite';
  overlayContainer.addChild(lighting);
  ticker = new Ticker();
  setEngineSingleton(
    {
      ticker: () => ticker,
      canvas: () => document.createElement('canvas'),
      viewport: () => ({ width: 800, height: 600, dpr: 1 }),
      screenToWorld: (x: number, y: number) => ({ x: x / 20, y: y / 20 }),
      renderToTexture: () => {},
    } as unknown as RenderEngine,
    { worldContainer, layerContainer: new Container(), overlayContainer } as unknown as SceneGraph,
  );
});

afterEach(() => {
  stop?.();
  stop = null;
  clearEngineSingleton();
  ticker.destroy();
  useAsPlayers.getState().set(false);
  useSessionStore.setState({ session: null, you: null, mapData: null, loadedScene: null });
});

describe('a replayed scene change', () => {
  it('never shows a player unexplored ground, in any frame of any switch', async () => {
    const timeline = buildTimeline('sess', 'c1', night());
    const { applyServerMessage, setMapData } = useSessionStore.getState();
    applyServerMessage(timeline.snapshot(0));
    setMapData(doc('m1'), undefined, { sceneId: 's1', mapId: 'm1' });
    engineLoads('s1');
    stop = mountPlayerFogWhenReady();
    await eachFrame('at load');

    for (let i = 1; i < timeline.rows.length; i++) {
      for (const msg of timeline.step(i)) applyServerMessage(msg);
      await eachFrame(`row ${i} (${timeline.rows[i]!.kind})`);
      if (timeline.rows[i]!.kind !== 'scene') continue;
      // The swap: the outgoing map stays on screen while the new one is fetched…
      const sceneId = useSessionStore.getState().session!.activeSceneId!;
      const mapId = SCENE_MAP[sceneId]!;
      await eachFrame(`row ${i}, ${sceneId} still fetching`);
      // …then lands in the session store, a beat before the engine takes it…
      setMapData(doc(mapId), undefined, { sceneId, mapId });
      await eachFrame(`row ${i}, ${sceneId} fetched`);
      // …and the engine draws it, the first frame of the new map included.
      engineLoads(sceneId);
      await eachFrame(`row ${i}, ${sceneId} drawn`);
    }
    expect(onScreen).toBe('s1');
  });
});
