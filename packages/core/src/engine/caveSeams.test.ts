// A brush cave where it meets another floor: the stretch of its outline that lies in the other
// floor has no rock and no wall, so the two open to each other; the rest of its edge keeps both.
// A cave wholly inside a room keeps its whole edge. Worked out once per change to the floors:
// a floor change away from the crossing lays no rock again, and a layer with no brush cave, or
// a cave with no floor near it, makes no Clipper call for it.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../assets/textureLoader', async (importOriginal) => {
  const { Texture, TextureSource } = await import('pixi.js');
  const loaded = new Texture({ source: new TextureSource({ width: 200, height: 200 }) });
  const actual = await importOriginal<typeof import('../assets/textureLoader')>();
  return { ...actual, resolveTexture: () => loaded, load: () => Promise.resolve(loaded) };
});

import type { MainModule } from 'clipper2-wasm/dist/clipper2z';
import { clipper2Engine, setClipperModule } from '../geometry/Clipper2Engine';
import { resetAssetPackManager, seedPack } from '../testing/seedCatalog';
import type { BandMeasure, ManifestEntry } from './packManifest';
import { laidCaves } from './material/materialRenderer';
import { bandWork } from './caveBandRenderer';
import { computeMergedFloor } from './mergedFloor';
import { polylineLength, resolveDoors, resolveWalls } from '../shared/wallResolve';
import { doorWallLook, edgeStyles, ringStyles } from '../shared/wallLook';
import { extractWallSegments } from './lighting/raycaster';
import { pieceFillOutline, pieceOutline } from './pieceRenderer';
import { inRingsEvenOdd } from '../shared/pieces';
import type { ShapeChild } from '../shared/types';

/** Whether segments pq and rs cross. */
function segmentsCross(p: Pt, q: Pt, r: Pt, s: Pt): boolean {
  const side = (a: Pt, b: Pt, c: Pt) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  return side(p, q, r) !== side(p, q, s) && side(r, s, p) !== side(r, s, q);
}
import { caveEdges, cavePockets, caveSeams, mouthBridges } from '../shared/caveFloor';
import type { DungeonLayer } from '../store/types';
import type { DoorGap } from './wallNodeRenderer';

beforeAll(async () => {
  const { readFileSync } = await import('node:fs' as string);
  const { createRequire } = await import('node:module' as string);
  const wasmBinary = readFileSync(createRequire(import.meta.url).resolve('clipper2-wasm/dist/es/clipper2z.wasm'));
  const mod = await import('clipper2-wasm/dist/es/clipper2z.js' as string);
  setClipperModule((await mod.default({ wasmBinary })) as MainModule);
}, 30_000);

type Pt = [number, number];
const MOSS = 'Test_Moss_Kit';
const SHALE = 'Test_Shale_Kit';

/** Two measured rock kits, so their layings are kept and counted. */
function seed(): void {
  const entry = (set: string, material: string, band: BandMeasure): ManifestEntry => ({ type: 'object', material, gridSize: '2x2', pieceType: 'object', variant: 'A', set, tags: [], band });
  for (const set of [MOSS, SHALE]) {
    seedPack(`${set}-pack`, {
      run_2x2_A: entry(set, 'run', { joints: [[-0.065, 0.983], [-0.065, -0.988]], turnDeg: 0, spine: [[-0.065, 0.983], [0.135, 0.3], [-0.265, -0.3], [-0.065, -0.988]] }),
      turn_in_2x2_A: entry(set, 'turn_in', { joints: [[-0.506, 0.983], [0.983, -0.506]], turnDeg: 90 }),
      turn_out_2x2_A: entry(set, 'turn_out', { joints: [[-0.025, 0.983], [-0.988, 0.02]], turnDeg: -90 }),
    });
  }
}

const floor = (id: string, contour: Pt[], extra: object) => ({ id, name: id, childType: 'shape', visible: true, shapeType: 'polygon', contours: [contour], textureScale: 1, textureOffsetX: 0, textureOffsetY: 0, textureFillRotation: 0, textureTint: '#ffffff', ...extra });
const brushed = (id: string, contour: Pt[], kit: string) => floor(id, contour, { edgeMaterial: kit, styleOverrides: { wallTextureSetId: '' } });
const stone = (id: string, contour: Pt[]) => floor(id, contour, { styleOverrides: { wallTextureSetId: 'GG_Fieldstone' } });

let seq = 0;
function layerOf(children: unknown[]): DungeonLayer {
  const l = { id: `seams-${seq++}`, name: 'seams', type: 'dungeon', visible: true, children, standaloneWalls: [], style: { wallWidth: 0.5, floorColor: '#F1ECDF', wallColor: '#000000' }, mergedFloor: null } as unknown as DungeonLayer;
  return { ...l, mergedFloor: computeMergedFloor(l) };
}

const ROOM: Pt[] = [[0, 0], [10, 0], [10, 8], [0, 8]];
/** A tunnel running out of the room's east side. */
const TUNNEL: Pt[] = [[8, 3], [16, 3], [16, 5], [8, 5]];

function nearLine(p: Pt, pts: readonly Pt[]): boolean {
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i], pts[i + 1]];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t)) < 1e-3) return true;
  }
  return false;
}

const caveWalls = (layer: DungeonLayer, material?: string) => resolveWalls(layer).filter((w) => w.kind === 'cave' && (!material || w.textureSetId === material));
const onWall = (layer: DungeonLayer, p: Pt, material?: string) => caveWalls(layer, material).some((w) => nearLine(p, w.points as Pt[]));
const inGap = (gaps: readonly DoorGap[], p: Pt) => gaps.some((g) => Math.hypot(p[0] - g.position[0], p[1] - g.position[1]) <= g.width / 2 + 1e-6);

beforeEach(() => {
  resetAssetPackManager();
  seed();
});

describe('a brush cave crossing a stone room', () => {
  it('has no rock and no cave wall on the stretch inside the room, and both on the rest', () => {
    const layer = layerOf([stone('room', ROOM), brushed('tunnel', TUNNEL, MOSS)]);
    expect(caveSeams(layer)[0]).not.toBeNull();
    const [laid] = laidCaves(layer);
    for (const p of [[8.5, 3], [8, 4], [9.5, 5]] as Pt[]) {
      expect(onWall(layer, p)).toBe(false);
      expect(inGap(laid.gaps, p)).toBe(true);
    }
    for (const p of [[13, 3], [16, 4], [12, 5]] as Pt[]) {
      expect(onWall(layer, p)).toBe(true);
      expect(inGap(laid.gaps, p)).toBe(false);
    }
    // The wall is cut exactly on the room's wall line, where the room's own wall ends: no hole between them.
    const walls = caveWalls(layer);
    expect(walls).toHaveLength(1);
    const run = walls[0].points as Pt[];
    expect(run[0][0]).toBeCloseTo(10, 6);
    expect(run[run.length - 1][0]).toBeCloseTo(10, 6);
    expect([run[0][1], run[run.length - 1][1]].sort()).toEqual([3, 5]);
    // The rock is open all the way up to that line.
    for (const p of [[9.99, 3], [9.99, 5]] as Pt[]) expect(inGap(laid.gaps, p)).toBe(true);
  });

  it('opens where its edge lies exactly along the room’s edge', () => {
    const beside: Pt[] = [[10, 2], [14, 2], [14, 6], [10, 6]];
    const layer = layerOf([stone('room', ROOM), brushed('annex', beside, MOSS)]);
    expect(onWall(layer, [10, 4])).toBe(false);
    expect(onWall(layer, [14, 4])).toBe(true);
    expect(inGap(laidCaves(layer)[0].gaps, [10, 4])).toBe(true);
  });

  describe('with a ragged end against the room’s wall', () => {
    const HALL: Pt[] = [[25, 35], [39, 35], [39, 43], [25, 43]];
    /** The end, in ring order: in the room, along its wall line, a dent a sixth of a cell out of it and back. */
    const END: Pt[] = [[24.85, 38.45], [25.12, 38.55], [25.12, 38.73], [25, 39.45], [25, 40.5], [24.84, 40.54], [25.18, 41.33], [24.73, 41.43]];
    const ragged = (end: Pt[]) => layerOf([stone('hall', HALL), brushed('cave', [...end, [18, 41.43], [18, 38.45]], MOSS)]);
    const nearOpening = (layer: DungeonLayer) =>
      resolveWalls(layer).some((w) =>
        w.points.slice(1).some((b, i) => {
          const a = w.points[i];
          return Array.from({ length: 21 }, (_, k) => [a[0] + ((b[0] - a[0]) * k) / 20, a[1] + ((b[1] - a[1]) * k) / 20]).some(([x, y]) => y > 38.6 && y < 41.3 && Math.abs(x - 25) < 0.3);
        }),
      );

    it('is one opening: no stub of wall round the sliver pocket, rock open across it, one bridge', () => {
      const layer = ragged(END);
      const walls = caveWalls(layer);
      expect(walls).toHaveLength(1);
      const run = walls[0].points as Pt[];
      expect(run[0][0]).toBeCloseTo(25, 6);
      expect(run[run.length - 1][0]).toBeCloseTo(25, 6);
      expect(nearOpening(layer)).toBe(false);
      const { gaps } = laidCaves(layer)[0];
      const open = END.slice(1, 7);
      for (let i = 0; i + 1 < open.length; i++) {
        for (let k = 0; k <= 4; k++) {
          const p: Pt = [open[i][0] + ((open[i + 1][0] - open[i][0]) * k) / 4, open[i][1] + ((open[i + 1][1] - open[i][1]) * k) / 4];
          expect(inGap(gaps, p)).toBe(true);
        }
      }
      const bridges = mouthBridges(layer);
      expect(bridges).toHaveLength(1);
      const [[a, b]] = bridges;
      expect(a[0]).toBeCloseTo(25, 6);
      expect(b[0]).toBeCloseTo(25, 6);
      expect(Math.min(a[1], b[1])).toBeLessThan(38.55);
      expect(Math.max(a[1], b[1])).toBeGreaterThan(41.33);
    });

    it('hangs a door saved on the floor outline in the opening across it, as a door shutting it', () => {
      const door = { id: 'd1', name: 'Door 1', childType: 'door', visible: true, wallId: '', position: [25, 40], angle: Math.PI / 2, width: 2.25, style: 'single', state: 'closed', isSecret: false };
      const layer = ragged(END);
      const withDoor = layerOf([...layer.children, door]);
      const walls = resolveWalls(withDoor);
      const [resolved] = resolveDoors(withDoor, walls);
      expect(resolved.detached).toBe(false);
      expect(Math.abs(resolved.position[0] - 25)).toBeLessThan(0.05);
      expect(Math.abs(Math.cos(resolved.angle))).toBeLessThan(1e-6);
      // Its wall spans the whole opening, from where the room's wall ends to where the cave's does.
      const ys = resolved.wall!.points.map((p) => p[1]).sort((m, n) => m - n);
      for (const p of resolved.wall!.points) expect(p[0]).toBeCloseTo(25, 6);
      expect(Math.abs(ys[0] - 38.5)).toBeLessThan(0.01);
      expect(Math.abs(ys[1] - 41.37)).toBeLessThan(0.01);
      expect(polylineLength(resolved.wall!.points)).toBeGreaterThan(2.25);
      // Shut, nothing is seen past it beside its leaf; open, the leaf's own span is clear.
      const across = (y: number, l: DungeonLayer) =>
        extractWallSegments([l], 'sight').some((s) => segmentsCross([24.6, y], [25.4, y], [s.x1, s.y1], [s.x2, s.y2]));
      expect(across(38.7, withDoor)).toBe(true);
      expect(across(41.25, withDoor)).toBe(true);
      expect(across(40, withDoor)).toBe(true);
      const opened = layerOf([...layer.children, { ...door, state: 'open' }]);
      expect(across(40, opened)).toBe(false);
      expect(across(38.7, opened)).toBe(true);
      // A door away from any opening resolves as before, onto the nearest wall.
      const far = layerOf([...layer.children, { ...door, position: [32, 35.2], angle: 0 }]);
      expect(resolveDoors(far, resolveWalls(far))[0].wall?.kind).toBe('floor');
    });

    it('paints the sliver pocket as the cave’s floor; a cave with no seam paints just its own outline', () => {
      const layer = ragged(END);
      const cave = layer.children.find((c) => c.id === 'cave') as ShapeChild;
      expect(inRingsEvenOdd(24.95, 40.65, pieceOutline(cave))).toBe(false);
      expect(inRingsEvenOdd(24.95, 40.65, pieceFillOutline(cave, layer))).toBe(true);
      const alone = layerOf([brushed('lone', TUNNEL, MOSS)]);
      const lone = alone.children[0] as ShapeChild;
      expect(pieceFillOutline(lone, alone)).toBe(pieceOutline(lone));
    });

    it('ends the cave wall and a door’s wall on the very points the room’s wall ends, with no hairline between', () => {
      const layer = ragged(END);
      const walls = resolveWalls(layer);
      const floorEnds = walls.filter((w) => w.kind === 'floor').flatMap((w) => [w.points[0], w.points[w.points.length - 1]]);
      const meets = (p: Pt) => floorEnds.some((q) => q[0] === p[0] && q[1] === p[1]);
      const [run] = caveWalls(layer);
      expect(meets(run.points[0] as Pt)).toBe(true);
      expect(meets(run.points[run.points.length - 1] as Pt)).toBe(true);
      const door = { id: 'd1', name: 'Door 1', childType: 'door', visible: true, wallId: '', position: [25, 40], angle: Math.PI / 2, width: 2.25, style: 'single', state: 'closed', isSecret: false };
      const shut = layerOf([...layer.children, door]);
      const piece = resolveDoors(shut, resolveWalls(shut))[0].wall!;
      expect(piece.points.every((p) => meets(p as Pt))).toBe(true);
      const sees = (l: DungeonLayer, p: Pt, q: Pt) => !extractWallSegments([l], 'sight').some((s) => segmentsCross(p, q, [s.x1, s.y1], [s.x2, s.y2]));
      // Aimed through (25, 38.503), just inside the opening's end, steeply: stopped, door or none.
      expect(sees(layer, [25.1, 38.603], [24.9, 38.403])).toBe(false);
      expect(sees(shut, [25.1, 38.603], [24.9, 38.403])).toBe(false);
      expect(sees(shut, [26, 38.503], [24, 38.503])).toBe(false);
      // With no door the opening itself is open between the wall ends.
      expect(sees(layer, [26, 40], [24, 40])).toBe(true);
    });

    it('gives a door across the opening the door kit of the room’s stone, not of the cave’s rock', () => {
      const door = { id: 'd1', name: 'Door 1', childType: 'door', visible: true, wallId: '', position: [25, 40], angle: Math.PI / 2, width: 2.25, style: 'single', state: 'closed', isSecret: false };
      const shut = layerOf([...ragged(END).children, door]);
      const walls = resolveWalls(shut);
      const [resolved] = resolveDoors(shut, walls);
      expect(resolved.wall?.id).toBe('bridge:d1');
      expect(doorWallLook(resolved, shut.style, ringStyles(shut), edgeStyles(shut)).setId).toBe('GG_Fieldstone');
      // Its rock still opens for it as a cave's.
      expect(resolved.wall?.textureSetId).toBe(MOSS);
    });

    it('keeps the wall round a notch too big to be a sliver', () => {
      const notched: Pt[] = [[24.85, 38.45], [25.12, 38.55], [25.12, 38.73], [25, 39.45], [25, 40.2], [24, 40.2], [24, 41.2], [25.18, 41.33], [24.73, 41.43]];
      const layer = ragged(notched);
      expect(caveWalls(layer)).toHaveLength(2);
      expect(onWall(layer, [24, 40.7])).toBe(true);
      expect(mouthBridges(layer)).toHaveLength(2);
    });
  });

  it('keeps its whole ring when it lies wholly inside the room', () => {
    const inner: Pt[] = [[3, 3], [6, 3], [6, 5], [3, 5]];
    const layer = layerOf([stone('room', ROOM), brushed('pool', inner, MOSS)]);
    expect(caveSeams(layer)).toEqual([null]);
    const walls = caveWalls(layer);
    expect(walls).toHaveLength(1);
    expect(walls[0].points).toHaveLength(5);
    expect(laidCaves(layer)[0].gaps).toEqual([]);
  });

  it('opens two caves of different kits to each other', () => {
    const moss: Pt[] = [[0, 0], [6, 0], [6, 4], [0, 4]];
    const shale: Pt[] = [[4, 1], [10, 1], [10, 3], [4, 3]];
    const layer = layerOf([brushed('moss', moss, MOSS), brushed('shale', shale, SHALE)]);
    expect(onWall(layer, [6, 2], MOSS)).toBe(false);
    expect(onWall(layer, [4, 2], SHALE)).toBe(false);
    // Their outer edges still stand.
    expect(onWall(layer, [0, 2], MOSS)).toBe(true);
    expect(onWall(layer, [10, 2], SHALE)).toBe(true);
    const [mossLaid, shaleLaid] = laidCaves(layer);
    expect(inGap(mossLaid.gaps, [6, 2])).toBe(true);
    expect(inGap(shaleLaid.gaps, [4, 2])).toBe(true);
    // A door across the junction, with no stone wall at either end, follows the rock.
    const [a, b] = mouthBridges(layer)[0];
    const door = { id: 'd2', name: 'Door 2', childType: 'door', visible: true, wallId: '', position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], angle: Math.PI / 2, width: 1, style: 'single', state: 'closed', isSecret: false };
    const withDoor = layerOf([...layer.children, door]);
    const [resolved] = resolveDoors(withDoor, resolveWalls(withDoor));
    expect(resolved.wall?.id).toBe('bridge:d2');
    expect([MOSS, SHALE]).toContain(doorWallLook(resolved, withDoor.style, ringStyles(withDoor), edgeStyles(withDoor)).setId);
  });
});

describe('what working out the seams costs', () => {
  afterEach(() => vi.restoreAllMocks());

  it('lays no rock again when the room changes away from the crossing, and only the tunnel’s when it changes at it', () => {
    const far: Pt[] = [[30, 30], [34, 30], [34, 34], [30, 34]];
    const before = layerOf([stone('room', ROOM), brushed('tunnel', TUNNEL, MOSS), brushed('far', far, SHALE)]);
    const first = laidCaves(before);
    expect(bandWork.layings).toBeGreaterThan(0);

    // The room's west corner dragged out: the tunnel's seam is as it was.
    let layings = bandWork.layings;
    const west = layerOf([stone('room', [[-2, -1], [10, 0], [10, 8], [0, 8]]), brushed('tunnel', TUNNEL, MOSS), brushed('far', far, SHALE)]);
    const second = laidCaves(west);
    expect(bandWork.layings - layings).toBe(0);
    expect(second[0].placed[0]).toBe(first[0].placed[0]);
    expect(second[1].placed[0]).toBe(first[1].placed[0]);

    // The room's east side dragged further out over the tunnel: the tunnel alone is laid again.
    layings = bandWork.layings;
    const east = layerOf([stone('room', [[0, 0], [12, 0], [12, 8], [0, 8]]), brushed('tunnel', TUNNEL, MOSS), brushed('far', far, SHALE)]);
    const third = laidCaves(east);
    expect(bandWork.layings - layings).toBe(1);
    expect(third[1].placed[0]).toBe(first[1].placed[0]);
  });

  it('works out a dragged cave’s seams, walls and the door across its opening with no Clipper call, and one union where its end leaves a sliver pocket', () => {
    const door = { id: 'd1', name: 'Door 1', childType: 'door', visible: true, wallId: '', position: [10, 4], angle: Math.PI / 2, width: 2, style: 'single', state: 'closed', isSecret: false };
    const hall = stone('room', ROOM);
    const dragged = (dy: number) => layerOf([hall, brushed('tunnel', TUNNEL.map(([x, y], i): Pt => (i === 1 ? [x, y + dy] : [x, y])), MOSS), door]);
    const calls = (['union', 'difference', 'intersection', 'inflate'] as const).map((m) => vi.spyOn(clipper2Engine, m));
    const made = () => calls.reduce((n, spy) => n + spy.mock.calls.length, 0);
    for (const dy of [0, 0.1, 0.2]) {
      const layer = dragged(dy);
      caveEdges(layer);
      calls.forEach((spy) => spy.mockClear());
      caveSeams(layer);
      resolveDoors(layer, resolveWalls(layer));
      cavePockets(layer);
      expect(made()).toBe(0);
    }
    // A ragged end with a sliver pocket: one union finds it.
    const HALL: Pt[] = [[25, 35], [39, 35], [39, 43], [25, 43]];
    const END: Pt[] = [[24.85, 38.45], [25.12, 38.55], [25.12, 38.73], [25, 39.45], [25, 40.5], [24.84, 40.54], [25.18, 41.33], [24.73, 41.43]];
    const ragged = layerOf([stone('hall', HALL), brushed('cave', [...END, [18, 41.43], [18, 38.45]], MOSS), { ...door, position: [25, 40] }]);
    caveEdges(ragged);
    calls.forEach((spy) => spy.mockClear());
    caveSeams(ragged);
    resolveDoors(ragged, resolveWalls(ragged));
    cavePockets(ragged);
    expect(calls.map((spy) => spy.mock.calls.length)).toEqual([1, 0, 0, 0]);
  });

  it('makes no Clipper call for a layer with no brush cave, nor for a cave with no floor near it', () => {
    const rooms = layerOf([stone('a', ROOM), stone('b', [[8, 3], [16, 3], [16, 5], [8, 5]])]);
    const lone = layerOf([brushed('lone', TUNNEL, MOSS), stone('far', [[40, 40], [44, 40], [44, 44], [40, 44]])]);
    caveEdges(lone);
    const calls = (['union', 'difference', 'intersection', 'inflate'] as const).map((m) => vi.spyOn(clipper2Engine, m));
    expect(caveSeams(rooms)).toEqual([]);
    expect(caveSeams(lone)).toEqual([null]);
    for (const spy of calls) expect(spy).not.toHaveBeenCalled();
  });
});
