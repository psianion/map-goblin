import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@dnd/ui/toast', () => ({ notify: { info: vi.fn(), warning: vi.fn(), subtle: vi.fn(), success: vi.fn(), error: vi.fn() } }));

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useStore } from '@/store/store';
import { undoManager } from '@/store/undoManager';
import type { DungeonLayer } from '@/store/types';
import { RoomsSheet } from './RoomsSheet';

const st = () => useStore.getState();
const sq = (x0: number, x1: number): [number, number][] => [[x0, 0], [x1, 0], [x1, 4], [x0, 4]];
const layer = () => st().layers.find((x): x is DungeonLayer => x.type === 'dungeon')!;
const rows = () => screen.queryAllByTestId('rooms-row');

beforeEach(() => {
  undoManager.clear();
  st().resetToDefault();
  st().setRooms(layer().id, [
    { id: 'r1', name: 'Hall', number: 1, anchor: [2, 2], face: sq(0, 4) },
    { id: 'r2', name: 'Store', number: 2, anchor: [6, 2], face: sq(4, 8) },
  ]);
  st().setRoomsSheetOpen(true);
});

afterEach(cleanup);

describe('the Rooms sheet', () => {
  it('with two rooms selected the footer bar shows, and Merge leaves one row', () => {
    render(<RoomsSheet />);
    expect(screen.queryByTestId('rooms-selection-bar')).toBeNull();
    act(() => st().setSelectedIds(['r1', 'r2']));
    expect(screen.getByTestId('rooms-selection-bar').textContent).toContain('2 selected');
    const merge = screen.getByTestId('rooms-merge');
    expect(merge.getAttribute('data-tip')).toBe('Merge into Hall');
    fireEvent.click(merge);
    expect(rows()).toHaveLength(1);
    expect(st().selection.selectedIds).toEqual(['r1']);
  });

  it('Delete on a focused row removes it', () => {
    render(<RoomsSheet />);
    const row = rows().find((r) => r.getAttribute('data-room-id') === 'r2')!;
    row.focus();
    fireEvent.keyDown(row, { key: 'Delete' });
    expect(rows().map((r) => r.getAttribute('data-room-id'))).toEqual(['r1']);
  });

  it('the row menu selects the row and lists Delete room', () => {
    render(<RoomsSheet />);
    fireEvent.contextMenu(rows()[0]);
    expect(st().selection.selectedIds).toEqual(['r1']);
    expect(screen.getByText('Delete room')).toBeTruthy();
  });
});
