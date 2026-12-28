// The lines the reach and the walk are drawn with, as points in world units, x and y in turn: soft
// corners, dashes, a glow strip, and where the Dash label sits. Pure, so they are testable without a GPU.

/** Straight pieces in a turned corner: too many to see at any zoom the table has. */
const TURN = 8;

/** A line with its corners turned by `r`, or by half a side where one is shorter. */
export function bendLine(points: readonly number[], r: number, closed: boolean): number[] {
  const n = points.length / 2;
  const out: number[] = [];
  const add = (x: number, y: number): void => {
    const k = out.length;
    if (k === 0 || Math.hypot(x - out[k - 2], y - out[k - 1]) > 1e-6) out.push(x, y);
  };
  for (let i = 0; i < n; i++) {
    const [x, y] = [points[2 * i], points[2 * i + 1]];
    if (!closed && (i === 0 || i === n - 1)) {
      add(x, y);
      continue;
    }
    const toward = (j: number): [number, number] => {
      const [dx, dy] = [points[2 * j] - x, points[2 * j + 1] - y];
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(r, d / 2) / d;
      return [x + dx * k, y + dy * k];
    };
    const [ax, ay] = toward((i + n - 1) % n);
    const [bx, by] = toward((i + 1) % n);
    for (let s = 0; s <= TURN; s++) {
      const t = s / TURN;
      const u = 1 - t;
      add(u * u * ax + 2 * u * t * x + t * t * bx, u * u * ay + 2 * u * t * y + t * t * by);
    }
  }
  const last = out.length - 2;
  if (closed && last > 0 && Math.hypot(out[0] - out[last], out[1] - out[last + 1]) <= 1e-6) out.length = last;
  return out;
}

/** The dashes of a line, `on` long with `off` between, each with every point it passes. */
export function dashes(points: readonly number[], closed: boolean, on: number, off: number): number[][] {
  const line = closed ? [...points, points[0], points[1]] : points;
  const out: number[][] = [];
  let dash: number[] | null = [line[0], line[1]];
  let left = on;
  for (let i = 2; i < line.length; i += 2) {
    let [x, y] = [line[i - 2], line[i - 1]];
    const [ex, ey] = [line[i], line[i + 1]];
    let d = Math.hypot(ex - x, ey - y);
    while (d > left) {
      x += ((ex - x) * left) / d;
      y += ((ey - y) * left) / d;
      d -= left;
      if (dash) {
        dash.push(x, y);
        out.push(dash);
        dash = null;
        left = off;
      } else {
        dash = [x, y];
        left = on;
      }
    }
    left -= d;
    if (dash && d > 1e-9) dash.push(ex, ey);
  }
  if (dash && dash.length > 2) out.push(dash);
  return out;
}

/**
 * A closed line widened by `half` to each side, as one strip of triangles whose `v` runs 0 to 1
 * across it: under one ramp of light it glows with no step anywhere.
 */
export function glowStrip(points: readonly number[], half: number): { positions: Float32Array; uvs: Float32Array; indices: Uint32Array } {
  const n = points.length / 2;
  const positions = new Float32Array((n + 1) * 4);
  const uvs = new Float32Array((n + 1) * 4);
  const indices = new Uint32Array(n * 6);
  for (let k = 0; k <= n; k++) {
    const i = k % n;
    const [p, q] = [(i + n - 1) % n, (i + 1) % n];
    const [x, y] = [points[2 * i], points[2 * i + 1]];
    const before = Math.hypot(x - points[2 * p], y - points[2 * p + 1]) || 1;
    const after = Math.hypot(points[2 * q] - x, points[2 * q + 1] - y) || 1;
    const dx = (x - points[2 * p]) / before + (points[2 * q] - x) / after;
    const dy = (y - points[2 * p + 1]) / before + (points[2 * q + 1] - y) / after;
    const d = Math.hypot(dx, dy) || 1;
    positions.set([x + (dy / d) * half, y - (dx / d) * half, x - (dy / d) * half, y + (dx / d) * half], 4 * k);
    uvs.set([0.5, 0, 0.5, 1], 4 * k);
    if (k < n) indices.set([2 * k, 2 * k + 1, 2 * k + 2, 2 * k + 1, 2 * k + 3, 2 * k + 2], 6 * k);
  }
  return { positions, uvs, indices };
}

/**
 * Where the Dash label sits: the middle of a straight stretch of the outer line (`zoneOutline` of
 * all the ground) that the normal-speed ground does not share. The level one nearest that ground,
 * two cells long at least, else the longest there is; null when there is none.
 */
export function dashLabelSpot(outer: readonly number[][], near: readonly number[]): { x: number; y: number } | null {
  const held = new Set<string>();
  let [mx, my] = [0, 0];
  for (let i = 0; i < near.length; i += 2) {
    held.add(`${near[i]},${near[i + 1]}`);
    mx += (near[i] + 0.5) / (near.length / 2);
    my += (near[i + 1] + 0.5) / (near.length / 2);
  }
  let best: { x: number; y: number } | null = null;
  let bestScore = -Infinity;
  const offer = (x0: number, y0: number, x1: number, y1: number): void => {
    const long = Math.abs(x1 - x0) + Math.abs(y1 - y0);
    const at = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
    const level = y0 === y1 && long >= 2;
    const score = level ? 1e6 - Math.hypot(at.x - mx, at.y - my) : long;
    if (long > 0 && score > bestScore) {
      best = at;
      bestScore = score;
    }
  };
  for (const line of outer) {
    for (let i = 0; i < line.length; i += 2) {
      let [x, y] = [line[i], line[i + 1]];
      const [ex, ey] = [line[(i + 2) % line.length], line[(i + 3) % line.length]];
      const [dx, dy] = [Math.sign(ex - x), Math.sign(ey - y)];
      let [fx, fy] = [x, y];
      while (x !== ex || y !== ey) {
        // The line goes round with its ground on the right (`zoneOutline`).
        const inside = `${dx > 0 || dy < 0 ? x : x - 1},${dx > 0 || dy > 0 ? y : y - 1}`;
        if (held.has(inside)) {
          offer(fx, fy, x, y);
          [fx, fy] = [x + dx, y + dy];
        }
        x += dx;
        y += dy;
      }
      offer(fx, fy, ex, ey);
    }
  }
  return best;
}

/** The arrowhead's tip ahead of the line's end and its back behind it, and the most of a square one pixel of it may take. */
const TIP = 9;
const BACK = 4.5;
const PIXEL_MOST = 0.035;

/**
 * The walk to a token, `head` taken off its start: it ends in an arrowhead whose tip is on the
 * token's rim, `rim` from its middle. `px` is a pixel in world units; far out the arrowhead shrinks,
 * so one step still has room for it. `tail` is how near the end no dot fits beside it. No arrowhead
 * where the token covers the whole walk.
 */
export function walkTo(
  walk: readonly (readonly [number, number])[],
  head: number,
  rim: number,
  px: number,
): { points: [number, number][]; dropped: number; arrow: number[]; tail: number } {
  const k = Math.min(px, PIXEL_MOST);
  const { points, dropped } = cutLine(walk, head, rim + TIP * k);
  const tail = rim + (TIP + 2 * BACK) * k;
  if (points.length < 2) return { points, dropped, arrow: [], tail };
  const [ax, ay] = points[points.length - 1];
  const [ex, ey] = walk[walk.length - 1];
  const d = Math.hypot(ex - ax, ey - ay) || 1;
  const [ux, uy] = [((ex - ax) / d) * k, ((ey - ay) / d) * k];
  const arrow = [[TIP, 0], [-BACK, -8.5], [-1.5, 0], [-BACK, 8.5]].flatMap(([a, b]) => [ax + a * ux - b * uy, ay + a * uy + b * ux]);
  return { points, dropped, arrow, tail };
}

/** A line of points with `head` taken off its start and `tail` off its end; `dropped` points went from the start. */
export function cutLine(
  points: readonly (readonly [number, number])[],
  head: number,
  tail: number,
): { points: [number, number][]; dropped: number } {
  const cut = (line: [number, number][], by: number): number => {
    let gone = 0;
    while (by > 0 && line.length > 1) {
      const [[ax, ay], [bx, by_]] = line;
      const d = Math.hypot(bx - ax, by_ - ay);
      if (d > by) {
        line[0] = [ax + ((bx - ax) * by) / d, ay + ((by_ - ay) * by) / d];
        break;
      }
      line.shift();
      gone += 1;
      by -= d;
    }
    return gone;
  };
  const line = points.map(([x, y]): [number, number] => [x, y]);
  const dropped = cut(line, head);
  line.reverse();
  cut(line, tail);
  return { points: line.reverse(), dropped };
}
