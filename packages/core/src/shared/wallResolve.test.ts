import { describe, it, expect } from 'vitest';
import { resolveWalls, resolveDoors, toOcclusionDoors, FLOOR_ANCHORED, doorOpeningCuts, doorOpeningLimit, doorOpeningLimitOn } from './wallResolve';
import { buildOcclusionSegments } from './occlusion';
import type { DoorChild, WallSegment } from './types';
import type { DungeonLayer } from '../store/types';

const wall = (overrides: Partial<WallSegment> = {}): WallSegment => ({
  id: 'w1',
  points: [[0, 0], [10, 0]],
  wallType: 'normal',
  direction: 'both',
  color: '#000',
  width: 2,
  roughness: 0,
  ...overrides,
});

const door = (overrides: Partial<DoorChild> = {}): DoorChild => ({
  id: 'd1',
  name: 'Door 1',
  childType: 'door',
  visible: true,
  wallId: 'w1',
  position: [5, 0],
  angle: 0,
  width: 1,
  style: 'single',
  state: 'closed',
  isSecret: false,
  ...overrides,
});

/** A square ring, counter-clockwise from the origin corner. */
const ring = (x: number, y: number, size = 10): [number, number][] => [
  [x, y], [x + size, y], [x + size, y + size], [x, y + size],
];

let nextLayerId = 0;
const layer = (parts: Partial<DungeonLayer>): DungeonLayer =>
  ({
    // A fresh id per layer keeps the resolve memo from answering for another test.
    id: `layer-${nextLayerId++}`,
    type: 'dungeon',
    children: [],
    standaloneWalls: [],
    mergedFloor: null,
    ...parts,
  }) as unknown as DungeonLayer;

const resolve = (l: DungeonLayer) => resolveDoors(l, resolveWalls(l));

describe('resolveWalls', () => {
  it('promotes every floor-ring edge to a normal wall', () => {
    const walls = resolveWalls(layer({ mergedFloor: [ring(0, 0)] }));
    expect(walls).toHaveLength(4);
    expect(walls.every((w) => w.kind === 'floor')).toBe(true);
    expect(walls.every((w) => w.wallType === 'normal')).toBe(true);
  });

  it('returns standalone walls alongside floor edges', () => {
    const walls = resolveWalls(
      layer({ standaloneWalls: [wall()], mergedFloor: [ring(0, 0)] }),
    );
    expect(walls).toHaveLength(5);
    expect(walls[0].kind).toBe('standalone');
  });

  it('tags floor edges with their ring and edge index', () => {
    const walls = resolveWalls(layer({ mergedFloor: [ring(0, 0), ring(40, 0)] }));
    expect(walls.map((w) => [w.ring, w.edge])).toEqual([
      [0, 0], [0, 1], [0, 2], [0, 3],
      [1, 0], [1, 1], [1, 2], [1, 3],
    ]);
  });

  it('leaves ring and edge unset on standalone walls', () => {
    const [w] = resolveWalls(layer({ standaloneWalls: [wall()] }));
    expect(w.ring).toBeUndefined();
    expect(w.edge).toBeUndefined();
  });

  it('recomputes only when the geometry reference changes', () => {
    const l = layer({ standaloneWalls: [wall()] });
    expect(resolveWalls(l)).toBe(resolveWalls(l));
    l.mergedFloor = [ring(0, 0)];
    expect(resolveWalls(l)).toHaveLength(5);
  });
});

describe('resolveDoors', () => {
  it('follows a node edit — the door moves with the wall it is hinted to', () => {
    const l = layer({ standaloneWalls: [wall()], children: [door()] });
    expect(resolve(l)[0].position).toEqual([5, 0]);

    // Drag both nodes down a unit: the stored position is untouched, the
    // resolved one lands back on the wall.
    l.standaloneWalls = [wall({ points: [[0, 1], [10, 1]] })];
    const moved = resolve(l)[0];
    expect(moved.position).toEqual([5, 1]);
    expect(moved.detached).toBe(false);
    expect((l.children[0] as DoorChild).position).toEqual([5, 0]);
  });

  it('derives angle from the wall rather than the stored copy', () => {
    const l = layer({
      standaloneWalls: [wall({ points: [[0, 0], [0, 10]] })],
      children: [door({ position: [0, 5], angle: 0 })],
    });
    expect(resolve(l)[0].angle).toBeCloseTo(Math.PI / 2);
  });

  it('clamps the door so it stays fully on its wall', () => {
    const l = layer({
      standaloneWalls: [wall()],
      children: [door({ position: [10, 0], width: 4 })],
    });
    expect(resolve(l)[0].position).toEqual([8, 0]);
  });

  it('re-anchors a floor door after the union reorders the rings', () => {
    const rings = [ring(0, 0), ring(40, 0)];
    const l = layer({
      mergedFloor: rings,
      // On the bottom edge of the second ring.
      children: [door({ wallId: FLOOR_ANCHORED, position: [45, 0] })],
    });
    const before = resolve(l)[0];
    expect(before.detached).toBe(false);
    expect(before.wall!.id).toBe('floor:1:0');

    l.mergedFloor = [rings[1], rings[0]];
    const after = resolve(l)[0];
    expect(after.detached).toBe(false);
    expect(after.wall!.id).toBe('floor:0:0');
    expect(after.position).toEqual(before.position);
  });

  it('re-anchors a legacy floor-* wallId by projection', () => {
    const l = layer({
      mergedFloor: [ring(0, 0)],
      children: [door({ wallId: 'floor-0-2', position: [5, 0] })],
    });
    const resolved = resolve(l)[0];
    expect(resolved.detached).toBe(false);
    // The stored id named ring 0 edge 2; projection puts it on edge 0 where it
    // actually sits.
    expect(resolved.wall!.id).toBe('floor:0:0');
    expect(resolved.position).toEqual([5, 0]);
  });

  it('prefers the hinted wall at a corner, and the nearest one once the hint is gone', () => {
    const along = wall({ id: 'w1', points: [[0, 0], [10, 0]] });
    const up = wall({ id: 'w2', points: [[10, 0], [10, 10]] });
    const corner = door({ wallId: 'w1', position: [10, 0] });

    const hinted = layer({ standaloneWalls: [along, up], children: [corner] });
    expect(resolve(hinted)[0].wall!.id).toBe('w1');

    const orphaned = layer({ standaloneWalls: [up], children: [corner] });
    expect(resolve(orphaned)[0].wall!.id).toBe('w2');
  });

  it('reports the ring a floor door sits on, so the stone gap lands on it', () => {
    // The node renderer lays each ring out as one polygon and matches gaps by
    // ring index — this is the field it keys on.
    const l = layer({
      mergedFloor: [ring(0, 0), ring(40, 0)],
      children: [door({ wallId: FLOOR_ANCHORED, position: [45, 0] })],
    });
    const resolved = resolve(l)[0];
    expect(resolved.wall!.ring).toBe(1);
    expect(resolved.wall!.kind).toBe('floor');
  });

  it('detaches a floor door when the wall under it is gone', () => {
    const l = layer({
      mergedFloor: [ring(0, 0)],
      children: [door({ wallId: FLOOR_ANCHORED, position: [5, 0] })],
    });
    expect(resolve(l)[0].detached).toBe(false);

    l.mergedFloor = null;
    const detached = resolve(l);
    // Still listed — a detached door is never silently dropped.
    expect(detached).toHaveLength(1);
    expect(detached[0].detached).toBe(true);
    expect(detached[0].wall).toBeNull();
  });

  it('detaches a door further from any wall than its re-anchor range', () => {
    const l = layer({
      standaloneWalls: [wall()],
      children: [door({ wallId: FLOOR_ANCHORED, position: [5, 6] })],
    });
    expect(resolve(l)[0].detached).toBe(true);
  });
});

describe('resolveDoors — a door the server placed on the full map', () => {
  const look = { setId: 'GG_Cave_Ink', tint: '#ffffff', width: 0.4, corner: 'sharp' as const };

  it('keeps its pose with no wall in reach, on a piece of its own', () => {
    const l = layer({ children: [door({ wallId: 'gone', position: [3, 4], angle: 0.3, placed: { wallId: 'gone', look } })] });
    const [r] = resolve(l);
    expect(r).toMatchObject({ position: [3, 4], angle: 0.3, detached: false });
    expect(r.wall).toMatchObject({ id: 'gone', kind: 'standalone' });
  });

  it('never re-snaps to a nearer wall, and is hosted only by a wall it stands on', () => {
    const l = layer({
      standaloneWalls: [wall()],
      children: [
        door({ id: 'off', wallId: FLOOR_ANCHORED, position: [5, 0.4], angle: 0, placed: { wallId: '', look } }),
        door({ id: 'on', wallId: FLOOR_ANCHORED, position: [5, 0], angle: Math.PI, placed: { wallId: '', look } }),
      ],
    });
    const [off, on] = resolve(l);
    expect(off.position).toEqual([5, 0.4]);
    expect(off.wall?.id).toBe('placed:off');
    expect(on.wall?.id).toBe('w1');
  });

  it('stays detached when the full map detached it', () => {
    const l = layer({ standaloneWalls: [wall()], children: [door({ placed: { wallId: '', detached: true, look } })] });
    expect(resolve(l)[0]).toMatchObject({ detached: true, wall: null, position: [5, 0] });
  });
});

describe('toOcclusionDoors', () => {
  it('excludes detached doors from the occlusion input', () => {
    const l = layer({
      standaloneWalls: [wall()],
      children: [door({ wallId: FLOOR_ANCHORED, position: [5, 6] })],
    });
    const walls = resolveWalls(l);
    const segments = buildOcclusionSegments(walls, toOcclusionDoors(resolveDoors(l, walls)));
    expect(segments.some((s) => s.sourceType === 'door')).toBe(false);
    expect(segments).toHaveLength(1);
  });

  it('splits a floor-ring edge at an open door so light gets through', () => {
    const l = layer({
      mergedFloor: [ring(0, 0)],
      children: [door({ wallId: FLOOR_ANCHORED, position: [5, 0], width: 2, state: 'open' })],
    });
    const walls = resolveWalls(l);
    const segments = buildOcclusionSegments(walls, toOcclusionDoors(resolveDoors(l, walls)));
    const gap = segments.find((s) => s.sourceType === 'door');
    expect(gap!.blocksLight).toBe(false);
    // The doored edge is now two stubs plus the gap, the other three intact.
    expect(segments).toHaveLength(6);
  });
});

describe('toOcclusionDoors — the aperture is the door span, not the whole wall', () => {
  /**
   * How a map is actually drawn: wall, a short wall the door fills, wall. The
   * jambs start at exactly `width / 2` from the door's centre, which is inside
   * the perpendicular search reach — the span clip is the only thing keeping
   * them solid.
   */
  const jambed = (state: DoorChild['state'], extra: Partial<DungeonLayer> = {}) =>
    layer({
      standaloneWalls: [
        wall({ id: 'left', points: [[0, 0], [4, 0]] }),
        wall({ id: 'doorway', points: [[4, 0], [6, 0]] }),
        wall({ id: 'right', points: [[6, 0], [10, 0]] }),
      ],
      children: [door({ wallId: 'doorway', position: [5, 0], width: 2, state })],
      ...extra,
    });

  const segmentsOf = (l: DungeonLayer) => {
    const walls = resolveWalls(l);
    return buildOcclusionSegments(walls, toOcclusionDoors(resolveDoors(l, walls), walls));
  };

  it('leaves a jamb abutting the door edge solid with the door open', () => {
    const segments = segmentsOf(jambed('open'));
    const jamb = (id: string) => segments.filter((s) => s.sourceId === id);
    expect(jamb('left').map((s) => s.points)).toEqual([[[0, 0], [4, 0]]]);
    expect(jamb('right').map((s) => s.points)).toEqual([[[6, 0], [10, 0]]]);
    expect(jamb('left')[0].blocksLight).toBe(true);
    expect(jamb('right')[0].blocksLight).toBe(true);
  });

  it('cuts nothing out of a wall its span only grazes: no hairline hole beside the door', () => {
    // As on "Rooms repro": a wall starting 0.01 inside the door's span, one row in front of it.
    const l = layer({
      standaloneWalls: [
        wall({ id: 'doorway', points: [[4, 0], [6, 0]] }),
        wall({ id: 'beside', points: [[5.99, 0.5], [9, 0.5]] }),
      ],
      children: [door({ wallId: 'doorway', position: [5, 0], width: 2, state: 'open' })],
    });
    const beside = segmentsOf(l).filter((s) => s.sourceId === 'beside' || (s.sourceType === 'door' && s.points[0][1] === 0.5));
    expect(beside.map((s) => [s.sourceType, s.points])).toEqual([['wall', [[5.99, 0.5], [9, 0.5]]]]);
  });

  it("opens the door's own span", () => {
    const gap = segmentsOf(jambed('open')).find((s) => s.sourceType === 'door');
    expect(gap!.blocksLight).toBe(false);
    expect(gap!.points).toEqual([[4, 0], [6, 0]]);
  });

  it('holes a wall spanning the doorway across the span only', () => {
    // A `mergedFloor` ring whose edge runs the whole length one cell in front of
    // the doorway — the case the aperture rule exists for.
    const segments = segmentsOf(
      jambed('open', { mergedFloor: [[[0, 1], [10, 1], [10, 11], [0, 11]]] }),
    );
    const spanning = segments.filter((s) => s.sourceId === 'floor:0:0');
    expect(spanning.map((s) => s.points)).toEqual([
      [[0, 1], [4, 1]],
      [[6, 1], [10, 1]],
    ]);
    expect(spanning.every((s) => s.blocksLight)).toBe(true);
    const gaps = segments.filter((s) => s.sourceType === 'door' && s.points[0][1] === 1);
    expect(gaps.map((s) => s.points)).toEqual([[[4, 1], [6, 1]]]);
    expect(gaps[0].blocksLight).toBe(false);
  });

  it('occludes everything with the door closed', () => {
    const segments = segmentsOf(
      jambed('closed', { mergedFloor: [[[0, 1], [10, 1], [10, 11], [0, 11]]] }),
    );
    expect(segments.every((s) => s.blocksLight)).toBe(true);
  });
});

describe('door opening room and cuts', () => {
  // fieldstone-keep's doorways: a 2-cell piece between two longer walls on one line.
  const run = () => [
    wall({ id: 'left', points: [[0, 0], [8, 0]] }),
    wall({ id: 'gap', points: [[8, 0], [10, 0]] }),
    wall({ id: 'right', points: [[10, 0], [14, 0]] }),
  ];
  const keep = (width: number, walls = run(), extra: Partial<DungeonLayer> = {}) =>
    layer({
      standaloneWalls: walls,
      children: [door({ wallId: 'gap', position: [9, 0], width, style: 'double' })],
      ...extra,
    });

  it('lets a door on a short doorway piece grow along the walls on its line', () => {
    const l = keep(2);
    const [r] = resolve(l);
    // 1 cell back to the gap's middle, then 4 more to the right end: the nearer end caps it.
    expect(doorOpeningLimit(r, resolveWalls(l))).toBeCloseTo(10);
    expect(doorOpeningLimitOn(l, 'd1')).toBeCloseTo(10);
  });

  it('stops the run at a break, a turn or a parallel wall off the line', () => {
    const walls = [
      wall({ id: 'left', points: [[0, 0], [7.5, 0]] }), // half a cell short of the doorway
      wall({ id: 'gap', points: [[8, 0], [10, 0]] }),
      wall({ id: 'up', points: [[10, 0], [10, -6]] }), // turns away
      wall({ id: 'beside', points: [[10, 0.5], [20, 0.5]] }), // parallel, half a cell off
    ];
    const l = keep(2, walls);
    expect(doorOpeningLimit(resolve(l)[0], resolveWalls(l))).toBeCloseTo(2);
  });

  it('keeps a long or bent wall at its own length, and a detached door unbounded', () => {
    const long = layer({ standaloneWalls: [wall()], children: [door()] });
    expect(doorOpeningLimit(resolve(long)[0], resolveWalls(long))).toBeCloseTo(10);
    const bent = layer({
      standaloneWalls: [wall({ points: [[0, 0], [3, 0], [3, 3]] })],
      children: [door({ position: [1.5, 0] })],
    });
    expect(doorOpeningLimit(resolve(bent)[0], resolveWalls(bent))).toBeCloseTo(6);
    expect(doorOpeningLimitOn(layer({ children: [door({ wallId: 'gone', position: [50, 50] })] }), 'd1')).toBe(Infinity);
  });

  it('runs on along a floor edge lying under the walls', () => {
    const l = keep(2, [wall({ id: 'gap', points: [[8, 0], [10, 0]] })], { mergedFloor: [ring(0, 0, 14)] });
    // The ring's top edge runs 0..14 on the same line.
    expect(doorOpeningLimit(resolve(l)[0], resolveWalls(l))).toBeCloseTo(10);
  });

  it('cuts its own wall across the full width and the neighbours only where it reaches them', () => {
    const l = keep(3);
    const cuts = doorOpeningCuts(resolve(l)[0], resolveWalls(l));
    const by = Object.fromEntries(cuts.map((c) => [c.wallId, c]));
    expect(Object.keys(by).sort()).toEqual(['gap', 'left', 'right']);
    expect(by.gap.width).toBeCloseTo(3);
    expect(by.gap.position[0]).toBeCloseTo(9);
    expect(by.left.width).toBeCloseTo(0.5);
    expect(by.left.position[0]).toBeCloseTo(7.75);
    expect(by.right.width).toBeCloseTo(0.5);
    expect(by.right.position[0]).toBeCloseTo(10.25);
  });

  it('cuts nothing but its own wall while it fits it', () => {
    const l = keep(2);
    expect(doorOpeningCuts(resolve(l)[0], resolveWalls(l)).map((c) => c.wallId)).toEqual(['gap']);
  });

  it('opens a floor edge lying under its wall, by ring', () => {
    const l = keep(2, run(), { mergedFloor: [ring(0, 0, 14)] });
    const ringCut = doorOpeningCuts(resolve(l)[0], resolveWalls(l)).find((c) => c.ring === 0);
    expect(ringCut).toMatchObject({ wallId: 'floor:0:0', width: 2 });
    expect(ringCut!.position[0]).toBeCloseTo(9);
  });

  it('leaves a parallel wall off its line alone, and gaps nothing when detached', () => {
    const l = keep(3, [...run(), wall({ id: 'beside', points: [[0, 0.5], [20, 0.5]] })]);
    expect(doorOpeningCuts(resolve(l)[0], resolveWalls(l)).some((c) => c.wallId === 'beside')).toBe(false);
    const lost = layer({ children: [door({ wallId: 'gone', position: [50, 50] })] });
    expect(doorOpeningCuts(resolve(lost)[0], resolveWalls(lost))).toEqual([]);
  });
});

describe('a door on its own piece between the rock’s faces', () => {
  /** A passage from y 0 to y 2 along x, each side's rock on its wall line, `top` and `bottom` either side of it. */
  const passage = (top: number, bottom: number, d: Partial<DoorChild>, piece: [number, number][] = [[5, 0], [5, 2]]): DungeonLayer =>
    layer({
      standaloneWalls: [wall({ id: 'n', points: [[0, 0], [10, 0]] }), wall({ id: 's', points: [[0, 2], [10, 2]] }), wall({ id: 'p', points: piece, width: undefined })],
      children: [door({ wallId: 'p', position: [5, 1], angle: Math.PI / 2, width: 2, freestanding: true, ...d })],
      rockLines: [
        { edge: [[0, 0], [10, 0]], closed: false, runs: [[[0, 0], [10, 0]]], half: top },
        { edge: [[10, 2], [0, 2]], closed: false, runs: [[[10, 2], [0, 2]]], half: bottom },
      ],
    });
  const ends = (l: DungeonLayer): [number, number] => {
    const r = resolve(l)[0];
    return [r.position[1] - r.door.width / 2, r.position[1] + r.door.width / 2];
  };

  it('is drawn no wider than the faces 1.6 apart, and inside them', () => {
    const l = passage(0.2, 0.2, {});
    expect(resolve(l)[0].door.width).toBeCloseTo(1.6, 9);
    const [a, b] = ends(l);
    expect(a).toBeCloseTo(0.2, 9);
    expect(b).toBeCloseTo(1.8, 9);
  });

  it('moves only as far as it must to lie between them', () => {
    const [a, b] = ends(passage(0.3, 0.1, {}));
    expect(a).toBeCloseTo(0.3, 9);
    expect(b).toBeCloseTo(1.9, 9);
  });

  it('leaves a door already inside them as it is', () => {
    const inside = passage(0.2, 0.2, { width: 1 }, [[5, 0.5], [5, 1.5]]);
    const bare = { ...inside, id: `${inside.id}-bare`, rockLines: undefined };
    expect(resolve(inside)).toEqual(resolve(bare));
  });

  it('resolves exactly as before on a layer whose lines record no half, reading none of them', () => {
    const l = passage(0.2, 0.2, {});
    let reads = 0;
    const counted = l.rockLines!.map(({ half: _gone, runs, ...rest }) => {
      void _gone;
      return Object.defineProperty({ ...rest }, 'runs', { get: () => (reads++, runs), enumerable: true });
    }) as NonNullable<DungeonLayer['rockLines']>;
    const old = { ...l, id: `${l.id}-old`, rockLines: counted };
    const none = { ...l, id: `${l.id}-none`, rockLines: undefined };
    expect(resolve(old)).toEqual(resolve(none));
    expect(resolve(old)[0].door.width).toBe(2);
    expect(reads).toBe(0);
  });

  it('blocks as it did before it was held inside them', () => {
    const l = passage(0.2, 0.2, {});
    const none = { ...l, id: `${l.id}-none`, rockLines: undefined };
    const segs = (x: DungeonLayer) => buildOcclusionSegments(resolveWalls(x), toOcclusionDoors(resolve(x), resolveWalls(x)));
    expect(segs(l)).toEqual(segs(none));
  });

  it('opens its piece as it did before, so none of the piece is drawn beside it', () => {
    const l = passage(0.2, 0.2, {}, [[5, 0], [5, 2]]);
    const none = { ...l, id: `${l.id}-none`, rockLines: undefined };
    const cuts = (x: DungeonLayer) => doorOpeningCuts(resolve(x)[0], resolveWalls(x));
    expect(cuts(l)).toEqual(cuts(none));
    expect(cuts(l)[0].width).toBe(2);
  });
});
