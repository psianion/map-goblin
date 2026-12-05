import { describe, it, expect } from 'vitest';
import { previewMarks, previewSentence, type PreviewMarks, type PreviewPlan } from './doorPreview';
import type { ResolvedWall } from '../../shared/wallResolve';

type Pt = [number, number];

const wall = (id: string, a: Pt, b: Pt): ResolvedWall => ({
  id,
  points: [a, b],
  wallType: 'normal',
  direction: 'both',
  color: '#000',
  roughness: 0,
  kind: 'standalone',
});

/** A door on its own piece from `a` to `b`, placed `placement`. */
const onPiece = (placement: 'span' | 'free', a: Pt, b: Pt): PreviewPlan => ({
  placement,
  door: { position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], angle: Math.atan2(b[1] - a[1], b[0] - a[0]), width: Math.hypot(b[0] - a[0], b[1] - a[1]) },
  wall: { points: [a, b] },
  piece: { points: [a, b] },
  refused: null,
});

const near = (got: Pt, want: Pt) => {
  expect(got[0]).toBeCloseTo(want[0], 6);
  expect(got[1]).toBeCloseTo(want[1], 6);
};

// A corridor two cells wide, its walls on y = 6 and y = 8.
const north = wall('n', [0, 6], [20, 6]);
const south = wall('s', [0, 8], [20, 8]);

describe('previewMarks', () => {
  it('a door along a wall: its span on the wall, the wall a cell past each end, both ends joined', () => {
    const w = wall('w', [0, 5], [10, 5]);
    const m = previewMarks({ placement: 'along', door: { position: [5, 5], angle: 0, width: 2 }, wall: w, refused: null }, [w]);
    expect(m.kind).toBe('wall');
    near(m.line[0], [4, 5]);
    near(m.line[1], [6, 5]);
    expect(m.past).toHaveLength(2);
    near(m.past[0][0], [3, 5]);
    near(m.past[0][m.past[0].length - 1], [4, 5]);
    near(m.past[1][0], [6, 5]);
    near(m.past[1][m.past[1].length - 1], [7, 5]);
    expect(m.ends.map((e) => e.joined)).toEqual([true, true]);
    expect(previewSentence(m)).toBe('Door on this wall');
  });

  it('the wall past a door stops where the wall does, and follows its bend', () => {
    const w: ResolvedWall = { ...wall('w', [0, 5], [2, 5]), points: [[0, 5], [2, 5], [2, 9]] };
    const m = previewMarks({ placement: 'along', door: { position: [1, 5], angle: 0, width: 1.5 }, wall: w, refused: null }, [w]);
    near(m.past[0][0], [0, 5]);
    near(m.past[0][m.past[0].length - 1], [0.25, 5]);
    // From 1.75 along to 2.75: round the corner and a quarter down.
    near(m.past[1][0], [1.75, 5]);
    near(m.past[1][m.past[1].length - 1], [2, 5.75]);
  });

  it('a door across a cave seam fills its line: nothing past it, both ends joined', () => {
    const bridge = wall('b', [3, 2], [3, 4]);
    const m = previewMarks({ placement: 'bridge', door: { position: [3, 3], angle: Math.PI / 2, width: 2 }, wall: bridge, refused: null }, []);
    expect(m.kind).toBe('wall');
    expect(m.past).toHaveLength(0);
    expect(m.ends.map((e) => e.joined)).toEqual([true, true]);
  });

  it('a door across a passage: from wall line to wall line, both ends joined', () => {
    const m = previewMarks(onPiece('span', [10, 6.52], [10, 7.47]), [north, south]);
    expect(m.kind).toBe('passage');
    near(m.line[0], [10, 6]);
    near(m.line[1], [10, 8]);
    expect(m.ends.map((e) => e.joined)).toEqual([true, true]);
    expect(m.past).toHaveLength(0);
    expect(previewSentence(m)).toBe('Door across this passage, joined to both walls');
  });

  it('a free door with no wall within a cell: the piece, both ends open', () => {
    const m = previewMarks(onPiece('free', [10, 20], [11, 20]), [north, south]);
    expect(m.kind).toBe('free');
    near(m.line[0], [10, 20]);
    near(m.line[1], [11, 20]);
    expect(m.ends.map((e) => e.joined)).toEqual([false, false]);
    expect(previewSentence(m)).toBe('Free-standing door, no wall within a cell');
  });

  it('a free door with one wall in reach: joined there, open at the other end', () => {
    const m = previewMarks(onPiece('free', [10, 4.5], [10, 5.5]), [north]);
    expect(m.kind).toBe('free');
    near(m.line[0], [10, 4.5]);
    near(m.line[1], [10, 6]);
    expect(m.ends.map((e) => e.joined)).toEqual([false, true]);
    expect(previewSentence(m)).toBe('Free-standing door, joined to one wall');
  });

  it('kind follows the joins, not the placement: a span joined at one end is free, a free door joined at both is a passage', () => {
    expect(previewMarks(onPiece('span', [10, 4.5], [10, 5.5]), [north]).kind).toBe('free');
    expect(previewMarks(onPiece('free', [10, 6.5], [10, 7.5]), [north, south]).kind).toBe('passage');
  });

  it('a refused door keeps its marks and says why', () => {
    const w = wall('w', [0, 5], [1, 5]);
    const plan: PreviewPlan = { placement: 'along', door: { position: [0.5, 5], angle: 0, width: 2 }, wall: w, refused: 'tooWide' };
    const wide = previewMarks(plan, [w]);
    expect(wide.kind).toBe('wall');
    expect(wide.refused).toBe('tooWide');
    expect(previewSentence(wide)).toBe('Too wide for this wall');
    const overlap = previewMarks({ ...plan, refused: 'overlap' }, [w]);
    expect(previewSentence(overlap)).toBe('Overlaps another door');
  });
});

describe('previewSentence', () => {
  const marks = (kind: PreviewMarks['kind'], joined: [boolean, boolean], refused: PreviewMarks['refused'] = null): PreviewMarks => ({
    kind,
    refused,
    line: [[0, 0], [1, 0]],
    past: [],
    ends: [{ at: [0, 0], joined: joined[0] }, { at: [1, 0], joined: joined[1] }],
  });

  it('maps each kind to its sentence, a refusal first', () => {
    expect(previewSentence(marks('wall', [true, true]))).toBe('Door on this wall');
    expect(previewSentence(marks('passage', [true, true]))).toBe('Door across this passage, joined to both walls');
    expect(previewSentence(marks('free', [false, false]))).toBe('Free-standing door, no wall within a cell');
    expect(previewSentence(marks('free', [true, false]))).toBe('Free-standing door, joined to one wall');
    expect(previewSentence(marks('free', [false, true]))).toBe('Free-standing door, joined to one wall');
    expect(previewSentence(marks('wall', [true, true], 'tooWide'))).toBe('Too wide for this wall');
    expect(previewSentence(marks('wall', [true, true], 'overlap'))).toBe('Overlaps another door');
  });
});
