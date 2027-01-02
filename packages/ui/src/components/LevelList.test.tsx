import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LevelList } from './LevelList';

const levels = [
  { id: '3', label: 'L3 Attic' },
  { id: '2', label: 'L2 Cellars' },
  { id: '1', label: 'L1 Ground' },
];

describe('LevelList', () => {
  it('draws mono rows, radius 4, the current one panel-3, and reports a pick', () => {
    const onValueChange = vi.fn();
    render(<LevelList levels={levels} value="2" onValueChange={onValueChange} />);
    const current = screen.getByRole('button', { name: 'L2 Cellars' });
    expect(current.getAttribute('aria-pressed')).toBe('true');
    for (const c of ['rounded-key', 'font-mono', 'text-[10px]', 'px-1.5', 'py-0.5', 'data-[active]:bg-panel-3'])
      expect(current.className.split(' ')).toContain(c);
    expect(screen.getByRole('button', { name: 'L3 Attic' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'L1 Ground' }));
    expect(onValueChange).toHaveBeenCalledWith('1');
  });

  it('scrolls past three rows, and stops a long name at 140 with the whole of it in a tip', () => {
    const long = { id: '4', label: 'L4 Upper gallery of the drowned saints' };
    const { container } = render(<LevelList levels={[long, ...levels]} value="4" onValueChange={() => {}} />);
    for (const c of ['max-h-[61px]', 'overflow-y-auto']) expect(container.firstElementChild!.className.split(' ')).toContain(c);
    const row = screen.getByRole('button', { name: long.label });
    expect(row.dataset.tip).toBe(long.label);
    for (const c of ['max-w-[140px]', 'truncate']) expect(row.firstElementChild!.className.split(' ')).toContain(c);
  });
});
