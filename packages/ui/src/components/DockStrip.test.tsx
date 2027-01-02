import { describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { DockStrip } from './DockStrip';
import { Tile } from './Tile';

/** jsdom lays nothing out: the row gets a width, and its tiles stand 62 apart from where it is scrolled to. */
function layOut(row: HTMLElement, width: number, tiles: number): void {
  Object.defineProperty(row, 'clientWidth', { configurable: true, value: width });
  Object.defineProperty(row, 'scrollWidth', { configurable: true, value: tiles * 62 - 6 });
  row.getBoundingClientRect = () => new DOMRect(0, 0, width, 62);
  [...row.children].forEach((t, i) => {
    t.getBoundingClientRect = () => new DOMRect(i * 62 - row.scrollLeft, 0, 56, 62);
  });
}
const strip = (picked: number, count = 6) => (
  <DockStrip label="Ground">
    {Array.from({ length: count }, (_, i) => (
      <Tile key={i} name={`t${i}`} active={i === picked} />
    ))}
  </DockStrip>
);
const wheel = (el: Element, deltaY: number) => {
  const e = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
  el.dispatchEvent(e);
  return e.defaultPrevented;
};

describe('DockStrip', () => {
  it('is a named row that scrolls, no narrower than two tiles, or than the one or two it has', () => {
    const { rerender } = render(strip(0));
    const row = screen.getByRole('group', { name: 'Ground' });
    expect(row.className.split(' ')).toContain('overflow-x-auto');
    expect(row.parentElement!.hasAttribute('data-few')).toBe(false);
    rerender(strip(0, 1));
    return vi.waitFor(() => expect(row.parentElement!.hasAttribute('data-few')).toBe(true));
  });

  it('scrolls a newly picked tile into view, and stays put when it already shows', async () => {
    const { rerender } = render(strip(0));
    const row = screen.getByRole('group', { name: 'Ground' });
    layOut(row, 118, 6);
    await act(async () => rerender(strip(1)));
    expect(row.scrollLeft).toBe(0);
    await act(async () => rerender(strip(5)));
    expect(row.scrollLeft).toBe(5 * 62 + 56 - 118);
  });

  it('takes the wheel while it has somewhere to go, and leaves it to the dock at its end or with nothing to scroll', () => {
    render(strip(0));
    const row = screen.getByRole('group', { name: 'Ground' });
    layOut(row, 118, 6);
    expect(wheel(row, 100)).toBe(true);
    expect(row.scrollLeft).toBe(100);
    expect(wheel(row, 500)).toBe(true);
    expect(wheel(row, 100)).toBe(false);
    layOut(row, 400, 6);
    expect(wheel(row, -100)).toBe(false);
  });
});
