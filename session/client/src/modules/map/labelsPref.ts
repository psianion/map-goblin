// "Show map labels": the DM's own view, remembered in this browser. The core store shows labels
// again on every map load, so the choice is put back whenever the two disagree.

import { useStore } from '@dnd/core/src/store/store';
import { readRemembered, remember } from '../../session/remembered';

export const MAP_LABELS_KEY = 'gg-map-labels';

let shown: boolean | null = null;

const labelsShown = (): boolean => (shown ??= readRemembered(MAP_LABELS_KEY) !== '0');

export function setLabelsShown(on: boolean): void {
  shown = on;
  remember(MAP_LABELS_KEY, on ? '1' : '0');
  useStore.getState().setLabelsHidden(!on);
}

/** While the DM sits at the table: the saved choice, now and after every map load. */
export function keepLabelChoice(): () => void {
  return useStore.subscribe(
    (s) => s.ui.labelsHidden,
    (hidden) => {
      if (hidden === labelsShown()) useStore.getState().setLabelsHidden(!labelsShown());
    },
    { fireImmediately: true },
  );
}

/** Tests only. */
export function resetLabelChoiceForTests(): void {
  shown = null;
}
