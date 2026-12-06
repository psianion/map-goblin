import { describe, it, expect } from 'vitest';
import { anchorFor, doorStanding, freePiece, isFreestanding, passageLeast, passageWidth, resizeOwnPiece } from './freestandingDoor';
import { doorAngleValue, DOOR_ANGLE_STEP } from '../engine/tools/DoorTool';
import { createDungeonLayer } from '../store/factories';
import type { DoorChild, DungeonLayer, WallSegment } from '../store/types';

const wall = (id: string, points: [number, number][]): WallSegment => ({
  id,
  points,
  wallType: 'normal',
  direction: 'both',
  color: '#000000',
  roughness: 0,
});

const door = (over: Partial<DoorChild> = {}): DoorChild => ({
  id: 'd',
  name: 'Door 1',
  childType: 'door',
  visible: true,
  wallId: 'p',
  position: [10, 10],
  angle: 0,
  width: 1,
  style: 'single',
  state: 'closed',
  isSecret: false,
  ...over,
});

function layerWith(walls: WallSegment[], d: DoorChild): DungeonLayer {
  return { ...createDungeonLayer('Stone', 'lv'), standaloneWalls: walls, children: [d] } as DungeonLayer;
}

describe('freestanding doors', () => {
  it('stand on a piece their own width, centred where they are placed, at their angle', () => {
    const p = freePiece([10, 10], Math.PI / 2, 2, { wallType: 'normal', direction: 'both', color: '#000' });
    expect(p.points[0][0]).toBeCloseTo(10);
    expect(p.points[0][1]).toBeCloseTo(9);
    expect(p.points[1][0]).toBeCloseTo(10);
    expect(p.points[1][1]).toBeCloseTo(11);
  });

  it('turn in 5° steps, 0 to 175', () => {
    expect(DOOR_ANGLE_STEP).toBe(5);
    expect(doorAngleValue(37)).toBe(35);
    expect(doorAngleValue(38)).toBe(40);
    expect(doorAngleValue(178)).toBe(0);
    expect(doorAngleValue(-10)).toBe(0);
  });

  it('read as freestanding by their flag, or by standing on a piece of their own', () => {
    const piece = wall('p', [[9.5, 10], [10.5, 10]]);
    expect(isFreestanding(layerWith([piece], door()), door())).toBe(true);
    const long = wall('p', [[0, 10], [20, 10]]);
    expect(isFreestanding(layerWith([long], door()), door())).toBe(false);
    expect(isFreestanding(layerWith([long], door({ freestanding: true })), door({ freestanding: true }))).toBe(true);
  });

  it('anchor onto the nearest wall within one cell, never their own piece', () => {
    const piece = wall('p', [[9.5, 10], [10.5, 10]]);
    const near = wall('w', [[5, 10.8], [15, 10.8]]);
    const d = door({ freestanding: true });
    const to = anchorFor(layerWith([piece, near], d), d);
    expect(to?.wallId).toBe('w');
    expect(to?.position[1]).toBeCloseTo(10.8);
    expect(to?.angle).toBeCloseTo(0);
  });

  it('refuse to anchor with no wall within one cell, or none long enough', () => {
    const piece = wall('p', [[9.5, 10], [10.5, 10]]);
    const d = door({ freestanding: true });
    expect(anchorFor(layerWith([piece, wall('far', [[5, 12], [15, 12]])], d), d)).toBeNull();
    expect(anchorFor(layerWith([piece, wall('stub', [[10, 10.5], [10.4, 10.5]])], d), d)).toBeNull();
  });

  it('anchor only onto a wall running within 30° of their own line: one across it is passed over', () => {
    const piece = wall('p', [[9.5, 10], [10.5, 10]]);
    const d = door({ freestanding: true });
    const across = wall('x', [[10.6, 5], [10.6, 15]]);
    expect(anchorFor(layerWith([piece, across], d), d)).toBeNull();
    // 20° off the door's line is close enough; with both in reach, the one it may take wins.
    const slant = Math.tan((20 * Math.PI) / 180);
    const near = wall('w', [[5, 10.9 - 5 * slant], [15, 10.9 + 5 * slant]]);
    const to = anchorFor(layerWith([piece, across, near], d), d);
    expect(to?.wallId).toBe('w');
    expect(to?.angle).toBeCloseTo((20 * Math.PI) / 180);
  });

  it('a door across a passage has no wall to hang on: the passage’s side walls run across it', () => {
    const d = door({ position: [10, 6.995], angle: Math.PI / 2, width: 0.95, freestanding: true });
    const l = layerWith([wall('n', [[0, 6], [20, 6]]), wall('s', [[0, 8], [20, 8]]), wall('p', [[10, 6.52], [10, 7.47]])], d);
    expect(anchorFor(l, d)).toBeNull();
  });
});

describe('doorStanding', () => {
  // A corridor two cells wide, walls on y = 6 and y = 8; the door's piece across it stops short of both.
  const north = wall('n', [[0, 6], [20, 6]]);
  const south = wall('s', [[0, 8], [20, 8]]);
  const piece = wall('p', [[10, 6.52], [10, 7.47]]);
  const across = door({ position: [10, 7], angle: Math.PI / 2, width: 2, style: 'double', freestanding: true });

  it('a door hung on a wall stands on the wall', () => {
    const d = door({ wallId: 'n', position: [10, 6] });
    expect(doorStanding(layerWith([north, south], d), d)).toBe('wall');
  });

  it('a door on its own piece with both ends joined stands across a passage', () => {
    expect(doorStanding(layerWith([north, south, piece], across), across)).toBe('passage');
  });

  it('a door on its own piece with one end or none joined stands free', () => {
    expect(doorStanding(layerWith([north, piece], across), across)).toBe('free');
    expect(doorStanding(layerWith([piece], across), across)).toBe('free');
  });

  it('a door whose piece reaches from wall line to wall line still stands across the passage', () => {
    const full = wall('p', [[10, 6], [10, 8]]);
    expect(doorStanding(layerWith([north, south, full], across), across)).toBe('passage');
  });

  it('reads the joins the table reads: a door not shown is joined all the same', () => {
    const hidden = { ...across, visible: false };
    expect(doorStanding(layerWith([north, south, piece], hidden), hidden)).toBe('passage');
  });
});

describe('the width of a door across a passage in rock', () => {
  /** A passage from y 0 to y 2, a door 1 wide across it on its own piece, the rock 0.2 in from each wall line. */
  function passage(half?: number): DungeonLayer {
    const d = door({ position: [5, 1], angle: Math.PI / 2, width: 1, freestanding: true });
    const l = layerWith([wall('n', [[0, 0], [10, 0]]), wall('s', [[0, 2], [10, 2]]), wall('p', [[5, 0.5], [5, 1.5]])], d);
    if (half === undefined) return l;
    return {
      ...l,
      rockLines: [
        { edge: [[0, 0], [10, 0]], closed: false, runs: [[[0, 0], [10, 0]]], half },
        { edge: [[10, 2], [0, 2]], closed: false, runs: [[[10, 2], [0, 2]]], half },
      ],
    };
  }

  it('may reach the rock’s faces, no further', () => {
    const l = passage(0.2);
    expect(passageWidth(l, l.children[0] as DoorChild)).toBeCloseTo(1.6, 9);
    const seal = resizeOwnPiece(l, 'd', 3)!;
    expect(seal.door.width).toBeCloseTo(1.6, 9);
    const ys = seal.walls[0].after.map((p) => p[1]).sort((p, q) => p - q);
    expect(ys[0]).toBeCloseTo(0.2, 9);
    expect(ys[1]).toBeCloseTo(1.8, 9);
  });

  it('may reach the wall lines where the rock shows no faces', () => {
    const l = passage();
    expect(passageWidth(l, l.children[0] as DoorChild)).toBeCloseTo(2, 9);
    expect(resizeOwnPiece(l, 'd', 3)!.door.width).toBeCloseTo(2, 9);
  });
});

describe('the width of a door across a passage wider than two reaches', () => {
  /** A passage from y 0 to y 2.5, no rock faces, a door 1 wide on its own piece from `y0` to `y0 + 1`. */
  function passage(y0: number): DungeonLayer {
    const d = door({ position: [5, y0 + 0.5], angle: Math.PI / 2, width: 1, freestanding: true });
    return layerWith([wall('n', [[0, 0], [10, 0]]), wall('s', [[0, 2.5], [10, 2.5]]), wall('p', [[5, y0], [5, y0 + 1]])], d);
  }

  it('is narrowed no further than keeps both its ends joined, and the card’s least says so', () => {
    const l = passage(0.75);
    expect(passageLeast(l, l.children[0] as DoorChild)).toBeCloseTo(0.5, 6);
    const seal = resizeOwnPiece(l, 'd', 0.2)!;
    expect(seal.door.width).toBeCloseTo(0.5, 6);
    const ys = seal.walls[0].after.map((p) => p[1]).sort((p, q) => p - q);
    expect(ys[0]).toBeCloseTo(1, 6);
    expect(ys[1]).toBeCloseTo(1.5, 6);
  });

  it('moves a door off to one side the least that keeps both ends joined when it is narrowed', () => {
    const seal = resizeOwnPiece(passage(0.5), 'd', 0.6)!;
    expect(seal.door.width).toBeCloseTo(0.6, 6);
    const ys = seal.walls[0].after.map((p) => p[1]).sort((p, q) => p - q);
    // Narrowed about its centre (1) its far end would stand 1.2 from y = 2.5: moved until it stands a reach off.
    expect(ys[1]).toBeCloseTo(1.5, 6);
    expect(ys[0]).toBeCloseTo(0.9, 6);
  });
});
