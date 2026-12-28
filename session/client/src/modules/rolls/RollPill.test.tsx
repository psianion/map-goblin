import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useSessionStore } from '../../session/store';
import { BRAM, DM, SCENE, def, seat, sent, tokensState } from '../tokens/playTestSeat';
import { RollBadge, RollPill } from './RollPill';
import type { Pill, ShownRoll } from './rollPills';

afterEach(() => {
  cleanup();
  useDetectedSheet.setState({ connected: false });
});

const roll = (over: Partial<ShownRoll> = {}): ShownRoll => ({
  id: 'r1',
  label: 'Stealth',
  total: 23,
  formula: '1d20+11',
  dice: '12 + 11',
  mode: 'public',
  blind: false,
  answer: false,
  sent: false,
  hold: 6000,
  ...over,
});

const pill = () => screen.getByTestId('roll-pill');

/** The words an icon-only control or mark shows as its tooltip, on keyboard focus. */
async function tipOf(el: HTMLElement): Promise<string | undefined> {
  await act(async () => {
    el.focus();
    fireEvent.focus(el);
  });
  const tips = document.querySelectorAll('[data-slot="tooltip-content"]');
  return tips[tips.length - 1]?.textContent ?? undefined;
}

describe('every state of the roll pill', () => {
  it('R1: rolling', () => {
    render(<RollPill pill={{ st: 'rolling', label: 'Stealth' }} d={60} />);
    expect(pill().dataset.state).toBe('rolling');
    expect(pill().textContent).toContain('Rolling');
    expect(pill().textContent).toContain('Stealth');
  });

  it('R2, R3: the result, its formula over its dice, and the natural die marked', () => {
    render(<RollPill pill={{ st: 'result', roll: roll({ nat: 20 }) }} d={60} />);
    expect(screen.getByTestId('pill-total').textContent).toBe('23');
    expect(screen.getByTestId('pill-total').dataset.nat).toBe('20');
    expect(screen.getByTestId('pill-dice').textContent).toBe('1d20+1112 + 11');
    expect(pill().textContent).toContain('Natural 20');
  });

  it('R4: the dropped advantage die struck through before the dice', () => {
    render(<RollPill pill={{ st: 'result', roll: roll({ formula: '1d20+7 (adv)', dropped: 8, dice: '15 + 7' }) }} d={60} />);
    const struck = screen.getByTestId('pill-dice').querySelector('s')!;
    expect(struck.textContent).toBe('8');
    expect(screen.getByTestId('pill-dice').textContent).toContain('8 15 + 7');
  });

  it('R5: to hit and damage on one pill', () => {
    render(<RollPill pill={{ st: 'result', roll: roll({ label: 'Greatsword', total: 19, sub: 'To hit, 11 slashing' }) }} d={60} />);
    expect(pill().textContent).toContain('To hit, 11 slashing');
  });

  it('R6: the DM sees a seat still owes a roll', () => {
    render(<RollPill pill={{ st: 'wait', label: 'Perception check', dc: 14 }} d={60} />);
    expect(pill().textContent).toContain('Perception check');
    expect(pill().textContent).toContain('Roll requested, DC 14');
  });

  it('R7, A4: Pass or Fail against the DC, and the roller\'s own answer says it went to the DM', () => {
    render(<RollPill pill={{ st: 'result', roll: roll({ answer: true, verdict: 'fail', dc: 14, total: 9, sent: true }) }} d={46} />);
    expect(screen.getByTestId('pill-verdict').textContent).toBe('Fail, DC 14');
    expect(pill().textContent).toContain('Sent to the DM');
  });

  it('R10: a lock for a roll to the DM, a mark for a blind one, a question mark for the blind roller', () => {
    render(<RollPill pill={{ st: 'result', roll: roll({ mode: 'dm' }) }} d={60} />);
    expect(screen.getByTestId('pill-private').textContent).toBe('To DM');
    cleanup();
    render(<RollPill pill={{ st: 'result', roll: roll({ mode: 'blind' }) }} d={60} />);
    expect(screen.getByTestId('pill-private').textContent).toBe('Blind');
    cleanup();
    render(<RollPill pill={{ st: 'blind', roll: roll({ total: undefined, blind: true, mode: 'blind' }) }} d={46} />);
    expect(pill().textContent).toContain('Blind: only the DM sees it');
    expect(screen.queryByTestId('pill-total')).toBeNull();
  });

  it('R2: Roll again rolls the same formula with the same privacy', () => {
    const spy = seat({}, BRAM);
    render(<RollPill pill={{ st: 'result', roll: roll({ mode: 'dm', again: { formula: '1d20+11', title: 'Stealth' } }) }} d={46} />);
    fireEvent.click(screen.getByTestId('pill-again'));
    expect(sent(spy)).toEqual([['rolls', 'roll', { formula: '1d20+11', mode: 'dm', title: 'Stealth' }]]);
  });

  it('a roll that waits for the link', () => {
    render(<RollPill pill={{ st: 'unsent', label: 'Stealth' }} d={46} />);
    expect(pill().textContent).toContain('Stealth');
    expect(pill().textContent).toContain('Not sent yet');
  });

  it('R12: the badge on the portrait', () => {
    render(<RollBadge badge={{ total: 23, label: 'Stealth' }} />);
    expect(screen.getByTestId('rail-badge').textContent).toBe('23');
  });
});

describe('your own request on your pill', () => {
  const nettle = def({ id: 'd-n', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId, sheet: { name: 'Nettle', id: 'k1', stats: { abilities: { wis: { score: 14, mod: 2 }, dex: { score: 14, mod: 2 } }, seen: { skills: { perception: 7 } } } } });
  const request: Pill = { st: 'ask', ask: { kind: 'request', id: 'q1', label: 'Perception check', dc: 14, check: 'perception', save: false } };

  it('R8, C2: Roll with the bonus the sheet showed, in one press', () => {
    const spy = seat({ tokens: tokensState([], [nettle]) }, BRAM);
    render(<RollPill pill={request} d={46} />);
    expect(screen.getByTestId('pill-ask-title').textContent).toBe('Perception check, DC 14');
    expect(screen.getByTestId('pill-roll').textContent).toBe('Roll +7');
    fireEvent.click(screen.getByTestId('pill-roll'));
    expect(sent(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q1', formula: '1d20+7' }]]);
  });

  it('R8: the arrow unfolds the bonus and advantage in place, and they go with the roll', () => {
    const spy = seat({ tokens: tokensState([], [nettle]) }, BRAM);
    render(<RollPill pill={request} d={46} />);
    expect(screen.getByTestId('pill-more').dataset.open).toBeUndefined();
    fireEvent.click(screen.getByTestId('pill-unfold'));
    expect(screen.getByTestId('pill-more').dataset.open).toBe('true');
    expect(screen.getByTestId('pill-unfold').getAttribute('aria-expanded')).toBe('true');
    // In the pill, not a second card or a dialog.
    expect(pill().contains(screen.getByTestId('pill-more'))).toBe(true);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pill().textContent).toContain('Seen in your rolls');
    fireEvent.change(screen.getByTestId('pill-bonus'), { target: { value: '+4' } });
    fireEvent.click(screen.getByTestId('pill-adv'));
    fireEvent.click(screen.getByTestId('pill-roll'));
    // The typed bonus is kept for this character and this check.
    expect(sent(spy)).toEqual([
      ['rolls', 'roll-result', { requestId: 'q1', formula: '1d20+4', adv: 'adv' }],
      ['tokens', 'pc-set-bonus', { key: 'skill:perception', bonus: 4 }],
    ]);
  });

  it('D5: says the sheet can answer when the seat is linked and Beyond20 is connected', () => {
    seat({ tokens: tokensState([], [nettle]) }, BRAM);
    useDetectedSheet.setState({ connected: true });
    render(<RollPill pill={request} d={46} />);
    expect(screen.getByTestId('pill-ask-source').textContent).toBe('Roll here or on your sheet');
    cleanup();
    useDetectedSheet.setState({ connected: false });
    render(<RollPill pill={request} d={46} />);
    expect(screen.getByTestId('pill-ask-source').textContent).toBe('The DM asks');
  });

  it('a trap\'s save rolls through the trap, with the ability modifier', () => {
    const spy = seat({ tokens: tokensState([], [nettle]) }, BRAM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'prompt', id: 'p1', label: 'Dexterity save', dc: 13, check: 'dex', save: true, source: 'Pit trap', dmOnly: false } }} d={46} />);
    expect(screen.getByTestId('pill-ask-source').textContent).toBe('Pit trap');
    fireEvent.click(screen.getByTestId('pill-roll'));
    expect(sent(spy)).toEqual([['triggers', 'roll-prompt', { sceneId: SCENE, promptId: 'p1', modifier: 2 }]]);
  });

  describe('a bonus the linked sheet has not shown yet', () => {
    const athletics: Pill = { st: 'ask', ask: { kind: 'request', id: 'q3', label: 'Athletics check', dc: 12, check: 'athletics', save: false } };
    const weak = def({ id: 'd-n', name: 'Nettle', kind: 'pc', ownerIdentityId: BRAM.identityId, sheet: { name: 'Nettle', id: 'k1', stats: { abilities: { str: { score: 8, mod: -1 } } } } });
    const button = () => screen.getByTestId('pill-roll');

    it('leads with the sheet, and rolls here in one press with the guess', async () => {
      const spy = seat({ tokens: tokensState([], [weak]) }, BRAM);
      useDetectedSheet.setState({ connected: true });
      render(<RollPill pill={athletics} d={46} />);
      expect(screen.getByTestId('pill-ask-source').textContent).toBe('Roll on your sheet');
      expect(button().textContent).toBe('Roll here −1?');
      expect(await tipOf(button())).toBe('Not seen on your sheet yet');
      fireEvent.click(screen.getByTestId('pill-unfold'));
      expect(screen.getByTestId('pill-more').textContent).toContain('Not seen on your sheet yet');
      fireEvent.click(button());
      expect(sent(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q3', formula: '1d20-1' }]]);
    });

    it('does not send the player to a sheet this browser does not hear', () => {
      seat({ tokens: tokensState([], [weak]) }, BRAM);
      render(<RollPill pill={athletics} d={46} />);
      expect(screen.getByTestId('pill-ask-source').textContent).toBe('The DM asks');
      expect(button().textContent).toBe('Roll −1?');
    });

    it('is no guess once typed, nor for a character with no sheet', () => {
      seat({ tokens: tokensState([], [{ ...weak, bonuses: { 'skill:athletics': 3 } }]) }, BRAM);
      useDetectedSheet.setState({ connected: true });
      render(<RollPill pill={athletics} d={46} />);
      expect(button().textContent).toBe('Roll +3');
      fireEvent.click(screen.getByTestId('pill-unfold'));
      expect(screen.getByTestId('pill-more').textContent).toContain('You typed this');
      cleanup();
      seat({ tokens: tokensState([], [{ ...weak, sheet: undefined }]) }, BRAM);
      render(<RollPill pill={athletics} d={46} />);
      expect(button().textContent).toBe('Roll +0');
    });

    it('says how the sheet called the proficiency it has seen', () => {
      seat({ tokens: tokensState([], [{ ...weak, sheet: { name: 'Nettle', id: 'k1', stats: { seen: { skills: { athletics: 8 }, proficiencies: { athletics: 'Expertise' } } } } }]) }, BRAM);
      render(<RollPill pill={athletics} d={46} />);
      expect(button().textContent).toBe('Roll +8');
      expect(screen.getByTestId('pill-more').textContent).toContain('Seen in your rolls · Expertise');
    });
  });

  it('a save the starting class is proficient in adds the proficiency bonus, as a guess', () => {
    const druid = def({ id: 'd-r', name: 'Rowan', kind: 'pc', ownerIdentityId: BRAM.identityId, sheet: { name: 'Rowan', id: 'k2', classes: [{ name: 'Druid', level: 5 }], stats: { abilities: { wis: { score: 20, mod: 5 } }, proficiency: 3 } } });
    const spy = seat({ tokens: tokensState([], [druid]) }, BRAM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'request', id: 'q2', label: 'Wisdom save', check: 'wisdom', save: true } }} d={46} />);
    expect(screen.getByTestId('pill-roll').textContent).toBe('Roll +8?');
    fireEvent.click(screen.getByTestId('pill-roll'));
    expect(sent(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q2', formula: '1d20+8' }]]);
  });

  it('an answer that could not go out says so, can be pressed again, and is sent once', () => {
    const spy = seat({ tokens: tokensState([], [nettle]) }, BRAM);
    const { client } = useSessionStore.getState();
    const send = vi.spyOn(client!, 'send').mockReturnValue(false);
    useSessionStore.setState({ connection: 'reconnecting' });
    render(<RollPill pill={request} d={46} />);
    const button = () => screen.getByTestId('pill-roll') as HTMLButtonElement;
    fireEvent.click(button());
    expect(screen.getByTestId('pill-ask-source').textContent).toBe('Not sent yet');
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    send.mockRestore();
    act(() => useSessionStore.setState((s) => ({ connection: 'open', reconnects: s.reconnects + 1 })));
    expect(sent(spy)).toEqual([['rolls', 'roll-result', { requestId: 'q1', formula: '1d20+7' }]]);
    expect(button().disabled).toBe(true);
    expect(screen.getByTestId('pill-ask-source').textContent).toBe('The DM asks');
  });

  it('a death save is one plain press: no bonus, nothing to unfold, rolled in the open', () => {
    const spy = seat({ tokens: tokensState([], [nettle]) }, BRAM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'death-save', id: 'dying', label: 'Death save' } }} d={46} />);
    expect(screen.getByTestId('pill-ask-title').textContent).toBe('Death save');
    expect(screen.getByTestId('pill-ask-source').textContent).toBe('10 or more is a pass');
    expect(screen.getByTestId('pill-roll').textContent!.trim()).toBe('Roll');
    expect(screen.queryByTestId('pill-unfold')).toBeNull();
    expect(screen.queryByTestId('pill-more')).toBeNull();
    fireEvent.click(screen.getByTestId('pill-roll'));
    expect(sent(spy)).toEqual([['rolls', 'roll', { formula: '1d20', mode: 'public', title: 'Death save', kind: 'death-save', characterName: 'Nettle' }]]);
  });

  it('R9: initiative rolls on the server as Initiative', () => {
    const spy = seat({ tokens: tokensState([], [nettle]), rolls: { log: [] } }, BRAM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'initiative', id: 'e1', label: 'Initiative' } }} d={46} />);
    expect(screen.getByTestId('pill-ask-title').textContent).toBe('Roll initiative');
    fireEvent.click(screen.getByTestId('pill-roll'));
    expect(sent(spy)).toEqual([['rolls', 'roll', { formula: '1d20+2', mode: 'public', title: 'Initiative', kind: 'initiative' }]]);
  });

  it('an unclaimed token\'s check on the DM\'s portrait: Roll and Dismiss', () => {
    const spy = seat({}, DM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'prompt', id: 'p2', label: 'Wisdom check', dc: 10, check: 'wis', save: false, source: 'Runes', dmOnly: true } }} d={60} />);
    fireEvent.click(screen.getByTestId('pill-dismiss'));
    expect(sent(spy)).toEqual([['triggers', 'dismiss-prompt', { sceneId: SCENE, promptId: 'p2' }]]);
  });
});

describe('tooltips on the icon-only marks', () => {
  it('name the unfold arrow, Roll again, Dismiss and the tile', async () => {
    seat({}, BRAM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'request', id: 'q1', label: 'Perception check', check: 'perception', save: false } }} d={46} />);
    expect(await tipOf(screen.getByTestId('pill-unfold'))).toBe('Bonus and advantage');
    cleanup();
    render(<RollPill pill={{ st: 'result', roll: roll({ again: { formula: '1d20+11' } }) }} d={46} />);
    expect(await tipOf(screen.getByTestId('pill-again'))).toBe('Roll again');
    expect(await tipOf(screen.getByRole('img', { name: 'Total 23' }))).toBe('Total 23');
    cleanup();
    seat({}, DM);
    render(<RollPill pill={{ st: 'ask', ask: { kind: 'prompt', id: 'p2', label: 'Wisdom check', check: 'wis', save: false, source: 'Runes', dmOnly: true } }} d={60} />);
    expect(await tipOf(screen.getByTestId('pill-dismiss'))).toBe('Dismiss');
  });

  it('the lock of a private roll is said in words beside it', () => {
    render(<RollPill pill={{ st: 'result', roll: roll({ mode: 'gmonly' }) }} d={60} />);
    expect(screen.getByTestId('pill-private').textContent).toBe('GM only');
  });
});

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), error: vi.fn() } }));
