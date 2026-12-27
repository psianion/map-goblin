import { describe, expect, it } from 'vitest';
import { shownReach, zoneOutline } from './ReachLayer';
import { SCENE, token, tokensState } from './playTestSeat';

/** Twice the area a closed line holds, signed: a hole runs the other way round. */
const area2 = (p: number[]): number => {
  let sum = 0;
  for (let i = 0; i < p.length; i += 2) {
    const j = (i + 2) % p.length;
    sum += p[i] * p[j + 1] - p[j] * p[i + 1];
  }
  return sum;
};

describe('the reach highlight', () => {
  it('draws one line round a block, with its corners only', () => {
    const [line, ...rest] = zoneOutline([0, 0, 1, 0, 2, 0, 0, 1, 1, 1, 2, 1]);
    expect(rest).toEqual([]);
    expect(line).toHaveLength(8);
    expect(area2(line)).toBe(12);
  });

  it('draws a line round a hole, and closes where two cells meet at a corner', () => {
    const ring = [0, 0, 1, 0, 2, 0, 0, 1, 2, 1, 0, 2, 1, 2, 2, 2];
    expect(zoneOutline(ring).map(area2).sort((a, b) => a - b)).toEqual([-2, 18]);
    const corner = zoneOutline([0, 0, 1, 1]);
    expect(corner.map(area2).reduce((a, b) => a + b, 0)).toBe(4);
    expect(zoneOutline([])).toEqual([]);
  });

  it('shows the selected token’s reach only, and only on the scene on screen', () => {
    const reach = { bram: { tokenId: 'bram', near: [1, 1], far: [] } };
    const tokens = { ...tokensState([token({ id: 'bram' }), token({ id: 'ogre' })]), reach };
    expect(shownReach(tokens, SCENE, 'bram')).toBe(reach.bram);
    expect(shownReach(tokens, SCENE, 'ogre')).toBeNull();
    expect(shownReach(tokens, SCENE, null)).toBeNull();
    expect(shownReach(tokens, 'scene-2', 'bram')).toBeNull();
    expect(shownReach(tokensState([token({ id: 'bram' })]), SCENE, 'bram')).toBeNull();
  });
});
