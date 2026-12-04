// "Your seat" (plan 2.1 item 5): the lobby card's second view, what a player sets for themselves
// while they wait. Token (picture, crop, ring, the D&D Beyond lines, choose again), Sound and
// Look. With no character yet only Sound and Look. The card turns into it in place
// (`viewMorph.ts`), and it fades out with the lobby at Start.

import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import { SecondaryButton, Seg, applyTheme, readThemeChoice, useTheme, type ThemeChoice } from '@dnd/ui';
import { notify } from '@dnd/ui/toast';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useModuleState, useSessionStore } from '../../session/store';
import { SoundSettings } from '../../modules/sound/SoundSettings';
import { TokenArtEditor } from '../../modules/tokens/TokenArtEditor';
import { TokenPortrait } from '../../modules/tokens/TokenPortrait';
import { seatColour } from '../seatColour';
import { pcOf, sendCommand, useDmName } from './lobbyState';
import { resize } from './motion';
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
    <section className="flex flex-col gap-3" aria-labelledby="seat-look" data-morph>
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
  // Saved here, or linked with the same sheet open and a picture already on the token: nothing is left to do.
  const returning = !!mine && (savedId === mine.id || (!!mine.sheet && !!character && character.sheet.id === mine.sheet.id && !!mine.imageAssetId));
  const summary = returning && !editing;
  // The editor and the summary swap with an eased height, measured on the click that swaps them.
  const swap = useRef<HTMLDivElement>(null);
  const before = useRef<number | null>(null);
  const measure = () => {
    before.current = swap.current?.getBoundingClientRect().height ?? null;
  };
  useLayoutEffect(() => {
    if (before.current === null) return;
    resize(swap.current, before.current);
    before.current = null;
  }, [summary]);
  if (!mine || !you) return null;
  return (
    <section className="flex min-w-0 flex-[1_1_340px] flex-col gap-4" aria-labelledby="seat-token" data-testid="lobby-character" data-morph>
      <h3 id="seat-token" className={HEADING}>
        Token
      </h3>
      <div ref={swap} className="flex flex-col gap-4">
        {summary ? (
          <div className="flex items-center gap-3" data-testid="lobby-returning">
            <span data-shared-token className="block shrink-0 rounded-pill">
              <TokenPortrait name={mine.name} assetId={mine.imageAssetId} ring={mine.ring} className="size-10" />
            </span>
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[15px] font-medium text-text">You&apos;re {mine.name}</span>
              <span className="text-xs text-text-3">
                {mine.sheet ? 'Your sheet is linked. ' : ''}Waiting for {dm ?? 'the DM'} to start.
              </span>
            </div>
            <SecondaryButton
              data-testid="lobby-edit-token"
              onClick={() => {
                measure();
                setEditing(true);
              }}
            >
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
                measure();
                sendCommand('tokens', 'pc-update', art);
                notify.subtle('Token saved');
                onSaved(mine.id);
                setEditing(false);
              }}
            />
          </>
        )}
      </div>
      <BeyondLine mine={mine} showLinked={summary} />
      {!mine.sheet && character && <LinkOffer mine={mine} character={character} />}
      {mine.sheet && character && character.sheet.id !== mine.sheet.id && <SwitchOffer character={character} />}
      <SecondaryButton className="self-start" data-testid="lobby-change" onClick={onRelease}>
        Choose a different character
      </SecondaryButton>
    </section>
  );
}

/** The seat view's body, under the card's header and over its footer. */
export function SeatView({
  savedId,
  onSaved,
  onRelease,
  headingRef,
}: {
  savedId: string | null;
  onSaved: (id: string) => void;
  onRelease: () => void;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const tokens = useModuleState<TokensState>('tokens');
  const you = useSessionStore((s) => s.you?.identityId);
  const mine = pcOf(tokens, you);
  return (
    <div className={mine ? 'mx-auto flex w-full max-w-[760px] flex-col gap-6' : 'mx-auto flex w-full max-w-[420px] flex-col gap-6'}>
      <h2 ref={headingRef} id="seat-title" tabIndex={-1} className="text-lg font-medium text-text outline-none" data-morph>
        Your seat
      </h2>
      <div className="flex flex-wrap gap-x-10 gap-y-7">
        {mine && (
          <Token
            savedId={savedId}
            onSaved={onSaved}
            onRelease={() => {
              sendCommand('tokens', 'pc-release', {});
              onRelease();
            }}
          />
        )}
        <div className="flex min-w-0 flex-[1_1_260px] flex-col gap-7">
          <section className="flex flex-col gap-3" aria-labelledby="seat-sound" data-morph>
            <h3 id="seat-sound" className={HEADING}>
              Sound
            </h3>
            <SoundSettings />
          </section>
          <Look />
        </div>
      </div>
    </div>
  );
}
