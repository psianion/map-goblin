import { describe, expect, it } from 'vitest';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { InitiativeState } from '@dnd/mechanics/initiative';
import { createRollsModule, type RollsState } from '@dnd/mechanics/rolls';
import { triggersModule, type TriggersState } from '@dnd/mechanics/triggers';
import { ANSWER_MS, RESULT_MS, ROLLING_MS, pillOf, seatRolls, type PillInput, type PillSeat, type PillViewer } from './rollPills';

const DM: PlayerInfo = { identityId: 'dm', name: 'Deb', role: 'dm', connected: true };
const BRAM: PlayerInfo = { identityId: 'p-bram', name: 'Sam', role: 'player', connected: true };
const YARA: PlayerInfo = { identityId: 'p-yara', name: 'Ola', role: 'player', connected: true };
const SCENE = 'scene-1';

const BRAM_SEAT: PillSeat = { ids: [BRAM.identityId], dm: false };
const DM_SEAT: PillSeat = { ids: [DM.identityId], dm: true };
const VIEWERS: Record<'dm' | 'roller' | 'other', PillViewer> = {
  dm: { identityId: DM.identityId, dm: true },
  roller: { identityId: BRAM.identityId, dm: false },
  other: { identityId: YARA.identityId, dm: false },
};

/** A table whose dice come up `values`; every command runs through the real rolls module, and each viewer reads its own redacted copy. */
function table(...values: number[]) {
  let i = 0;
  const rolls = createRollsModule({ rng: () => values[i++ % values.length]! });
  const triggers = triggersModule({ prepOf: () => null, tokensOf: () => ({}), exploredOf: () => [] });
  let state: RollsState = { log: [] };
  let trig: TriggersState = { byScene: { [SCENE]: { fired: {}, armed: {}, disabled: {}, lightOverrides: {}, lightEdits: {}, prompts: [], log: [] } } };
  let initiative: InitiativeState | undefined;
  const run = (who: PlayerInfo, action: string, payload: unknown) => {
    const error = rolls.handler(action, payload, {
      campaignId: 'c',
      sessionId: 's',
      activeSceneId: SCENE,
      sender: { role: who.role, identityId: who.identityId },
      players: [DM, BRAM, YARA],
      state,
      setState: (next) => {
        state = next;
      },
      broadcast: () => {},
    });
    if (error) throw new Error(error.message);
  };
  const input = (viewer: PillViewer): PillInput => {
    const v = { role: viewer.dm ? ('dm' as const) : ('player' as const), identityId: viewer.identityId };
    return { rolls: rolls.redact!(state, v), triggers: triggers.redact!(trig, v), initiative, sceneId: SCENE };
  };
  return {
    run,
    state: () => state,
    setTriggers: (fn: (scene: TriggersState['byScene'][string]) => void) => {
      trig = structuredClone(trig);
      fn(trig.byScene[SCENE]!);
    },
    setInitiative: (next: InitiativeState) => {
      initiative = next;
    },
    /** What `seat` shows `who` at `now`, the newest roll having arrived at 1000. */
    pill: (who: keyof typeof VIEWERS, seat: PillSeat = BRAM_SEAT, now = 1000 + ROLLING_MS + 10, reduced = false) =>
      pillOf(seatRolls(input(VIEWERS[who]), seat, VIEWERS[who]), 1000, now, reduced),
  };
}

const AT = { rolling: 1000 + ROLLING_MS / 2, result: 1000 + ROLLING_MS + 10, folded: 1000 + ROLLING_MS + RESULT_MS + 10, answerFolded: 1000 + ROLLING_MS + ANSWER_MS + 10 };

describe('the roll pill, per viewer', () => {
  it('R1, R2, R12, M1: rolling, then the result, then the badge, for every viewer of a public roll', () => {
    const t = table(0.6, 0.25);
    t.run(BRAM, 'roll', { formula: '1d20+1d4+3', title: 'Stealth' });
    for (const who of ['dm', 'roller', 'other'] as const) {
      expect(t.pill(who, BRAM_SEAT, AT.rolling).pill).toEqual({ st: 'rolling', label: 'Stealth' });
      const result = t.pill(who, BRAM_SEAT, AT.result);
      expect(result.pill).toMatchObject({ st: 'result', roll: { label: 'Stealth', total: 18, formula: '1d20+1d4+3', dice: '13 + 2 + 3' } });
      expect(result.next).toBe(1000 + ROLLING_MS + RESULT_MS);
      expect(t.pill(who, BRAM_SEAT, AT.folded)).toEqual({ pill: null, badge: { total: 18, label: 'Stealth' }, next: null });
    }
    // Roll again belongs to the roller alone.
    expect(t.pill('roller').pill).toMatchObject({ roll: { again: { formula: '1d20+1d4+3', title: 'Stealth' } } });
    expect(t.pill('dm').pill).not.toMatchObject({ roll: { again: expect.anything() } });
  });

  it('R3: a natural 20 and a natural 1, as the server marked them', () => {
    const t = table(0.99, 0);
    t.run(BRAM, 'roll', { formula: '1d20' });
    expect(t.pill('other').pill).toMatchObject({ roll: { nat: 20, total: 20 } });
    t.run(BRAM, 'roll', { formula: '1d20' });
    expect(t.pill('dm').pill).toMatchObject({ roll: { nat: 1, total: 1 } });
    expect(t.pill('dm', BRAM_SEAT, AT.folded).badge).toMatchObject({ total: 1, nat: 1 });
  });

  it('R4: advantage shows the dropped d20 beside the kept one', () => {
    const t = table(0.3, 0.7);
    t.run(BRAM, 'roll', { formula: '1d20+7', adv: 'adv', title: 'Perception' });
    expect(t.pill('other').pill).toMatchObject({ roll: { total: 22, dropped: 7, dice: '15 + 7', formula: '1d20+7 (adv)' } });
  });

  it('R5: an attack from the sheet shows to hit and damage on one pill', () => {
    const t = table(0.5);
    t.run(BRAM, 'post', { source: 'dndbeyond', visibility: 'public', kind: 'attack', subject: 'Greatsword', toHit: 19, damage: [{ amount: 11, type: 'slashing' }] });
    expect(t.pill('dm').pill).toMatchObject({ roll: { label: 'Greatsword', total: 19, sub: 'To hit, 11 slashing' } });
  });

  it('R6, R7, R8, A4, M3: the DM waits, the roller is asked and then sees what they sent, another player sees none of it', () => {
    const t = table(0.6);
    t.run(DM, 'request', { targets: [BRAM.identityId], label: 'Perception check', ability: 'perception', kind: 'check', dc: 14 });
    expect(t.pill('dm').pill).toEqual({ st: 'wait', label: 'Perception check', dc: 14 });
    expect(t.pill('roller').pill).toMatchObject({ st: 'ask', ask: { kind: 'request', label: 'Perception check', dc: 14, check: 'perception', save: false } });
    expect(t.pill('roller').next).toBeNull(); // an unanswered request never folds
    expect(t.pill('other').pill).toBeNull();
    t.run(BRAM, 'roll-result', { requestId: t.state().requests![0]!.id, formula: '1d20+3' });
    expect(t.pill('dm').pill).toMatchObject({ st: 'result', roll: { total: 16, verdict: 'pass', dc: 14, label: 'Perception check', answer: true, sent: false } });
    expect(t.pill('roller').pill).toMatchObject({ st: 'result', roll: { total: 16, verdict: 'pass', sent: true } });
    expect(t.pill('roller').next).toBe(1000 + ROLLING_MS + ANSWER_MS);
    expect(t.pill('other')).toEqual({ pill: null, badge: null, next: null });
    expect(t.pill('dm', BRAM_SEAT, AT.answerFolded).pill).toBeNull();
  });

  it('R7: a fail against the DC', () => {
    const t = table(0.1);
    t.run(DM, 'request', { label: 'Dexterity save', ability: 'dexterity', kind: 'save', dc: 14 });
    t.run(BRAM, 'roll-result', { requestId: t.state().requests![0]!.id, formula: '1d20+1' });
    expect(t.pill('dm').pill).toMatchObject({ roll: { total: 4, verdict: 'fail' } });
  });

  it('R8: a trap\'s save on the roller\'s seat, its outcome for the DM and the roller, nothing for another player', () => {
    const t = table(0.5);
    t.setTriggers((scene) => {
      scene.prompts.push({ id: 'p1', triggerId: 't', kind: 'trap', targetIdentityId: BRAM.identityId, text: 'Pit trap', ability: 'dex', dc: 13, at: 5 });
    });
    expect(t.pill('roller').pill).toMatchObject({ st: 'ask', ask: { kind: 'prompt', label: 'Dexterity save', dc: 13, check: 'dex', save: true, source: 'Pit trap', dmOnly: false } });
    expect(t.pill('dm').pill).toEqual({ st: 'wait', label: 'Dexterity save', dc: 13 });
    expect(t.pill('other').pill).toBeNull();
    t.setTriggers((scene) => {
      scene.prompts = [];
      scene.log.push({ id: 'l1', at: 6, kind: 'roll-outcome', text: '', toPlayers: false, forIdentityId: BRAM.identityId, detail: { save: { total: 9, formula: '1d20+2', breakdown: '7 + 2' }, success: false, dc: 13, prompt: 'trap', ability: 'dex' } });
    });
    expect(t.pill('dm').pill).toMatchObject({ st: 'result', roll: { label: 'Dexterity save', total: 9, verdict: 'fail', sent: false } });
    expect(t.pill('roller').pill).toMatchObject({ st: 'result', roll: { total: 9, verdict: 'fail', sent: true } });
    expect(t.pill('other').pill).toBeNull();
  });

  it('an unclaimed token\'s trap lands on the DM\'s portrait, with Roll and Dismiss', () => {
    const t = table(0.5);
    t.setTriggers((scene) => {
      scene.prompts.push({ id: 'p2', triggerId: 't', kind: 'ability-check', targetIdentityId: null, text: 'Runes', ability: 'wis', dc: 10, at: 5 });
    });
    expect(t.pill('dm', DM_SEAT).pill).toMatchObject({ st: 'ask', ask: { kind: 'prompt', label: 'Wisdom check', dmOnly: true } });
    expect(t.pill('roller', DM_SEAT).pill).toBeNull();
  });

  it('R9: initiative asks the roller, the DM waits on the seat, another player sees nothing', () => {
    const t = table(0.5);
    t.setInitiative({ status: 'gathering', sceneId: SCENE, round: 0, turn: 0, log: [], entries: [{ key: 'e1', name: 'Nettle', kind: 'pc', identityId: BRAM.identityId, initiative: null }] });
    expect(t.pill('roller').pill).toEqual({ st: 'ask', ask: { kind: 'initiative', id: 'e1', label: 'Initiative' } });
    expect(t.pill('dm').pill).toEqual({ st: 'wait', label: 'Initiative' });
    expect(t.pill('other').pill).toBeNull();
    t.run(BRAM, 'roll', { formula: '1d20+2', title: 'Initiative', kind: 'initiative' });
    // The roll shows while the tracker fills; no Roll again for initiative.
    expect(t.pill('roller').pill).toMatchObject({ st: 'result', roll: { label: 'Initiative', total: 13 } });
    expect(t.pill('roller').pill).not.toMatchObject({ roll: { again: expect.anything() } });
  });

  it('R10: a roll to the DM carries a lock for the DM, and shows another player nothing', () => {
    const t = table(0.4);
    t.run(BRAM, 'roll', { formula: '1d20+1', mode: 'dm', title: 'Insight' });
    expect(t.pill('dm').pill).toMatchObject({ st: 'result', roll: { mode: 'dm', total: 10, answer: false } });
    expect(t.pill('roller').pill).toMatchObject({ st: 'result', roll: { mode: 'dm' } });
    expect(t.pill('other')).toEqual({ pill: null, badge: null, next: null });
  });

  it('R10: a blind roll shows its roller a question mark, the DM the number, another player nothing', () => {
    const t = table(0.65);
    t.run(BRAM, 'roll', { formula: '1d20+2', mode: 'blind', title: 'Stealth' });
    const mine = t.pill('roller').pill;
    expect(mine).toMatchObject({ st: 'blind', roll: { label: 'Stealth', blind: true } });
    expect(mine).not.toMatchObject({ roll: { total: expect.anything() } });
    expect(t.pill('roller', BRAM_SEAT, AT.folded).badge).toBeNull();
    expect(t.pill('dm').pill).toMatchObject({ st: 'result', roll: { total: 16, mode: 'blind' } });
    expect(t.pill('other').pill).toBeNull();
  });

  it('R11: the DM\'s own roll shows on the DM\'s portrait; GM only reaches the DM alone', () => {
    const t = table(0.5);
    t.run(DM, 'roll', { formula: '1d6+2', title: 'Scimitar' });
    for (const who of ['dm', 'roller', 'other'] as const) expect(t.pill(who, DM_SEAT).pill).toMatchObject({ st: 'result', roll: { label: 'Scimitar', total: 6 } });
    t.run(DM, 'roll', { formula: '1d20+6', mode: 'gmonly', title: 'Goblin Stealth' });
    expect(t.pill('dm', DM_SEAT).pill).toMatchObject({ roll: { label: 'Goblin Stealth', mode: 'gmonly' } });
    expect(t.pill('roller', DM_SEAT).pill).toMatchObject({ roll: { label: 'Scimitar' } });
  });

  it('a result shows over what a seat owes, which comes back once it folds', () => {
    const t = table(0.5);
    t.run(DM, 'request', { targets: [BRAM.identityId], label: 'Perception check', dc: 14 });
    t.run(BRAM, 'roll', { formula: '1d6' });
    expect(t.pill('roller').pill).toMatchObject({ st: 'result' });
    expect(t.pill('roller', BRAM_SEAT, AT.folded).pill).toMatchObject({ st: 'ask' });
  });

  it('with reduced motion there is no Rolling beat: the result is simply there', () => {
    const t = table(0.5);
    t.run(BRAM, 'roll', { formula: '1d6' });
    expect(t.pill('dm', BRAM_SEAT, 1000, true).pill).toMatchObject({ st: 'result' });
  });

  it('a roll from before the rail looked (arrived at 0) is folded already', () => {
    const t = table(0.5);
    t.run(BRAM, 'roll', { formula: '1d6' });
    const input: PillInput = { rolls: t.state(), triggers: undefined, initiative: undefined, sceneId: SCENE };
    expect(pillOf(seatRolls(input, BRAM_SEAT, VIEWERS.dm), 0, Date.now(), false).pill).toBeNull();
  });
});
