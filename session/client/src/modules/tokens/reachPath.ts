// The walk a token would take this turn, read off the reach the server sent (`TokenReach`): the
// squares from the turn's start to the one under the drag, the words on the tag beside it, the
// feet left, and the trail of where the token has been. Pure: the map layer and the table's tag
// and chip all read it, and no wall is known here but by the squares' own `from`.

import { SIZE_CELLS, type Token, type TokenReach, type TokenSize, type TokensState } from '@dnd/mechanics/tokens';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import type { TableState } from '@dnd/mechanics/table';
import type { Role, SessionState } from '@dnd/core/src/shared/protocol';

/** Where a token stands on a square: its middle, in world units. */
export type Spot = [number, number];

export interface GuideTag {
  big: string;
  small?: string;
  tone?: 'amber' | 'danger';
}

export interface DragGuide {
  /** Within its speed, within the Dash, or short of the pointer. */
  kind: 'near' | 'dash' | 'short';
  /** From the turn's start to the square under the token, or to the nearest it can reach. */
  walk: Spot[];
  /** How many steps of the walk are within its speed. */
  near: number;
  tag: GuideTag;
}

/** Cells across a token's place on the map: a tiny one still takes a whole square. */
export const widthOf = (size: TokenSize): number => Math.max(1, SIZE_CELLS[size] ?? 1);

const evenNudge = (size: TokenSize): number => (widthOf(size) % 2 === 0 ? 0.5 : 0);

interface Squares {
  /** Corners, x and y in turn, in step with `feet` and `from`. */
  flat: readonly number[];
  /** Those the token can stop on come first. */
  stands: number;
  place: Map<string, number>;
}

const squares = new WeakMap<TokenReach, Squares>();

function squaresOf(reach: TokenReach): Squares {
  let own = squares.get(reach);
  if (!own) {
    const flat = reach.at ?? [...reach.near, ...reach.far];
    const place = new Map<string, number>();
    for (let i = 0; i < flat.length; i += 2) place.set(`${flat[i]},${flat[i + 1]}`, i / 2);
    squares.set(reach, (own = { flat, stands: reach.stands ?? flat.length / 2, place }));
  }
  return own;
}

/** The place in the reach of the square a token at (x, y) stands on, walked-through ones too; -1 off it. */
function placeOf(reach: TokenReach, size: TokenSize, x: number, y: number): number {
  const nudge = evenNudge(size);
  return squaresOf(reach).place.get(`${Math.floor(x - nudge)},${Math.floor(y - nudge)}`) ?? -1;
}

function spotOf(reach: TokenReach, size: TokenSize, i: number): Spot {
  const { flat } = squaresOf(reach);
  const middle = 0.5 + evenNudge(size);
  return [flat[2 * i] + middle, flat[2 * i + 1] + middle];
}

/** From the start of the walk to square `i`, by the squares each is reached from. */
function chainTo(reach: TokenReach, i: number): number[] {
  const out = [i];
  while (reach.from[out[0]] !== out[0]) out.unshift(reach.from[out[0]]);
  return out;
}

/** The square nearest to (x, y) that the token can stop on; of two as near, the cheaper. */
function nearestStand(reach: TokenReach, size: TokenSize, x: number, y: number): number {
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < squaresOf(reach).stands; i++) {
    const [sx, sy] = spotOf(reach, size, i);
    const d = (sx - x) ** 2 + (sy - y) ** 2;
    if (d < bestD - 1e-9) {
      best = i;
      bestD = d;
    }
  }
  return best;
}

const feetText = (feet: number): string => `${Math.round(feet * 10) / 10}`;

/**
 * What a drag to `to` draws and says, or null where the server worked out no walk. `limited`: the
 * table holds this seat to its speed; else all of it is only a guide.
 */
export function dragGuide(reach: TokenReach, size: TokenSize, to: { x: number; y: number }, limited: boolean): DragGuide | null {
  if (reach.feet.length === 0) return null;
  const { speed, cellFeet, feet } = reach;
  const target = placeOf(reach, size, to.x, to.y);
  const held = target >= 0 && target < squaresOf(reach).stands;
  const chain = chainTo(reach, held ? target : nearestStand(reach, size, to.x, to.y));
  const walk = chain.map((i) => spotOf(reach, size, i));
  const near = Math.max(0, chain.filter((i) => feet[i] <= speed).length - 1);
  if (held) {
    const cost = feet[target];
    if (cost <= speed) return { kind: 'near', walk, near, tag: { big: `${feetText(cost)} ft`, small: `${feetText(speed - cost)} ft left` } };
    return { kind: 'dash', walk, near, tag: { big: `${feetText(cost)} ft`, small: limited ? 'Dash' : `${feetText(cost - speed)} over`, tone: 'amber' } };
  }
  // Out of reach in a straight line is too far; nearer than that, something is in the way.
  const [sx, sy] = walk[0];
  const straight = Math.round(Math.max(Math.abs(to.x - sx), Math.abs(to.y - sy)));
  const dash = `${feetText(2 * speed)} ft`;
  const tag: GuideTag =
    feet[0] + straight * cellFeet <= 2 * speed
      ? { big: 'No way there', tone: limited ? 'danger' : 'amber' }
      : limited
        ? { big: 'Too far', small: `${dash} with a Dash`, tone: 'danger' }
        : { big: `over ${dash}`, tone: 'amber' };
  return { kind: 'short', walk, near, tag };
}

/** The feet of its speed a token has left where it stands, none in the Dash; null with no walk worked out. */
export function feetLeft(reach: TokenReach, size: TokenSize, at: { x: number; y: number }): number | null {
  if (reach.feet.length === 0) return null;
  const i = placeOf(reach, size, at.x, at.y);
  return i < 0 ? 0 : Math.max(0, reach.speed - reach.feet[i]);
}

/**
 * The reach a drag goes by from its press to its drop, where the walk's start would else follow
 * the token about: any the DM moves (a player's token takes the turn's start with it, and one
 * dragged through a wall is shut off from it), or a token shut off already. Null for the rest,
 * which go by the one the table has now.
 */
export function reachHeld(reach: TokenReach | undefined, role: Role | undefined): TokenReach | null {
  return reach && (role === 'dm' || reach.cutOff) ? reach : null;
}

/** The token whose turn it is in a fight running on a scene, and the round. */
export function turnOf(session: SessionState | null, sceneId: string | null): { tokenId: string; round: number } | null {
  const fight = session?.modules?.initiative as InitiativeState | undefined;
  if (fight?.status !== 'running' || !sceneId || fight.sceneId !== sceneId) return null;
  const tokenId = fight.entries?.[fight.turn]?.tokenId;
  return tokenId ? { tokenId, round: fight.round } : null;
}

/** A token being dragged: where it is held over the map, and the pointer on the screen. */
export interface DragPoint {
  id: string;
  x: number;
  y: number;
  /** Where it was picked up. */
  from: { x: number; y: number };
  /** From the map's top left corner, in pixels. */
  pointer: { x: number; y: number };
  touch: boolean;
  /** {@link reachHeld} at the press. */
  held: TokenReach | null;
}

export interface LiveGuide {
  token: Token;
  guide: DragGuide;
  /** The table holds this seat to the speed; else nothing stops the token and all of it is a guide. */
  limited: boolean;
}

/** The walk to show for a drag, or null: not a token on its turn, or none of this seat's. */
export function liveGuide(session: SessionState | null, sceneId: string | null, role: Role | undefined, drag: DragPoint | null): LiveGuide | null {
  if (!drag || turnOf(session, sceneId)?.tokenId !== drag.id) return null;
  const tokens = session?.modules?.tokens as TokensState | undefined;
  const token = tokens?.byScene?.[sceneId!]?.[drag.id];
  const reach = drag.held ?? tokens?.reach?.[drag.id];
  if (!token || !reach) return null;
  const limited = role !== 'dm' && (session?.modules?.table as TableState | undefined)?.speedLimit === true;
  const guide = dragGuide(reach, token.size, drag, limited);
  return guide && { token, guide, limited };
}

/** Where a token has been since its turn began. */
export interface Trail {
  /** The turn it belongs to. */
  key: string;
  /** The square the turn's walk starts on. */
  start: string;
  squares: Spot[];
}

const sameSpot = (a: Spot, b: Spot): boolean => a[0] === b[0] && a[1] === b[1];

/**
 * The trail with the token now at `at`; the same one when it has not moved. A jump is filled in
 * with the walk between, a square it comes back to cuts the trail there, and another turn, or a
 * start the DM moved, begins a new one.
 */
export function nextTrail(trail: Trail | null, key: string, reach: TokenReach, size: TokenSize, at: { x: number; y: number }): Trail {
  const here: Spot = [at.x, at.y];
  const start = reach.cutOff || reach.feet.length === 0 ? (trail?.start ?? '') : `${spotOf(reach, size, 0)}`;
  if (!trail || trail.key !== key || trail.start !== start) return { key, start, squares: [here] };
  const last = trail.squares[trail.squares.length - 1];
  if (sameSpot(last, here)) return trail;
  const kept = [...trail.squares];
  for (const spot of between(reach, size, last, here)) {
    const back = kept.findIndex((s) => sameSpot(s, spot));
    if (back >= 0) kept.length = back + 1;
    else kept.push(spot);
  }
  return { ...trail, squares: kept };
}

/** The squares walked from one to the other, the first left out: straight over when they touch. */
function between(reach: TokenReach, size: TokenSize, from: Spot, to: Spot): Spot[] {
  const [a, b] = [placeOf(reach, size, ...from), placeOf(reach, size, ...to)];
  if (a < 0 || b < 0) return [to];
  const touching = Math.max(Math.abs(from[0] - to[0]), Math.abs(from[1] - to[1])) <= 1;
  if (touching && Math.abs(reach.feet[a] - reach.feet[b]) <= reach.cellFeet) return [to];
  const [back, on] = [chainTo(reach, a), chainTo(reach, b)];
  let shared = 0;
  while (shared < back.length && back[shared] === on[shared]) shared += 1;
  return [...back.slice(shared - 1, -1).reverse(), ...on.slice(shared)].map((i) => spotOf(reach, size, i));
}
