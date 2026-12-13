import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useTokenInteraction } from './drag';
import { DM, seat, token, tokensState } from './playTestSeat';
import { TokenMarkTips } from './TokenMarkTips';

// The camera: where a world point sits on screen, which the test moves by hand.
const camera = vi.hoisted(() => ({ at: { x: 100, y: 200 } as { x: number; y: number } | null }));
vi.mock('../../renderer/camera', () => ({ worldToScreen: () => camera.at }));

const tip = () => screen.getByTestId('token-mark-tips');

beforeEach(() => {
  camera.at = { x: 100, y: 200 };
  useTokenInteraction.setState({ selectedId: null, selectedIds: [], draggingId: null, hoveredId: 't1', hoverFromRail: false });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the words under a hovered token', () => {
  it('sit under the token, and follow it when the pointer or the wheel moves the view, with no frame loop', () => {
    const frames = vi.spyOn(window, 'requestAnimationFrame');
    seat({ tokens: tokensState([token({ conditions: ['poisoned'] })]) }, DM);
    render(<TokenMarkTips />);
    expect(tip().textContent).toContain('Poisoned');
    expect(tip().style.left).toBe('100px');
    expect(tip().style.top).toBe('208px');
    expect(tip().style.visibility).toBe('visible');

    // The view moves under a still token: a drag of the map, then a zoom.
    camera.at = { x: 140, y: 230 };
    act(() => void window.dispatchEvent(new Event('pointermove')));
    expect(tip().style.left).toBe('140px');
    expect(tip().style.top).toBe('238px');
    camera.at = { x: 90, y: 150 };
    act(() => void window.dispatchEvent(new Event('wheel')));
    expect(tip().style.left).toBe('90px');

    // Nothing runs between events.
    expect(frames).not.toHaveBeenCalled();
  });

  it('takes its listeners off again when it goes', () => {
    const added = vi.spyOn(window, 'addEventListener');
    const removed = vi.spyOn(window, 'removeEventListener');
    seat({ tokens: tokensState([token({ conditions: ['poisoned'] })]) }, DM);
    render(<TokenMarkTips />).unmount();
    for (const type of ['pointermove', 'wheel']) {
      const on = added.mock.calls.find((c) => c[0] === type);
      expect(on).toBeTruthy();
      expect(removed.mock.calls.some((c) => c[0] === type && c[1] === on?.[1])).toBe(true);
    }
  });

  it('shows nothing for a token with no marks, and nothing for the one whose card is open', () => {
    seat({ tokens: tokensState([token({})]) }, DM);
    render(<TokenMarkTips />);
    expect(screen.queryByTestId('token-mark-tips')).toBeNull();
    cleanup();
    seat({ tokens: tokensState([token({ conditions: ['poisoned'] })]) }, DM);
    useTokenInteraction.setState({ selectedIds: ['t1'] });
    render(<TokenMarkTips />);
    expect(screen.queryByTestId('token-mark-tips')).toBeNull();
  });

  it('shows nothing for a hover that comes from a party rail portrait, and does for a pointer on the token', () => {
    seat({ tokens: tokensState([token({ conditions: ['poisoned'] })]) }, DM);
    useTokenInteraction.getState().setHovered('t1', true);
    render(<TokenMarkTips />);
    expect(screen.queryByTestId('token-mark-tips')).toBeNull();
    expect(useTokenInteraction.getState().hoveredId).toBe('t1');
    act(() => useTokenInteraction.getState().setHovered('t1'));
    expect(tip().textContent).toContain('Poisoned');
  });
});
