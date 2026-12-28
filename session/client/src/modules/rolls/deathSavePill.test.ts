// When the pill offers a death save: in a fight on the character's own turn, once a turn; outside
// a fight for as long as the character is at 0.
import { describe, expect, it } from 'vitest';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import type { RollEvent } from '@dnd/mechanics/rolls';
import type { Token } from '@dnd/mechanics/tokens';
import { BRAM, SCENE, def, token, tokensState } from '../tokens/playTestSeat';
import { ownCharacterOf, seatRolls, type PillInput } from './rollPills';

const nettle = def({ id: 'd-n', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId });
const onMap = (over: Partial<Token> = {}) => token({ id: 't-n', name: 'Nettle', kind: 'pc', defId: 'd-n', ownerId: BRAM.identityId, hp: { current: 0, max: 9 }, ...over });
const save = (at: number, over: Partial<RollEvent> = {}): RollEvent => ({ id: `s${at}`, at, identityId: BRAM.identityId, playerName: 'Sam', source: 'server', visibility: 'public', kind: 'death-save', total: 12, formula: '1d20', ...over });
/** A fight of the ogre and Nettle, whose turn began at 100. */
const fight = (turn: number, began = 100): InitiativeState => ({
  status: 'running',
  sceneId: SCENE,
  round: 2,
  turn,
  entries: [
    { key: 'a', name: 'Ogre', kind: 'npc', tokenId: 't-o', initiative: 15 },
    { key: 'b', name: 'Nettle', kind: 'pc', tokenId: 't-n', identityId: BRAM.identityId, initiative: 9 },
  ] as InitiativeState['entries'],
  log: [
    { id: 'l1', at: began, text: turn === 1 ? "Nettle's turn." : "Round 2 — Ogre's turn." },
    { id: 'l2', at: began + 50, text: 'Ogre is bloodied.' },
  ],
});

const seen = (who: Partial<Token>, over: Partial<PillInput> = {}, viewer = { identityId: BRAM.identityId, dm: false }) =>
  seatRolls(
    { rolls: { log: [] }, triggers: undefined, initiative: undefined, sceneId: SCENE, character: ownCharacterOf(tokensState([onMap(who)], [nettle]), SCENE, BRAM.identityId), ...over },
    { ids: [BRAM.identityId], dm: false },
    viewer,
  );
const asked = (...args: Parameters<typeof seen>) => seen(...args).ask;

describe('the death save a dying character owes', () => {
  it('outside a fight stands while it is at 0, and not once up, stable or dead', () => {
    expect(asked({})).toEqual({ kind: 'death-save', id: 'dying', label: 'Death save' });
    expect(asked({ deathSaves: { passed: 2, failed: 2 } })).toMatchObject({ kind: 'death-save' });
    expect(asked({ hp: { current: 1, max: 9 } })).toBeNull();
    expect(asked({ deathSaves: { passed: 3, failed: 0 } })).toBeNull();
    expect(asked({ deathSaves: { passed: 1, failed: 3 } })).toBeNull();
  });

  it('in a fight comes with its own turn, and goes once it has rolled that turn', () => {
    expect(asked({}, { initiative: fight(0) })).toBeNull();
    expect(asked({}, { initiative: fight(1) })).toMatchObject({ kind: 'death-save', id: '2:1' });
    expect(asked({}, { initiative: fight(1), rolls: { log: [save(90)] } })).toMatchObject({ kind: 'death-save' });
    expect(asked({}, { initiative: fight(1), rolls: { log: [save(120)] } })).toBeNull();
  });

  it('stops after a natural 20 its sheet has yet to follow', () => {
    const rolls = { log: [save(120, { total: 20, nat: 20 })] };
    expect(asked({ deathSaves: { passed: 0, failed: 0 } }, { rolls })).toBeNull();
    // Down again later, the count is gone with the hit points that came between.
    expect(asked({}, { rolls })).toMatchObject({ kind: 'death-save' });
  });

  it('is the player’s own: the DM is asked nothing', () => {
    expect(asked({}, {}, { identityId: 'dm', dm: true })).toBeNull();
  });
});

describe('a death save on the pill', () => {
  const shown = (over: Partial<RollEvent>, sheet = false) =>
    seen(sheet ? { sheet: { name: 'Nettle', id: 'k1' } } : {}, { rolls: { log: [save(1, over)] } }).last;

  it('is a pass from 10, two fails for a natural 1, and back up at 1 for a natural 20', () => {
    expect(shown({ total: 10 })).toMatchObject({ label: 'Death save', verdict: 'pass' });
    expect(shown({ total: 9 })).toMatchObject({ verdict: 'fail' });
    expect(shown({ total: 1, nat: 1 })).toMatchObject({ sub: 'Two fails' });
    expect(shown({ total: 20, nat: 20 })).toMatchObject({ sub: 'Back up at 1 HP' });
    expect(shown({ total: 20, nat: 20 }, true)).toMatchObject({ sub: 'Back up at 1 HP, set it on your sheet' });
    expect(shown({ total: 10 })?.again).toBeUndefined();
  });
});
