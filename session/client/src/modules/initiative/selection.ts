import { create } from 'zustand';
import type { PartyStartArea } from '@dnd/mechanics/tokens';

/**
 * The Encounter tab's Start, on this seat only and never sent: the area the DM marked on the map
 * (drawn and dragged by `PartyStartLayer`) and the ticks of its list. Shared between the map layer
 * and the tab, which are siblings, the way `useDoorSelection` is.
 */
interface EncounterPick {
  /** The tick list is open, with or without an area. Here, not in the tab, so it outlives a tab switch. */
  listing: boolean;
  area: PartyStartArea | null;
  /** Overrides on top of "every listed token is ticked". */
  picked: Record<string, boolean>;
  togglePicked: (tokenId: string) => void;
  clear: () => void;
}

export const useEncounterPick = create<EncounterPick>()((set, get) => ({
  listing: false,
  area: null,
  picked: {},
  togglePicked: (tokenId) => set({ picked: { ...get().picked, [tokenId]: !(get().picked[tokenId] ?? true) } }),
  clear: () => set({ listing: false, area: null, picked: {} }),
}));
