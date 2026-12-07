import { beforeEach, describe, expect, it } from 'vitest';
import { rememberSeat, rememberedSeat, rememberedSeats, stampSeatOpened } from './seatMemory';

const seat = (name: string) => ({ name, identityId: `id-${name}`, token: `token-${name}`, sessionId: 's1' });

beforeEach(() => localStorage.clear());

describe('seat memory', () => {
  it('lists every remembered seat, and nothing else kept beside them', () => {
    rememberSeat('c1', seat('Pim'));
    rememberSeat('c2', { ...seat('Rook'), code: 'ABC234' });
    localStorage.setItem('gg.table.seat.broken', '{not json');
    localStorage.setItem('gg.table.dm.c3', 'dm-token');
    localStorage.setItem('gg.table.sound', '{}');
    const listed = rememberedSeats().sort((a, b) => a.campaignId.localeCompare(b.campaignId));
    expect(listed).toEqual([
      { campaignId: 'c1', ...seat('Pim') },
      { campaignId: 'c2', ...seat('Rook'), code: 'ABC234' },
    ]);
  });

  it('keeps the campaign name and server, and reads seats kept before either', () => {
    rememberSeat('c1', { ...seat('Pim'), campaignName: 'Cragmaw', server: 'http://far' });
    expect(rememberedSeat('c1')).toEqual({ ...seat('Pim'), campaignName: 'Cragmaw', server: 'http://far' });
    stampSeatOpened('c1', 5);
    expect(rememberedSeat('c1')).toMatchObject({ campaignName: 'Cragmaw', server: 'http://far', lastOpenedAt: 5 });
    localStorage.setItem('gg.table.seat.c2', JSON.stringify(seat('Rook')));
    expect(rememberedSeat('c2')).toEqual(seat('Rook'));
  });

  it('lists nothing when nothing is remembered', () => {
    expect(rememberedSeats()).toEqual([]);
  });

  it('stamps when the table was entered, and reads a seat kept before stamps', () => {
    localStorage.setItem('gg.table.seat.c1', JSON.stringify(seat('Pim')));
    expect(rememberedSeat('c1')).toEqual(seat('Pim'));
    stampSeatOpened('c1', 1234);
    expect(rememberedSeat('c1')).toEqual({ ...seat('Pim'), lastOpenedAt: 1234 });
    // A campaign with no seat gets none from a stamp.
    stampSeatOpened('c9', 1234);
    expect(rememberedSeat('c9')).toBeNull();
  });
});
