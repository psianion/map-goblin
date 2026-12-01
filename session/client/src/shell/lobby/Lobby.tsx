// The lobby (table lobby pass, plan 3.6; lobby row, plan 2.1): a player's whole page while the
// DM sets up. No map: the live scene blurred behind one card that names the table, one row of
// big tokens (every seat, the free characters, "Make your own"), the D&D Beyond panel while you
// hold no character, and the map downloading underneath so Start is quick.

import { useRef, useState } from 'react';
import { SecondaryButton } from '@dnd/ui';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useModuleState, useSessionStore } from '../../session/store';
import { ConnectionNotice } from '../Connection';
import { TableToaster } from '../TableToaster';
import { leaveTable } from '../top/sessionActions';
import { MakeYourOwn } from './CharacterPicker';
import { LobbyBackdrop } from './LobbyBackdrop';
import { pcDefs, pcOf, useDmName, useTable } from './lobbyState';
import { useLobbyLoading } from './loading';
import { PartyRow } from './PartyRow';
import { SeatCard } from './SeatCard';
import { BeyondStatus, SetupSteps, SheetCard, WaitingForSheet } from './SheetCard';

/** While you hold no character: bring a D&D Beyond sheet, its steps folded behind "Set it up". */
function SheetPanel() {
  const connected = useDetectedSheet((s) => s.connected);
  const character = useDetectedSheet((s) => s.character);
  const { playersMakePcs } = useTable();
  const [steps, setSteps] = useState(false);
  return (
    <section className="flex flex-col gap-4 rounded-float border border-line bg-panel-2 p-4 sm:px-5" aria-labelledby="lobby-sheet-title">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-[1_1_320px] flex-col gap-1">
          <h2 id="lobby-sheet-title" className="text-sm font-medium text-text">
            Play from your D&amp;D Beyond sheet
          </h2>
          <p className="text-[13px] text-text-2">Open your sheet in another tab with Beyond20 on. It shows up here and you play as that character.</p>
        </div>
        <div className="flex items-center gap-3">
          <BeyondStatus />
          {!connected && (
            <SecondaryButton aria-expanded={steps} data-testid="lobby-beyond20-steps" onClick={() => setSteps((v) => !v)}>
              {steps ? 'Hide steps' : 'Set it up'}
            </SecondaryButton>
          )}
        </div>
      </div>
      {!connected && steps && <SetupSteps />}
      {connected && !character && <WaitingForSheet />}
      {connected && character && (
        <div className="max-w-sm">
          <SheetCard character={character} canMake={playersMakePcs} />
        </div>
      )}
    </section>
  );
}

/** A player's page on a table that has not started. */
export function Lobby() {
  const dm = useDmName();
  const campaign = useSessionStore((s) => s.session?.campaignName);
  const scene = useSessionStore((s) => s.session?.scenes.find((sc) => sc.id === s.session?.activeSceneId) ?? null);
  const you = useSessionStore((s) => s.you?.identityId);
  const tokens = useModuleState<TokensState>('tokens');
  const { lobbyShowsScene, playersMakePcs } = useTable();
  const load = useLobbyLoading();
  const mine = pcOf(tokens, you);
  const [making, setMaking] = useState(false);
  const [seatOpen, setSeatOpen] = useState(false);
  // The character this seat has just saved the token of: from then on the summary, not the editor.
  const [savedId, setSavedId] = useState<string | null>(null);
  const seatButton = useRef<HTMLButtonElement>(null);

  // A character just claimed, made or handed over opens "Your seat" on its token, as the lobby
  // always showed the editor straight after a pick. A return visit with one already held does not.
  const [held, setHeld] = useState(mine?.id);
  if (held !== mine?.id) {
    setHeld(mine?.id);
    if (mine) {
      setSeatOpen(true);
      setMaking(false);
    }
  }

  const closeSeat = () => {
    setSeatOpen(false);
    seatButton.current?.focus();
  };

  const free = pcDefs(tokens).some((d) => !d.ownerIdentityId && !d.ownerName);
  const pickLine =
    free && playersMakePcs
      ? 'Pick a free character, or make your own.'
      : free
        ? 'Pick a free character.'
        : playersMakePcs
          ? 'Make your own character.'
          : 'The DM has no characters ready yet. They will appear here.';

  return (
    <div data-page="table" className="relative min-h-full bg-bg text-text" data-testid="lobby">
      {lobbyShowsScene && scene && <LobbyBackdrop scene={scene} />}
      <div className="relative flex min-h-[100dvh] items-center justify-center p-4 sm:px-4 sm:py-8">
        <main
          inert={seatOpen}
          className="flex w-full max-w-[960px] flex-col gap-6 rounded-float border border-line bg-panel px-4 pt-6 pb-4 shadow-e sm:gap-9 sm:p-10"
        >
          <header className="flex flex-col items-center gap-1 text-center sm:gap-1.5">
            <h1 className="max-w-full truncate text-[22px] font-medium tracking-tight text-text sm:text-[28px]" data-testid="lobby-table">
              {campaign || (dm ? `${dm}'s table` : 'The table')}
            </h1>
            <p className="text-sm text-text-2 sm:text-[15px]" data-testid="lobby-waiting">
              Waiting for {dm ?? 'the DM'} to start
            </p>
            {!mine ? (
              <p className="text-[13px] text-text">{pickLine}</p>
            ) : (
              lobbyShowsScene &&
              scene && (
                <p className="hidden text-xs text-text-3 sm:block" data-testid="lobby-scene">
                  Scene · {scene.name}
                </p>
              )
            )}
          </header>

          <PartyRow load={load} making={making} onMake={() => setMaking(true)} onOpenSeat={() => setSeatOpen(true)} seatRef={seatButton} />
          {making && !mine && (
            <div className="mx-auto w-full max-w-sm">
              <MakeYourOwn onDone={() => setMaking(false)} />
            </div>
          )}

          {!mine && <SheetPanel />}

          <footer className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:pt-5">
            <p className="text-center text-[13px] text-text-2 sm:text-left">
              <span className="sm:hidden">{mine ? 'Tap your token for picture, sound and theme.' : 'Tap your own seat for sound and theme.'}</span>
              <span className="hidden sm:inline">{mine ? 'Click your token to change its picture, your sound and the theme.' : 'Click your own seat for sound and theme.'}</span>
            </p>
            <SecondaryButton className="max-sm:h-11 max-sm:w-full max-sm:text-sm sm:h-9 sm:px-3.5 sm:text-[13px]" data-testid="lobby-leave" onClick={leaveTable}>
              Leave table
            </SecondaryButton>
          </footer>
        </main>
      </div>
      {seatOpen && <SeatCard savedId={savedId} onSaved={setSavedId} onClose={closeSeat} />}
      <ConnectionNotice />
      <TableToaster />
    </div>
  );
}
