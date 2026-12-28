import { useEffect, useState } from 'react';
import type { PlayerInfo } from '@dnd/core/src/shared/protocol';
import type { Token, TokensState } from '@dnd/mechanics/tokens';
import {
  Button,
  Caption,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Separator,
  SwitchRow,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  formatBytes,
} from '@dnd/ui';
import { Users } from '@dnd/ui/icons';
import { endSession, getDiscordLink, setAllowGuests, type DiscordLink } from '../../session/auth';
import { useModuleState, useSessionStore } from '../../session/store';
import { librarySize, runLibrary, useTableAssets } from '../../renderer/assetLoading';
import { seatColour } from '../seatColour';
import { useInviteCode } from './inviteCode';
import { DiscordAvatar } from './DiscordAvatar';
import { isGuest, withoutSupersededSeats } from './roster';
import { openTokensTab } from '../../modules/tokens/tokensTabState';
import { exportCampaign, leaveTable, setTableSwitch, type TableSwitches } from './sessionActions';
import { ResetSessionDialog } from './ResetDialogs';

/** One empty roster while the session is on its way, so the store never sees a fresh array per read. */
const NO_PLAYERS: readonly PlayerInfo[] = [];

function sceneTokens(state: TokensState | undefined, sceneId: string | null): Token[] {
  const scene = sceneId ? state?.byScene?.[sceneId] : undefined;
  return scene ? Object.values(scene).filter((t): t is Token => !!t && typeof t.id === 'string') : [];
}

/** Who is here, and for the DM the token each player holds; characters are handed out in the Tokens tab's Party view. */
function Roster({ dm }: { dm: boolean }) {
  const roster = useSessionStore((s) => s.session?.players ?? NO_PLAYERS);
  const youId = useSessionStore((s) => s.you?.identityId);
  const sceneId = useSessionStore((s) => s.session?.activeSceneId ?? null);
  const tokens = sceneTokens(useModuleState<TokensState>('tokens'), sceneId);
  const people = withoutSupersededSeats(roster);
  return (
    <ul className="flex flex-col gap-1" data-testid="session-roster">
      {people.map((p) => {
        const owned = tokens.find((t) => t.ownerId === p.identityId);
        return (
          <li key={p.identityId} className="flex h-8 items-center gap-2 text-xs text-text-2" data-connected={p.connected}>
            <DiscordAvatar
              src={p.discord?.avatar}
              className={p.connected ? 'size-5' : 'size-5 opacity-40'}
              fallback={
                <span
                  aria-hidden
                  className={p.connected ? 'size-2 shrink-0 rounded-pill' : 'size-2 shrink-0 rounded-pill opacity-40'}
                  style={{ backgroundColor: seatColour(p.identityId) }}
                />
              }
            />
            <span className="min-w-0 truncate text-text">{p.name}</span>
            {p.identityId === youId && <span className="text-text-3">(you)</span>}
            {isGuest(p, roster) && <span className="text-text-3">guest</span>}
            {!p.connected && <span className="text-text-3">away</span>}
            {p.role === 'dm' && <span className="ml-auto rounded-key border border-line px-1.5 text-text-3">DM</span>}
            {dm && p.role === 'player' && (
              <span className="ml-auto max-w-36 truncate text-text-3" data-testid={`seat-token-${p.identityId}`}>
                {owned ? owned.name || 'Unnamed' : 'No token'}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function EndSession() {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!confirming) {
    return (
      <Button variant="destructive" size="sm" data-testid="end-session" onClick={() => setConfirming(true)}>
        End session
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        variant="destructive"
        size="sm"
        data-testid="end-session-confirm"
        disabled={busy}
        onClick={async () => {
          const { session, token } = useSessionStore.getState();
          if (!session || !token) return;
          setBusy(true);
          setError(null);
          try {
            await endSession(session.sessionId, token);
          } catch (e) {
            setBusy(false);
            setConfirming(false);
            setError(e instanceof Error ? e.message : String(e));
          }
        }}
      >
        End for everyone?
      </Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => setConfirming(false)}>
        Cancel
      </Button>
      {error && (
        <p role="alert" className="basis-full text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** After Start: send the players back to the lobby, behind a confirm line (table lobby pass). */
function BackToLobby() {
  const started = useModuleState<TableSwitches & { started?: boolean }>('table')?.started !== false;
  const [confirming, setConfirming] = useState(false);
  if (!started) return null;
  if (!confirming) {
    return (
      <Button variant="outline" size="sm" className="self-start" data-testid="back-to-lobby" onClick={() => setConfirming(true)}>
        Back to lobby
      </Button>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-text-2">Players go back to the lobby. Tokens stay where they are.</p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          data-testid="back-to-lobby-confirm"
          onClick={() => {
            useSessionStore.getState().sendCommand('table', 'start', { on: false });
            setConfirming(false);
          }}
        >
          Back to lobby
        </Button>
        <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/**
 * Reset session (table reset, Part B): opens the confirm box, which lives outside the popover.
 * Greyed out until the table has been started once, with the reason on hover and focus.
 */
function ResetSession({ onReset }: { onReset: () => void }) {
  const startedOnce = useModuleState<TableSwitches & { startedOnce?: boolean }>('table')?.startedOnce === true;
  const button = (
    <Button variant="outline" size="sm" data-testid="reset-session-open" disabled={!startedOnce} onClick={onReset}>
      Reset session…
    </Button>
  );
  if (startedOnce) return button;
  // A disabled button takes no pointer or focus, so the reason sits on a focusable wrapper.
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="inline-flex rounded-control" data-testid="reset-session-why" />}>
        {button}
      </TooltipTrigger>
      <TooltipContent>The table has not started yet</TooltipContent>
    </Tooltip>
  );
}

/** The DM's own download of every set, for running scenes later without waiting. Players never get it. */
function LibraryDownload() {
  const status = useTableAssets((s) => s.library.status);
  // Read on render: the manifests are in once the boot is, and the menu opens long after.
  const size = librarySize();
  const label =
    status === 'running' || status === 'paused'
      ? 'Downloading the library…'
      : status === 'done'
        ? 'Library downloaded'
        : `Download the full library${size > 0 ? ` · ${formatBytes(size)}` : ''}`;
  return (
    <Button
      variant="outline"
      size="sm"
      className="self-start"
      data-testid="library-download"
      disabled={status !== 'idle' && status !== 'failed'}
      onClick={() => void runLibrary()}
    >
      {label}
    </Button>
  );
}

/**
 * On a campaign linked to a Discord server: whether players without Discord may join by name.
 * Asked for when the menu opens, and absent unless the server says the campaign is linked.
 * The lobby's settings show the same switch: the server's answer is the one state both read.
 */
export function AllowGuests() {
  const [link, setLink] = useState<DiscordLink | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const { session, token } = useSessionStore.getState();
    if (!session || !token) return;
    let live = true;
    void getDiscordLink(session.campaignId, token).then((found) => live && setLink(found));
    return () => {
      live = false;
    };
  }, []);
  if (!link) return null;
  return (
    <div className="flex flex-col gap-1" data-testid="allow-guests">
      <SwitchRow
        label="Allow guests without Discord"
        className="w-full"
        checked={link.allowGuests}
        disabled={busy}
        onCheckedChange={async (on) => {
          const { session, token } = useSessionStore.getState();
          if (!session || !token) return;
          setBusy(true);
          setError(null);
          try {
            setLink(await setAllowGuests(session.campaignId, token, on));
          } catch {
            setError("That didn't save. Try again.");
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** The DM's half: invite code, the table switches, export, the library, Reset and End session. */
function DmControls({ onResetSession }: { onResetSession: () => void }) {
  const code = useInviteCode();
  const table = useModuleState<TableSwitches>('table');
  const [exportNote, setExportNote] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  return (
    <>
      {code && (
        <div className="flex items-center gap-2 text-xs text-text-2">
          Invite code
          <code className="ml-auto font-mono text-sm tracking-widest text-text" data-testid="session-invite-code">
            {code}
          </code>
        </div>
      )}
      <Separator />
      <SwitchRow
        label="Pause the table"
        className="w-full"
        checked={!!table?.paused}
        disabled={!table}
        onCheckedChange={(on) => setTableSwitch('pause', on)}
      />
      <SwitchRow
        label="Lock token movement"
        className="w-full"
        checked={!!table?.movementLocked}
        disabled={!table}
        onCheckedChange={(on) => setTableSwitch('lock-movement', on)}
      />
      <div className="flex flex-col gap-0.5">
        <SwitchRow
          label="Limit movement to speed"
          className="w-full"
          checked={!!table?.speedLimit}
          disabled={!table}
          onCheckedChange={(on) => setTableSwitch('limit-speed', on)}
        />
        <p className="text-xs text-text-3">In a fight, players move on their turn, up to a Dash.</p>
      </div>
      <AllowGuests />
      <BackToLobby />
      <Separator />
      <div className="flex flex-col gap-1">
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          data-testid="export-campaign"
          disabled={exporting}
          onClick={async () => {
            setExporting(true);
            setExportNote(await exportCampaign());
            setExporting(false);
          }}
        >
          Export campaign
        </Button>
        <p className="text-xs text-text-3">
          {exportNote ?? 'Maps, state and art in one zip. Importing an archive is not supported yet.'}
        </p>
      </div>
      <LibraryDownload />
      <div className="flex flex-wrap items-center gap-2">
        <ResetSession onReset={onResetSession} />
        <EndSession />
      </div>
    </>
  );
}

/** Top right: the Session menu. The DM runs the table from it; a player can leave. */
export function SessionMenu() {
  const role = useSessionStore((s) => s.you?.role);
  const [open, setOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  if (!role) return null;
  const dm = role === 'dm';
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-xs" data-testid="session-menu">
              <Users aria-hidden strokeWidth={1.75} className="size-4" />
              Session
            </Button>
          }
        />
        <PopoverContent align="end" className="flex w-80 flex-col gap-3 p-3" data-testid="session-popover">
          <Caption>At the table</Caption>
          <Roster dm={dm} />
          {dm && (
            <Button variant="outline" size="sm" className="self-start" data-testid="open-party-seats" onClick={() => { setOpen(false); openTokensTab('party'); }}>
              Hand out characters
            </Button>
          )}
          {dm ? (
            <DmControls
              onResetSession={() => {
                setOpen(false);
                setResetting(true);
              }}
            />
          ) : (
            <Button
              variant="outline"
              size="sm"
              className="self-start"
              data-testid="leave-table"
              onClick={leaveTable}
            >
              Leave table
            </Button>
          )}
        </PopoverContent>
      </Popover>
      {dm && <ResetSessionDialog open={resetting} onOpenChange={setResetting} />}
    </>
  );
}
