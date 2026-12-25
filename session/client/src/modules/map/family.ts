import { create } from 'zustand';
import { readRemembered, remember } from '../../session/remembered';

export const MAP_FAMILIES = ['rooms', 'doors', 'lights', 'triggers', 'levels', 'crossings', 'labels'] as const;
export type MapFamily = (typeof MAP_FAMILIES)[number];

export const MAP_FAMILY_KEY = 'gg-map-family';

/** Which family the Map tab shows; the last one picked in this browser. */
export const useMapFamily = create<{ family: MapFamily }>()(() => {
  const kept = readRemembered(MAP_FAMILY_KEY);
  return { family: MAP_FAMILIES.find((f) => f === kept) ?? 'rooms' };
});

export function setMapFamily(family: MapFamily): void {
  useMapFamily.setState({ family });
  remember(MAP_FAMILY_KEY, family);
}
