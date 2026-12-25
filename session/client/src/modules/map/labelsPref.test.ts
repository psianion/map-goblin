import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '@dnd/core/src/store/store';
import { MAP_FAMILY_KEY, setMapFamily, useMapFamily } from './family';
import { MAP_LABELS_KEY, keepLabelChoice, resetLabelChoiceForTests, setLabelsShown } from './labelsPref';

const hidden = () => useStore.getState().ui.labelsHidden;

afterEach(() => {
  localStorage.removeItem(MAP_LABELS_KEY);
  localStorage.removeItem(MAP_FAMILY_KEY);
  resetLabelChoiceForTests();
  useStore.getState().setLabelsHidden(false);
  useMapFamily.setState({ family: 'rooms' });
});

describe('the DM’s own choice of map labels', () => {
  it('is put back after a map load shows them again', () => {
    const down = keepLabelChoice();
    setLabelsShown(false);
    expect(hidden()).toBe(true);
    useStore.getState().resetToDefault();
    expect(hidden()).toBe(true);
    setLabelsShown(true);
    expect(hidden()).toBe(false);
    down();
  });

  it('is read back from this browser, and shows labels when nothing was kept', () => {
    keepLabelChoice()();
    expect(hidden()).toBe(false);
    localStorage.setItem(MAP_LABELS_KEY, '0');
    resetLabelChoiceForTests();
    keepLabelChoice()();
    expect(hidden()).toBe(true);
  });
});

describe('the Map tab’s family', () => {
  it('is kept in this browser when picked', () => {
    setMapFamily('lights');
    expect(useMapFamily.getState().family).toBe('lights');
    expect(localStorage.getItem(MAP_FAMILY_KEY)).toBe('lights');
  });
});
