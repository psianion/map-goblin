import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MAP_FILE_ACCEPT } from '@dnd/core/src/shared/mapFile';
import { useStore } from '@dnd/core/src/store/store';
import { Button, Caption, FloatBox, Input, PrimaryButton, QrCode, SecondaryButton, Tile, cn, timeAgo } from '@dnd/ui';
import { ArrowLeft, FilePlus2, Flag, LocateFixed, Upload } from '@dnd/ui/icons';
import { endpoints, setServerUrl } from '../endpoints';
import { navigate } from '../router';
import {
  UNREACHABLE,
  createCampaignAsDm,
  discordSignInEnabled,
  fetchActiveSession,
  fetchMapDoc,
  listCampaignsAsAdmin,
  listScenes,
  mintDmToken,
  redeemHandoff,
  startDiscordSignIn,
  startSession,
  uploadMapFile,
  type CampaignSummary,
  type DiscordDmSeats,
  type SceneMeta,
  type StartingPoint,
} from '../session/auth';
import { clearSignInReturn, readSignInReturn, redeemSignInOnce, type SignInReturn } from '../session/discordSignIn';
import { dmRefusal } from './SignInRefusal';
import { forgetDmToken, freshDmToken, saveDmToken, storedCampaigns, type StoredCampaign } from '../session/dmTokens';
import { SceneThumb } from '../modules/scene/SceneThumb';
import { Recordings } from '../replay/Recordings';
import { readMapFile } from '../session/mapFile';
import { useSessionStore } from '../session/store';
import { inviteLink } from '../shell/top/inviteCode';
import { startingRoomsOf, type StartingRoomOption, type StartingRoomPicker } from './startingRoom';

type Step = 'connect' | 'campaign' | 'map' | 'invite';

const STEPS: { id: Exclude<Step, 'connect'>; label: string }[] = [
  { id: 'campaign', label: 'Campaign' },
  { id: 'map', label: 'Map' },
  { id: 'invite', label: 'Invite' },
];

interface Campaign {
  campaignId: string;
  name: string;
  token: string;
}

/** Anything typed into the server field must be an address the browser can reach. */
function serverUrlError(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const { protocol } = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`);
    if (protocol !== 'http:' && protocol !== 'https:') throw new Error('scheme');
  } catch {
    return 'That is not an address the browser can reach. Try http://localhost:5620';
  }
  return null;
}

/** `#handoff=<code>` from the canvas's Open the table. */
function readHandoffCode(): string | null {
  const match = /(?:^#|&)handoff=([^&]+)/.exec(window.location.hash);
  return match ? decodeURIComponent(match[1]!) : null;
}

function clearHandoffCode(): void {
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

/**
 * The code is single use, and the page can mount more than once for one load (StrictMode in
 * dev runs effects twice): every mount for the same code shares the one redeem.
 */
const redeems = new Map<string, ReturnType<typeof redeemHandoff>>();
function redeemOnce(code: string): ReturnType<typeof redeemHandoff> {
  let pending = redeems.get(code);
  if (!pending) {
    pending = redeemHandoff(code);
    redeems.set(code, pending);
  }
  return pending;
}

/** A blank map: the editor's own default document, under a plain name. */
function blankMapText(): string {
  const core = useStore.getState();
  core.resetToDefault();
  const doc = core.getSerializableState();
  return JSON.stringify({ ...doc, mapSettings: { ...doc.mapSettings, name: 'Blank map' } });
}

/** The start tiles that are points, not rooms (table fix pass F18). */
const PARTY_START = '@party';
const MAP_CENTRE = '@centre';

/** A room's outline drawn into its start tile, so the DM picks the room by its shape. */
function RoomOutline({ ring }: { ring: [number, number][] }) {
  const xs = ring.map(([x]) => x);
  const ys = ring.map(([, y]) => y);
  const [minX, minY] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(Math.max(...xs) - minX, 1), Math.max(Math.max(...ys) - minY, 1)];
  const pad = Math.max(w, h) * 0.1;
  return (
    <svg
      aria-hidden
      data-testid="start-room-outline"
      viewBox={`${minX - pad} ${minY - pad} ${w + pad * 2} ${h + pad * 2}`}
      preserveAspectRatio="xMidYMid meet"
      className="absolute inset-1 text-text-2"
    >
      <polygon points={ring.map(([x, y]) => `${x},${y}`).join(' ')} fill="currentColor" fillOpacity={0.18} stroke="currentColor" strokeWidth={1.25} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * A DM's refused Discord sign-in, above the admin pass that is the other way in. With sign-in on,
 * `onAnotherAccount` goes back through Discord's approval screen, where the account can change.
 */
function DmRefusal({ refusal, onAnotherAccount }: { refusal: NonNullable<SignInReturn['refusal']>; onAnotherAccount?: () => void }) {
  const words = dmRefusal(refusal.reason, refusal.who);
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-control border border-line p-3 text-xs text-text-2" data-testid="host-refused" data-reason={refusal.reason}>
      <p className="text-sm font-medium text-text">{words.title}</p>
      <p>{words.why}</p>
      <p>{words.next}</p>
      {onAnotherAccount && (
        <Button variant="link" size="sm" className="self-start px-0" data-testid="host-other-account" onClick={onAnotherAccount}>
          Use another account
        </Button>
      )}
    </div>
  );
}

function Stepper({ step }: { step: Step }) {
  const at = STEPS.findIndex((s) => s.id === step);
  return (
    <ol className="flex items-center gap-2 text-xs" data-testid="host-steps">
      {STEPS.map((s, i) => (
        <li key={s.id} className={cn('flex items-center gap-2', i === at ? 'text-text' : 'text-text-3')} aria-current={i === at ? 'step' : undefined}>
          <span className={cn('flex size-5 items-center justify-center rounded-pill border font-mono', i <= at ? 'border-ink' : 'border-line')}>{i + 1}</span>
          {s.label}
          {i < STEPS.length - 1 && <span aria-hidden className="text-text-3">→</span>}
        </li>
      ))}
    </ol>
  );
}

function Section({ title, onBack, children, testId }: { title: string; onBack?: () => void; children: ReactNode; testId: string }) {
  return (
    <section className="flex flex-col gap-4" data-testid={testId}>
      <div className="flex items-center gap-2">
        {onBack && (
          <Button variant="ghost" size="sm" data-testid="host-back" onClick={onBack}>
            <ArrowLeft aria-hidden strokeWidth={1.75} className="size-4" />
            Back
          </Button>
        )}
        <h2 className="text-base font-medium text-text">{title}</h2>
      </div>
      {children}
    </section>
  );
}

/**
 * Board 7: the DM's host flow. Campaign → Map → Invite, each with Back. The server and pass
 * step only shows while this browser holds no valid DM token, and "Different DM or new
 * campaign" always brings it back. A `#handoff=` from the canvas lands on the Map step with
 * the campaign chosen.
 */
export default function HostSetup() {
  const [step, setStep] = useState<Step>(() => (storedCampaigns().length > 0 ? 'campaign' : 'connect'));
  const [serverUrl, setServerField] = useState(endpoints.httpBase);
  const [adminPass, setAdminPass] = useState('');
  const [serverCampaigns, setServerCampaigns] = useState<CampaignSummary[] | null>(null);
  const [newName, setNewName] = useState('');
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [scenes, setScenes] = useState<SceneMeta[]>([]);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [rooms, setRooms] = useState<StartingRoomOption[]>([]);
  const [levels, setLevels] = useState<StartingRoomPicker['levels']>([]);
  const [startRoomId, setStartRoomId] = useState('');
  const [partyStart, setPartyStart] = useState<StartingRoomPicker['partyStart']>(undefined);
  const [centre, setCentre] = useState<StartingRoomPicker['centre']>(null);
  const [inviteCode, setInviteCode] = useState<string | null>(null);
  const [resumed, setResumed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<SignInReturn['refusal']>(null);
  /** F4: this server signs DMs in with Discord, so the connect step offers it beside the pass. */
  const [discordOn, setDiscordOn] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const handoff = useRef(false);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const resolvedServer = serverUrl.trim() || endpoints.httpBase;
  const serverError = serverUrlError(serverUrl);

  /** A campaign in hand: a table already live resumes on Invite, else its library opens on Map. */
  const enterCampaign = async (c: Campaign, resumeLive = true): Promise<void> => {
    setCampaign(c);
    setSceneId(null);
    setRooms([]);
    setLevels([]);
    setStartRoomId('');
    setPartyStart(undefined);
    setCentre(null);
    const active = resumeLive ? await fetchActiveSession(c.campaignId, c.token).catch(() => null) : null;
    if (active) {
      setInviteCode(active.inviteCode);
      setResumed(true);
      setStep('invite');
      return;
    }
    setResumed(false);
    setInviteCode(null);
    setScenes((await listScenes(c.campaignId, c.token)).scenes);
    setStep('map');
  };

  // The canvas handed the DM over: redeem the code once, keep the token, open its library.
  // A DM back from Discord (`?signin=`) lands the same way, in the same stored campaigns.
  useEffect(() => {
    if (handoff.current) return;
    handoff.current = true;
    const back = readSignInReturn();
    if (back.code || back.refusal) clearSignInReturn();
    if (back.refusal) {
      setRefusal(back.refusal);
      setStep('connect');
    }
    if (back.code) {
      const signIn = back.code;
      void run(async () => {
        const res = await redeemSignInOnce<DiscordDmSeats>(signIn);
        if (res === 'unreachable') throw new Error(UNREACHABLE);
        if (res === 'expired') {
          setRefusal({ reason: 'expired' });
          setStep('connect');
          return;
        }
        // Saved last to first, so the stored list keeps the server's order (each save goes on top).
        for (const c of [...res.campaigns].reverse()) {
          saveDmToken({ campaignId: c.campaignId, name: c.campaignName, server: endpoints.httpBase }, c.token);
        }
        // One campaign (Open the table from Discord) opens its library; several are picked from.
        const only = res.campaigns.length === 1 ? res.campaigns[0]! : null;
        if (only) await enterCampaign({ campaignId: only.campaignId, name: only.campaignName, token: only.token });
        else setStep('campaign');
      });
      return;
    }
    const code = readHandoffCode();
    if (!code) return;
    void run(async () => {
      const res = await redeemOnce(code);
      clearHandoffCode();
      saveDmToken({ campaignId: res.campaignId, name: res.campaignName, server: endpoints.httpBase }, res.token);
      const c = { campaignId: res.campaignId, name: res.campaignName, token: res.token };
      // Table fix pass F1: a table already running carries on, on the scene the canvas named,
      // with the same code and players. Opening never ends it.
      const live = await fetchActiveSession(c.campaignId, c.token).catch(() => null);
      if (live && res.sceneId) {
        const opened = await startSession(c.campaignId, c.token, undefined, res.sceneId);
        setCampaign(c);
        setInviteCode(opened.inviteCode);
        setResumed(true);
        setStep('invite');
        return;
      }
      await enterCampaign(c, !!live);
      if (!live && res.sceneId) await choose(res.sceneId, c);
    });
    // Once, on load.
  }, []);

  useEffect(() => {
    let live = true;
    void discordSignInEnabled().then((on) => live && setDiscordOn(on));
    return () => {
      live = false;
    };
  }, []);
  const toDiscord = () => startDiscordSignIn({ dm: true });

  const connect = () =>
    run(async () => {
      const { campaigns } = await listCampaignsAsAdmin(resolvedServer, adminPass);
      setRefusal(null);
      setServerCampaigns(campaigns);
      setStep('campaign');
    });

  const pickStored = (c: StoredCampaign) =>
    run(async () => {
      setServerUrl(c.server);
      const token = await freshDmToken(c.campaignId);
      if (!token) {
        forgetDmToken(c.campaignId);
        throw new Error(`The pass for ${c.name} has run out. Sign in as the DM again.`);
      }
      await enterCampaign({ campaignId: c.campaignId, name: c.name, token });
    });

  const pickServerCampaign = (c: CampaignSummary) =>
    run(async () => {
      const session = await mintDmToken(resolvedServer, adminPass, c.id);
      saveDmToken({ campaignId: c.id, name: c.name, server: endpoints.httpBase }, session.token);
      await enterCampaign({ campaignId: c.id, name: c.name, token: session.token });
    });

  const createCampaign = () =>
    run(async () => {
      const name = newName.trim() || 'Untitled campaign';
      const session = await createCampaignAsDm(resolvedServer, adminPass, name);
      saveDmToken({ campaignId: session.campaignId, name, server: endpoints.httpBase }, session.token);
      await enterCampaign({ campaignId: session.campaignId, name, token: session.token }, false);
    });

  /** A scene picked: its start tiles, read off the referee's own copy so rooms carry outlines. */
  async function choose(id: string, c: Campaign): Promise<void> {
    setSceneId(id);
    const picker = startingRoomsOf(await fetchMapDoc(id, c.token));
    setRooms(picker.rooms);
    setLevels(picker.levels);
    setPartyStart(picker.partyStart);
    setCentre(picker.centre);
    // The map's party start first; then its starting room; a map with neither starts at its
    // centre rather than in the dark.
    setStartRoomId(
      picker.partyStart ? PARTY_START : picker.defaultRoomId || (picker.rooms.length === 0 && picker.centre ? MAP_CENTRE : ''),
    );
  }

  const pickScene = (id: string) =>
    run(async () => {
      if (!campaign) return;
      await choose(id, campaign);
    });

  const uploadText = (text: string) =>
    run(async () => {
      if (!campaign) return;
      const uploaded = await uploadMapFile(campaign.campaignId, campaign.token, text);
      setScenes((await listScenes(campaign.campaignId, campaign.token)).scenes);
      await choose(uploaded.sceneId, campaign);
    });

  const openTable = () =>
    run(async () => {
      if (!campaign || !sceneId) return;
      const point: StartingPoint | undefined =
        startRoomId === PARTY_START && partyStart
          ? { sceneId, x: partyStart.x, y: partyStart.y, ...(partyStart.levelId ? { levelId: partyStart.levelId } : {}) }
          : startRoomId === MAP_CENTRE && centre
            ? { sceneId, x: centre.x, y: centre.y }
            : undefined;
      const isRoom = startRoomId !== '' && startRoomId !== PARTY_START && startRoomId !== MAP_CENTRE;
      const startingRoom = isRoom ? { sceneId, roomId: startRoomId } : undefined;
      const opened = await startSession(campaign.campaignId, campaign.token, startingRoom, sceneId, point);
      setInviteCode(opened.inviteCode);
      // A table that was already running carried on (F1): say so on the invite step.
      setResumed(opened.resumed === true);
      setStep('invite');
    });

  const roomTile = (r: StartingRoomOption) => (
    <Tile
      key={r.id}
      name={r.label}
      active={startRoomId === r.id}
      data-testid="start-room"
      data-room-id={r.id}
      data-level-id={r.levelId}
      onClick={() => setStartRoomId(r.id)}
    >
      {r.outline && <RoomOutline ring={r.outline} />}
    </Tile>
  );

  const enterTable = () => {
    if (!campaign || !inviteCode) return;
    const store = useSessionStore.getState();
    store.setInviteCode(inviteCode);
    store.connect(campaign.token);
    navigate('/table');
  };

  const stored = storedCampaigns();
  const differentDm = (
    <Button variant="link" size="sm" className="self-start px-0" data-testid="host-different-dm" onClick={() => setStep('connect')}>
      Different DM or new campaign
    </Button>
  );

  return (
    <div data-page="host" className="flex h-full justify-center overflow-y-auto bg-bg p-6 text-text">
      <div className="flex w-full max-w-2xl flex-col gap-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="text-xl font-medium">Host a game</h1>
          {step !== 'connect' && <Stepper step={step} />}
        </header>

        <FloatBox className="flex flex-col gap-4 p-5">
          {step === 'connect' && (
            <Section title="Your server and pass" testId="host-connect" onBack={stored.length > 0 ? () => setStep('campaign') : undefined}>
              {refusal && <DmRefusal refusal={refusal} onAnotherAccount={discordOn ? () => startDiscordSignIn({ dm: true, switchAccount: true }) : undefined} />}
              <p className="text-xs text-text-2">
                The game server prints an admin pass the first time it starts (<code className="font-mono">docker compose logs game-server</code>). It is
                only asked for once: this browser keeps a DM pass per campaign for 30 days.
              </p>
              <label className="flex flex-col gap-1 text-xs text-text-2" htmlFor="server-url">
                Server address
                <Input id="server-url" value={serverUrl} placeholder={endpoints.httpBase} onChange={(e) => setServerField(e.target.value)} />
              </label>
              {serverError && (
                <p className="text-xs text-danger" data-testid="server-url-error">
                  {serverError}
                </p>
              )}
              <label className="flex flex-col gap-1 text-xs text-text-2" htmlFor="admin-pass">
                Admin pass
                <Input id="admin-pass" type="password" autoComplete="off" value={adminPass} onChange={(e) => setAdminPass(e.target.value)} />
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <PrimaryButton disabled={!adminPass.trim() || serverError !== null || busy} onClick={connect}>
                  {busy ? 'Checking…' : 'Continue'}
                </PrimaryButton>
                {discordOn && (
                  <SecondaryButton className="h-7" data-testid="host-with-discord" disabled={busy} onClick={toDiscord}>
                    Continue with Discord
                  </SecondaryButton>
                )}
              </div>
              {discordOn && (
                <p className="text-xs text-text-2">Run a campaign in a Discord server? Continue with Discord and skip the pass. You'll see every campaign you run from that account.</p>
              )}
            </Section>
          )}

          {step === 'campaign' && (
            <Section title="Pick a campaign" testId="host-campaign">
              {stored.length > 0 && (
                <ul className="grid gap-2 sm:grid-cols-2" data-testid="host-stored-campaigns">
                  {stored.map((c) => (
                    <li key={c.campaignId}>
                      <Button variant="outline" className="h-auto w-full flex-col items-start gap-0.5 px-3 py-2" disabled={busy} onClick={() => pickStored(c)}>
                        <span className="text-sm text-text">{c.name}</span>
                        <span className="font-mono text-xs text-text-3">{c.server}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {serverCampaigns && serverCampaigns.length > 0 && (
                <>
                  <Caption>On this server</Caption>
                  <ul className="grid gap-2 sm:grid-cols-2" data-testid="host-server-campaigns">
                    {serverCampaigns.map((c) => (
                      <li key={c.id}>
                        <Button variant="outline" className="h-auto w-full flex-col items-start px-3 py-2" disabled={busy} onClick={() => pickServerCampaign(c)}>
                          <span className="text-sm text-text">{c.name}</span>
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {serverCampaigns && (
                <form
                  className="flex flex-col gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void createCampaign();
                  }}
                >
                  <Caption>New campaign</Caption>
                  <div className="flex gap-2">
                    <Input id="campaign-name" placeholder="Cragmaw Hideout" value={newName} onChange={(e) => setNewName(e.target.value)} />
                    <PrimaryButton type="submit" disabled={busy}>
                      Create campaign
                    </PrimaryButton>
                  </div>
                </form>
              )}
              {differentDm}
            </Section>
          )}

          {step === 'map' && campaign && (
            <Section title={`Pick a map for ${campaign.name}`} testId="host-map" onBack={() => setStep('campaign')}>
              <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="host-library">
                {scenes.map((s) => (
                  <li key={s.id}>
                    <button
                      type="button"
                      data-testid="library-card"
                      aria-pressed={sceneId === s.id}
                      disabled={busy}
                      onClick={() => pickScene(s.id)}
                      className={cn(
                        'flex w-full flex-col gap-1 rounded-control border border-line p-2 text-left hover:bg-panel-2',
                        sceneId === s.id && 'ring-1 ring-inset ring-ink',
                      )}
                    >
                      <SceneThumb scene={s} token={campaign.token} className="flex h-20 items-center justify-center rounded-key bg-panel-2 text-lg text-text-3" />
                      <span className="truncate text-xs text-text">{s.name}</span>
                      <span className="text-xs text-text-3">Published {timeAgo(s.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {scenes.length === 0 && <p className="text-xs text-text-3">Nothing published yet. Publish from the canvas, or bring a file.</p>}
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={busy} data-testid="host-upload" onClick={() => fileInput.current?.click()}>
                  <Upload aria-hidden strokeWidth={1.75} />
                  Upload file
                </Button>
                <input
                  ref={fileInput}
                  id="map-file"
                  type="file"
                  accept={MAP_FILE_ACCEPT}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) void readMapFile(file).then(uploadText, (err: unknown) => setError(err instanceof Error ? err.message : String(err)));
                  }}
                />
                <Button variant="outline" size="sm" disabled={busy} data-testid="host-blank" onClick={() => void uploadText(blankMapText())}>
                  <FilePlus2 aria-hidden strokeWidth={1.75} />
                  Blank map
                </Button>
              </div>
              {sceneId && (
                <div className="flex flex-col gap-2" data-testid="host-starting-room">
                  <Caption>Where the party starts</Caption>
                  <div className="flex flex-wrap gap-2">
                    {partyStart && (
                      <Tile name="Party start" active={startRoomId === PARTY_START} onClick={() => setStartRoomId(PARTY_START)} data-testid="start-party">
                        <Flag aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-2" />
                      </Tile>
                    )}
                    {!partyStart && rooms.length === 0 && centre && (
                      <Tile name="Centre of the map" active={startRoomId === MAP_CENTRE} onClick={() => setStartRoomId(MAP_CENTRE)} data-testid="start-centre">
                        <LocateFixed aria-hidden strokeWidth={1.75} className="absolute inset-0 m-auto size-4 text-text-2" />
                      </Tile>
                    )}
                    <Tile name="Start dark" active={startRoomId === ''} onClick={() => setStartRoomId('')} data-testid="start-room-none" />
                    {levels.length <= 1 && rooms.map(roomTile)}
                  </div>
                  {levels.length > 1 &&
                    levels.map((level) => (
                      <div key={level.id} className="flex flex-col gap-2" data-testid="start-room-level" data-level-id={level.id}>
                        <Caption>{level.name}</Caption>
                        <div className="flex flex-wrap gap-2">{rooms.filter((r) => r.levelId === level.id).map(roomTile)}</div>
                      </div>
                    ))}
                  <PrimaryButton className="self-start" disabled={busy} data-testid="host-open" onClick={openTable}>
                    Open the table
                  </PrimaryButton>
                </div>
              )}
            </Section>
          )}

          {step === 'invite' && campaign && inviteCode && (
            <Section title={resumed ? 'Your table is already open' : 'Invite your players'} testId="host-invite" onBack={() => setStep('map')}>
              <div className="flex gap-5">
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <Caption>Invite code</Caption>
                  <code data-testid="invite-code" className="font-mono text-4xl tracking-widest text-text">
                    {inviteCode}
                  </code>
                  <span className="truncate font-mono text-xs text-text-2" data-testid="invite-link">
                    {inviteLink(inviteCode)}
                  </span>
                </div>
                <div data-testid="invite-qr" className="size-36 shrink-0 rounded-control border border-line p-1">
                  <QrCode value={inviteLink(inviteCode)} label="Invite QR code" className="size-full" />
                </div>
              </div>
              <PrimaryButton className="self-start" data-testid="enter-table" onClick={enterTable}>
                Enter table
              </PrimaryButton>
            </Section>
          )}

          {error && (
            <p role="alert" className="text-xs text-danger" data-testid="host-error">
              {error}
            </p>
          )}
        </FloatBox>
        {campaign && step !== 'connect' && step !== 'campaign' && <Recordings campaignId={campaign.campaignId} token={campaign.token} />}
      </div>
    </div>
  );
}
