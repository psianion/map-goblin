import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { FloatBox, SecondaryButton } from '@dnd/ui';
import { useDetectedSheet } from '../../session/detectedSheet';
import type { LinkableSheet } from '../../modules/rolls/sheetLink';
import { CharacterPicker } from './CharacterPicker';
import { useTable } from './lobbyState';
import { useNeedsCharacter, usePickCard } from './pickCharacter';
import { SheetCard, WaitingForSheet } from './SheetCard';

/**
 * A seat with no character on a started table (a late joiner, or one who never picked): the
 * map behind, and the lobby's picker in a card. It sits above the pause overlay, which leaves
 * anything marked `data-above-pause` reachable, so a pause never locks a newcomer out of it.
 */
export function PickCharacterCard() {
  const needed = useNeedsCharacter();
  const away = usePickCard((s) => s.away);
  const heard = useDetectedSheet((s) => s.character);
  const detected = useDetectedSheet((s) => s.sheet);
  const connected = useDetectedSheet((s) => s.connected);
  // The whole character when the sheet has said it; else the sheet a roll named, which is
  // enough to play as it. Either way the offer is there as soon as a sheet is open.
  const character: LinkableSheet | null = heard ?? (detected?.id ? { sheet: { ...detected, id: detected.id } } : null);
  const { playersMakePcs } = useTable();
  // Mounted when the table opens on this seat, a Start from the lobby included: a "Not now" from
  // an earlier time at the table does not hide the card from a seat that still has no character.
  useEffect(() => usePickCard.setState({ away: false }), []);
  if (!needed || away) return null;
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[2147483001] grid place-items-center p-4" data-above-pause>
      <FloatBox
        className="pointer-events-auto flex max-h-[calc(100dvh-2rem)] w-[min(100%,480px)] flex-col gap-4 overflow-y-auto p-5"
        role="dialog"
        aria-labelledby="pick-character-title"
        data-testid="pick-character"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="pick-character-title" className="text-base font-medium text-text">
              Pick your character
            </h2>
            <p className="text-xs text-text-2">The table has started. Choose who you play and you join the party on the map.</p>
          </div>
          <SecondaryButton className="shrink-0" data-testid="pick-character-later" onClick={() => usePickCard.setState({ away: true })}>
            Not now
          </SecondaryButton>
        </div>
        {character ? (
          <>
            <SheetCard character={character} canMake={playersMakePcs} />
            <div className="flex min-w-0 flex-col gap-2">
              <span className="text-[11px] text-text-3">Or pick one the DM made</span>
              <CharacterPicker />
            </div>
          </>
        ) : (
          <>
            {connected && <WaitingForSheet />}
            <CharacterPicker />
          </>
        )}
      </FloatBox>
    </div>,
    document.body,
  );
}
