// A reach for the tests, as the server works one out: a token on an open field 40 cells square,
// with walls where a test wants them.

import { buildWalkGrid, tokensModule, type SceneVision, type Token, type TokenReach, type WalkBlocker } from '@dnd/mechanics/tokens';
import { SCENE, token, tokensState } from './playTestSeat';

interface Field {
  /** The token as it stands; its turn began on the same spot unless `start` says otherwise. */
  held?: Partial<Token>;
  start?: { x: number; y: number; spent?: number };
  walls?: WalkBlocker[];
  known?: (x: number, y: number) => boolean;
}

export function fieldReach({ held = {}, start, walls = [], known }: Field = {}): TokenReach {
  const mover = token({ id: 'nettle', name: 'Nettle', ownerId: 'p-bram', x: 20.5, y: 20.5, speed: 30, ...held });
  const grid = buildWalkGrid({ minX: 0, minY: 0, maxX: 40, maxY: 40 }, () => true, walls);
  const scene: SceneVision = {
    roomAt: () => null,
    known: () => true,
    walkGround: () => ({ grid, known: (i) => known?.(i % 40, Math.floor(i / 40)) ?? true, knownKey: 'k', cellFeet: 5 }),
  };
  const module = tokensModule(() => scene, undefined, undefined, undefined, () => ({ turnTokenId: mover.id, tokenIds: new Set([mover.id]) }));
  const state = {
    ...tokensState([mover]),
    turnStart: { [SCENE]: { tokenId: mover.id, x: start?.x ?? mover.x, y: start?.y ?? mover.y, spent: start?.spent ?? 0 } },
  };
  return module.redact!(state, { role: mover.ownerId ? 'player' : 'dm', identityId: mover.ownerId ?? '' }).reach![mover.id];
}
