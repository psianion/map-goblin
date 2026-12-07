import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button, FloatBox, Input, PrimaryButton, SecondaryButton } from '@dnd/ui';
import { BadgeCheck } from '@dnd/ui/icons';
import { endpoints } from '../endpoints';
import { mixer } from '../modules/sound/mixer';
import { navigate } from '../router';
import {
  DISCORD_REQUIRED,
  UNREACHABLE,
  joinAsPlayer,
  renewSeat,
  resolveInviteCode,
  startDiscordSignIn,
  type DiscordPlayerSeat,
  type PlayerSession,
  type ResolvedInvite,
} from '../session/auth';
import { clearSignInReturn, readSignInReturn, redeemSignInOnce } from '../session/discordSignIn';
import { prepareTableForJoin } from '../session/prepareTableForJoin';
import { forgetSeat, rememberSeat, rememberedSeat, type RememberedSeat } from '../session/seatMemory';
import { useSessionStore } from '../session/store';
import { seatColour } from '../shell/seatColour';
import { DiscordAvatar } from '../shell/top/DiscordAvatar';
import { initials } from '../shell/top/roster';
import { playerRefusal } from './SignInRefusal';

function Heading({ kicker, title, sub }: { kicker?: string; title: string; sub?: ReactNode }) {
  return (
    <header className="flex flex-col gap-1">
      {kicker && (
        <p className="text-xs text-text-2" data-testid="join-campaign">
          {kicker}
        </p>
      )}
      <h1 className="text-xl font-medium">{title}</h1>
      {sub && <p className="text-sm text-text-2">{sub}</p>}
    </header>
  );
}

/**
 * §2.6: code and name in, a seat at the table out. A code arriving on `/join/:code` is checked
 * on mount and the cursor lands in the name field; the code stays visible so a wrong one is fixable.
 *
 * A table whose campaign is linked to a Discord server asks for Discord instead of a name (2a);
 * Discord sends the browser back here with a one-minute sign-in code, which is redeemed at once
 * and the player goes straight in, the same way a name join does. A refused sign-in comes back
 * with its reason (2c). A returning visit with a Discord seat remembered shows who they are (2b).
 */
export default function JoinSession({ code: linkCode }: { code?: string }) {
  const [code, setCode] = useState((linkCode ?? '').toUpperCase());
  const [name, setName] = useState('');
  const [found, setFound] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** F2: the table this code opens, and the seat this browser last held at it. */
  const [table, setTable] = useState<ResolvedInvite | null>(null);
  const [seat, setSeat] = useState<RememberedSeat | null>(null);
  /** What Discord sent back on this load; read once, then taken out of the address. */
  const [back] = useState(() => readSignInReturn());
  const [refusal, setRefusal] = useState(back.refusal);
  const [signingIn, setSigningIn] = useState(back.code !== null);
  const [guest, setGuest] = useState(false);
  const returned = useRef(false);

  // A code from the link is checked on mount; a typed one once it is whole.
  const checked = (linkCode ?? '').toUpperCase() === code ? code : code.length === 6 ? code : '';
  useEffect(() => {
    if (!checked) return;
    let live = true;
    resolveInviteCode(checked).then(
      (found) => {
        if (!live) return;
        setFound(true);
        setTable(found);
        setSeat(rememberedSeat(found.campaignId));
      },
      (e: unknown) => live && linkCode && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [checked, linkCode]);

  /** A seat in hand: remembered, connected, the table made ready, and in. Every way in ends here. */
  const sit = async (player: PlayerSession, kept: Pick<RememberedSeat, 'name' | 'discord'>): Promise<void> => {
    // The home page names the campaign from memory before its server answers.
    const campaignName =
      (table?.campaignId === player.campaignId ? table.campaignName : undefined) ?? rememberedSeat(player.campaignId)?.campaignName;
    rememberSeat(player.campaignId, {
      name: kept.name,
      identityId: player.identityId,
      token: player.token,
      sessionId: player.sessionId,
      code: code.trim(),
      ...(kept.discord ? { discord: kept.discord } : {}),
      ...(campaignName ? { campaignName } : {}),
      server: endpoints.httpBase,
    });
    useSessionStore.getState().connect(player.token);
    // "Preparing map" only while a started table's map downloads; a lobby loads its own.
    await prepareTableForJoin(player.token, { onPrefetch: () => setPreparing(true) });
    navigate('/table');
  };

  // Back from Discord: the code is spent on the first try, so it leaves the address before
  // anything else happens, and before `navigate` carries the query string on to /table.
  useEffect(() => {
    if (returned.current) return;
    returned.current = true;
    if (!back.code && !back.refusal) return;
    clearSignInReturn();
    if (!back.code) return;
    void (async () => {
      const res = await redeemSignInOnce<DiscordPlayerSeat>(back.code!);
      if (res === 'expired' || res === 'unreachable') {
        if (res === 'expired') setRefusal({ reason: 'expired' });
        else setError(UNREACHABLE);
        setSigningIn(false);
        return;
      }
      try {
        await sit(res, { name: res.name, discord: { name: res.name, ...(res.avatar ? { avatar: res.avatar } : {}) } });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        setSigningIn(false);
      }
    })();
    // Once, on load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signIn = found ? (table?.signIn ?? 'none') : 'none';
  const linked = signIn !== 'none';
  const toDiscord = () => startDiscordSignIn({ code: code.trim() });
  /** F5: Discord's approval screen again, where the person can change account. */
  const toAnotherAccount = () => startDiscordSignIn({ code: code.trim(), switchAccount: true });

  /**
   * Into the table. `again`: the remembered seat. The same session takes the seat back as it
   * was, on a fresh token; a seat the server refuses, or a new session, joins under the
   * remembered name, which the server answers by handing back the token that name held. A
   * Discord seat goes back through Discord instead, never by name.
   */
  const join = async (again?: RememberedSeat) => {
    // Still inside the click, before any await: the browser lets sound start from here.
    mixer.unlock();
    setBusy(true);
    setError(null);
    try {
      const sameSeat = again && table && again.sessionId === table.sessionId ? again : null;
      const renewed = sameSeat && (await renewSeat(sameSeat.token));
      if (renewed === 'unreachable') throw new Error(UNREACHABLE);
      const kept =
        sameSeat && renewed && renewed !== 'refused'
          ? { token: renewed.token, identityId: sameSeat.identityId, campaignId: table!.campaignId, sessionId: sameSeat.sessionId }
          : null;
      if (again?.discord && !kept && linked) return toDiscord();
      const player = kept ?? (await joinAsPlayer(code.trim(), (again?.name ?? name).trim()));
      await sit(player, { name: (again?.name ?? name).trim(), discord: again?.discord });
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // Guests were turned off since the page opened: it becomes the Discord page, whose
      // Continue with Discord sits above the message.
      if (message === DISCORD_REQUIRED && table) {
        setTable({ ...table, signIn: 'discord' });
        setGuest(false);
      }
      setError(message);
    } finally {
      setBusy(false);
      setPreparing(false);
    }
  };

  const alert = error && (
    <p role="alert" className="text-sm text-danger">
      {error}
    </p>
  );
  const codeField = (
    <label className="flex flex-col gap-1 text-xs text-text-2" htmlFor="invite-code">
      Invite code
      <Input
        id="invite-code"
        className="font-mono tracking-widest"
        value={code}
        maxLength={6}
        autoFocus={!found}
        autoComplete="off"
        placeholder="ABC234"
        onChange={(e) => {
          setCode(e.target.value.toUpperCase());
          setFound(false);
        }}
      />
    </label>
  );
  const nameField = (
    <label className="flex flex-col gap-1 text-xs text-text-2" htmlFor="player-name">
      Your name
      <Input id="player-name" value={name} maxLength={64} autoFocus={found} placeholder="Borin" onChange={(e) => setName(e.target.value)} />
    </label>
  );
  const going = preparing ? 'Preparing map…' : busy ? 'Joining…' : null;

  let body: ReactNode;
  if (signingIn) {
    body = (
      <div className="flex flex-col gap-4" data-testid="join-signing-in">
        <Heading kicker={table?.campaignName} title="Join the table" />
        <p role="status" className="text-sm text-text-2">
          {preparing ? 'Preparing map…' : 'Signing you in…'}
        </p>
      </div>
    );
  } else if (refusal) {
    // 2c: who is signed in, why in one sentence, and two ways forward.
    const words = playerRefusal(refusal.reason, refusal.who, table?.guildName);
    body = (
      <div className="flex flex-col gap-4" data-testid="join-refused" data-reason={refusal.reason}>
        <Heading kicker={table?.campaignName} title={words.title} />
        <div className="flex flex-col gap-2 text-sm text-text-2">
          <p>{words.why}</p>
          <p>{words.next}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrimaryButton data-testid="join-try-again" disabled={!code.trim()} onClick={toDiscord}>
            Try again
          </PrimaryButton>
          <SecondaryButton className="h-7" data-testid="join-other-account" disabled={!code.trim()} onClick={toAnotherAccount}>
            Use another account
          </SecondaryButton>
        </div>
        {alert}
      </div>
    );
  } else if (linked && seat?.discord) {
    // 2b: a returning visit with a Discord seat remembered. "Go to the table" is Continue as.
    const me = seat.discord;
    body = (
      <div className="flex flex-col gap-4" data-testid="join-seated">
        <Heading kicker={table?.campaignName} title="You're at the table" />
        <div className="flex items-center gap-3">
          <DiscordAvatar
            src={me.avatar}
            className="size-10"
            fallback={
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-pill text-sm font-medium text-white"
                style={{ backgroundColor: seatColour(seat.identityId) }}
              >
                {initials(me.name)}
              </span>
            }
          />
          <div className="flex min-w-0 flex-col">
            <span className="flex items-center gap-1 text-sm font-medium text-text" data-testid="join-seated-name">
              <span className="truncate">{me.name}</span>
              <BadgeCheck role="img" aria-label="Discord membership checked" strokeWidth={1.75} className="size-4 shrink-0 text-text-2" />
            </span>
            <span className="truncate text-xs text-text-2">
              {table?.guildName ? `Signed in with Discord · member of ${table.guildName}` : 'Signed in with Discord'}
            </span>
          </div>
        </div>
        <PrimaryButton data-testid="join-continue" disabled={busy} onClick={() => void join(seat)}>
          {going ?? 'Go to the table'}
        </PrimaryButton>
        <p className="text-xs text-text-2">
          Not you?{' '}
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0 text-xs"
            data-testid="join-sign-out"
            onClick={() => {
              forgetSeat(table!.campaignId);
              setSeat(null);
            }}
          >
            Sign out
          </Button>
        </p>
        {alert}
      </div>
    );
  } else if (linked) {
    // 2a: one decision, Discord, and the line under it says what is shared.
    body = (
      <form
        className="flex flex-col gap-4"
        data-testid="join-discord"
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <Heading kicker={table?.campaignName} title="Join the table" sub={table?.sceneName} />
        {!linkCode && codeField}
        <div className="flex flex-col gap-2">
          <PrimaryButton type="button" data-testid="join-with-discord" disabled={busy} onClick={toDiscord}>
            Continue with Discord
          </PrimaryButton>
          <p className="text-xs text-text-2">
            Shares your Discord name and avatar, and that you're a member of{' '}
            {table?.guildName ? `the ${table.guildName} server` : "this campaign's Discord server"}.
          </p>
        </div>
        {/* A name seat goes back in by name, which only a table that lets guests in takes. */}
        {seat && signIn === 'optional' && (
          <SecondaryButton type="button" disabled={busy} data-testid="join-continue" onClick={() => void join(seat)}>
            Continue as {seat.name}
          </SecondaryButton>
        )}
        {signIn === 'optional' &&
          (guest ? (
            <div className="flex flex-col gap-2 border-t border-line pt-4" data-testid="join-guest">
              {nameField}
              <SecondaryButton type="submit" className="h-7" disabled={busy || name.trim().length === 0}>
                {going ?? 'Join as a guest'}
              </SecondaryButton>
            </div>
          ) : (
            <Button variant="link" size="sm" className="self-start px-0 text-text-2" data-testid="join-as-guest" onClick={() => setGuest(true)}>
              Join as a guest
            </Button>
          ))}
        {alert}
      </form>
    );
  } else {
    // While a linked code is still being checked, the name field waits: the table may not want one.
    const waiting = !!linkCode && code === linkCode.toUpperCase() && !found && !error;
    body = (
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void join();
        }}
      >
        <header>
          <h1 className="text-xl font-medium">Join a game</h1>
          {found && <p className="mt-1 text-sm text-text-2">Table found. Who are you?</p>}
        </header>
        {seat && (
          <SecondaryButton type="button" disabled={busy} data-testid="join-continue" onClick={() => void join(seat)}>
            Continue as {seat.name}
          </SecondaryButton>
        )}
        {codeField}
        {!waiting && (
          <>
            {nameField}
            <PrimaryButton type="submit" disabled={busy || code.trim().length === 0 || name.trim().length === 0}>
              {going ?? 'Join'}
            </PrimaryButton>
          </>
        )}
        {alert}
      </form>
    );
  }

  return (
    <div data-page="join" className="flex h-full items-center justify-center bg-bg p-6 text-text">
      <FloatBox className="w-full max-w-sm p-5">{body}</FloatBox>
    </div>
  );
}
