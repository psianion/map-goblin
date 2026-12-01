import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { MarksLayer } from '../../shell/marks/MarksLayer';
import { useMarks } from '../../shell/marks/marks';
import { useLocalPins } from '../../shell/marks/pins';
import { useCurtain } from './controller';
import { UnderCurtain } from './UnderCurtain';

afterEach(() => {
  cleanup();
  useCurtain.setState({ phase: 'idle', joining: false });
});

/** Hidden the way a browser hides it: some ancestor (or the element) is display none. */
const hidden = (el: Element): boolean => {
  for (let at: Element | null = el; at; at = at.parentElement) if ((at as HTMLElement).style?.display === 'none') return true;
  return false;
};

describe('map marks under the scene-change clouds', () => {
  it('are hidden while the clouds are up and shown again once they have parted', () => {
    useMarks.setState({ marks: [{ id: 'a', by: 'p1', sceneId: null, msg: { kind: 'ping', x: 1, y: 1 }, expiresAt: Infinity }] });
    useLocalPins.setState({ pins: [{ id: 'pin1', x: 2, y: 2, text: '', dmOnly: false }] });
    const { container, getByTestId } = render(
      <UnderCurtain>
        <MarksLayer />
      </UnderCurtain>,
    );
    const ping = container.querySelector('[data-mark="ping"]')!;
    const pin = getByTestId('map-pin');
    expect(hidden(ping)).toBe(false);
    expect(hidden(pin)).toBe(false);

    for (const phase of ['closing', 'shut', 'opening'] as const) {
      act(() => useCurtain.setState({ phase }));
      expect(hidden(ping)).toBe(true);
      expect(hidden(pin)).toBe(true);
    }

    act(() => useCurtain.setState({ phase: 'idle' }));
    // Kept mounted under the clouds: the same mark comes back, not a new one.
    expect(container.querySelector('[data-mark="ping"]')).toBe(ping);
    expect(hidden(ping)).toBe(false);
    expect(hidden(pin)).toBe(false);
  });
});
