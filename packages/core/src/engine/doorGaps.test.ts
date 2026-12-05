import { describe, it, expect, vi } from 'vitest';
import type { DoorChild } from '../shared/types';
import type { ResolvedDoor } from '../shared/wallResolve';

vi.mock('../assets/packCatalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../assets/packCatalog')>()),
  isBandSet: (id: string | undefined) => id === 'GG_Cave_Ink',
}));

const { openingLines, rockGaps } = await import('./doorGaps');
const { createDungeonLayer } = await import('../store/factories');

const door = (over: Partial<DoorChild>): DoorChild => ({
  id: 'd', name: 'Door 1', childType: 'door', visible: true, wallId: 'w', position: [0, 0], angle: 0,
  width: 1, style: 'single', state: 'closed', isSecret: false, ...over,
});

describe('rockGaps', () => {
  const cut = [{ wallId: 'w', position: [0, 0] as [number, number], width: 1 }];

  it('an Opening in cave rock is a mouth', () => {
    expect(rockGaps(cut, door({ style: 'archway', bare: true }), 'GG_Cave_Ink')[0].mouth).toBe(true);
  });

  it('a door saved bare that is no archway is no mouth: it is the door its style says', () => {
    for (const style of ['single', 'double', 'portcullis', 'portal'] as const) {
      expect(rockGaps(cut, door({ style, bare: true }), 'GG_Cave_Ink')[0].mouth, style).toBeUndefined();
    }
  });
});

describe('openingLines', () => {
  const layer = createDungeonLayer('Cave', 'lv');
  const onCave = (over: Partial<DoorChild>): ResolvedDoor => ({
    door: door(over),
    wall: { id: 'w', kind: 'standalone', points: [[-2, 0], [2, 0]], wallType: 'normal', direction: 'both', color: '#000', roughness: 0, textureSetId: 'GG_Cave_Ink' },
    t: 0.5,
    position: [0, 0],
    angle: 0,
    detached: false,
  });

  it('fades the floor across an Opening in cave rock, and not across a door saved bare that is no archway', () => {
    expect(openingLines(layer, [onCave({ style: 'archway', bare: true })])).toHaveLength(1);
    expect(openingLines(layer, [onCave({ style: 'double', bare: true })])).toEqual([]);
  });
});
