// What each moment of a night is looked at from. Pure: story time asks it which moments the camera
// has to travel to, and the director flies there.

import { fogOn, toBytes, type FogState, type RegionMask, type SceneFog } from '@dnd/mechanics/fog';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import type { Beat, Rect } from '@dnd/mechanics/record/beats';
import type { Token, TokensState } from '@dnd/mechanics/tokens';

/** Cells kept around what a shot is of. */
export const AROUND = { walk: 5, door: 6, room: 2, fight: 3, down: 5, roll: 5, explored: 1 };
/** A turn also shows the combatants this close to whoever acts, cells. */
const TURN_REACH = 8;
/** The walkers may move about in this much of the frame before the camera moves again. */
export const MIDDLE = 0.6;
/** A new walk keeps the last shot when it is at least this close. */
export const CLOSE_ENOUGH = 0.75;

export type Placed = Pick<Token, 'x' | 'y'> & { id: string };

/** What a shot is chosen on: the level being shown. */
export interface ShotMap {
  explored: Rect;
  /** The tokens in the turn order. */
  fighting: ReadonlySet<string>;
}

export const around = (points: readonly { x: number; y: number; w?: number; h?: number }[], by: number): Rect | null => {
  if (points.length === 0) return null;
  const x = Math.min(...points.map((p) => p.x));
  const y = Math.min(...points.map((p) => p.y));
  const right = Math.max(...points.map((p) => p.x + (p.w ?? 0)));
  const bottom = Math.max(...points.map((p) => p.y + (p.h ?? 0)));
  return { x: x - by, y: y - by, w: right - x + by * 2, h: bottom - y + by * 2 };
};

/** What the camera shows for a moment, in cells; null holds the shot it has. */
export function shotFor(beat: Beat, tokens: readonly Placed[], map: ShotMap): Rect | null {
  const mine = tokens.filter((t) => beat.tokens.includes(t.id));
  switch (beat.kind) {
    case 'sitting':
    case 'scene':
    case 'fight-end':
      return map.explored;
    case 'walk':
    case 'level':
      return around(mine, AROUND.walk);
    case 'door':
    case 'secret-door':
      return around([...(beat.focus ? [beat.focus] : []), ...mine], AROUND.door);
    case 'reveal':
      return beat.focus ? around([beat.focus], AROUND.room) : null;
    case 'fight-start':
      return around(mine, AROUND.fight);
    case 'turn': {
      const near = tokens.filter((t) => map.fighting.has(t.id) && mine.some((m) => Math.hypot(t.x - m.x, t.y - m.y) <= TURN_REACH));
      return mine.length > 0 ? around([...mine, ...near], AROUND.fight) : null;
    }
    case 'down':
    case 'up':
      return around(mine, AROUND.down);
    case 'roll':
    case 'roll-call':
      // Whoever rolled; the DM's own rolls have nobody to show.
      return around(mine, AROUND.roll);
    default:
      // A handout, a title, a read-aloud: the card is the shot.
      return null;
  }
}

/** By the fog record's own object: every row between two sweeps shares it, and an edit asks again. */
const rects = new WeakMap<object, Rect | null>();

/** The ground cleared on a level; null when nothing is, or the scene has no fog. */
export function exploredRect(fog: SceneFog | undefined, levelId: string): Rect | null {
  const region = fog && fogOn(fog) ? fog.cleared?.[levelId] : undefined;
  if (!region) return null;
  let rect = rects.get(region);
  if (rect === undefined) rects.set(region, (rect = clearedRect(region)));
  return rect;
}

function clearedRect(region: RegionMask): Rect | null {
  const bytes = toBytes(region.bits);
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let row = 0; row < region.rows; row++) {
    for (let col = 0; col < region.cols; col++) {
      const bit = row * region.cols + col;
      if (!((bytes[bit >> 3] ?? 0) & (1 << (bit & 7)))) continue;
      left = Math.min(left, col);
      right = Math.max(right, col + 1);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row + 1);
    }
  }
  return left < right ? { x: region.minX + left, y: region.minY + top, w: right - left, h: bottom - top } : null;
}

/** The tokens in the turn order. */
export const fightingIn = (modules: Record<string, unknown>): ReadonlySet<string> =>
  new Set(((modules.initiative as InitiativeState | undefined)?.entries ?? []).flatMap((e) => (e.tokenId ? [e.tokenId] : [])));

/** With no fog the camera shows the whole map, whatever its size. */
const EVERYWHERE: Rect = { x: -1e6, y: -1e6, w: 2e6, h: 2e6 };
const inside = (p: { x: number; y: number }, r: Rect): boolean => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
/** The middle a walker may move about in, of a shot. */
const middleOf = (r: Rect): Rect => ({ x: r.x + (r.w * (1 - MIDDLE)) / 2, y: r.y + (r.h * (1 - MIDDLE)) / 2, w: r.w * MIDDLE, h: r.h * MIDDLE });

/** The table before and after a moment, as far as the camera is concerned. */
type Stage = { modules: Record<string, unknown>; activeSceneId: string | null };

/**
 * The walks and rolls the camera has to travel to: whoever they are of stands outside what the
 * moment before left in focus. `stageAt` is the table after a seq.
 */
export function travels(beats: readonly Beat[], stageAt: (seq: number) => Stage | undefined): Set<Beat> {
  const far = new Set<Beat>();
  let focus: Rect | null = null;
  let level: string | undefined;
  for (const beat of beats) {
    const before = tokensOn(stageAt(beat.seq[0] - 1) ?? stageAt(beat.seq[0]));
    const after = stageAt(beat.seq[1]);
    if (!after) continue;
    const mine = before.filter((t) => beat.tokens.includes(t.id));
    if (focus && (beat.kind === 'walk' || beat.kind === 'roll' || beat.kind === 'roll-call')) {
      const looked = focus;
      const elsewhere = (t: Token): boolean => t.levelId !== undefined && level !== undefined && t.levelId !== level;
      if (mine.some((t) => !inside(t, looked) || elsewhere(t))) far.add(beat);
    }
    const now = tokensOn(after);
    level = beat.levelId ?? now.find((t) => beat.tokens.includes(t.id))?.levelId ?? level;
    const fog = (after.modules.fog as FogState | undefined)?.byScene?.[after.activeSceneId ?? ''];
    const cleared = exploredRect(fog, level ?? Object.keys(fog?.cleared ?? {})[0] ?? '');
    const shot = shotFor(beat, now, { explored: cleared ? around([cleared], AROUND.explored)! : EVERYWHERE, fighting: fightingIn(after.modules) });
    if (!shot) continue;
    // The camera stays for a walk that keeps to the middle of a shot as close as its own.
    const held: Rect | null = focus;
    const stays =
      held !== null &&
      beat.kind === 'walk' &&
      Math.max(shot.w, shot.h) >= Math.max(held.w, held.h) * CLOSE_ENOUGH &&
      now.every((t) => !beat.tokens.includes(t.id) || inside(t, middleOf(held)));
    if (!stays) focus = shot;
  }
  return far;
}

const tokensOn = (stage: Stage | undefined): Token[] =>
  Object.values((stage?.modules.tokens as TokensState | undefined)?.byScene?.[stage?.activeSceneId ?? ''] ?? {});
