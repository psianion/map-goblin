// What the doors on a layer take out of its cave rock, in one place, so a floor ring's rock, a
// painted cave's rock and the floor's fade agree. On cave rock (a band set) an Opening is a mouth:
// the rock ends round it as at a carved mouth and the floor fades out across it. A whole-leaf
// door's gap reaches past its edges by its frame's posts, on every wall set, so the rock's tapered
// ends, or the wall's stones, stop against them.

import type { Polygon } from '../types/geometry';
import type { DoorChild } from '../shared/types';
import { isOpening } from '../shared/doorSpan';
import type { DungeonLayer } from '../store/types';
import { doorOpeningCuts, type ResolvedDoor, type ResolvedWall } from '../shared/wallResolve';
import { doorWallLook, edgeStyles, ringStyles } from '../shared/wallLook';
import { isBandSet } from '../assets/packCatalog';
import { doorPostDepth } from '../assets/doorKits';
import { wallMouthPiece } from '../assets/caveWallKit';
import { layerDrawStyle, layerLevelLook } from './levelLook';
import type { DoorGap } from './wallNodeRenderer';

/**
 * A door's cuts as gaps in the wall set `setId`, `wallWidth` wide: an Opening's in rock a mouth's,
 * a framed door's widened by its posts as laid (`doorPostDepth`) on every set. An Opening in rock
 * whose kit has a mouth piece its width carries that piece on its own wall's cut (the first).
 */
export function rockGaps<G extends Omit<DoorGap, 'mouth' | 'entrance'>>(cuts: G[], door: DoorChild, setId: string | undefined, wallWidth?: number): (G & { mouth?: true; entrance?: string })[] {
  if (!setId) return cuts;
  if (isOpening(door)) {
    if (!isBandSet(setId)) return cuts;
    const piece = wallMouthPiece(setId, door.width, door.piece);
    return cuts.map((c, k) => ({ ...c, mouth: true, ...(piece && k === 0 && { entrance: piece.key }) }));
  }
  const post = doorPostDepth(door, setId, wallWidth === undefined ? undefined : { width: wallWidth, isBand: isBandSet });
  return post > 0 ? cuts.map((c) => ({ ...c, width: c.width + 2 * post })) : cuts;
}

/** The look (set and width) each resolved door's wall draws with. */
function wallLooksOf(layer: DungeonLayer): (d: ResolvedDoor) => { setId?: string; width: number } {
  const level = layerLevelLook(layer);
  const style = layerDrawStyle(layer);
  const rings = ringStyles(layer, level);
  const edges = edgeStyles(layer, level);
  return (d) => doorWallLook(d, style, rings, edges);
}

/** Every gap `doors` cut in `walls`' stones and rock (`doorOpeningCuts`), shaped for the wall they are in (`rockGaps`). */
export function doorGaps(layer: DungeonLayer, doors: readonly ResolvedDoor[], walls: ResolvedWall[]): DoorGap[] {
  const lookOf = wallLooksOf(layer);
  return doors.flatMap((d) => {
    const look = lookOf(d);
    return rockGaps(doorOpeningCuts(d, walls), d.door, look.setId, look.width);
  });
}

/** The Openings on cave rock among `doors`: each the line across its span, where the floor fades out as at a carved mouth. */
export function openingLines(layer: DungeonLayer, doors: readonly ResolvedDoor[]): Polygon[] {
  const lookOf = wallLooksOf(layer);
  const out: Polygon[] = [];
  for (const d of doors) {
    if (!isOpening(d.door) || d.detached || d.door.visible === false) continue;
    const setId = lookOf(d).setId;
    if (!setId || !isBandSet(setId)) continue;
    const [ux, uy] = [Math.cos(d.angle), Math.sin(d.angle)];
    const h = d.door.width / 2;
    out.push([
      [d.position[0] - ux * h, d.position[1] - uy * h],
      [d.position[0] + ux * h, d.position[1] + uy * h],
    ]);
  }
  return out;
}

/** How far either side of its line an Opening counts as open ground for the rock's floor shadow, cells: a cave rock's reach. */
const OPENING_REACH = 0.6;

/** Each of `lines` (`openingLines`) as the region a carved mouth would leave: kept clear of the rock's floor shadow. */
export function openingRegions(lines: readonly Polygon[]): Polygon[] {
  return lines.map(([a, b]) => {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [(-(b[1] - a[1]) / L) * OPENING_REACH, ((b[0] - a[0]) / L) * OPENING_REACH];
    return [
      [a[0] + nx, a[1] + ny],
      [b[0] + nx, b[1] + ny],
      [b[0] - nx, b[1] - ny],
      [a[0] - nx, a[1] - ny],
    ];
  });
}
