// The lobby (table lobby pass, plan 3.6): a player's whole page while the DM sets up. No map:
// the table, your character (pick one, make one, then its picture and ring), everyone at the
// table with a ready mark, and the map downloading underneath so Start is quick.

import { SecondaryButton, cn, progressFraction } from '@dnd/ui';
import { Check } from '@dnd/ui/icons';
import { notify } from '@dnd/ui/toast';
import type { TokensState } from '@dnd/mechanics/tokens';
import { useState } from 'react';
import { useTableAssets } from '../../renderer/assetLoading';
import { useDetectedSheet } from '../../session/detectedSheet';
import { useModuleState, useSessionStore } from '../../session/store';
import { classLevel } from '../../modules/tokens/tokenMarks';
import { LinkMark } from '../../modules/tokens/SheetMarks';
import { SceneThumb } from '../../modules/scene/SceneThumb';
import { TokenArtEditor } from '../../modules/tokens/TokenArtEditor';
import { TokenPortrait } from '../../modules/tokens/TokenPortrait';
import { ConnectionNotice } from '../Connection';
import { seatColour } from '../seatColour';
import { TableToaster } from '../TableToaster';
import { DiscordAvatar } from '../top/DiscordAvatar';
import { isGuest, withoutSupersededSeats } from '../top/roster';
import { leaveTable } from '../top/sessionActions';
import { CharacterPicker } from './CharacterPicker';
import { pcOf, sendCommand, useRoster, useTable } from './lobbyState';
import { useLobbyLoading, type LobbyLoad } from './loading';
import { SeatStatus } from './SeatRoster';
import { BeyondLine, BeyondStatus, LinkOffer, LinkedLine, SetupSteps, SheetCard, SwitchOffer, WaitingForSheet } from './SheetCard';

const LOAD_WORDS: Record<LobbyLoad['state'], string> = {
  loading: 'Getting the map ready',
  ready: 'Map ready',
  failed: 'The map loads when the table starts',
};

const PANEL = 'rounded-float border border-line bg-panel';

/** The human DM the table waits for: never the bot's service seat, a connected seat first. */
function useDmName(): string | undefined {
  return useSessionStore((s) => {
    const dms = s.session?.players.filter((p) => p.role === 'dm' && !p.service) ?? [];
    return (dms.find((p) => p.connected) ?? dms[0])?.name;
  });
}

function YourCharacter() {
  const tokens = useModuleState<TokensState>('tokens');
  const you = useSessionStore((s) => s.you?.identityId);
  const dm = useDmName();
  const connected = useDetectedSheet((s) => s.connected);
  const character = useDetectedSheet((s) => s.character);
  const { playersMakePcs } = useTable();
  const [editing, setEditing] = useState(false);
  // The character this seat has just saved the token of: from then on the summary, not the editor.
  const [savedId, setSavedId] = useState<string | null>(null);
  const mine = pcOf(tokens, you);
  // Saved here, or linked with the same sheet open and a picture already on the token: nothing is left to do.
  const returning = !!mine && (savedId === mine.id || (!!mine.sheet && !!character && character.sheet.id === mine.sheet.id && !!mine.imageAssetId));
  return (
    <section className={cn(PANEL, 'flex flex-col gap-4 p-4 sm:p-5')} aria-labelledby="lobby-character" data-testid="lobby-character">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="lobby-character" className="text-sm font-medium text-text">
          Your character
        </h2>
        {mine ? (
          <SecondaryButton
            data-testid="lobby-change"
            onClick={() => {
              setSavedId(null);
              sendCommand('tokens', 'pc-release', {});
            }}
          >
            Choose a different one
          </SecondaryButton>
        ) : (
          <BeyondStatus />
        )}
      </div>
      {mine && you ? (
        <div className="flex flex-col gap-4">
          <BeyondLine mine={mine} showLinked={returning && !editing} />
          {!mine.sheet && character && <LinkOffer mine={mine} character={character} />}
          {mine.sheet && character && character.sheet.id !== mine.sheet.id && <SwitchOffer character={character} />}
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
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:gap-6">
              <div className="flex min-w-0 flex-col gap-1 sm:w-40 sm:pt-1">
                <span className="truncate text-lg font-medium text-text" data-testid="lobby-mine">
                  {mine.name}
                </span>
                {mine.sheet ? <LinkedLine mine={mine} /> : <span className="text-xs text-text-3">Set the picture and ring the table sees on the map.</span>}
              </div>
              <TokenArtEditor
                key={mine.id}
                name={mine.name}
                imageAssetId={mine.imageAssetId}
                ring={mine.ring}
                defaultRing={seatColour(you)}
                onSave={(art) => {
                  sendCommand('tokens', 'pc-update', art);
                  notify.subtle('Token saved');
                  setSavedId(mine.id);
                  setEditing(false);
                }}
              />
            </div>
          )}
        </div>
      ) : (
        <>
          {!connected && <SetupSteps />}
          {connected && !character && <WaitingForSheet />}
          {connected && character ? (
            <div className="grid gap-4 sm:grid-cols-[minmax(0,260px)_minmax(0,1fr)]">
              <SheetCard character={character} canMake={playersMakePcs} />
              <div className="flex min-w-0 flex-col gap-2">
                <span className="text-[11px] text-text-3">Or pick one the DM made</span>
                <CharacterPicker />
              </div>
            </div>
          ) : (
            <CharacterPicker />
          )}
        </>
      )}
    </section>
  );
}

function Seats({ load }: { load: LobbyLoad }) {
  const roster = useRoster();
  const you = useSessionStore((s) => s.you?.identityId);
  const tokens = useModuleState<TokensState>('tokens');
  const { ready } = useTable();
  const players = withoutSupersededSeats(roster).filter((p) => p.role === 'player');
  return (
    <section className={cn(PANEL, 'flex flex-col gap-3 p-4 sm:p-5')} aria-labelledby="lobby-seats">
      <h2 id="lobby-seats" className="text-sm font-medium text-text">
        At the table
      </h2>
      <ul className="flex flex-col" data-testid="lobby-seats">
        {players.map((p) => {
          const pc = pcOf(tokens, p.identityId);
          const isReady = !!load.key && ready[p.identityId] === load.key;
          return (
            <li
              key={p.identityId}
              className="flex min-h-12 items-center gap-3 border-b border-line py-2 last:border-b-0"
              data-testid="lobby-seat"
              data-ready={isReady || undefined}
            >
              <DiscordAvatar
                src={p.discord?.avatar}
                className={cn('size-5', !p.connected && 'opacity-40')}
                fallback={<span aria-hidden className={cn('size-2.5 shrink-0 rounded-pill', !p.connected && 'opacity-40')} style={{ backgroundColor: seatColour(p.identityId) }} />}
              />
              {pc ? (
                <TokenPortrait name={pc.name} assetId={pc.imageAssetId} ring={pc.ring} className="size-8" />
              ) : (
                <span aria-hidden className="size-8 shrink-0 rounded-pill border border-dashed border-line-strong" />
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-[13px] text-text">
                  {p.name}
                  {p.identityId === you && <span className="text-text-3"> (you)</span>}
                  {isGuest(p, roster) && <span className="text-text-3"> · guest</span>}
                </span>
                <span className="flex min-w-0 items-center gap-1 text-[11px] text-text-3">
                  <span className="truncate">{pc ? (pc.sheet && classLevel(pc.sheet) ? `${pc.name}, ${classLevel(pc.sheet)}` : pc.name) : 'Choosing a character'}</span>
                  {pc?.sheet && <LinkMark sheet={pc.sheet} />}
                </span>
              </span>
              <span className="shrink-0">
                <SeatStatus seat={p} ready={isReady} />
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Footer({ load }: { load: LobbyLoad }) {
  const progress = useTableAssets((s) => s.map?.progress);
  const fraction = progressFraction(progress);
  return (
    <footer className="flex flex-col gap-3 border-t border-line pt-4 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:max-w-sm" role="status" aria-live="polite" data-testid="lobby-loading" data-state={load.state}>
        <span className="flex items-center gap-1.5 text-xs text-text-2">
          {load.state === 'ready' && <Check aria-hidden strokeWidth={2} className="size-3.5" />}
          {LOAD_WORDS[load.state]}
          {load.state === 'loading' && fraction !== null && <span className="font-mono text-text-3 tabular-nums">{Math.round(fraction * 100)}%</span>}
        </span>
        {load.state === 'loading' && (
          <span aria-hidden className="relative h-0.5 overflow-hidden rounded-[1px] bg-line">
            <span
              className="absolute inset-y-0 left-0 bg-ink transition-[width] duration-300 ease-out motion-reduce:transition-none"
              style={{ width: `${Math.round((fraction ?? 0.08) * 100)}%` }}
            />
          </span>
        )}
      </div>
      <SecondaryButton className="self-start sm:self-auto" data-testid="lobby-leave" onClick={leaveTable}>
        Leave table
      </SecondaryButton>
    </footer>
  );
}

/** A player's page on a table that has not started. */
export function Lobby() {
  const dm = useDmName();
  const campaign = useSessionStore((s) => s.session?.campaignName);
  const scene = useSessionStore((s) => s.session?.scenes.find((sc) => sc.id === s.session?.activeSceneId) ?? null);
  const { lobbyShowsScene } = useTable();
  const load = useLobbyLoading();
  return (
    <div data-page="table" className="relative min-h-full bg-bg text-text" data-testid="lobby">
      <div className="mx-auto flex min-h-[100dvh] w-full max-w-[1040px] flex-col gap-5 px-4 py-6 sm:px-8 sm:py-10">
        <header className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex min-w-0 flex-col gap-1">
            <h1 className="truncate text-2xl font-medium tracking-tight text-text" data-testid="lobby-table">
              {campaign || (dm ? `${dm}'s table` : 'The table')}
            </h1>
            <p className="text-sm text-text-2" data-testid="lobby-waiting">
              Waiting for {dm ?? 'the DM'} to start
            </p>
          </div>
          {lobbyShowsScene && scene && (
            <div className="flex items-center gap-3" data-testid="lobby-scene">
              <SceneThumb
                scene={{ ...scene, thumbnail: true }}
                className="flex h-12 w-16 shrink-0 items-center justify-center rounded-control border border-line bg-panel-2 text-sm text-text-3"
              />
              <span className="flex min-w-0 flex-col">
                <span className="text-[11px] text-text-3">Scene</span>
                <span className="truncate text-sm font-medium text-text">{scene.name}</span>
              </span>
            </div>
          )}
        </header>
        <main className="grid flex-1 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <YourCharacter />
          <Seats load={load} />
        </main>
        <Footer load={load} />
      </div>
      <ConnectionNotice />
      <TableToaster />
    </div>
  );
}
