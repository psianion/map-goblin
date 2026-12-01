// "Your seat" (plan 2.1 item 5): what a player sets for themselves while they wait. Token
// (picture, crop, ring, the D&D Beyond lines, choose again), Sound and Look. With no character
// yet only Sound and Look. It sits inside the lobby page, so it fades out with it at Start.

import { useEffect, useRef, useState } from 'react';
import { IconKeyButton, SecondaryButton, Seg, Tooltip, TooltipContent, TooltipTrigger, applyTheme, cn, readThemeChoice, useTheme, type ThemeChoice } from '@dnd/ui';
import { X } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useModuleState, useSessionStore } from '../../session/store';
import { SoundSettings } from '../../modules/sound/SoundSettings';
import { TokenArtEditor } from '../../modules/tokens/TokenArtEditor';
import { TokenPortrait } from '../../modules/tokens/TokenPortrait';
import { seatColour } from '../seatColour';
import { pcOf, sendCommand, useDmName } from './lobbyState';
import { BeyondLine, LinkOffer, LinkedLine, SwitchOffer } from './SheetCard';

const THEMES = [
  { value: 'light', label: 'Light', testId: 'seat-theme-light' },
  { value: 'dark', label: 'Dark', testId: 'seat-theme-dark' },
  { value: 'system', label: 'System', testId: 'seat-theme-system' },
];

const HEADING = 'text-[13px] font-semibold text-text';

function Look() {
  // Subscribes, so the choice follows a change made anywhere.
  useTheme();
  return (
    <section className="flex flex-col gap-3" aria-labelledby="seat-look">
      <h3 id="seat-look" className={HEADING}>
        Look
      </h3>
      <Seg aria-label="Theme" options={THEMES} value={readThemeChoice()} onValueChange={(v) => applyTheme(v as ThemeChoice)} />
    </section>
  );
}

/** The character's part: its token, its sheet, and the way back to the row of characters. */
function Token({ savedId, onSaved, onRelease }: { savedId: string | null; onSaved: (id: string) => void; onRelease: () => void }) {
  const tokens = useModuleState<TokensState>('tokens');
  const you = useSessionStore((s) => s.you?.identityId);
  const dm = useDmName();
  const character = useDetectedSheet((s) => s.character);
  const [editing, setEditing] = useState(false);
  const mine = pcOf(tokens, you);
  if (!mine || !you) return null;
  // Saved here, or linked with the same sheet open and a picture already on the token: nothing is left to do.
  const returning = savedId === mine.id || (!!mine.sheet && !!character && character.sheet.id === mine.sheet.id && !!mine.imageAssetId);
  return (
    <section className="flex min-w-0 flex-[1_1_340px] flex-col gap-4" aria-labelledby="seat-token" data-testid="lobby-character">
      <h3 id="seat-token" className={HEADING}>
        Token
      </h3>
      {returning && !editing ? (
        <div className="flex items-center gap-3" data-testid="lobby-returning">
          <TokenPortrait name={mine.name} assetId={mine.imageAssetId} ring={mine.ring} className="size-10" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-[15px] font-medium text-text">You&apos;re {mine.name}</span>
            <span className="text-xs text-text-3">
              {mine.sheet ? 'Your sheet is linked. ' : ''}Waiting for {dm ?? 'the DM'} to start.
            </span>
          </div>
          <SecondaryButton data-testid="lobby-edit-token" onClick={() => setEditing(true)}>
            Edit token
          </SecondaryButton>
        </div>
      ) : (
        <>
          {mine.sheet && (
            <div className="flex flex-col gap-1">
              <LinkedLine mine={mine} />
            </div>
          )}
          <TokenArtEditor
            key={mine.id}
            name={mine.name}
            imageAssetId={mine.imageAssetId}
            ring={mine.ring}
            defaultRing={seatColour(you)}
            onSave={(art) => {
              sendCommand('tokens', 'pc-update', art);
              notify.subtle('Token saved');
              onSaved(mine.id);
              setEditing(false);
            }}
          />
        </>
      )}
      <BeyondLine mine={mine} showLinked={returning && !editing} />
      {!mine.sheet && character && <LinkOffer mine={mine} character={character} />}
      {mine.sheet && character && character.sheet.id !== mine.sheet.id && <SwitchOffer character={character} />}
      <SecondaryButton className="self-start" data-testid="lobby-change" onClick={onRelease}>
        Choose a different character
      </SecondaryButton>
    </section>
  );
}

export function SeatCard({ savedId, onSaved, onClose }: { savedId: string | null; onSaved: (id: string) => void; onClose: () => void }) {
  const tokens = useModuleState<TokensState>('tokens');
  const you = useSessionStore((s) => s.you);
  const mine = pcOf(tokens, you?.identityId);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  return (
    <div
      className="fixed inset-0 z-50 flex overflow-y-auto bg-[color:var(--backdrop)] p-4"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal
        aria-labelledby="seat-title"
        className={cn('m-auto flex w-full flex-col rounded-float border border-line bg-panel text-text shadow-e', mine ? 'max-w-[760px]' : 'max-w-[420px]')}
        data-testid="lobby-seat-card"
      >
        <header className="flex items-start justify-between gap-4 px-4 pt-4 pb-3 sm:px-6 sm:pt-5 sm:pb-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 id="seat-title" className="text-lg font-medium text-text">
              Your seat
            </h2>
            <p className="truncate text-[13px] text-text-2">{mine ? `${you?.name}, playing ${mine.name}` : `${you?.name}, no character yet`}</p>
          </div>
          <Tooltip>
            <TooltipTrigger render={<IconKeyButton ref={closeRef} size={32} icon={X} label="Close" data-testid="lobby-seat-close" onClick={onClose} />} />
            <TooltipContent>Close</TooltipContent>
          </Tooltip>
        </header>
        <div className="flex flex-wrap gap-x-8 gap-y-7 border-t border-line px-4 pt-4 pb-5 sm:px-6 sm:pb-6">
          {mine && (
            <Token
              savedId={savedId}
              onSaved={onSaved}
              onRelease={() => {
                sendCommand('tokens', 'pc-release', {});
                onClose();
              }}
            />
          )}
          <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-7">
            <section className="flex flex-col gap-3" aria-labelledby="seat-sound">
              <h3 id="seat-sound" className={HEADING}>
                Sound
              </h3>
              <SoundSettings />
            </section>
            <Look />
          </div>
        </div>
        <footer className="flex justify-end border-t border-line px-4 py-3 sm:px-6 sm:py-4">
          <SecondaryButton onClick={onClose}>Close</SecondaryButton>
        </footer>
      </section>
    </div>
  );
}
