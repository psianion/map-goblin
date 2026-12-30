import { useEffect, useRef, useState } from 'react';
import { SheetLinkPrompt } from '../components/SheetLinkPrompt';
import { CrossingChips } from '../modules/crossings/CrossingChips';
import { CrossingMenu } from '../modules/crossings/CrossingMenu';
import { DoorCard } from '../modules/doors/DoorCard';
import { LightCard } from '../modules/lights/LightCard';
import { useRollInTitle } from '../modules/rolls/rollInTitle';
import { StoryOverlay } from '../modules/story/StoryOverlay';
import { useKeyWalk } from '../modules/tokens/keyWalk';
import { PartyRail } from '../modules/tokens/PartyRail';
import { TokenMenu } from '../modules/tokens/TokenMenu';
import { GameRenderer } from '../renderer/GameRenderer';
import { UnderCurtain } from '../renderer/curtain/UnderCurtain';
import { ConnectionNotice } from '../shell/Connection';
import { DiagnosticsChip } from '../shell/DiagnosticsChip';
import { CombatBar } from '../shell/combat/CombatBar';
import { TurnBar } from '../shell/combat/TurnBar';
import { Dock } from '../shell/dock/Dock';
import { useDockMounts } from '../shell/dock/useDockTabs';
import { useHotkeys } from '../shell/hotkeys';
import { useMapLayers } from '../shell/mapLayers';
import { MarksLayer } from '../shell/marks/MarksLayer';
import { useFrozen } from '../shell/pause';
import { PauseOverlay } from '../shell/PauseOverlay';
import { PinCard } from '../shell/marks/PinCard';
import { PhoneBar } from '../shell/phone/PhoneBar';
import { TableRail } from '../shell/rail/Rail';
import { SheetHost } from '../shell/sheets/SheetHost';
import { TabColumn } from '../shell/sheets/TabColumn';
import { TableToaster } from '../shell/TableToaster';
import { Lobby } from '../shell/lobby/Lobby';
import { LobbyStrip } from '../shell/lobby/LobbyStrip';
import { useAwaitsTable, useInLobby } from '../shell/lobby/lobbyState';
import { useSayReady } from '../shell/lobby/loading';
import { PartyStartLayer } from '../shell/lobby/PartyStartLayer';
import { PickCharacterCard } from '../shell/lobby/PickCharacterCard';
import { useFrameMyToken } from '../shell/lobby/useFrameMyToken';
import { InviteCard } from '../shell/top/InviteCard';
import { TitleCard } from '../shell/top/TitleCard';
import { TopRight } from '../shell/top/TopRight';
import { WaitingCard } from '../shell/WaitingCard';
import { ZoomPill } from '../shell/ZoomPill';
import { stampTableOpened } from '../session/dmTokens';
import { resumeSeat, useRole, useSessionStore } from '../session/store';
import { useRefusalToasts } from '../session/useRefusalToasts';
import { useTriggerToasts } from '../session/useTriggerToasts';

// The play side's registrations (Token type and Character sheets, Beyond20).
import '../modules/initiative';
import '../modules/rolls/beyond20';
import '../modules/tokens';
// The chrome's registries: dock tabs, rail tools, sheets.
import '../shell/dock/tabs';
import '../shell/rail/tools';
import '../shell/sheets';

/**
 * §2.6: the table. The renderer owns the whole viewport and the chrome floats over it: title
 * card and rail on the left, presence and menus top right, the DM's dock along the bottom,
 * sheets on the right, the phone bar under a player's thumb.
 *
 * D9: the whole page is `h-full` off `#root`, never `100vh`.
 */
export default function GameTable() {
  const role = useRole();

  // A refresh unmounts everything but the seat is in sessionStorage: take it back.
  useEffect(() => {
    resumeSeat();
    // The home page's continue card offers the game this browser entered last.
    stampTableOpened(useSessionStore.getState().token);
  }, []);

  // Trigger narration and refused commands have to be heard whatever is open.
  useTriggerToasts();
  useRefusalToasts();
  useRollInTitle();

  // What every seat draws on the map, and the DM's dock tabs' own overlays.
  useMapLayers(role);
  useDockMounts(role);

  // A player's W, A, S and D, ahead of the hotkeys: the listener added first has the key first.
  useKeyWalk();
  // One shell-wide keydown listener (registries plus board 9's fixed keys): see hotkeys.ts.
  useHotkeys();

  // A player's seat while the DM has paused the table: grey and out of reach (PauseOverlay).
  const frozen = useFrozen();

  // Table lobby pass: a player waits in the lobby, with no map, until the DM starts the table;
  // then the camera goes to their token.
  const lobby = useInLobby();
  // Until the snapshot says which, a player's seat draws neither: no map before the lobby,
  // only the connection notice in case the seat never gets that far.
  const waiting = useAwaitsTable();
  useFrameMyToken(role === 'player' && !lobby);
  // The DM's Party panel shows each seat Ready once its map is on screen.
  useSayReady(role === 'player' && !lobby);

  // At Start the map mounts at once and the lobby fades out over it, the same lobby kept
  // mounted (its download is not run again). No fade with reduced motion.
  const [wasLobby, setWasLobby] = useState(lobby);
  const [fading, setFading] = useState(false);
  if (wasLobby !== lobby) {
    setWasLobby(lobby);
    setFading(!lobby && typeof HTMLElement.prototype.animate === 'function' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  }
  const fade = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = fade.current;
    if (!fading || !el) return;
    const ramp = el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: 'ease-out', fill: 'forwards' });
    ramp.onfinish = () => setFading(false);
    return () => ramp.cancel();
  }, [fading]);

  return (
    <>
      {waiting ? (
        <div data-page="table" data-testid="table-waiting" className="relative h-full bg-bg text-text">
          <ConnectionNotice />
        </div>
      ) : (
        !lobby && <Table frozen={frozen} role={role} />
      )}
      {(lobby || fading) && (
        <div ref={fade} inert={fading} className={fading ? 'pointer-events-none fixed inset-0 z-[60] overflow-hidden' : 'contents'}>
          <Lobby fading={fading} />
        </div>
      )}
    </>
  );
}

function Table({ frozen, role }: { frozen: boolean; role: ReturnType<typeof useRole> }) {
  // Clipped: the chrome floats inside the page and nothing is meant to scroll it. A pill
  // sliding in past the right edge once made the page a pixel wider, so a scrollbar came
  // and went and the map's canvas was resized (cleared) twice per hover.
  return (
    <div
      data-page="table"
      className={`relative h-full overflow-hidden bg-bg text-text transition-[filter] duration-200 ease-out motion-reduce:transition-none ${frozen ? 'grayscale' : ''}`}
      inert={frozen}
      data-frozen={frozen || undefined}
    >
      <main className="relative h-full">
        {/* The renderer's true pixel size is what is visible, so fit-to-screen fits (D9). */}
        <div className="absolute inset-0">
          <GameRenderer />
          {/* What is pinned to the map goes while the scene-change clouds are up. */}
          <UnderCurtain>
            <MarksLayer />
            <PartyStartLayer />
          </UnderCurtain>
        </div>

        <UnderCurtain>
          <CrossingMenu />
          <CrossingChips />
        </UnderCurtain>
        <TokenMenu />
        <UnderCurtain>
          <DoorCard />
          <LightCard />
          <PinCard />
        </UnderCurtain>

        <TitleCard />
        <LobbyStrip />
        <TableRail />
        <TopRight />
        <TurnBar />
        <CombatBar railed />
        <TabColumn />
        <PartyRail />
        {role === 'dm' ? <Dock /> : <ZoomPill />}
        <SheetHost />
        <PhoneBar />
        <InviteCard />
        <WaitingCard />
        <StoryOverlay />
        <DiagnosticsChip />
        <ConnectionNotice />
        <TableToaster />

        <SheetLinkPrompt />
      </main>
      <PauseOverlay />
      <PickCharacterCard />
    </div>
  );
}
