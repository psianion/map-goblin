// What drawing cave rock costs, counted rather than timed so it never flakes: a rebuild with
// nothing changed works out no mesh, art landing late lays nothing again, a map opening while
// its art lands in fifteen batches is laid once and drawn at most twice, and a brush stroke on
// one of three caves lays that cave alone. One coarse time ceiling besides, which only a real
// regression breaks. The maps are the repo's own, drawn with a measured kit seeded here.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../assets/textureLoader', async (orig) => (await import('../testing/caveSpeed')).mockTextureLoader(await orig<object>()));

import {
  artState,
  drawnArtIds,
  frame,
  freshMods,
  land,
  MEASURED_SET,
  openMap,
  openWithLateArt,
  rockArt,
  seedEntrances,
  seedMeasured,
  seedStairKit,
  seedTransitionKit,
  TURN_CAVE,
  TURN_STONE,
  TURN_WOOD,
  useFrames,
  withCaveKit,
  withFlights,
  type SpeedMap,
  type SpeedMods,
} from '../testing/caveSpeed';
import { Container } from 'pixi.js';
import type { DungeonLayer, DungeonStyle } from '../store/types';
import type { Polygon } from '../types/geometry';

const repoMap = (file: string): unknown => JSON.parse(readFileSync(resolve(process.cwd(), '../../session/testdata', file), 'utf8'));
const TESTING: SpeedMap = { name: 'Testing', file: () => withCaveKit(repoMap('testing-cave.ggvtt'), MEASURED_SET), seed: seedMeasured, material: MEASURED_SET };
const WARREN: SpeedMap = { name: 'Goblin Warren', file: () => withCaveKit(repoMap('goblin-warren.mapbuilder'), MEASURED_SET), seed: seedMeasured, material: MEASURED_SET };

/** A cliff plateau of the measured kit, clear of everything on the map, added to its first layer. */
const addPlateau = (mods: SpeedMods, id: string): void =>
  mods.store.useStore.setState((s) => {
    const l = s.layers.find((x) => x.id === id) as DungeonLayer;
    l.children.push({ id: 'work-plateau', name: 'p', childType: 'plateau', visible: true, contours: [[[-80, -62], [-72, -62], [-72, -57], [-76, -57], [-76, -54], [-80, -54]]], height: 1, edge: 'cliff', edgeArt: MEASURED_SET } as never);
  });

const work = (mods: SpeedMods) => ({ ...mods.band.bandWork, slopes: mods.plateaus.slopeWork.faces, walls: mods.walls.wallWork.layouts });

/** The stairs' meshes drawn on a layer: over the step art, over the landing piece, over the railing's bar and post, and how many step meshes show. */
function stairMeshes(mods: SpeedMods, layerId: string): { steps: number; landings: number; rails: number; posts: number; shown: number } {
  const out = { steps: 0, landings: 0, rails: 0, posts: 0, shown: 0 };
  const walk = (c: Container): void => {
    if (c.label === 'stair-steps') {
      out.steps++;
      if (c.visible) out.shown++;
    }
    if (c.label === 'stair-landings') out.landings++;
    if (c.label === 'stair-rails') out.rails++;
    if (c.label === 'stair-posts') out.posts++;
    for (const k of c.children) walk(k as Container);
  };
  walk(mods.scene.getLayerEntry(layerId)!.sublayers!.plateauEdges);
  return out;
}

describe('the work a cave rebuild does', () => {
  it('works out no mesh and lays nothing on a rebuild with nothing changed: no ring, cliff, slope face or wall', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    addPlateau(mods, open.ids[0]);
    open.drawAll();
    // Drawn twice: the first draw stores the rock lines the second is drawn along.
    open.drawAll();
    const before = work(mods);
    expect(before.meshes).toBeGreaterThan(0);
    expect(before.cliffs).toBeGreaterThan(0);
    expect(before.slopes).toBeGreaterThan(0);
    expect(before.walls).toBeGreaterThan(0);
    open.drawAll();
    expect(work(mods)).toEqual(before);
    open.close();
  }, 60_000);

  it('works nothing out again for step pieces, dead ends and painted endings on a rebuild with nothing changed', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    const id = open.ids[0];
    // A plateau with a jog, a slope off its long side (two free cliff ends) and a cave room with a rock spur and a passage.
    const spur: [number, number][] = [[-120, -62], [-115, -62], [-115, -57], [-114, -57], [-114, -62], [-108, -62], [-108, -54], [-111, -54], [-111, -48], [-113, -48], [-113, -54], [-120, -54]];
    mods.store.useStore.setState((s) => {
      const l = s.layers.find((x) => x.id === id) as DungeonLayer;
      l.children.push(
        { id: 'work-jog', name: 'j', childType: 'plateau', visible: true, contours: [[[-100, -62], [-92, -62], [-92, -61], [-84, -61], [-84, -52], [-100, -52]]], height: 1, edge: 'cliff', edgeArt: MEASURED_SET } as never,
        { id: 'work-ramp', name: 'r', childType: 'plateau', visible: true, contours: [[[-96, -52], [-92, -52], [-92, -49], [-96, -49]]], height: 1, edge: 'slope', faceDir: 90 } as never,
        { id: 'work-spur', name: 's', childType: 'shape', visible: true, shapeType: 'polygon', contours: [spur], styleOverrides: { wallTextureSetId: MEASURED_SET } } as never,
      );
      l.mergedFloor = mods.merged.computeMergedFloor(l as DungeonLayer);
    });
    open.drawAll();
    open.drawAll();
    const before = work(mods);
    open.drawAll();
    expect(work(mods)).toEqual(before);
    // They were laid: each in its place.
    const { bandPiecesFor } = await import('../assets/caveWallKit');
    const pool = bandPiecesFor(MEASURED_SET);
    const room = mods.band.layBandRing(mods.band.orientRings([spur as Polygon])[0], [], pool, 1);
    expect(room.filter((p) => p.branch === 'dead-end').map((p) => p.piece.key).sort()).toEqual(['cap_4x1', 'spur_3x1']);
    const jog = mods.band.layBandRing(mods.band.orientRings([[[-100, -62], [-92, -62], [-92, -61], [-84, -61], [-84, -52], [-100, -52]] as Polygon])[0], [], pool, 1, true);
    expect(jog.some((p) => p.branch === 'step')).toBe(true);
    const free = mods.band.layBandChain([[0, 0], [10, 0]], [], pool, 1, true);
    expect([free[0].branch, free[free.length - 1].branch]).toEqual(['ending', 'ending']);
    open.close();
  }, 60_000);

  it('lays nothing again when a piece’s art lands late: the piece takes it in place', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    open.drawAll();
    // A piece of the measured kit (a stone wall's art is drawn again: it is no band piece).
    const id = rockArt(drawnArtIds(open)).find((a) => a.startsWith('speed-pack:'));
    expect(id).toBeDefined();
    artState().withheld.add(id!);
    open.drawAll();
    const before = { ...work(mods), draws: open.draws() };
    land(mods, [id!]);
    for (let f = 0; f < 4; f++) open.frame();
    expect({ ...work(mods), draws: open.draws() }).toEqual(before);
    open.close();
  }, 60_000);

  it('lays a map once and draws it at most twice while its art lands in fifteen batches', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    let laidFirst = -1;
    const r = await openWithLateArt(open, 15, () => (laidFirst = mods.band.bandWork.layings));
    expect(r.frames).toBeGreaterThan(1);
    // The first draw laid it; nothing after laid anything again.
    expect(laidFirst).toBeGreaterThan(0);
    expect(mods.band.bandWork.layings).toBe(laidFirst);
    expect(open.draws()).toBeLessThanOrEqual(2 * open.ids.length);
    artState().withheld.clear();
    open.close();
  }, 60_000);

  it('lays the one cave a brush stroke touches, not the others on the layer', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    open.drawAll();
    const { useStore } = mods.store;
    const id = open.ids[0];
    const layer = (): DungeonLayer => useStore.getState().layers.find((l): l is DungeonLayer => l.id === id)!;
    const circle = (c: [number, number], r: number): Polygon => Array.from({ length: 48 }, (_, k): [number, number] => [c[0] + r * Math.cos((2 * Math.PI * k) / 48), c[1] + r * Math.sin((2 * Math.PI * k) / 48)]);
    const settings = { ...useStore.getState().tools.settings.material, material: MEASURED_SET };
    for (const c of [[-60, -60], [-60, -40], [-40, -60]] as [number, number][]) mods.tool.paintCaveFloor(layer(), id, [circle(c, 3.6)], settings);
    const redraw = (): void => {
      useStore.setState((s) => {
        const l = s.layers.find((x) => x.id === id) as DungeonLayer;
        l.mergedFloor = mods.merged.computeMergedFloor(l as DungeonLayer);
      });
      open.drawAll();
    };
    redraw();
    const before = mods.band.bandWork.layings;
    mods.tool.paintCaveFloor(layer(), id, mods.patch.strokeArea([[-56.4, -60]], 1), settings);
    redraw();
    expect(mods.band.bandWork.layings - before).toBe(1);
    open.close();
  }, 60_000);

  it('walks no plateau’s cliff again for a brush stroke that leaves its outline as it was', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    const { useStore } = mods.store;
    const id = open.ids[0];
    const layer = (): DungeonLayer => useStore.getState().layers.find((l): l is DungeonLayer => l.id === id)!;
    addPlateau(mods, id);
    const settings = { ...useStore.getState().tools.settings.material, material: MEASURED_SET };
    const redraw = (): void => {
      useStore.setState((s) => {
        const l = s.layers.find((x) => x.id === id) as DungeonLayer;
        l.mergedFloor = mods.merged.computeMergedFloor(l as DungeonLayer);
      });
      open.drawAll();
    };
    const circle = (c: [number, number], r: number): Polygon => Array.from({ length: 48 }, (_, k): [number, number] => [c[0] + r * Math.cos((2 * Math.PI * k) / 48), c[1] + r * Math.sin((2 * Math.PI * k) / 48)]);
    mods.tool.paintCaveFloor(layer(), id, [circle([-60, -60], 3.6)], settings);
    redraw();
    redraw();
    const before = work(mods);
    expect(before.cliffs).toBeGreaterThan(0);
    mods.tool.paintCaveFloor(layer(), id, mods.patch.strokeArea([[-56.4, -60]], 1), settings);
    redraw();
    const after = work(mods);
    // The brush cave is laid again; no cliff is.
    expect(after.layings - before.layings).toBe(1);
    expect(after.cliffs).toBe(before.cliffs);
    open.close();
  }, 60_000);

  it('lays only the rock an Opening is hung on, and nothing again for a rebuild with nothing changed', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    const { useStore } = mods.store;
    const id = open.ids[0];
    open.drawAll();
    open.drawAll();
    const layer = useStore.getState().layers.find((l): l is DungeonLayer => l.id === id)!;
    const { polylineLength, resolveWalls } = await import('../shared/wallResolve');
    // Halfway along the first wall of rock at least four cells long.
    const wall = resolveWalls(layer).find((w) => (w.kind === 'floor' || w.kind === 'cave') && polylineLength(w.points) >= 4)!;
    expect(wall).toBeDefined();
    let left = polylineLength(wall.points) / 2;
    let k = 0;
    for (; k + 2 < wall.points.length; k++) {
      const L = Math.hypot(wall.points[k + 1][0] - wall.points[k][0], wall.points[k + 1][1] - wall.points[k][1]);
      if (left <= L) break;
      left -= L;
    }
    const [a, b] = [wall.points[k], wall.points[k + 1]];
    const t = Math.min(1, left / Math.hypot(b[0] - a[0], b[1] - a[1]));
    const at = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const opening = { id: 'work-opening', name: 'Opening 1', childType: 'door', visible: true, wallId: wall.id, position: at, angle: Math.atan2(b[1] - a[1], b[0] - a[0]), width: 2, style: 'archway', bare: true, state: 'closed', isSecret: false };
    const before = work(mods);
    useStore.setState((s) => {
      (s.layers.find((x) => x.id === id) as DungeonLayer).children.push(opening as never);
    });
    // Drawn twice: the first draw stores the opened rock's line the second is drawn along.
    open.drawAll();
    open.drawAll();
    const placed = work(mods);
    // The one ring it opens is laid again; no cliff or other wall is. The layer's slope faces are
    // worked out again for each draw, as for any change to its children and rock lines.
    expect(placed.layings - before.layings).toBe(1);
    expect(placed.slopes - before.slopes).toBeLessThanOrEqual(2);
    expect({ ...placed, layings: 0, meshes: 0, slopes: 0 }).toEqual({ ...before, layings: 0, meshes: 0, slopes: 0 });
    open.drawAll();
    expect(work(mods)).toEqual(placed);
    open.close();
  }, 60_000);

  it('lays only the cliff stretch a flight of stairs splits, adds no slope face, and nothing again for a rebuild with nothing changed', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    const { useStore } = mods.store;
    const id = open.ids[0];
    addPlateau(mods, id);
    open.drawAll();
    open.drawAll();
    const layer = (): DungeonLayer => useStore.getState().layers.find((l): l is DungeonLayer => l.id === id)!;
    const faces = mods.plateaus.layerSlopes(layer()).faces.length;
    const before = work(mods);
    useStore.setState((s) => {
      const p = (s.layers.find((x) => x.id === id) as DungeonLayer).children.find((c) => c.id === 'work-plateau') as { stairs?: unknown[] };
      p.stairs = [{ id: 'work-stairs', ring: 0, from: 3, to: 5 }];
    });
    // Drawn twice: the first draw stores the split cliff's line the second is drawn along.
    open.drawAll();
    open.drawAll();
    const placed = work(mods);
    expect(placed.cliffs - before.cliffs).toBe(1);
    expect(placed.layings - before.layings).toBe(1);
    expect(placed.walls).toBe(before.walls);
    expect(placed.slopes - before.slopes).toBeLessThanOrEqual(2);
    expect(mods.plateaus.layerSlopes(layer()).faces.length).toBe(faces);
    open.drawAll();
    expect(work(mods)).toEqual(placed);
    open.close();
  }, 60_000);

  it('lays out and meshes no flight of stairs on a rebuild with nothing changed: one mesh a flight, two with a landing, two more with railings', async () => {
    useFrames();
    const mods = await freshMods();
    const { stairWork } = await import('./stairs/stairRenderer');
    const open = openMap(mods, { ...TESTING, file: () => withFlights(TESTING.file(), MEASURED_SET) });
    seedStairKit(mods);
    open.drawAll();
    open.drawAll();
    const before = { ...stairWork };
    expect(before.layouts).toBeGreaterThanOrEqual(20);
    open.drawAll();
    expect({ ...stairWork }).toEqual(before);
    // Twenty flights, and one landing (the bent line drawn without Curve); a bar and a post mesh on
    // each of the eight with railings, none on the rest.
    const meshes = stairMeshes(mods, open.ids[0]);
    expect(meshes.steps).toBe(20);
    expect(meshes.landings).toBe(1);
    expect([meshes.rails, meshes.posts]).toEqual([8, 8]);
    open.close();
  }, 60_000);

  it('cuts a stairwell’s two flights apart once: a second draw of the pair searches, lays and meshes nothing', async () => {
    useFrames();
    const mods = await freshMods();
    const { stairWork } = await import('./stairs/stairRenderer');
    const { cutWork } = await import('../shared/stairCuts');
    const { stairwayFlightOn } = await import('./stairs/resolvedFlight');
    const open = openMap(mods, { ...TESTING, file: () => withFlights(TESTING.file(), MEASURED_SET) });
    seedStairKit(mods);
    open.drawAll();
    // A level above and one below, and on this level a flight to each over one line.
    mods.store.useStore.setState((s) => {
      s.levels.unshift({ id: 'work-up', name: 'Up', height: 5 });
      s.levels.push({ id: 'work-down', name: 'Down', height: -5 });
      const l = s.layers.find((x) => x.id === open.ids[0]) as DungeonLayer;
      for (const [id, toLevelId] of [['work-up-flight', 'work-up'], ['work-down-flight', 'work-down']]) {
        l.children.push({ id, name: 'Stairs', childType: 'stairway', visible: true, contours: [[[-120, -100], [-120, -94]]], width: 2, curve: false, toLevelId } as never);
      }
    });
    const before = { ...stairWork, searches: cutWork.searches };
    open.drawAll();
    const layer = () => mods.store.useStore.getState().layers.find((x) => x.id === open.ids[0]) as DungeonLayer;
    const way = (id: string) => layer().children.find((c) => c.id === id) as import('../store/types').StairwayChild;
    expect(stairwayFlightOn(layer(), way('work-down-flight'))!.shown).toBeDefined();
    expect(stairwayFlightOn(layer(), way('work-up-flight'))!.shown).toBeDefined();
    // Searched once; the two cut flights laid once each.
    expect(cutWork.searches - before.searches).toBe(1);
    expect(stairWork.layouts - before.layouts).toBe(2);
    const drawn = { ...stairWork, searches: cutWork.searches };
    open.drawAll();
    expect({ ...stairWork, searches: cutWork.searches }).toEqual(drawn);
    open.close();
  }, 60_000);

  it('lays out and meshes nothing again when a flight’s art lands late: the slot takes it in place', async () => {
    useFrames();
    const mods = await freshMods();
    const { stairWork } = await import('./stairs/stairRenderer');
    const open = openMap(mods, { ...TESTING, file: () => withFlights(TESTING.file(), MEASURED_SET) });
    seedStairKit(mods);
    const id = 'speed-stairs:stairs_b_1x2_A';
    artState().withheld.add(id);
    open.drawAll();
    open.drawAll();
    expect(stairMeshes(mods, open.ids[0]).shown).toBe(0);
    const before = { ...stairWork, draws: open.draws() };
    land(mods, [id]);
    for (let f = 0; f < 4; f++) open.frame();
    expect({ ...stairWork, draws: open.draws() }).toEqual(before);
    expect(stairMeshes(mods, open.ids[0]).shown).toBe(20);
    open.close();
  }, 60_000);

  it('lays out and meshes only the flight that changed', async () => {
    useFrames();
    const mods = await freshMods();
    const { stairWork } = await import('./stairs/stairRenderer');
    const open = openMap(mods, { ...TESTING, file: () => withFlights(TESTING.file(), MEASURED_SET) });
    seedStairKit(mods);
    open.drawAll();
    open.drawAll();
    const before = { ...stairWork };
    mods.store.useStore.setState((s) => {
      const l = s.layers.find((x) => x.id === open.ids[0]) as DungeonLayer;
      const way = l.children.find((c) => c.id === 'flight-line-2') as { width: number };
      way.width = 3;
    });
    open.drawAll();
    // Its steps, and its railings' bar and posts.
    expect(stairWork.layouts - before.layouts).toBe(1);
    expect(stairWork.meshes - before.meshes).toBe(3);
    open.drawAll();
    expect(stairWork.layouts - before.layouts).toBe(1);
    open.close();
  }, 60_000);

  it('lays only the cliff stretch a cave mouth splits, and nothing again for a rebuild with nothing changed or for taking it away again', async () => {
    useFrames();
    const mods = await freshMods();
    const open = openMap(mods, TESTING);
    seedEntrances(mods);
    const { useStore } = mods.store;
    const id = open.ids[0];
    addPlateau(mods, id);
    open.drawAll();
    open.drawAll();
    const before = work(mods);
    const mouth = (entrances: unknown[] | undefined): void =>
      useStore.setState((s) => {
        const p = (s.layers.find((x) => x.id === id) as DungeonLayer).children.find((c) => c.id === 'work-plateau') as { entrances?: unknown[] };
        p.entrances = entrances;
      });
    mouth([{ id: 'work-mouth', ring: 0, from: 2, to: 4 }]);
    // Drawn twice: the first draw stores the split cliff's line the second is drawn along.
    open.drawAll();
    open.drawAll();
    const placed = work(mods);
    expect(placed.cliffs - before.cliffs).toBe(1);
    expect(placed.layings - before.layings).toBe(1);
    expect(placed.walls).toBe(before.walls);
    open.drawAll();
    expect(work(mods)).toEqual(placed);
    // Taken away, the whole cliff it split is the one kept from before: nothing is laid again.
    mouth(undefined);
    open.drawAll();
    open.drawAll();
    expect(work(mods).layings).toBe(placed.layings);
    open.close();
  }, 60_000);

  it('lays only the rock and the stone a transition touches when one comes or goes, and nothing for a redraw with nothing changed', async () => {
    const mods = await freshMods();
    seedTransitionKit(mods);
    const { renderNodeWalls } = await import('./wallNodeRenderer');
    const style = (setId: string, tint = '#ffffff'): DungeonStyle => ({ floorColor: '#F1ECDF', wallColor: '#000', wallWidth: 0.5, lineWidth: 0.04, wallTextureSetId: setId, wallTextureTint: tint }) as unknown as DungeonStyle;
    const cave = style(TURN_CAVE);
    // A floor with rock on its west half and stone round the east, its bottom's east half a stone of
    // another tint, and a cave ring of its own beside it.
    const ring: Polygon = [[0, 0], [6, 0], [12, 0], [12, 6], [6, 6], [0, 6]];
    const apart: Polygon = [[20, 0], [26, 0], [26, 6], [20, 6]];
    const draw = (stone: string): void => {
      renderNodeWalls(new Container(), [ring, apart], [], cave, [], {}, {
        ringStyles: [cave, cave],
        edgeStyles: [[cave, style(stone), style(stone), style(TURN_STONE, '#cccccc'), cave, cave], null],
      });
    };
    const work = () => ({ layings: mods.band.bandWork.layings, walls: mods.walls.wallWork.layouts });
    // The north stone in wood: no transition where the rock meets it, one where it meets the east stone.
    draw(TURN_WOOD);
    const before = work();
    draw(TURN_WOOD);
    expect(work()).toEqual(before);
    // The north stone turned to a listed stone: a transition comes, laying that rock and that stone again.
    draw(TURN_STONE);
    const added = work();
    expect(added.layings - before.layings).toBe(1);
    expect(added.walls - before.walls).toBe(1);
    draw(TURN_STONE);
    expect(work()).toEqual(added);
    // And back: the transition goes, the two runs it touched laid at most once more each.
    draw(TURN_WOOD);
    const removed = work();
    expect(removed.layings - added.layings).toBeLessThanOrEqual(1);
    expect(removed.walls - added.walls).toBeLessThanOrEqual(1);
    draw(TURN_WOOD);
    expect(work()).toEqual(removed);
  }, 60_000);

  // A ceiling at today's speed so nothing gets slower; lower it as laying afresh gets faster.
  it('lays the Goblin Warren afresh in under 350 ms', async () => {
    useFrames();
    const mods = await freshMods();
    const times: number[] = [];
    for (let i = 0; i < 6; i++) {
      // Its packs read afresh: every ring, run, cliff, fit, rock line and mesh laid anew.
      const open = openMap(mods, WARREN);
      const t0 = performance.now();
      open.drawAll();
      times.push(performance.now() - t0);
      open.close();
    }
    expect(Math.min(...times.slice(1))).toBeLessThan(350);
    frame();
  }, 60_000);
});
