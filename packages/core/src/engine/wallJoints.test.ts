import { describe, expect, it } from 'vitest';
import { findWallJoints, type JointSpine } from './wallJoints';

const wall = (points: [number, number][], over: Partial<JointSpine> = {}): JointSpine => ({
  points,
  setId: 'Test_Outline',
  width: 0.5,
  closed: false,
  ...over,
});

/** Rotate `v` by `angle`, as the renderer turns the authored piece. */
const turn = ([x, y]: [number, number], angle: number): [number, number] => [
  x * Math.cos(angle) - y * Math.sin(angle),
  x * Math.sin(angle) + y * Math.cos(angle),
];

describe('findWallJoints', () => {
  it('finds one tee where a wall ends square on the middle of another, its stem along the ending wall', () => {
    const joints = findWallJoints([wall([[0, 0], [10, 0]]), wall([[5, 6], [5, 0.1]])]);
    expect(joints).toHaveLength(1);
    const [tee] = joints;
    expect(tee).toMatchObject({ kind: 'tee', spine: 1, other: 0, end: 1 });
    expect(tee.x).toBeCloseTo(5);
    expect(tee.y).toBeCloseTo(0);
    // The authored stem (+y) turned by the joint's angle points up the ending wall.
    const [sx, sy] = turn([0, 1], tee.angle);
    expect(sx).toBeCloseTo(0);
    expect(sy).toBeCloseTo(1);
  });

  it('finds no tee where the walls meet at 60°', () => {
    const end: [number, number] = [5, 0];
    const from: [number, number] = [5 + 6 * Math.cos(Math.PI / 3), 6 * Math.sin(Math.PI / 3)];
    expect(findWallJoints([wall([[0, 0], [10, 0]]), wall([from, end])])).toEqual([]);
  });

  it('finds one cross where two walls cross square away from their ends', () => {
    const joints = findWallJoints([wall([[0, 0], [10, 0]]), wall([[5, -5], [5, 5]])]);
    expect(joints).toHaveLength(1);
    expect(joints[0]).toMatchObject({ kind: 'cross', spine: 0, other: 1 });
    expect(joints[0].x).toBeCloseTo(5);
    expect(joints[0].y).toBeCloseTo(0);
  });

  it('finds nothing at an L where two walls share an end', () => {
    expect(findWallJoints([wall([[0, 0], [10, 0]]), wall([[10, 0], [10, 8]])])).toEqual([]);
  });

  it('finds nothing where the walls differ in set', () => {
    expect(findWallJoints([wall([[0, 0], [10, 0]]), wall([[5, 6], [5, 0]], { setId: 'Other' })])).toEqual([]);
  });

  it('finds a tee where a thin wall ends square on a thick one, its tip anywhere inside the thick band', () => {
    const thick = wall([[0, 0], [10, 0]], { width: 0.8 });
    const onSpine = findWallJoints([thick, wall([[5, 6], [5, 0]], { width: 0.3 })]);
    expect(onSpine).toHaveLength(1);
    expect(onSpine[0]).toMatchObject({ kind: 'tee', spine: 1, other: 0, end: 1 });
    // 0.35 off: inside the thick band, outside the thin wall's own half width.
    const offSpine = findWallJoints([thick, wall([[5, 6], [5, 0.35]], { width: 0.3 })]);
    expect(offSpine).toHaveLength(1);
    expect(offSpine[0]).toMatchObject({ kind: 'tee', spine: 1, other: 0, end: 1 });
  });

  it('finds no tee where a thick wall stops short of a thin wall, outside its band', () => {
    const thin = wall([[0, 0], [10, 0]], { width: 0.3 });
    expect(findWallJoints([thin, wall([[5, 6], [5, 0.3]], { width: 0.8 })])).toEqual([]);
  });

  it('finds one cross where two walls of different widths cross square', () => {
    const joints = findWallJoints([wall([[0, 0], [10, 0]], { width: 0.8 }), wall([[5, -5], [5, 5]], { width: 0.3 })]);
    expect(joints).toHaveLength(1);
    expect(joints[0]).toMatchObject({ kind: 'cross', spine: 0, other: 1 });
  });

  describe('a wall that ends on another wall’s corner', () => {
    const thick = (width: number) => wall([[1.5, 12], [9, 12], [9, 10], [11, 10], [11, 12], [16.5, 12]], { width });
    const up = (width: number) => wall([[11, 10], [11, 1.5]], { width });
    const hook = (width: number) => wall([[9, 10], [7, 10], [7, 12]], { width });

    it('lays half a tee where the walls differ in width', () => {
      const joints = findWallJoints([thick(0.8), up(0.3), hook(0.3)]);
      const atCorner = joints.find((j) => j.spine === 1)!;
      expect(atCorner).toMatchObject({ kind: 'tee', other: 0, end: 0, half: true });
      expect(atCorner.x).toBeCloseTo(11);
      expect(atCorner.y).toBeCloseTo(10);
      const hooked = joints.filter((j) => j.spine === 2);
      expect(hooked.find((j) => j.end === 0)).toMatchObject({ kind: 'tee', half: true });
      // Its other end is a tee on the middle of the leg along y = 12.
      expect(hooked.find((j) => j.end === 1)?.half).toBeUndefined();
    });

    it('lays a whole tee turned along the leg where both walls are as wide and the leg below goes on in line', () => {
      const joints = findWallJoints([thick(0.5), up(0.5)]);
      expect(joints).toHaveLength(1);
      const [tee] = joints;
      expect(tee).toMatchObject({ kind: 'tee', spine: 1, other: 0, end: 0 });
      expect(tee.half).toBeUndefined();
      expect(tee.x).toBeCloseTo(11);
      expect(tee.y).toBeCloseTo(10);
      // The stem points along the leg toward (9, 10).
      const [sx, sy] = turn([0, 1], tee.angle);
      expect(sx).toBeCloseTo(-1);
      expect(sy).toBeCloseTo(0);
    });

    it('lays half a tee where the foot is a fifth of a cell from the corner', () => {
      const joints = findWallJoints([thick(0.8), wall([[10.8, 10], [10.8, 1.5]], { width: 0.3 })]);
      expect(joints).toHaveLength(1);
      expect(joints[0]).toMatchObject({ kind: 'tee', spine: 1, other: 0, end: 0, half: true });
      expect(joints[0].x).toBeCloseTo(10.8);
      expect(joints[0].y).toBeCloseTo(10);
    });

    it('keeps a tee on the middle of a segment whole', () => {
      const [tee] = findWallJoints([thick(0.8), wall([[5, 6], [5, 12]], { width: 0.3 })]);
      expect(tee).toMatchObject({ kind: 'tee', spine: 1, other: 0, end: 1 });
      expect(tee.half).toBeUndefined();
    });
  });

  it('finds a tee on a floor ring, never a cross with one, and none inside a door', () => {
    const ring = wall([[0, 0], [10, 0], [10, 10], [0, 10]], { closed: true, ring: true });
    expect(findWallJoints([wall([[5, 6], [5, 0]]), ring]).map((j) => j.kind)).toEqual(['tee']);
    expect(findWallJoints([wall([[5, -5], [5, 5]]), ring])).toEqual([]);
    expect(findWallJoints([wall([[5, 6], [5, 0]]), ring], [{ position: [5, 0], width: 1 }])).toEqual([]);
  });
});
