import { describe, it, expect } from 'vitest';
import { doorwayJoins, JOIN_REACH, pieceJoins, pieceMeets } from './doorwayJoins';
import type { DoorChild, WallSegment } from './types';
import type { DungeonLayer } from '../store/types';

type Pt = [number, number];

const wall = (id: string, a: Pt, b: Pt): WallSegment => ({
  id,
  points: [a, b],
  wallType: 'normal',
  direction: 'both',
  color: '#000',
  roughness: 0,
});

const door = (over: Partial<DoorChild> = {}): DoorChild => ({
  id: 'd1',
  name: 'Door',
  childType: 'door',
  visible: true,
  wallId: 'piece',
  position: [10, 7],
  angle: Math.PI / 2,
  width: 0.95,
  style: 'double',
  state: 'closed',
  isSecret: false,
  freestanding: true,
  ...over,
});

const layer = (walls: WallSegment[], doors: DoorChild[] = [door()]): DungeonLayer =>
  ({ id: 'l', type: 'dungeon', children: doors, standaloneWalls: walls, mergedFloor: null }) as unknown as DungeonLayer;

/** The walls as segments, one per wall, named after it. */
const segs = (walls: WallSegment[]) => walls.map((w) => ({ points: w.points, sourceId: w.id }));

const close = (got: [Pt, Pt] | null, want: [Pt, Pt]) => {
  expect(got).not.toBeNull();
  for (let i = 0; i < 2; i++) for (let k = 0; k < 2; k++) expect(got![i][k]).toBeCloseTo(want[i][k], 6);
};

// A corridor two cells wide, its walls on y = 6 and y = 8.
const north = wall('n', [0, 6], [20, 6]);
const south = wall('s', [0, 8], [20, 8]);

describe('doorwayJoins', () => {
  it('reaches a door across a two-cell corridor to both its walls', () => {
    const piece = wall('piece', [10, 6.52], [10, 7.47]);
    const walls = [north, south, piece];
    const [j] = doorwayJoins(layer(walls), segs(walls));
    expect(j.door.id).toBe('d1');
    expect(j.piece.id).toBe('piece');
    close(j.ends[0], [[10, 6.52], [10, 6]]);
    close(j.ends[1], [[10, 7.47], [10, 8]]);
  });

  it('joins a door that is not shown as well', () => {
    const piece = wall('piece', [10, 6.52], [10, 7.47]);
    const walls = [north, south, piece];
    const [j] = doorwayJoins(layer(walls, [door({ visible: false })]), segs(walls));
    expect(j.ends.every((e) => e !== null)).toBe(true);
  });

  it('joins nothing to a piece more than a cell from any wall', () => {
    const piece = wall('piece', [10, 7.5], [10, 8.5]);
    const walls = [north, wall('s', [0, 10], [20, 10]), piece];
    expect(JOIN_REACH).toBe(1);
    const [j] = doorwayJoins(layer(walls, [door({ position: [10, 8] })]), segs(walls));
    expect(j.ends).toEqual([null, null]);
  });

  it('joins the one end that has a wall in reach', () => {
    const piece = wall('piece', [10, 6.5], [10, 7.5]);
    const walls = [north, wall('s', [0, 10], [20, 10]), piece];
    const [j] = doorwayJoins(layer(walls), segs(walls));
    close(j.ends[0], [[10, 6.5], [10, 6]]);
    expect(j.ends[1]).toBeNull();
  });

  it('never joins a wall running along the piece', () => {
    const piece = wall('piece', [10, 6.52], [10, 7.47]);
    // One beside it, one in line with it past its end.
    const walls = [wall('beside', [10.3, 0], [10.3, 20]), wall('inline', [10, 3], [10, 6.2]), piece];
    const [j] = doorwayJoins(layer(walls), segs(walls));
    expect(j.ends).toEqual([null, null]);
  });

  it('tests no segment on a layer with no door on its own piece', () => {
    let tested = 0;
    const counted = [north, south].map((w) => ({
      sourceId: w.id,
      get points() {
        tested++;
        return w.points;
      },
    }));
    // A door hung on a long wall (not flagged free-standing), and one on a floor edge.
    const l = layer([north, south], [door({ wallId: 'n', position: [10, 6], angle: 0, freestanding: undefined }), door({ id: 'd2', wallId: '' })]);
    expect(doorwayJoins(l, counted)).toEqual([]);
    expect(tested).toBe(0);
  });
});

describe('pieceMeets', () => {
  const near = (got: Pt | null, want: Pt) => {
    expect(got).not.toBeNull();
    expect(got![0]).toBeCloseTo(want[0], 6);
    expect(got![1]).toBeCloseTo(want[1], 6);
  };

  it('meets the wall a join reaches, where the join ends', () => {
    const [a, b] = pieceMeets([10, 6.52], [10, 7.47], segs([north, south]), [])!;
    near(a, [10, 6]);
    near(b, [10, 8]);
  });

  it('meets a wall an end already touches, within a thousandth either side, where pieceJoins joins nothing', () => {
    for (const [a, b] of [[[10, 6], [10, 8]], [[10, 6.0009], [10, 7.9991]], [[10, 5.9991], [10, 8.0009]]] as [Pt, Pt][]) {
      const meets = pieceMeets(a, b, segs([north, south]), [])!;
      near(meets[0], [10, 6]);
      near(meets[1], [10, 8]);
    }
    expect(pieceJoins([10, 6], [10, 8], segs([north, south]), [])).toEqual([null, null]);
    // A wall more than a thousandth behind an end is not met.
    expect(pieceMeets([10, 5.99], [10, 8.01], segs([north, south]), [])).toEqual([null, null]);
  });

  it('meets nothing past the reach, and passes over the lines it is told to', () => {
    expect(pieceMeets([10, 7.5], [10, 8.5], segs([wall('far', [0, 10], [20, 10])]), [])![1]).toBeNull();
    expect(pieceMeets([10, 6], [10, 8], segs([north, south]), ['n', 's'])).toEqual([null, null]);
  });
});

describe('a flagged door on a long wall', () => {
  it('is an ordinary door there: no joins', () => {
    const long = wall('long', [0, 7], [10, 7]);
    const d = door({ wallId: 'long', position: [3, 7], angle: 0, width: 1 });
    const l = layer([north, wall('s', [0, 8], [20, 8]), long], [d]);
    expect(doorwayJoins(l, segs(l.standaloneWalls))).toEqual([]);
  });
});
