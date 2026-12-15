// The one opener (plan 5.1): what a click on a token, or another deliberate pick of it, opens,
// by seat and by kind. One card at a time: a token card shuts the rail card and the other way round.
//
// | Who    | Token              | Result                                       |
// | DM     | a PC               | its rail card opens; no card by the token    |
// | DM     | NPC or monster     | the token card beside it                     |
// | DM     | two or more        | the group card                               |
// | Player | their own PC       | their own card                               |
// | Player | a friend's PC      | that seat's rail pill shows for a moment     |
// | Player | anything else      | nothing                                      |

import type { Token, TokensState } from '@dnd/mechanics/tokens';
import { useSessionStore } from '../../session/store';
import { useTokenInteraction } from './drag';
import { railEntries, railKeyOf } from './railData';
import { kindOf, sceneTokens } from './play';

/** How long a friend's pill shows after a click on their token. */
export const PEEK_MS = 2000;

let peekTimer: ReturnType<typeof setTimeout> | undefined;

/** The rail key of a PC token at this table now. */
function railKey(token: Token): string {
  const { session, you } = useSessionStore.getState();
  const entries = railEntries(session?.players ?? [], session?.modules.tokens as TokensState | undefined, session?.activeSceneId, you?.identityId);
  return railKeyOf(entries, token.id) ?? `token:${token.id}`;
}

export function openTokenCard(token: Token): void {
  const you = useSessionStore.getState().you;
  const ui = useTokenInteraction.getState();
  if (!you) return;
  const pc = kindOf(token) === 'pc';
  if (you.role === 'dm') {
    if (ui.selectedIds.length >= 2) return ui.setCardOpen(true);
    if (pc) {
      const key = railKey(token);
      const open = ui.railOpen === key;
      ui.select(token.id);
      return ui.setRailOpen(open ? null : key);
    }
    if (ui.cardOpen && ui.selectedId === token.id) return ui.setCardOpen(false);
    return ui.openCard(token.id);
  }
  if (!pc) return;
  if (token.ownerId === you.identityId) {
    if (ui.cardOpen && ui.selectedId === token.id) return ui.setCardOpen(false);
    return ui.openCard(token.id);
  }
  const key = railKey(token);
  ui.setRailPeek(key);
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => {
    if (useTokenInteraction.getState().railPeek === key) useTokenInteraction.getState().setRailPeek(null);
  }, PEEK_MS);
}

/** A combatant picked from the turn order: one token selected, then the opener, as a click on it. */
export function pickCombatant(tokenId: string): void {
  const session = useSessionStore.getState().session;
  const token = sceneTokens(session?.modules.tokens as TokensState | undefined, session?.activeSceneId).find((t) => t.id === tokenId);
  if (!token) return useTokenInteraction.getState().select(tokenId);
  const { selectedIds, select } = useTokenInteraction.getState();
  if (selectedIds.length !== 1 || selectedIds[0] !== tokenId) select(tokenId);
  openTokenCard(token);
}

/** Esc's first step: an open rail card or token card shuts. False when neither was open. */
export function closeOpenCard(): boolean {
  const ui = useTokenInteraction.getState();
  if (ui.railOpen) {
    ui.setRailOpen(null);
    return true;
  }
  if (ui.cardOpen) {
    ui.setCardOpen(false);
    return true;
  }
  return false;
}
