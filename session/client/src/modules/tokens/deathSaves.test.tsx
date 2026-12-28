// The death save dots on a card: who sees them, who may press them, and what a press sends.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Token } from '@dnd/mechanics/tokens';
import { DeathSaves } from './DeathSaves';
import { BRAM, DM, YARA, def, seat, sent, token } from './playTestSeat';

afterEach(cleanup);

const nettle = (over: Partial<Token> = {}) => token({ id: 't-n', name: 'Nettle', kind: 'pc', ownerId: BRAM.identityId, hp: { current: 0, max: 9 }, ...over });
const row = () => screen.queryByTestId('death-saves');

describe('death saves on a card', () => {
  it('show at 0 hit points even with none counted, and never above it', () => {
    seat({}, DM);
    render(<DeathSaves token={nettle()} />);
    expect(screen.getAllByRole('button')).toHaveLength(6);
    expect(screen.getByTestId('death-passed').dataset.count).toBe('0');
    cleanup();
    render(<DeathSaves token={nettle({ hp: { current: 4, max: 9 } })} />);
    expect(row()).toBeNull();
    // A dead goblin is no character.
    render(<DeathSaves token={token({ hp: { current: 0, max: 7 } })} />);
    expect(row()).toBeNull();
  });

  it('a press sets the count, and one on the last filled dot takes it back, for the DM and the owner', () => {
    for (const you of [DM, BRAM]) {
      const spy = seat({}, you);
      render(<DeathSaves token={nettle({ deathSaves: { passed: 1, failed: 2 } })} />);
      fireEvent.click(screen.getByRole('button', { name: '3 passes' }));
      fireEvent.click(screen.getByRole('button', { name: '2 fails' }));
      expect(sent(spy)).toEqual([
        ['tokens', 'set-death-saves', { id: 't-n', passed: 3, failed: 2 }],
        ['tokens', 'set-death-saves', { id: 't-n', passed: 1, failed: 1 }],
      ]);
      cleanup();
    }
  });

  it('a character off the map is named by its own row', () => {
    const spy = seat({}, DM);
    render(<DeathSaves token={def({ id: 'd-n', kind: 'pc', hp: { current: 0, max: 9 } })} />);
    fireEvent.click(screen.getByRole('button', { name: '1 pass' }));
    expect(sent(spy)).toEqual([['tokens', 'set-death-saves', { defId: 'd-n', passed: 1, failed: 0 }]]);
  });

  it('another player reads them and cannot press', () => {
    seat({}, YARA);
    render(<DeathSaves token={nettle({ deathSaves: { passed: 1, failed: 2 } })} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('group', { name: '2 fails' })).toBeTruthy();
  });

  it('say Stable or Dead at three, and name each dot on focus', async () => {
    seat({}, DM);
    render(<DeathSaves token={nettle({ deathSaves: { passed: 3, failed: 0 } })} />);
    expect(row()!.textContent).toContain('Stable');
    const dot = screen.getByRole('button', { name: '2 fails' });
    await act(async () => {
      dot.focus();
      fireEvent.focus(dot);
    });
    expect((await screen.findAllByText('2 fails')).some((el) => el.getAttribute('data-slot') === 'tooltip-content')).toBe(true);
    cleanup();
    render(<DeathSaves token={nettle({ deathSaves: { passed: 3, failed: 3 } })} />);
    expect(row()!.textContent).toContain('Dead');
  });
});
