import { useEffect, useRef, useState } from 'react';
import { Button, Input, cn } from '@dnd/ui';
import { endpoints } from '../endpoints';
import { BIG_INK, BIG_OUTLINE, DOTS, FOCUS, ROW_ACTION, openCampaign } from '../home/look';
import { BackHome, StatusSkeleton, ThemeToggle } from '../home/parts';
import { navigate } from '../router';
import {
  UNREACHABLE,
  createCampaignAsDm,
  discordSignInEnabled,
  fetchActiveSession,
  listCampaignsAsAdmin,
  mintDmToken,
  redeemHandoff,
  startDiscordSignIn,
  startSession,
  type CampaignSummary,
  type DiscordDmSeats,
} from '../session/auth';
import { clearSignInReturn, readSignInReturn, redeemSignInOnce, type SignInReturn } from '../session/discordSignIn';
import { dmRefusal } from './SignInRefusal';
import { saveDmToken } from '../session/dmTokens';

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

/**
 * A DM's refused Discord sign-in, above the admin pass that is the other way in. With sign-in on,
 * `onAnotherAccount` goes back through Discord's approval screen, where the account can change.
 */
function DmRefusal({ refusal, onAnotherAccount }: { refusal: NonNullable<SignInReturn['refusal']>; onAnotherAccount?: () => void }) {
  const words = dmRefusal(refusal.reason, refusal.who);
  return (
    <div role="alert" className="flex flex-col gap-1 rounded-control border border-line bg-panel-2 p-3.5 text-[13px] leading-[1.5] text-text-2" data-testid="host-refused" data-reason={refusal.reason}>
      <p className="m-0 text-[14px] font-medium text-text">{words.title}</p>
      <p className="m-0">{words.why}</p>
      <p className="m-0">{words.next}</p>
      {onAnotherAccount && (
        <Button variant="link" className="h-auto self-start px-0 text-[13px]" data-testid="host-other-account" onClick={onAnotherAccount}>
          Use another account
        </Button>
      )}
    </div>
  );
}

/** Where someone without access asks for it while hosting is in closed beta. */
const DISCORD_INVITE = 'https://discord.gg/xVsU34sW2h';

const LABEL = 'flex flex-col gap-1.5 text-[12px] text-text-2';
const FIELD = cn('h-11 rounded-control border-line-strong px-3 text-[14px]', FOCUS);

/**
 * Hosting from a browser that holds no DM pass yet: the server and its admin pass, or Discord.
 * The pass lists the server's campaigns and makes new ones; picking one keeps its DM pass here
 * and opens it in place on the home page. The canvas's `#handoff=` and a return from Discord
 * land here too, and go on to the campaign they name.
 */
export default function HostSetup() {
  const [serverUrl, setServerField] = useState(endpoints.httpBase);
  const [adminPass, setAdminPass] = useState('');
  const [serverCampaigns, setServerCampaigns] = useState<CampaignSummary[] | null>(null);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [landing, setLanding] = useState(() => readHandoffCode() !== null || readSignInReturn().code !== null);
  const [error, setError] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<SignInReturn['refusal']>(null);
  /** F4: this server signs DMs in with Discord, so the page offers it beside the pass. */
  const [discordOn, setDiscordOn] = useState(false);
  const handoff = useRef(false);

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setLanding(false);
    } finally {
      setBusy(false);
    }
  };

  const resolvedServer = serverUrl.trim() || endpoints.httpBase;
  const serverError = serverUrlError(serverUrl);

  // The canvas handed the DM over: redeem the code once, keep the token, open the campaign.
  // A DM back from Discord (`?signin=`) lands the same way, in the stored campaigns.
  useEffect(() => {
    if (handoff.current) return;
    handoff.current = true;
    const back = readSignInReturn();
    if (back.code || back.refusal) clearSignInReturn();
    if (back.refusal) setRefusal(back.refusal);
    if (back.code) {
      const signIn = back.code;
      void run(async () => {
        const res = await redeemSignInOnce<DiscordDmSeats>(signIn);
        if (res === 'unreachable') throw new Error(UNREACHABLE);
        if (res === 'expired') {
          setRefusal({ reason: 'expired' });
          setLanding(false);
          return;
        }
        // Saved last to first, so the stored list keeps the server's order (each save goes on top).
        for (const c of [...res.campaigns].reverse()) {
          saveDmToken({ campaignId: c.campaignId, name: c.campaignName, server: endpoints.httpBase }, c.token);
        }
        // One campaign (Open the table from Discord) opens; several are on the home page to pick from.
        const only = res.campaigns.length === 1 ? res.campaigns[0]! : null;
        if (only) openCampaign(only.campaignId);
        else navigate('/');
      });
      return;
    }
    const code = readHandoffCode();
    if (!code) return;
    void run(async () => {
      const res = await redeemOnce(code);
      clearHandoffCode();
      saveDmToken({ campaignId: res.campaignId, name: res.campaignName, server: endpoints.httpBase }, res.token);
      // Table fix pass F1: a table already running carries on, on the scene the canvas named,
      // with the same code and players. Opening never ends it.
      const live = await fetchActiveSession(res.campaignId, res.token).catch(() => null);
      if (live && res.sceneId) {
        await startSession(res.campaignId, res.token, undefined, res.sceneId);
        openCampaign(res.campaignId);
        return;
      }
      openCampaign(res.campaignId, live ? undefined : res.sceneId);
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
    });

  const pickServerCampaign = (c: CampaignSummary) =>
    run(async () => {
      const session = await mintDmToken(resolvedServer, adminPass, c.id);
      saveDmToken({ campaignId: c.id, name: c.name, server: endpoints.httpBase }, session.token);
      openCampaign(c.id);
    });

  const createCampaign = () =>
    run(async () => {
      const name = newName.trim() || 'Untitled campaign';
      const session = await createCampaignAsDm(resolvedServer, adminPass, name);
      saveDmToken({ campaignId: session.campaignId, name, server: endpoints.httpBase }, session.token);
      openCampaign(session.campaignId);
    });

  const alert = error && (
    <p role="alert" className="m-0 text-[13px] text-danger" data-testid="host-error">
      {error}
    </p>
  );

  return (
    <div data-page="host" className={cn('h-full overflow-y-auto font-sans text-text antialiased', DOTS)}>
      <div className="mx-auto flex max-w-[560px] flex-col gap-5 px-8 pt-12 pb-[72px] max-sm:px-4 max-sm:pt-6 max-sm:pb-12">
        <div className="flex items-center justify-between gap-4">
          <BackHome />
          <ThemeToggle />
        </div>

        <section aria-labelledby="host-title" className="flex flex-col gap-6 rounded-float border border-line bg-panel p-8 shadow max-sm:p-5">
          <div>
            <h1 id="host-title" className="m-0 text-[32px] leading-[1.15] font-medium tracking-[-0.015em] max-sm:text-[26px]">
              Host a game
            </h1>
            <p className="mt-1.5 mb-0 text-[14px] leading-[1.55] text-text-2">Publish a map from the canvas or bring a .ggvtt file, then share the code.</p>
          </div>

          {landing ? (
            <div role="status" data-testid="host-landing" className="flex flex-col gap-2 text-[14px] text-text-2">
              Opening your campaign…
              <StatusSkeleton />
            </div>
          ) : (
            <div className="flex flex-col gap-4" data-testid="host-connect">
              {refusal && <DmRefusal refusal={refusal} onAnotherAccount={discordOn ? () => startDiscordSignIn({ dm: true, switchAccount: true }) : undefined} />}
              {discordOn && (
                <div className="flex flex-col gap-2">
                  <Button type="button" className={cn(BIG_INK, 'self-start')} data-testid="host-with-discord" disabled={busy} onClick={toDiscord}>
                    Continue with Discord
                  </Button>
                  <p className="m-0 text-[12px] leading-[1.5] text-text-3">
                    Run a campaign in a Discord server? Continue with Discord and skip the pass. You'll see every campaign you run from that account.
                  </p>
                </div>
              )}
              <form
                className={cn('flex flex-col gap-4', discordOn && 'border-t border-line pt-5')}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (adminPass.trim() && !serverError) void connect();
                }}
              >
                <p className="m-0 text-[12px] leading-[1.5] text-text-3">
                  Hosting is in closed beta.{' '}
                  <a href={DISCORD_INVITE} target="_blank" rel="noreferrer" data-testid="host-beta-discord" className={cn('rounded-key text-text underline', FOCUS)}>
                    Join the Good Goblin Discord
                  </a>{' '}
                  to get access and run your own games. Already have an admin pass? It is only asked for once: this browser keeps a DM pass per campaign for 30
                  days.
                </p>
                <label className={LABEL} htmlFor="server-url">
                  Server address
                  <Input id="server-url" className={FIELD} value={serverUrl} placeholder={endpoints.httpBase} onChange={(e) => setServerField(e.target.value)} />
                </label>
                {serverError && (
                  <p className="m-0 text-[12px] text-danger" data-testid="server-url-error">
                    {serverError}
                  </p>
                )}
                <label className={LABEL} htmlFor="admin-pass">
                  Admin pass
                  <Input id="admin-pass" className={FIELD} type="password" autoComplete="off" value={adminPass} onChange={(e) => setAdminPass(e.target.value)} />
                </label>
                <Button type="submit" className={cn(discordOn ? BIG_OUTLINE : BIG_INK, 'self-start')} disabled={!adminPass.trim() || serverError !== null || busy}>
                  {busy && !serverCampaigns ? 'Checking…' : 'Continue'}
                </Button>
              </form>
            </div>
          )}

          {serverCampaigns && !landing && (
            <div className="flex flex-col gap-2 border-t border-line pt-5" data-testid="host-campaign">
              {serverCampaigns.length > 0 && (
                <>
                  <h2 className="m-0 text-[13px] font-medium text-text">On this server</h2>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="host-server-campaigns">
                    {serverCampaigns.map((c) => (
                      <li key={c.id} className="flex items-center gap-3 rounded-float border border-line bg-panel py-2 pr-2 pl-3.5 shadow-sm">
                        <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{c.name}</span>
                        <Button type="button" className={ROW_ACTION} disabled={busy} onClick={() => void pickServerCampaign(c)}>
                          Open
                        </Button>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <form
                className="flex flex-col gap-1.5 pt-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void createCampaign();
                }}
              >
                <label className={LABEL} htmlFor="campaign-name">
                  New campaign
                </label>
                <span className="flex gap-2">
                  <Input id="campaign-name" className={cn(FIELD, 'min-w-0 flex-1')} placeholder="Cragmaw Hideout" value={newName} onChange={(e) => setNewName(e.target.value)} />
                  <Button type="submit" className={BIG_OUTLINE} disabled={busy}>
                    Create campaign
                  </Button>
                </span>
              </form>
            </div>
          )}

          {alert}
        </section>
      </div>
    </div>
  );
}
