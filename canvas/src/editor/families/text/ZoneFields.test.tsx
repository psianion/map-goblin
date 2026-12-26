import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { ScenePrep } from '@dnd/core/src/shared/prep';
import { useStore } from '@/store/store';
import type { SettingProps } from '@/editor/registry/types';
import { ZoneTriggersField } from './ZoneFields';

afterEach(cleanup);

describe('the zone card', () => {
  it('counts a trigger as soon as it is added, though the zone itself did not change', () => {
    const trigger = (id: string, zoneId: string) => ({ id, name: id, when: { kind: 'enter-region', zoneId }, actions: [], once: true, enabled: true });
    useStore.setState((s) => {
      s.selection.selectedIds = ['z1'];
    });
    render(<ZoneTriggersField {...({ def: { label: 'Triggers' }, value: 0 } as unknown as SettingProps<number>)} />);
    expect(screen.getByText('0')).toBeTruthy();

    act(() => useStore.setState({ prep: { version: 3, triggers: [trigger('t1', 'z1'), trigger('t2', 'other')], notes: [], rooms: [] } as unknown as ScenePrep }));
    expect(screen.getByText('1')).toBeTruthy();
  });
});
