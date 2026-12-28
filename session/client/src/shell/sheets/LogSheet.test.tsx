import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { RollEvent } from '@dnd/mechanics/rolls';
import { notify } from '@dnd/ui/toast';
import { setReplaying } from '../../replay/replaying';
import { useSessionStore } from '../../session/store';
import { useTokenInteraction } from '../../modules/tokens/drag';
import { BRAM, DM, seat, sent, token, tokensState } from '../../modules/tokens/playTestSeat';
import { LogSheet } from './LogSheet';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), error: vi.fn() } }));

beforeEach(() => useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null }));
afterEach(cleanup);

const AT = 1_700_000_000_000;
const clock = (at: number): string => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

// Rows are wire data: a test may put in a field the types would refuse.
const row = (over: Record<string, unknown> = {}): RollEvent => ({
  id: 'r1',
  at: AT,
  identityId: BRAM.identityId,
  playerName: 'Aino',
  source: 'dndbeyond',
  visibility: 'public',
  characterName: 'Nettle',
  ...over,
}) as RollEvent;

const open = (log: RollEvent[], you = DM, extra: Record<string, unknown> = {}) => {
  const spy = seat({ rolls: { log }, ...extra }, you);
  render(<LogSheet />);
  return spy;
};
const line = (kind: string) => document.querySelector(`li[data-kind="${kind}"]`) as HTMLElement;

describe('a roll the table rolled (A3, B2)', () => {
  it('marks the natural die the server marked, and strikes the advantage die it dropped', () => {
    open([row({ source: 'server', characterName: undefined, title: 'Goblin attack', total: 24, formula: '1d20+4 (adv)', breakdown: '20 + 4', nat: 20, dropped: 7 })]);
    const li = screen.getByTestId('game-log').querySelector('li') as HTMLElement;
    expect(li.textContent).toContain('natural 20');
    expect(within(li).getByTestId('log-dice').textContent).toBe('1d20+4 (adv)  7 20 + 4');
    expect(within(li).getByTestId('log-dice').querySelector('s')?.textContent).toBe('7');
  });

  it('an answer to a request keeps the request\'s name and DC, with its kind', () => {
    open([row({ source: 'server', characterName: undefined, mode: 'dm', visibility: 'private', requestId: 'q1', kind: 'skill', subject: 'Perception', title: 'Perception check, DC 14', total: 9, formula: '1d20+1', breakdown: '8 + 1' })]);
    expect(line('skill').textContent).toContain('Perception check, DC 14');
    expect(within(line('skill')).getByTestId('log-dice').textContent).toBe('1d20+1  8 + 1');
  });
});

describe('a click on a line', () => {
  afterEach(() => setReplaying(false));

  it('goes to its moment in a replay, but not from a button of its own', () => {
    const jump = vi.fn();
    setReplaying(true, 0, jump);
    open([
      row({ title: 'Stealth', total: 17 }),
      row({ id: 'r2', at: AT + 5, kind: 'attack', mode: 'everyone', title: 'Longsword', damage: [{ amount: 7, type: 'piercing' }] }),
    ]);
    fireEvent.click(screen.getByText('Stealth', { exact: false }));
    expect(jump).toHaveBeenLastCalledWith(AT);
    fireEvent.click(within(line('attack')).getByRole('button', { name: /^Go to/ }));
    expect(jump).toHaveBeenLastCalledWith(AT + 5);
    fireEvent.click(within(line('attack')).getByTestId('apply-to'));
    expect(jump).toHaveBeenCalledTimes(2);
  });

  it('does nothing at a live table', () => {
    open([row({ title: 'Stealth', total: 17 })]);
    expect(screen.queryByRole('button', { name: /^Go to/ })).toBeNull();
  });
});

describe('repeated rolls', () => {
  const stealth = (id: string, s: number, total: number, over: Record<string, unknown> = {}) =>
    row({ id, at: AT + s * 1000, kind: 'skill', subject: 'Stealth', title: 'Stealth Check', formula: '1d20 + 4', breakdown: `d20 ${total - 4} +4`, total, ...over });
  const fold = () => screen.getByTestId('log-repeats');
  const lines = () => [...screen.getByTestId('game-log').children] as HTMLElement[];

  it('a run of 30 Hit Dice rolls, some on a lowest or highest face, is the first line and one ×29', () => {
    let s = 0;
    // The sheet marks the lowest and the highest face of any die, so rows carry a "natural" that is none.
    const run = Array.from({ length: 30 }, (_, i) => {
      s += 0.5 + (i % 6) * 0.5;
      const face = (i * 5) % 8 + 1;
      return row({ id: `h${i}`, at: AT + s * 1000, kind: 'hit-dice', title: 'Hit Dice', formula: '1d8 + 2', total: face + 2, ...(face === 1 ? { nat: 1 } : face === 8 ? { nat: 20 } : {}) });
    });
    open(run);
    expect(lines()).toHaveLength(2);
    expect(fold().textContent).toContain('Nettle Hit dice ×29, last 4');
    expect(fold().textContent).not.toContain('natural');
  });

  it('opens to every roll as the line it always was, the DM\'s Apply with it', () => {
    const cut = (id: string, s: number, total: number) => row({ id, at: AT + s * 1000, kind: 'attack', subject: 'Longsword', toHit: total, total, formula: '1d20 + 5', damage: [{ amount: total - 5, type: 'slashing' }] });
    open([cut('a', 0, 12), cut('b', 4, 15), cut('c', 8, 19)]);
    expect(lines()).toHaveLength(2);
    expect(fold().textContent).toContain('Nettle Longsword ×2, last 19');
    expect(screen.getAllByTestId('apply-to')).toHaveLength(1);
    fireEvent.click(within(fold()).getByRole('button'));
    expect(within(fold()).getAllByTestId('apply-to')).toHaveLength(2);
    expect(fold().textContent).toContain('15 to hit · 10 slashing');
    expect(fold().textContent).toContain('19 to hit · 14 slashing');
  });

  it('says a natural 20 or 1 folded inside', () => {
    open([stealth('a', 0, 9), stealth('b', 3, 24, { nat: 20 }), stealth('c', 6, 11)]);
    expect(fold().textContent).toContain('×2, last 11');
    expect(fold().textContent).toContain('natural 20');
  });

  it('folds through another player\'s rolls, and not when what was rolled, or who may see it, differs', () => {
    const other = { identityId: 'p-yara', playerName: 'Ola', characterName: 'Yara' };
    open([stealth('a', 0, 9), stealth('o', 1, 10, other), stealth('b', 3, 12), stealth('c', 6, 11)]);
    expect(lines()).toHaveLength(3);
    cleanup();
    open([stealth('a', 0, 9), stealth('b', 3, 12, { subject: 'Perception' }), stealth('c', 6, 11), stealth('d', 7, 11, { visibility: 'private' }), stealth('e', 8, 11)]);
    expect(lines()).toHaveLength(5);
  });

  it('never folds answers to a request, shown cards, or hit point notes', () => {
    const three = (over: Record<string, unknown>) => ['a', 'b', 'c'].map((id, i) => row({ id, at: AT + i * 1000, ...over }));
    for (const over of [
      { kind: 'skill', subject: 'Stealth', title: 'Stealth check, DC 12', total: 9, requestId: 'q1', source: 'server' },
      { kind: 'shown', card: { what: 'item', name: 'Rope', facts: [] } },
      { kind: 'sheet-hp', text: 'Nettle now reads 4/9', mode: 'gmonly' },
    ]) {
      open(three(over));
      expect(lines(), over.kind).toHaveLength(3);
      cleanup();
    }
  });
});

describe('a line the players get only from the DM', () => {
  const held = (over: Record<string, unknown> = {}) => ({ doors: { byScene: {}, log: [{ id: 'd1', at: AT, sceneId: 'scene-1', actor: 'Deb', action: 'opened', ...over }] } });

  it('carries a Send to players button for the DM, named on focus', async () => {
    const spy = open([], DM, held());
    const button = screen.getByRole('button', { name: 'Send to players' });
    fireEvent.click(button);
    expect(sent(spy)).toEqual([['doors', 'share-line', { sceneId: 'scene-1', lineId: 'd1' }]]);
    await act(async () => {
      button.focus();
      fireEvent.focus(button);
    });
    expect((await screen.findAllByText('Send to players')).some((el) => el.getAttribute('data-slot') === 'tooltip-content')).toBe(true);
  });

  it('shows a sent mark in the button’s place once sent', () => {
    open([], DM, held({ sharedAt: AT + 5 }));
    expect(screen.queryByTestId('log-send')).toBeNull();
    expect(screen.getByTestId('log-sent').textContent).toBe('sent');
  });

  it('shows a player the line alone, and no button in a replay', () => {
    open([], BRAM, held({ sharedAt: AT }));
    expect(screen.getByTestId('game-log').textContent).toContain('Deb opened a door');
    expect(screen.queryByTestId('log-sent')).toBeNull();
    cleanup();
    setReplaying(true, 0, vi.fn());
    open([], DM, held());
    expect(screen.queryByTestId('log-send')).toBeNull();
    setReplaying(false);
  });
});

describe('a log line without a kind', () => {
  it('reads exactly as it did before kinds existed', () => {
    open([row({ title: 'Stealth', total: 17, formula: '2d20kh1+5', breakdown: '12 + 5' })]);
    const li = screen.getByTestId('game-log').querySelector('li') as HTMLElement;
    expect(li.outerHTML).toBe(
      `<li class="flex gap-2 text-xs text-text-2"><time class="w-10 shrink-0 font-mono text-text-3">${clock(AT)}</time>` +
        `<span class="min-w-0 break-words"><b class="font-medium text-text not-italic">Aino (Nettle) </b>Stealth` +
        `<span class="ml-1 font-mono font-semibold text-text">17</span>` +
        `<span class="ml-1 font-mono text-text-3">2d20kh1+5 = 12 + 5</span></span></li>`,
    );
  });

  it('keeps its whisper lock and its description block, and gains no kind mark or button', () => {
    open([row({ visibility: 'private', title: 'Web', description: 'Sticky webbing.', damage: undefined })]);
    expect(screen.getByLabelText('Whisper')).toBeTruthy();
    expect(screen.getByText('Sticky webbing.').className).toContain('whitespace-pre-wrap');
    expect(screen.queryByRole('img', { name: 'Private roll' })).toBeNull();
    expect(screen.queryByTestId('apply-to')).toBeNull();
    expect(document.querySelector('[data-kind]')).toBeNull();
  });

  it('reads a row with a kind this build does not know, or a malformed one, as a plain line', () => {
    open([row({ id: 'a', kind: 'something-new', title: 'Odd', total: 3 }), row({ id: 'b', kind: 7, title: 'Worse', damage: 'lots' })]);
    expect(document.querySelector('[data-kind]')).toBeNull();
    expect(screen.getByTestId('game-log').textContent).toContain('Odd');
    expect(screen.getByTestId('game-log').textContent).toContain('Worse');
  });
});

describe('a log line with a kind', () => {
  it('puts the kind mark first, named in words, for every kind', () => {
    const kinds: [string, string][] = [
      ['skill', 'Skill check'],
      ['save', 'Saving throw'],
      ['ability', 'Ability check'],
      ['attack', 'Attack'],
      ['spell', 'Spell'],
      ['initiative', 'Initiative'],
      ['death-save', 'Death save'],
      ['hit-dice', 'Hit dice'],
      ['item', 'Item'],
      ['trait', 'Trait'],
      ['table', 'Roll table'],
      ['chat', 'Chat message'],
    ];
    open(kinds.map(([kind], i) => row({ id: `k${i}`, kind, subject: 'X', total: 10 })));
    for (const [kind, words] of kinds) expect(within(line(kind)).getByRole('img', { name: words })).toBeTruthy();
  });

  it('reads a skill, an ability check and a save by what was rolled, with the player in grey', () => {
    open([
      row({ id: 'a', kind: 'skill', subject: 'Stealth', total: 17, formula: '1d20+5', breakdown: 'd20 12 +5' }),
      row({ id: 'b', kind: 'ability', subject: 'Strength', total: 15, characterName: 'Fenwick', playerName: 'Ravi' }),
      row({ id: 'c', kind: 'save', subject: 'Constitution', total: 3, nat: 1, characterName: 'Moss', playerName: 'Jonas' }),
    ]);
    const skill = line('skill');
    expect(skill.textContent).toContain(`${clock(AT)}`);
    expect(skill.textContent).toContain('Nettle Stealth');
    expect(skill.textContent).toContain('17');
    expect(skill.textContent).toContain('d20 12 +5');
    expect(skill.textContent).not.toContain('=');
    expect(skill.textContent).toContain('Aino');
    expect(line('ability').textContent).toContain('Fenwick Strength check');
    expect(line('save').textContent).toContain('Moss Constitution save');
    expect(line('save').textContent).toContain('natural 1');
  });

  it('reads an attack by the dice it rolled, shows the formula only when there are none, and never the rules text', () => {
    open([
      row({ id: 'a', kind: 'attack', subject: 'Dagger', toHit: 19, formula: '1d20 + 4', breakdown: 'd20 15 +4', description: 'Melee Weapon Attack. Nick.' }),
      row({ id: 'b', kind: 'attack', subject: 'Dagger', damage: [{ amount: 4, type: 'piercing' }], formula: '1d4 + 2', breakdown: '1d4 2 +2' }),
      row({ id: 'c', kind: 'skill', subject: 'Stealth', total: 9, formula: '1d20 + 4' }),
    ]);
    const [hit, dmg] = Array.from(document.querySelectorAll('li[data-kind="attack"]')) as HTMLElement[];
    expect(hit.textContent).toContain('Nettle Dagger 19 to hit');
    expect(hit.textContent).toContain('d20 15 +4');
    expect(hit.textContent).not.toContain('1d20 + 4');
    expect(hit.textContent).not.toContain('Melee Weapon Attack');
    expect(dmg.textContent).toContain('Nettle Dagger 4 piercing');
    expect(dmg.textContent).toContain('1d4 2 +2');
    expect(line('skill').textContent).toContain('1d20 + 4');
  });

  it('rings a natural 20 and a natural 1 on the total, each named on hover and on focus', async () => {
    open([
      row({ id: 'a', kind: 'attack', subject: 'Shortbow', toHit: 25, nat: 20, damage: [{ amount: 13, type: 'piercing' }] }),
      row({ id: 'b', kind: 'save', subject: 'Constitution', total: 3, nat: 1 }),
    ]);
    const twenty = within(line('attack')).getByRole('img', { name: 'Natural 20' });
    expect(twenty.className).toContain('ring-ink');
    expect(twenty.textContent).toBe('25');
    expect(within(line('save')).getByRole('img', { name: 'Natural 1' }).className).toContain('ring-danger');
    await act(async () => {
      twenty.focus();
      fireEvent.focus(twenty);
    });
    expect((await screen.findAllByText('Natural 20')).some((el) => el.getAttribute('data-slot') === 'tooltip-content')).toBe(true);
  });

  it('reads an attack as to hit and damage by type, and a critical entry as critical', () => {
    open([
      row({
        kind: 'attack',
        subject: 'Shortsword',
        toHit: 22,
        damage: [
          { amount: 7, type: 'piercing' },
          { amount: 4, type: 'piercing', crit: true },
        ],
      }),
    ]);
    expect(line('attack').textContent).toContain('Nettle Shortsword 22 to hit · 7 piercing · 4 critical piercing');
  });

  it('reads a spell with its level and concentration, and a cast with no roll as casts', () => {
    open([
      row({ id: 'a', kind: 'spell', subject: 'Ice Knife', characterName: 'Willow', spell: { castAt: '1st' }, toHit: 16, damage: [{ amount: 7, type: 'piercing' }, { amount: 8, type: 'cold' }] }),
      row({ id: 'b', kind: 'spell', subject: 'Bless', characterName: 'Moss', spell: { levelSchool: '1st Level Enchantment', concentration: true } }),
      row({ id: 'c', kind: 'spell', subject: 'Fire Bolt', characterName: 'Willow', spell: { levelSchool: 'Evocation Cantrip' }, toHit: 14, damage: [{ amount: 7, type: 'fire' }] }),
    ]);
    const [ice, bless, bolt] = Array.from(document.querySelectorAll('li[data-kind="spell"]')) as HTMLElement[];
    expect(ice.textContent).toContain('Willow Ice Knife · 1st level 16 to hit · 7 piercing · 8 cold');
    expect(bless.textContent).toContain('Moss casts Bless · 1st level · concentration');
    expect(bolt.textContent).toContain('Willow Fire Bolt 14 to hit · 7 fire');
    expect(bolt.textContent).not.toContain('level');
  });

  it('reads initiative, a death save and hit dice by their kind', () => {
    open([
      row({ id: 'a', kind: 'initiative', total: 16, characterName: 'Willow' }),
      row({ id: 'b', kind: 'death-save', total: 12, characterName: 'Willow' }),
      row({ id: 'c', kind: 'death-save', total: 4, characterName: 'Moss' }),
      row({ id: 'd', kind: 'hit-dice', total: 9, characterName: 'Fenwick', damage: [{ amount: 9, healing: true }] }),
      row({ id: 'e', kind: 'death-save', total: 20, nat: 20, characterName: 'Fern' }),
      row({ id: 'f', kind: 'death-save', total: 13, nat: 1, characterName: 'Rook' }),
    ]);
    expect(screen.getByTestId('game-log').textContent).toContain('natural 20 back up at 1 HP');
    expect(screen.getByTestId('game-log').textContent).toContain('natural 1 failed twice');
    expect(line('initiative').textContent).toContain('Willow Initiative 16');
    const [pass, fail] = Array.from(document.querySelectorAll('li[data-kind="death-save"]')) as HTMLElement[];
    expect(pass.textContent).toContain('Death save 12 passed');
    expect(fail.textContent).toContain('Death save 4 failed');
    expect(line('hit-dice').textContent).toContain('Fenwick Hit dice, regains 9');
  });

  it('puts the lock in the kind’s place on a private roll, with who may see it, and keeps the kind’s words in the line', () => {
    open([row({ kind: 'skill', subject: 'Sleight of Hand', total: 19, visibility: 'private', mode: 'dm' })]);
    const li = line('skill');
    expect(within(li).getByRole('img', { name: 'Private roll' })).toBeTruthy();
    expect(within(li).queryByRole('img', { name: 'Skill check' })).toBeNull();
    expect(li.textContent).toContain('Sleight of Hand');
    expect(li.textContent).toContain('to DM');
  });

  it('shades the sheet’s hit point line and names it, without a lock, for the DM', () => {
    open([row({ kind: 'sheet-hp', mode: 'gmonly', visibility: 'private', text: "Nettle's sheet now reads 14/22, down 8" })]);
    const li = line('sheet-hp');
    expect(li.className).toContain('bg-panel-2');
    expect(within(li).getByRole('img', { name: 'Sheet hit points' })).toBeTruthy();
    expect(within(li).queryByRole('img', { name: 'Private roll' })).toBeNull();
    expect(li.textContent).toContain("Nettle's sheet now reads 14/22, down 8");
  });

  it('names a kind mark on keyboard focus with the same words as its accessible name', async () => {
    open([row({ kind: 'attack', subject: 'Longsword', toHit: 19 })]);
    const mark = within(line('attack')).getByRole('img', { name: 'Attack' });
    expect(mark.getAttribute('tabindex')).toBe('0');
    await act(async () => {
      mark.focus();
      fireEvent.focus(mark);
    });
    expect((await screen.findAllByText('Attack')).some((el) => el.getAttribute('data-slot') === 'tooltip-content')).toBe(true);
  });
});

describe('Apply to…', () => {
  const goblin = token({ id: 'g2', name: 'Goblin 2', hp: { current: 7, max: 7 } });
  const ice = row({
    id: 'ice',
    kind: 'spell',
    subject: 'Ice Knife',
    characterName: 'Willow',
    toHit: 16,
    damage: [
      { amount: 7, type: 'piercing' },
      { amount: 8, type: 'cold' },
    ],
  });
  const world = () => ({ tokens: tokensState([goblin, token({ id: 'g1', name: 'Goblin 1', hp: { current: 5, max: 5 } }), token({ id: 'st', name: 'Statue' })]) });

  it('is the DM’s alone, and only on a line that carries damage', () => {
    open([ice, row({ id: 'skill', kind: 'skill', subject: 'Stealth', total: 12 })], DM, world());
    expect(screen.getAllByTestId('apply-to')).toHaveLength(1);
    cleanup();
    open([ice], BRAM, world());
    expect(screen.queryByTestId('apply-to')).toBeNull();
  });

  it('starts on the selected token, halves one type, doubles another, and sends the total as damage', () => {
    useTokenInteraction.setState({ selectedId: 'g2', selectedIds: ['g2'] });
    const spy = open([ice], DM, world());
    fireEvent.click(screen.getByTestId('apply-to'));
    const panel = screen.getByTestId('damage-panel');
    expect(within(panel).getByTestId('apply-target').textContent).toContain('Goblin 2');
    expect(within(panel).getByTestId('apply-target').textContent).toContain('Selected on the map, 7/7 HP');
    expect(within(panel).getByTestId('apply-total').textContent).toBe('15');
    fireEvent.click(within(panel).getByTestId('apply-half-cold'));
    expect(within(panel).getByTestId('apply-total').textContent).toBe('11');
    expect(within(panel).getByTestId('apply-go').textContent).toBe('Apply 11 damage');
    fireEvent.click(within(panel).getByTestId('apply-double-piercing'));
    expect(within(panel).getByTestId('apply-total').textContent).toBe('18');
    // A second press on the same change takes it back.
    fireEvent.click(within(panel).getByTestId('apply-double-piercing'));
    expect(within(panel).getByTestId('apply-total').textContent).toBe('11');
    fireEvent.click(within(panel).getByTestId('apply-go'));
    expect(sent(spy)).toEqual([
      ['tokens', 'damage', { targets: ['g2'], amount: 11 }],
      ['rolls', 'post', { source: 'manual', mode: 'gmonly', text: "Goblin 2 takes 11 from Willow's Ice Knife, cold halved (7/7 to 0/7)" }],
    ]);
    expect(screen.queryByTestId('damage-panel')).toBeNull();
  });

  it('can be pointed at another token, and does nothing until one is chosen', () => {
    const spy = open([ice], DM, world());
    fireEvent.click(screen.getByTestId('apply-to'));
    expect((screen.getByTestId('apply-go') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('apply-target').textContent).toContain('No token chosen');
    // The picker lists the tokens that have hit points, not the statue.
    fireEvent.click(screen.getByRole('combobox'));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose a token', 'Goblin 2', 'Goblin 1']);
    const pick = screen.getByRole('option', { name: 'Goblin 1' });
    fireEvent.pointerMove(pick);
    fireEvent.mouseMove(pick);
    fireEvent.keyDown(pick, { key: 'Enter' });
    fireEvent.keyUp(pick, { key: 'Enter' });
    expect(screen.getByTestId('apply-target').textContent).toContain('Chosen, 5/5 HP');
    fireEvent.click(screen.getByTestId('apply-go'));
    expect(sent(spy)[0]).toEqual(['tokens', 'damage', { targets: ['g1'], amount: 15 }]);
  });

  it('sends a group selection as one damage command', () => {
    useTokenInteraction.setState({ selectedId: 'g1', selectedIds: ['g2', 'g1'] });
    const spy = open([ice], DM, world());
    fireEvent.click(screen.getByTestId('apply-to'));
    expect(screen.getByTestId('apply-target').textContent).toContain('2 tokens');
    fireEvent.click(screen.getByTestId('apply-go'));
    expect(sent(spy)[0]).toEqual(['tokens', 'damage', { targets: ['g2', 'g1'], amount: 15 }]);
  });

  it('sends healing as a heal, with Healing already chosen when the roll only heals', () => {
    useTokenInteraction.setState({ selectedId: 'g2', selectedIds: ['g2'] });
    const spy = open([row({ kind: 'spell', subject: 'Healing Word', characterName: 'Moss', damage: [{ amount: 6, healing: true }] })], DM, world());
    fireEvent.click(screen.getByTestId('apply-to'));
    expect(screen.queryByTestId('apply-mode-damage')).toBeNull();
    expect(screen.getByTestId('apply-heal').textContent).toBe('6');
    expect(screen.getByTestId('apply-go').textContent).toBe('Heal 6');
    fireEvent.click(screen.getByTestId('apply-go'));
    expect(sent(spy)[0]).toEqual(['tokens', 'heal', { targets: ['g2'], amount: 6 }]);
  });

  it('offers damage and healing side by side when a roll carries both', () => {
    useTokenInteraction.setState({ selectedId: 'g2', selectedIds: ['g2'] });
    const spy = open(
      [row({ kind: 'spell', subject: 'Vampiric Touch', characterName: 'Moss', damage: [{ amount: 9, type: 'necrotic' }, { amount: 4, healing: true }] })],
      DM,
      world(),
    );
    fireEvent.click(screen.getByTestId('apply-to'));
    expect(screen.getByTestId('apply-go').textContent).toBe('Apply 9 damage');
    fireEvent.click(screen.getByTestId('apply-mode-healing'));
    expect(screen.getByTestId('apply-go').textContent).toBe('Heal 4');
    fireEvent.click(screen.getByTestId('apply-go'));
    expect(sent(spy)[0]).toEqual(['tokens', 'heal', { targets: ['g2'], amount: 4 }]);
  });

  it('gives temporary hit points through the token’s hit points, never as a heal, and keeps the higher', () => {
    useTokenInteraction.setState({ selectedId: 'g2', selectedIds: ['g2'] });
    const spy = open([row({ kind: 'spell', subject: 'False Life', characterName: 'Moss', damage: [{ amount: 8, type: 'temp hp', healing: true }] })], DM, {
      tokens: tokensState([token({ id: 'g2', name: 'Goblin 2', hp: { current: 5, max: 7, temp: 3 } })]),
    });
    fireEvent.click(screen.getByTestId('apply-to'));
    expect(screen.getByTestId('apply-temp').textContent).toBe('8');
    expect(screen.queryByTestId('apply-heal')).toBeNull();
    fireEvent.click(screen.getByTestId('apply-go'));
    expect(sent(spy).filter(([, a]) => a === 'heal')).toEqual([]);
    expect(sent(spy)[0]).toEqual(['tokens', 'update', { id: 'g2', hp: { max: 7, current: 5, temp: 8 } }]);
    expect(sent(spy)[1]).toEqual(['rolls', 'post', expect.objectContaining({ mode: 'gmonly', text: "Goblin 2 gains 8 temporary hit points from Moss's False Life" })]);
  });

  it('never lowers temporary hit points a token already has', () => {
    useTokenInteraction.setState({ selectedId: 'g2', selectedIds: ['g2'] });
    const spy = open([row({ kind: 'spell', subject: 'False Life', damage: [{ amount: 4, type: 'temp hp', healing: true }] })], DM, {
      tokens: tokensState([token({ id: 'g2', name: 'Goblin 2', hp: { current: 5, max: 7, temp: 9 } })]),
    });
    fireEvent.click(screen.getByTestId('apply-to'));
    fireEvent.click(screen.getByTestId('apply-go'));
    expect(sent(spy)[0]).toEqual(['tokens', 'update', { id: 'g2', hp: { max: 7, current: 5, temp: 9 } }]);
  });

  it('closes without sending anything on Cancel', () => {
    useTokenInteraction.setState({ selectedId: 'g2', selectedIds: ['g2'] });
    const spy = open([ice], DM, world());
    fireEvent.click(screen.getByTestId('apply-to'));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('damage-panel')).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('a card shown from the sheet', () => {
  const spell = row({
    id: 'web',
    kind: 'shown',
    characterName: 'Willow',
    playerName: 'Leena',
    description: 'You conjure a mass of thick, sticky webbing.',
    card: { what: 'spell', name: 'Web', facts: ['2nd Level Conjuration', '60 feet', 'V, S, M'] },
  });
  const portrait = row({
    id: 'pic',
    kind: 'shown',
    characterName: 'Willow',
    card: { what: 'portrait', name: 'Willow', facts: [], image: 'https://www.dndbeyond.com/avatars/willow.png' },
  });

  it('lands in the log for everyone, with the facts, and the description behind one click', () => {
    open([spell], BRAM);
    const li = line('shown');
    expect(within(li).getByRole('img', { name: 'Shown card' })).toBeTruthy();
    expect(li.textContent).toContain('Willow shows a spell');
    expect(within(li).getByTestId('shown-card-name').textContent).toBe('Web');
    expect(li.textContent).toContain('2nd Level Conjuration · 60 feet · V, S, M');
    const details = li.querySelector('details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.textContent).toContain('You conjure a mass of thick, sticky webbing.');
    // The plain description block of an ordinary line is not repeated under a card.
    expect(li.querySelectorAll('.whitespace-pre-wrap')).toHaveLength(1);
  });

  it('says nothing of facts when a card has none, and each fact once with a capital when it has', () => {
    open([row({ id: 'b', kind: 'shown', card: { what: 'trait', name: 'Breath Weapon', facts: ['action', 'Action', ''] } }), row({ id: 'n', kind: 'shown', card: { what: 'trait', name: 'Darkvision', facts: [' ', ''] } })], BRAM);
    const [breath, dark] = Array.from(document.querySelectorAll('li[data-kind="shown"]')) as HTMLElement[];
    expect(within(breath).getByTestId('shown-card').textContent).toBe('Breath WeaponAction');
    expect(within(dark).getByTestId('shown-card').textContent).toBe('Darkvision');
  });

  it('shows a portrait from D&D Beyond’s own address, with no pin for a player', () => {
    open([portrait], BRAM);
    const img = screen.getByTestId('shown-card-image') as HTMLImageElement;
    expect(img.getAttribute('src')).toBe('https://www.dndbeyond.com/avatars/willow.png');
    expect(screen.getByTestId('shown-card-name').textContent).toBe('Willow');
    expect(screen.queryByTestId('shown-card-pin')).toBeNull();
    expect(line('shown').textContent).toContain('Willow shows a portrait');
  });

  it('never loads a picture from anywhere but D&D Beyond', () => {
    open([row({ kind: 'shown', card: { what: 'portrait', name: 'Eve', facts: [], image: 'https://evil.example/x.png' } })], BRAM);
    expect(screen.queryByTestId('shown-card-image')).toBeNull();
  });

  it('pins a spell card as a handout from its words and shows it to everyone, once', async () => {
    const spy = open([spell], DM);
    fireEvent.click(screen.getByTestId('shown-card-pin'));
    await waitFor(() => expect(sent(spy)).toHaveLength(2));
    const [[, upsertAction, upsert], [, showAction, show]] = sent(spy) as [string, string, Record<string, unknown>][];
    expect(upsertAction).toBe('handout-upsert');
    expect(upsert).toMatchObject({
      caption: 'Web',
      text: '2nd Level Conjuration. 60 feet. V, S, M.\n\nYou conjure a mass of thick, sticky webbing.',
      from: "From Willow's sheet",
    });
    expect(upsert).not.toHaveProperty('assetId');
    expect(showAction).toBe('show');
    expect(show).toEqual({ handoutId: upsert.id, audience: 'all', mode: 'card' });
    // Not "Pinned" until the table holds and shows the handout.
    expect(screen.getByTestId('shown-card-pin').textContent).toBe('Pin as handout');
    act(() => {
      useSessionStore.setState((s) => ({
        session: {
          ...s.session!,
          modules: {
            ...s.session!.modules,
            story: { handouts: [{ id: upsert.id, caption: 'Web' }], shown: { handoutId: upsert.id, audience: 'all', mode: 'card', shownAt: 1, dismissed: [] }, titleCard: null, journal: [] },
          },
        },
      }));
    });
    await waitFor(() => expect((screen.getByTestId('shown-card-pin') as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTestId('shown-card-pin').textContent).toBe('Pinned');
  });

  it('keeps the pin as it was, and says so, when the table refuses the handout', async () => {
    const spy = open([spell], DM);
    fireEvent.click(screen.getByTestId('shown-card-pin'));
    await waitFor(() => expect(sent(spy)).toHaveLength(2));
    act(() => {
      useSessionStore.setState({ lastError: { code: 'invalid-command', message: 'a handout needs an image or some text', at: Date.now() } });
    });
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('That handout could not be made.'));
    const pin = screen.getByTestId('shown-card-pin') as HTMLButtonElement;
    expect(pin.disabled).toBe(false);
    expect(pin.textContent).toBe('Pin as handout');
  });
});
