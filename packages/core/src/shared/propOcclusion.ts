// Props that block light and sight ("Blocks light and sight" on the prop card) occlude as the
// four edges of their rotated footprint, or round their round footprint or painted outline, both
// directions. One flag, for light and sight alike.

import type { AnyChild, AssetChild, PathwayChild } from './types';
import { pathwayLine } from './pathway';

/** One edge of a blocking prop's footprint, in world units. */
export interface PropEdge {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Whether a child is a visible prop with "Blocks light and sight" on. */
export function blocksLightProp(child: AnyChild): child is AssetChild {
  return child.childType === 'asset' && child.visible !== false && child.blocksLight === true;
}

/** How many sides the ring of a round footprint is blocked along. */
const ROUND_SIDES = 12;

/**
 * The edges of one prop's footprint: the four of its rotated rectangle (`width × scale` by
 * `height × scale` about its centre), a ring of ROUND_SIDES round a round one (`footprintRadius`),
 * or the ring of its painted outline (`footprintPoly`), flipped, sized and turned with it.
 */
export function propEdges(prop: AssetChild): PropEdge[] {
  if (!prop.footprintRadius && prop.footprintPoly) {
    const ring = outlineRing(prop);
    return ring.map(([x1, y1], i) => {
      const [x2, y2] = ring[(i + 1) % ring.length]!;
      return { x1, y1, x2, y2 };
    });
  }
  if (prop.footprintRadius) {
    const r = prop.footprintRadius * prop.scale;
    const { x, y } = prop.position;
    const at = (k: number): [number, number] => [x + r * Math.cos((2 * Math.PI * k) / ROUND_SIDES), y + r * Math.sin((2 * Math.PI * k) / ROUND_SIDES)];
    return Array.from({ length: ROUND_SIDES }, (_, k) => {
      const [x1, y1] = at(k);
      const [x2, y2] = at(k + 1);
      return { x1, y1, x2, y2 };
    });
  }
  const hw = (prop.width * prop.scale) / 2;
  const hh = (prop.height * prop.scale) / 2;
  const c = Math.cos(prop.rotation);
  const s = Math.sin(prop.rotation);
  const { x, y } = prop.position;
  const corner = (u: number, v: number): [number, number] => [x + u * c - v * s, y + u * s + v * c];
  const pts = [corner(-hw, -hh), corner(hw, -hh), corner(hw, hh), corner(-hw, hh)];
  const edges: PropEdge[] = [];
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = pts[i]!;
    const [x2, y2] = pts[(i + 1) % 4]!;
    edges.push({ x1, y1, x2, y2 });
  }
  return edges;
}

/**
 * The ring a prop blocks along, as shares of its width and height from its centre, before flips
 * and turning: its painted outline, its round footprint, or its whole box.
 */
export function propOutlineShares(prop: AssetChild): [number, number][] {
  if (prop.footprintRadius) {
    const rx = prop.footprintRadius / prop.width;
    const ry = prop.footprintRadius / prop.height;
    return Array.from({ length: ROUND_SIDES }, (_, k) => [rx * Math.cos((2 * Math.PI * k) / ROUND_SIDES), ry * Math.sin((2 * Math.PI * k) / ROUND_SIDES)]);
  }
  if (prop.footprintPoly) return prop.footprintPoly;
  return [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]];
}

/** A prop's painted outline in world units: its shares of the prop's size, flipped, sized, turned and moved. */
function outlineRing(prop: AssetChild): [number, number][] {
  const w = prop.width * prop.scale * (prop.flipX ? -1 : 1);
  const h = prop.height * prop.scale * (prop.flipY ? -1 : 1);
  const c = Math.cos(prop.rotation);
  const s = Math.sin(prop.rotation);
  const { x, y } = prop.position;
  return (prop.footprintPoly ?? []).map(([u, v]) => {
    const px = u * w;
    const py = v * h;
    return [x + px * c - py * s, y + px * s + py * c];
  });
}

/**
 * The painted outlines, in world units, of every blocking prop among `children` that blocks on
 * one (a round footprint wins over an outline): a walk-grid cell whose centre is inside is solid.
 */
export function propOutlineRings(children: readonly AnyChild[]): [number, number][][] {
  return children.filter((c): c is AssetChild => blocksLightProp(c) && !c.footprintRadius && !!c.footprintPoly).map(outlineRing);
}

/** Whether a child is a visible path with Block light on: its line occludes, like a wall. */
function blocksLightPath(child: AnyChild): child is PathwayChild {
  return child.childType === 'pathway' && child.visible !== false && child.blocksLight === true;
}

/** A blocking path's line as segments. */
function pathEdges(path: PathwayChild): PropEdge[] {
  const line = pathwayLine(path);
  const edges: PropEdge[] = [];
  for (let i = 0; i < line.length - 1; i++) edges.push({ x1: line[i][0], y1: line[i][1], x2: line[i + 1][0], y2: line[i + 1][1] });
  return edges;
}

/**
 * The edges of every blocking prop among `children` with a round footprint or a painted outline:
 * those stop movement too. A prop with neither blocks light and sight only.
 */
export function shapedPropSegments(children: readonly AnyChild[]): PropEdge[] {
  return children.filter((c): c is AssetChild => blocksLightProp(c) && (!!c.footprintRadius || !!c.footprintPoly)).flatMap(propEdges);
}

/** Every blocking prop's edges among `children`, and every blocking path's line. */
export function propSegments(children: readonly AnyChild[]): PropEdge[] {
  const out: PropEdge[] = [];
  for (const child of children) {
    if (blocksLightProp(child)) out.push(...propEdges(child));
    else if (blocksLightPath(child)) out.push(...pathEdges(child));
  }
  return out;
}

/**
 * What the occlusion depends on, as a string: the blocking props' ids and footprints. Rides
 * into the store subscription's lighting key so moving, turning or resizing one re-sweeps.
 */
export function propOccluderKey(children: readonly AnyChild[]): string {
  const parts: string[] = [];
  for (const c of children) {
    if (blocksLightPath(c)) {
      parts.push(`${c.id}|${JSON.stringify([c.contours, c.transform, c.curve, c.smoothness])}`);
      continue;
    }
    if (!blocksLightProp(c)) continue;
    parts.push(
      `${c.id}|${c.position.x}|${c.position.y}|${c.width * c.scale}|${c.height * c.scale}|${c.rotation}|${c.flipX}|${c.flipY}|${c.footprintRadius ?? ''}|${c.footprintPoly ? c.footprintPoly.join(';') : ''}`,
    );
  }
  return parts.join(',');
}
