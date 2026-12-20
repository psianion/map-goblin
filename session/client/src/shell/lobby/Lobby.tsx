// The lobby (table lobby pass, plan 3.6; lobby row, plan 2.1): a player's whole page while the
// DM sets up. No map: the live scene blurred behind one card that names the table. The card has
// two views. "party" is one row of big tokens (every seat, the free characters, "Make your
// own") with the D&D Beyond panel while you hold no character; "seat" is "Your seat" (token,
// sound, look). Your own tile turns the card into your seat in place, Back or Escape turns it
// back (`viewMorph.ts`). The map downloads underneath so Start is quick.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { SecondaryButton } from '@dnd/ui';
import { ArrowLeft } from '@dnd/ui/icons';
import type { TokensState } from '@dnd/mechanics/tokens';
import { usePortrait } from '../../modules/tokens/portrait';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useModuleState, useSessionStore } from '../../session/store';
import { ConnectionNotice } from '../Connection';
import { TableToaster } from '../TableToaster';
import { leaveTable } from '../top/sessionActions';
import { MakeYourOwn } from './CharacterPicker';
import { LobbyBackdrop } from './LobbyBackdrop';
import { pcDefs, pcOf, useDmName, useTable } from './lobbyState';
import { useLobbyLoading } from './loading';
import { arrive } from './motion';
import { PartyRow } from './PartyRow';
import { SeatView } from './SeatView';
import { BeyondStatus, SetupSteps, SheetCard, WaitingForSheet } from './SheetCard';
import { ViewMorph, type LobbyView } from './viewMorph';

/** While you hold no character: bring a D&D Beyond sheet, its steps folded behind "Set it up". */
function SheetPanel() {
  const connected = useDetectedSheet((s) => s.connected);
  const character = useDetectedSheet((s) => s.character);
  const { playersMakePcs } = useTable();
  const [steps, setSteps] = useState(false);
  return (
    <section className="flex flex-col gap-4 rounded-float border border-line bg-panel-2 p-4 sm:px-5" aria-labelledby="lobby-sheet-title" data-morph>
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

/** Fades its content in whenever `k` changes after the first render. */
function Fresh({ k, className, children }: { k: string; className?: string; children: ReactNode }) {
  const [first] = useState(k);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (k !== first) arrive(ref.current);
  }, [k, first]);
  return (
    <div ref={ref} key={k} className={className}>
      {children}
    </div>
  );
}

/** The campaign's cover, small, beside its name; its place is kept while the picture loads. */
function LobbyCover({ assetId }: { assetId: string }) {
  const url = usePortrait(assetId);
  return (
    <span aria-hidden data-testid="lobby-cover" className="block aspect-video h-9 shrink-0 overflow-hidden rounded-key border border-line bg-panel-2 sm:h-11">
      {url && <img src={url} alt="" className="size-full object-cover" />}
    </span>
  );
}

/** A player's page on a table that has not started. */
/** `fading`: the lobby fading out over the table, which already shows the toasts and the connection notice. */
export function Lobby({ fading = false }: { fading?: boolean } = {}) {
  const dm = useDmName();
  const campaign = useSessionStore((s) => s.session?.campaignName);
  const cover = useSessionStore((s) => s.session?.coverAssetId);
  const scene = useSessionStore((s) => s.session?.scenes.find((sc) => sc.id === s.session?.activeSceneId) ?? null);
  const you = useSessionStore((s) => s.you);
  const tokens = useModuleState<TokensState>('tokens');
  const { lobbyShowsScene, playersMakePcs } = useTable();
  const load = useLobbyLoading();
  const mine = pcOf(tokens, you?.identityId);
  const [making, setMaking] = useState(false);
  const [view, setView] = useState<LobbyView>('party');
  // The character this seat has just saved the token of: from then on the summary, not the editor.
  const [savedId, setSavedId] = useState<string | null>(null);
  const [morph] = useState(() => new ViewMorph());
  const stage = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const seatButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);

  /** Turns the card to the other view: note the one on screen, then swap. */
  const go = useCallback(
    (next: LobbyView) => {
      if (next === view) return;
      if (stage.current && body.current) morph.capture(stage.current, body.current);
      moved.current = true;
      setView(next);
    },
    [view, morph],
  );

  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    if (stage.current && body.current) morph.play(stage.current, body.current, view);
    (view === 'seat' ? heading.current : seatButton.current)?.focus({ preventScroll: true });
  }, [view, morph]);
  useEffect(() => {
    const el = stage.current;
    return () => morph.clear(el);
  }, [morph]);

  // A character just claimed, made or handed over turns the card to "Your seat" on its token, as
  // the lobby always showed the editor straight after a pick. A return visit with one already
  // held does not. Heard before React redraws, so the party row is still there to leave from.
  useEffect(
    () =>
      useSessionStore.subscribe((s, prev) => {
        const now = pcOf(s.session?.modules.tokens as TokensState | undefined, s.you?.identityId);
        const before = pcOf(prev.session?.modules.tokens as TokensState | undefined, prev.you?.identityId);
        if (!now || now.id === before?.id) return;
        setMaking(false);
        go('seat');
      }),
    [go],
  );

  const free = pcDefs(tokens).some((d) => !d.ownerIdentityId && !d.ownerName);
  const pickLine =
    free && playersMakePcs
      ? 'Pick a free character, or make your own.'
      : free
        ? 'Pick a free character.'
        : playersMakePcs
          ? 'Make your own character.'
          : 'The DM has no characters ready yet. They will appear here.';

  const line =
    view === 'seat' ? (
      <p className="truncate text-[13px] text-text">
        {mine ? (
          <>
            {you?.name}, playing <span data-testid="lobby-mine">{mine.name}</span>
          </>
        ) : (
          `${you?.name}, no character yet`
        )}
      </p>
    ) : !mine ? (
      <p className="text-[13px] text-text">{pickLine}</p>
    ) : (
      lobbyShowsScene &&
      scene && (
        <p className="hidden text-xs text-text-3 sm:block" data-testid="lobby-scene">
          Scene · {scene.name}
        </p>
      )
    );

  const title = (
    <h1 className="min-w-0 max-w-full truncate text-[22px] font-medium tracking-tight text-text sm:text-[28px]" data-testid="lobby-table">
      {campaign || (dm ? `${dm}'s table` : 'The table')}
    </h1>
  );

  return (
    <div data-page="table" className="relative min-h-full overflow-x-clip bg-bg text-text" data-testid="lobby">
      {lobbyShowsScene && scene && <LobbyBackdrop scene={scene} />}
      {/* Held near the top rather than centred, so the header stays put while the card's height changes;
          as wide as the window, scrollbar or not, so it does not step sideways when the page starts to scroll. */}
      <div className="relative flex min-h-[100dvh] w-screen items-start justify-center p-4 sm:px-4 sm:pt-[max(2rem,10vh)] sm:pb-8">
        <main
          className="flex w-full max-w-[960px] flex-col gap-6 rounded-float border border-line bg-panel px-4 pt-6 pb-4 shadow-e sm:gap-9 sm:p-10"
          data-view={view}
          onKeyDown={(e) => {
            if (e.key !== 'Escape' || view !== 'seat' || e.defaultPrevented) return;
            e.stopPropagation();
            go('party');
          }}
        >
          <header className="flex flex-col items-center gap-1 text-center sm:gap-1.5">
            {cover ? (
              <div className="flex max-w-full items-center gap-3">
                <LobbyCover assetId={cover} />
                {title}
              </div>
            ) : (
              title
            )}
            <p className="text-sm text-text-2 sm:text-[15px]" data-testid="lobby-waiting">
              Waiting for {dm ?? 'the DM'} to start
            </p>
            <Fresh k={view} className="flex max-w-full justify-center">
              {line}
            </Fresh>
          </header>

          <div ref={stage} className="relative">
            <div ref={body} className="flex flex-col gap-6 sm:gap-9">
              {view === 'party' ? (
                <>
                  <PartyRow load={load} making={making} onMake={() => setMaking(true)} onOpenSeat={() => go('seat')} seatRef={seatButton} />
                  {making && !mine && (
                    <div className="mx-auto w-full max-w-sm" data-morph>
                      <MakeYourOwn onDone={() => setMaking(false)} />
                    </div>
                  )}
                  {!mine && <SheetPanel />}
                </>
              ) : (
                <SeatView savedId={savedId} onSaved={setSavedId} onRelease={() => go('party')} headingRef={heading} />
              )}
            </div>
          </div>

          <footer className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:pt-5">
            <Fresh k={view} className="flex flex-col sm:flex-row">
              {view === 'seat' ? (
                <SecondaryButton icon={ArrowLeft} className="max-sm:h-11 max-sm:w-full max-sm:text-sm sm:h-9 sm:px-3.5 sm:text-[13px]" data-testid="lobby-seat-back" onClick={() => go('party')}>
                  Back to the party
                </SecondaryButton>
              ) : (
                <p className="text-center text-[13px] text-text-2 sm:text-left">
                  <span className="sm:hidden">{mine ? 'Tap your token for picture, sound and theme.' : 'Tap your own seat for sound and theme.'}</span>
                  <span className="hidden sm:inline">{mine ? 'Click your token to change its picture, your sound and the theme.' : 'Click your own seat for sound and theme.'}</span>
                </p>
              )}
            </Fresh>
            <SecondaryButton className="max-sm:h-11 max-sm:w-full max-sm:text-sm sm:h-9 sm:px-3.5 sm:text-[13px]" data-testid="lobby-leave" onClick={leaveTable}>
              Leave table
            </SecondaryButton>
          </footer>
        </main>
      </div>
      {!fading && <ConnectionNotice />}
      {!fading && <TableToaster />}
    </div>
  );
}
