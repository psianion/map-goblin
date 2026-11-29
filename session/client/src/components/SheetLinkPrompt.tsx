// The one-time nudge to link a claimed token to the D&D Beyond sheet Beyond20 just detected.
// Same shape as InitiativePrompt and for the same reason — a modal mid-session stops the game
// to ask something the player can answer with one click and forget. Binding is always
// player-confirmed (never a silent auto-bind); first-sheet-sticks is enforced here, not on
// the server (module.ts's `update` lets an owner overwrite an existing link on purpose) — this
// only offers the prompt for a claimed token that has none yet, so a bound token never asks
// again unless the player unlinks it (MePanel) first.

import { useClaimedTokens } from '../modules/tokens/TokenRenderer';
import type { Token } from '@dnd/mechanics/tokens';
import { linkSheet } from '../modules/rolls/sheetLink';
import { sheetKey, useDetectedSheet, type DetectedSheet } from '../session/detectedSheet';
import { prefersReducedMotion } from '../session/motion';
import { useSessionStore } from '../session/store';

// A character follows its sheet by `pc-link-sheet`, the lobby's own command, with everything the
// sheet last said; any other claimed token (a familiar) keeps the older per-token link.
function link(target: Token, sheet: DetectedSheet, replace = false): void {
  if (target.kind === 'pc' && sheet.id) {
    const heard = useDetectedSheet.getState().character;
    linkSheet(heard?.sheet.id === sheet.id ? heard : { sheet: { ...sheet, id: sheet.id } }, replace);
    return;
  }
  useSessionStore.getState().sendCommand('tokens', 'update', { id: target.id, sheet });
}

export function SheetLinkPrompt() {
  const sheet = useDetectedSheet((s) => s.sheet);
  const dismissed = useDetectedSheet((s) => s.dismissed);
  const dismiss = useDetectedSheet((s) => s.dismiss);
  const claimed = useClaimedTokens();

  // Any claimed token already holding this exact sheet ends the offer outright — without this
  // a PC linked first left the loop re-offering the same sheet for a familiar the moment the
  // PC's own link landed. Unlinking that token clears its `sheet`, which drops it out of this
  // check and brings the prompt straight back; a different detected sheet is unaffected, so it
  // can still prompt for the second token.
  const alreadyLinked =
    !!sheet && claimed.some((t) => t.sheet && sheetKey(t.sheet) === sheetKey(sheet));
  // First-sheet-sticks: only a claimed token with no binding yet is offered one.
  const unlinked = claimed.find((t) => !t.sheet);
  // A character that follows one sheet while another is open is offered the other, never moved
  // to it. Only a player character with a sheet id on both sides can be told apart this way.
  const following = sheet?.id ? claimed.find((t) => t.kind === 'pc' && t.sheet?.id && t.sheet.id !== sheet.id) : undefined;
  const target = unlinked ?? following;
  if (!sheet || !target || alreadyLinked || dismissed.has(sheetKey(sheet))) return null;
  const switching = target === following;

  const entrance = prefersReducedMotion() ? '' : '';

  return (
    <div
      // Same track InitiativePrompt sits on; the two are mutually exclusive in practice (a
      // sheet link is offered outside combat's gather phase) but stack cleanly if they ever
      // do coincide.
      className="pointer-events-none absolute inset-x-0 bottom-32 z-20 flex flex-col items-center px-4 max-sm:bottom-40"
    >
      <div
        data-testid="sheet-link-prompt"
        // Neutral surface (chrome-style-guide.md "Overlays neutral, accent themeable") — the
        // accent lives on the Link button alone, never on the card itself.
        className={`pointer-events-auto flex w-full max-w-sm items-center gap-3 rounded border border-line bg-panel-2 px-3 py-2 text-sm text-text shadow-lg shadow-black/50 ${entrance}`}
      >
        <p className="min-w-0 flex-1 break-words">
          {switching ? `Switch ${target.name} to ${sheet.name}'s sheet?` : `Link ${sheet.name} to ${target.name}?`}
        </p>
        <button
          type="button"
          data-testid="sheet-link-dismiss"
          onClick={() => dismiss(sheetKey(sheet))}
          className="shrink-0 rounded-key border border-line px-2 py-1 text-xs font-medium text-text transition-colors duration-150 ease-out hover:bg-panel-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus active:bg-panel motion-reduce:transition-none"
        >
          Not now
        </button>
        <button
          type="button"
          data-testid="sheet-link-confirm"
          onClick={() => link(target, sheet, switching)}
          className="shrink-0 rounded-key border border-ink bg-ink px-2 py-1 text-xs font-medium text-on-ink transition-colors duration-150 ease-out hover:bg-ink/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus motion-reduce:transition-none"
        >
          {switching ? 'Switch' : 'Link'}
        </button>
      </div>
    </div>
  );
}
