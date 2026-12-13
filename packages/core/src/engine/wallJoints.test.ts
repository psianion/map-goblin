import { describe, expect, it } from 'vitest';
import { findWallJoints, findWallMeetings, meetWork, type EndCut, type JointSpine } from './wallJoints';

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

describe('findWallMeetings', () => {
  /** Whether a cut keeps the point: inside every half-plane of any one of its sets. */
  const keeps = (cut: EndCut, x: number, y: number): boolean => cut.keep.some((k) => k.every((c) => (x - c.x) * c.nx + (y - c.y) * c.ny >= -1e-9));
  const bar = (over: Partial<JointSpine> = {}) => wall([[0, 0], [10, 0]], { width: 0.8, setId: 'Tan', ...over });

  describe('an end inside another wall’s band', () => {
    it('cuts a wall of another set on the near face, the side its body comes from', () => {
      const { cuts, corners } = findWallMeetings([bar(), wall([[5, 6], [5, 0]])]);
      expect(corners).toEqual([]);
      expect(cuts).toHaveLength(1);
      const [cut] = cuts;
      expect(cut).toMatchObject({ spine: 1, end: 1, extend: 0 });
      expect(cut.keep).toHaveLength(1);
      expect(cut.keep[0]).toHaveLength(1);
      const [face] = cut.keep[0];
      expect(face.y).toBeCloseTo(0.4);
      expect(face.nx).toBeCloseTo(0);
      expect(face.ny).toBeCloseTo(1);
      // From the other side, the other face.
      const [under] = findWallMeetings([bar(), wall([[5, -6], [5, 0.2]])]).cuts;
      expect(under.keep[0][0].y).toBeCloseTo(-0.4);
      expect(under.keep[0][0].ny).toBeCloseTo(-1);
    });

    it('cuts on the face whatever the slant and the widths, of one set or two', () => {
      for (const [deg, w, set] of [[60, 0.3, 'Tan'], [30, 0.8, 'Wood'], [120, 1.2, 'Wood']] as const) {
        const a = (deg * Math.PI) / 180;
        const end: [number, number] = [5, 0.1];
        const { cuts } = findWallMeetings([bar(), wall([[end[0] + 6 * Math.cos(a), end[1] + 6 * Math.sin(a)], end], { width: w, setId: set })]);
        expect(cuts).toHaveLength(1);
        // Kept above the face (y = 0.4), never inside the band below it.
        expect(keeps(cuts[0], 5, 0.41)).toBe(true);
        expect(keeps(cuts[0], 5, 0.39)).toBe(false);
        expect(keeps(cuts[0], 7, 0.2)).toBe(false);
      }
    });

    it('finds nothing for a wall running along another, or one that stops short of its band', () => {
      expect(findWallMeetings([bar(), wall([[2, 0.1], [6, 0.1]])]).cuts).toEqual([]);
      expect(findWallMeetings([bar(), wall([[5, 6], [5, 0.5]])]).cuts).toEqual([]);
    });

    it('finds nothing past the other wall’s open end, or where two walls end on each other', () => {
      expect(findWallMeetings([bar(), wall([[10.3, 6], [10.3, 0]])]).cuts).toEqual([]);
      // Each tip inside the other's band, a whisker from sharing an end.
      expect(findWallMeetings([bar(), wall([[9.9, 6], [9.9, -0.1]])]).cuts).toEqual([]);
    });

    it('cuts a wall ending on a floor ring’s edge, at that edge’s own width where the edges differ', () => {
      const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
      const ending = wall([[-5, 5], [0, 5]]);
      const even = findWallMeetings([ending, wall(square, { closed: true, ring: true, width: 0.5 })]).cuts;
      expect(even).toHaveLength(1);
      expect(even[0].keep[0][0].x).toBeCloseTo(-0.25);
      expect(even[0].keep[0][0].nx).toBeCloseTo(-1);
      // Edge 3 runs from (0, 10) to (0, 0): 1.0 wide there; the band edge 1 is never ended on.
      const mixed = wall(square, { closed: true, ring: true, width: 0, setId: '', edgeWidths: [0.5, null, 0.5, 1] });
      expect(findWallMeetings([ending, mixed]).cuts[0].keep[0][0].x).toBeCloseTo(-0.5);
      expect(findWallMeetings([wall([[15, 5], [10, 5]]), mixed]).cuts).toEqual([]);
    });

    describe('at a turn of the wall ended on', () => {
      // An L turning at (10, 0): one leg along y = 0, the other down x = 10, 0.5 wide.
      const ell = () => wall([[0, 0], [10, 0], [10, 10]], { setId: 'Tan' });
      const cutOf = (from: [number, number], to: [number, number]) => {
        const { cuts } = findWallMeetings([ell(), wall([from, to], { width: 0.3 })]);
        expect(cuts).toHaveLength(1);
        return cuts[0];
      };
      /** Points inside either leg's band, near the corner. */
      const inBands: [number, number][] = [[9.5, 0], [9.9, 0.2], [10.2, -0.2], [10, 0.5], [9.8, 0.9], [10.24, 0.24], [9.76, -0.24]];

      it('keeps only what lies inside the turn, past both inner faces, for a wall coming from inside it', () => {
        const cut = cutOf([5, 5], [9.9, 0.1]);
        for (const p of inBands) expect(keeps(cut, ...p), `${p}`).toBe(false);
        expect(keeps(cut, 9.7, 0.3)).toBe(true);
        expect(keeps(cut, 9.6, 0.26)).toBe(true);
      });

      it('keeps all round the outside of the turn, in two pieces that do not overlap, for a wall coming round it', () => {
        const cut = cutOf([15, -5], [10.1, -0.1]);
        expect(cut.keep).toHaveLength(2);
        for (const p of inBands) expect(keeps(cut, ...p), `${p}`).toBe(false);
        for (const p of [[10.3, -0.3], [11, 0.1], [9, -0.3]] as [number, number][]) expect(keeps(cut, ...p), `${p}`).toBe(true);
        const both = ([x, y]: [number, number]) => cut.keep.filter((k) => k.every((c) => (x - c.x) * c.nx + (y - c.y) * c.ny > 1e-9)).length;
        expect(both([10.3, -0.3])).toBe(1);
      });

      it('keeps the outer face of the one leg it lies beside', () => {
        const cut = cutOf([8, -6], [9.9, -0.1]);
        for (const p of inBands) expect(keeps(cut, ...p), `${p}`).toBe(false);
        expect(keeps(cut, 9.9, -0.26)).toBe(true);
        expect(keeps(cut, 10.3, -0.3)).toBe(true);
      });
    });

    it('finds nothing inside a door opening, and leaves an end a tee took', () => {
      const pair = [bar(), wall([[5, 6], [5, 0]])];
      expect(findWallMeetings(pair, [{ position: [5, 0], width: 1 }]).cuts).toEqual([]);
      expect(findWallMeetings(pair, [], new Set(['1:1'])).cuts).toEqual([]);
    });
  });

  describe('two ends on one point', () => {
    const a = (over: Partial<JointSpine> = {}) => wall([[0, 0], [5, 0]], over);
    const b = (over: Partial<JointSpine> = {}) => wall([[5, 0], [5, 5]], over);

    it('hands back walls of one set and width as a corner, with their mitre, and cuts neither', () => {
      const { cuts, corners } = findWallMeetings([a(), b()]);
      expect(cuts).toEqual([]);
      expect(corners).toHaveLength(1);
      const [c] = corners;
      expect(c).toMatchObject({ a: 0, endA: 1, b: 1, endB: 0, x: 5, y: 0, wayA: [1, 0] });
      expect(c.wayB[1]).toBeCloseTo(-1);
      expect(c.mitre).toHaveLength(2);
      // A square corner mitres on the diagonal and runs each on half the width.
      expect(c.mitre![0].extend).toBeCloseTo(0.25);
      expect(keeps(c.mitre![0], 5.1, -0.2)).toBe(true);
      expect(keeps(c.mitre![0], 5.2, 0.1)).toBe(false);
      expect(keeps(c.mitre![1], 5.2, 0.1)).toBe(true);
      expect(keeps(c.mitre![1], 5.1, -0.2)).toBe(false);
    });

    it('cuts walls of one width and two sets on the diagonal, each keeping its own side', () => {
      const { cuts, corners } = findWallMeetings([a(), b({ setId: 'Tan' })]);
      expect(corners).toEqual([]);
      expect(cuts.map((c) => [c.spine, c.end])).toEqual([[0, 1], [1, 0]]);
      expect(cuts[0].extend).toBeCloseTo(0.25);
      expect(keeps(cuts[0], 4.9, -0.24)).toBe(true);
      expect(keeps(cuts[0], 5.1, 0.24)).toBe(false);
      expect(keeps(cuts[1], 5.1, 0.24)).toBe(true);
    });

    it('runs the thicker on to the outside corner and stops the thinner at its face', () => {
      for (const over of [{ setId: 'Tan' }, {}]) {
        const { cuts, corners } = findWallMeetings([a({ width: 0.8, ...over }), b({ width: 0.3 })]);
        expect(corners).toEqual([]);
        const thick = cuts.find((c) => c.spine === 0)!;
        const thin = cuts.find((c) => c.spine === 1)!;
        // The thicker runs on to the thinner one's outer face (x = 5.15), on its own line, and stops on it.
        expect(thick.extend).toBeCloseTo(0.15);
        expect(thick.lengthen).toBe(true);
        expect(keeps(thick, 5.14, -0.39)).toBe(true);
        expect(keeps(thick, 5.16, 0)).toBe(false);
        // The thinner stops at the thicker one's near face, y = 0.4.
        expect(thin.extend).toBe(0);
        expect(keeps(thin, 5, 0.41)).toBe(true);
        expect(keeps(thin, 5, 0.39)).toBe(false);
      }
    });

    it('hands back hand-set walls of one set and width as a corner too', () => {
      expect(findWallMeetings([a({ setId: 'Stone' }), b({ setId: 'Stone' })]).corners).toHaveLength(1);
    });

    it('leaves three ends on one point as they are, and cuts none of them on the others’ bands', () => {
      const out = findWallMeetings([a(), b({ setId: 'Tan' }), wall([[5, 0], [10, 0]], { width: 0.3 })]);
      expect(out).toEqual({ cuts: [], corners: [] });
    });

    it('leaves two ends in a door opening as they are', () => {
      expect(findWallMeetings([a(), b({ setId: 'Tan' })], [{ position: [5, 0], width: 1 }])).toEqual({ cuts: [], corners: [] });
    });
  });

  it('does no segment work for walls nowhere near one another, and box work that grows with their number, not its square', () => {
    const work = (n: number) => {
      const apart: JointSpine[] = [];
      for (let k = 0; k < n; k++) {
        const [x, y] = [(k % 20) * 10, Math.floor(k / 20) * 10];
        apart.push(wall([[x, y], [x + 5, y + 2]], { setId: k % 2 ? 'Tan' : 'Wood', width: 0.8 }));
      }
      apart.push(wall([[-50, -50], [-40, -50], [-40, -40], [-50, -40]], { closed: true, ring: true }));
      const before = { ...meetWork };
      expect(findWallMeetings(apart)).toEqual({ cuts: [], corners: [] });
      return { boxes: meetWork.boxes - before.boxes, segments: meetWork.segments - before.segments };
    };
    for (const n of [200, 800]) {
      const { boxes, segments } = work(n);
      expect(segments).toBe(0);
      // At most one other wall's segment shares an end's cell here: two ends a wall.
      expect(boxes).toBeLessThanOrEqual(2 * n);
    }
  });
});
