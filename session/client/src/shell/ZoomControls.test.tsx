import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ZoomControls } from './ZoomControls';

afterEach(cleanup);

describe('ZoomControls', () => {
  it('shows no zoom before there is a map, and its buttons are safe without an engine', () => {
    render(<ZoomControls />);
    expect(screen.getByTestId('zoom-percent').textContent).toBe('');
    fireEvent.click(screen.getByTestId('zoom-in'));
    fireEvent.click(screen.getByTestId('zoom-out'));
    fireEvent.click(screen.getByTestId('zoom-fit'));
    expect(screen.getByTestId('zoom-percent').textContent).toBe('');
  });

  it('names each button on focus, with its key', async () => {
    render(<ZoomControls />);
    for (const [id, words] of [['zoom-out', 'Zoom out (-)'], ['zoom-in', 'Zoom in (+)'], ['zoom-fit', 'Fit map (0)']] as const) {
      act(() => screen.getByTestId(id).focus());
      expect(await screen.findByText(words)).toBeTruthy();
    }
  });
});
