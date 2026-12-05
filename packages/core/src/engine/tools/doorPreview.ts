// What the Door tool's placement preview marks, besides the door's own art: the line the door
// will close, each end of it and whether that end joins a wall, and the sentence the status bar
// says. A door on its own piece closes the passage it stands across by the same rule the table
// reads (`pieceJoins`), so the preview shows that rule before the click.
//
// Pure: takes the plan the tool would place and the layer's blocking lines.

import type { DoorChild, WallSegment } from '../../shared/types';
import { pieceJoins, pieceMeets } from '../../shared/doorwayJoins';

type Pt = [number, number];

/** How far past each end of a door on a wall the wall is marked, cells. */
const WALL_PAST = 1;

/** On a wall; across a passage, both ends joined; or free-standing, joined at one end or none. */
export type PreviewKind = 'wall' | 'passage' | 'free';

/** Why a click would place nothing. */
export type DoorRefusal = 'tooWide' | 'overlap';

/** One end of the line: where it is, and whether a wall is joined there. */
export interface PreviewEnd {
  at: Pt;
  joined: boolean;
}

export interface PreviewMarks {
  kind: PreviewKind;
  refused: DoorRefusal | null;
  /** The line the door will close, end to end. */
  line: [Pt, Pt];
  /** For a door on a wall, the wall for a cell past each end, drawn fainter. */
  past: Pt[][];
  /** For a door on its own piece, each stretch from an end of the piece to the wall it joins. */
  joins: [Pt, Pt][];
  ends: [PreviewEnd, PreviewEnd];
}

/** The parts of the tool's plan the marks are read from. */
export interface PreviewPlan {
  /** Where the click puts the door (`placementAt`). */
  placement: 'along' | 'bridge' | 'span' | 'free';
  door: Pick<DoorChild, 'position' | 'angle' | 'width'>;
  wall: Pick<WallSegment, 'points'>;
  /** A door's own piece, for `span` and `free`. */
  piece?: Pick<WallSegment, 'points'>;
  refused: DoorRefusal | null;
}

/**
 * The marks for `plan`. Along a wall or across a cave's seam: the door's span on its wall, the
 * wall a cell past each end, both ends joined. On its own piece: the piece plus its joins
 * (`pieceJoins`) to `lines`, the layer's blocking lines as the table reads them
 * (`layerBlockingLines`), joined where a line is hit, open where none is in reach; a passage when
 * both ends join, else free-standing.
 */
export function previewMarks(plan: PreviewPlan, lines: readonly { points: Pt[]; sourceId: string }[]): PreviewMarks {
  if (plan.placement === 'along' || plan.placement === 'bridge' || !plan.piece) {
    const { position: c, angle, width } = plan.door;
    const h: Pt = [(Math.cos(angle) * width) / 2, (Math.sin(angle) * width) / 2];
    const a: Pt = [c[0] - h[0], c[1] - h[1]];
    const b: Pt = [c[0] + h[0], c[1] + h[1]];
    const pts = plan.wall.points as Pt[];
    const total = arcLength(pts);
    const s = arcAt(pts, c);
    const past = [
      slice(pts, Math.max(0, s - width / 2 - WALL_PAST), Math.max(0, s - width / 2)),
      slice(pts, Math.min(total, s + width / 2), Math.min(total, s + width / 2 + WALL_PAST)),
    ].filter((p): p is Pt[] => p !== null);
    return { kind: 'wall', refused: plan.refused, line: [a, b], past, joins: [], ends: [{ at: a, joined: true }, { at: b, joined: true }] };
  }
  const [a, b] = plan.piece.points as Pt[];
  const joins = pieceJoins(a, b, lines, []) ?? [null, null];
  // An end already on a wall has no stretch to it, and is joined there, at the end itself.
  const meets = pieceMeets(a, b, lines, []) ?? [null, null];
  const ends: [PreviewEnd, PreviewEnd] = [
    { at: joins[0]?.[1] ?? a, joined: meets[0] !== null },
    { at: joins[1]?.[1] ?? b, joined: meets[1] !== null },
  ];
  const kind: PreviewKind = ends[0].joined && ends[1].joined ? 'passage' : 'free';
  const stretches = joins.filter((j): j is [Pt, Pt] => j !== null);
  return { kind, refused: plan.refused, line: [ends[0].at, ends[1].at], past: [], joins: stretches, ends };
}

/** The status bar's sentence for the marks. */
export function previewSentence(marks: PreviewMarks): string {
  if (marks.refused === 'tooWide') return 'Too wide for this wall';
  if (marks.refused === 'overlap') return 'Overlaps another door';
  if (marks.kind === 'wall') return 'Door on this wall';
  if (marks.kind === 'passage') return 'Door across this passage, joined to both walls';
  return marks.ends[0].joined || marks.ends[1].joined ? 'Free-standing door, joined to one wall' : 'Free-standing door, no wall within a cell';
}

function arcLength(pts: readonly Pt[]): number {
  let total = 0;
  for (let i = 0; i + 1 < pts.length; i++) total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  return total;
}

/** How far along `pts` the point nearest `p` lies. */
function arcAt(pts: readonly Pt[], p: Pt): number {
  let best = Infinity;
  let at = 0;
  let run = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [q, r] = [pts[i], pts[i + 1]];
    const dx = r[0] - q[0];
    const dy = r[1] - q[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - q[0]) * dx + (p[1] - q[1]) * dy) / len2));
    const d = Math.hypot(q[0] + dx * t - p[0], q[1] + dy * t - p[1]);
    const len = Math.sqrt(len2);
    if (d < best) {
      best = d;
      at = run + t * len;
    }
    run += len;
  }
  return at;
}

/** The stretch of `pts` from `from` to `to` along it, or null when it has no length. */
function slice(pts: readonly Pt[], from: number, to: number): Pt[] | null {
  if (to - from < 1e-6) return null;
  const out: Pt[] = [];
  let run = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [q, r] = [pts[i], pts[i + 1]];
    const len = Math.hypot(r[0] - q[0], r[1] - q[1]);
    const at = (s: number): Pt => {
      const t = len === 0 ? 0 : (s - run) / len;
      return [q[0] + (r[0] - q[0]) * t, q[1] + (r[1] - q[1]) * t];
    };
    if (run + len >= from && run <= to) {
      if (out.length === 0) out.push(at(Math.max(from, run)));
      out.push(at(Math.min(to, run + len)));
    }
    run += len;
    if (run >= to) break;
  }
  return out.length >= 2 ? out : null;
}
