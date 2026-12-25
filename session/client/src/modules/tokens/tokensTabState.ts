// What the DM dock's Tokens tab has open: its view (Party, Library, On the map), the seat whose
// character picker or token editor is up, and the token type editor. Other parts of the table
// (the party rail, the token card) open the tab through `openTokensTab`.

import { create } from 'zustand';
import { useTableShell } from '../../shell/tableShell';
import { useTokenInteraction } from './drag';
import { filterLibrary, type LibraryFilter } from './play';
import type { TokenDef } from '@dnd/mechanics/tokens';

export type TokensView = 'party' | 'library' | 'map';
export type SeatPanel = 'pick' | 'edit';

export interface TokensTabState {
  view: TokensView;
  /** The player's identity id whose card is picked in the Party view. */
  seatId: string | null;
  seatPanel: SeatPanel | null;
  /** The token type editor across the whole tab: an existing def, or a new one (`defId` absent). */
  typeEditor: { defId?: string } | null;
  /** The Library's chip and search, kept while the tab is away (placing, the type editor, another tab). */
  libraryFilter: LibraryFilter;
  librarySearch: string;
}

export const useTokensTab = create<TokensTabState>()(() => ({
  view: 'party',
  seatId: null,
  seatPanel: null,
  typeEditor: null,
  libraryFilter: 'all',
  librarySearch: '',
}));

/** Clears whichever of the Library's chip and search would hide a type just made. */
export function showInLibrary(def: TokenDef): void {
  const { libraryFilter, librarySearch } = useTokensTab.getState();
  const shows = (filter: LibraryFilter, search: string) => filter !== 'prepped' && filterLibrary({ [def.id]: def }, filter, search).length > 0;
  useTokensTab.setState({
    libraryFilter: shows(libraryFilter, '') ? libraryFilter : 'all',
    librarySearch: shows('all', librarySearch) ? librarySearch : '',
  });
}

/** Opens the dock on Tokens (never folds it) at a view, with a seat panel or a token picked. */
export function openTokensTab(view: TokensView, opts?: { seatId?: string; seatPanel?: 'pick' | 'edit'; tokenId?: string }): void {
  const seatId = opts?.seatId ?? null;
  useTokensTab.setState({ view, seatId, seatPanel: seatId ? (opts?.seatPanel ?? null) : null, typeEditor: null });
  if (opts?.tokenId) useTokenInteraction.getState().select(opts.tokenId);
  useTableShell.setState({ dockTab: 'tokens', lastDockTab: 'tokens' });
}
